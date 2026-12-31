import { LoanStatus, MoneyBorrowed, MoneyLent, Prisma, Transaction } from '@prisma/client';
import { BadRequestError } from '../errors/AppError';
import { UpdateLoanDto } from '../types/finance.types';
import { parseDueDate, parseMoney, sanitizeString } from '../utils/parsers';
import { AccountBalanceService } from './accountBalanceService';
import { Ledger, LedgerService, LoanKind, SETTLEMENT_CATEGORY, SETTLEMENT_TYPE } from './ledgerService';

/**
 * Rules shared by money lent and money borrowed: how much is repaid, and keeping the
 * repayment transaction in step with its loan.
 */

export type LoanRow = MoneyLent | MoneyBorrowed;

export interface LoanChange {
  loan: LoanRow;
  /** Repayment transaction, only when this change created one */
  transaction: Transaction | null;
}

function statusFor(amount: number, paid: number, requested?: LoanStatus): LoanStatus {
  if (paid >= amount) return 'PAID';
  if (paid > 0) return 'PARTIAL';
  return requested === 'OVERDUE' ? 'OVERDUE' : 'PENDING';
}

function parsePaid(value: unknown): number | undefined {
  if (value === undefined || value === null || isNaN(Number(value))) return undefined;
  if (Number(value) <= 0) return 0;
  const paid = parseMoney(value);
  if (paid === null) throw new BadRequestError('Paid amount is not valid.');
  return paid;
}

export function initialPayment(amount: number, paidAmount: unknown) {
  const paid = parsePaid(paidAmount) ?? 0;
  return { paid, status: statusFor(amount, paid) };
}

/** Work out the new field values of a loan from its current row and the requested changes */
export async function resolveLoanUpdate(
  tx: Prisma.TransactionClient,
  existing: LoanRow,
  dto: UpdateLoanDto
) {
  const oldAmount = Number(existing.amount);
  const oldPaid = Number(existing.paidAmount) || (existing.status === 'PAID' ? oldAmount : 0);

  let amount = oldAmount;
  if (dto.amount !== undefined) {
    const parsed = parseMoney(dto.amount);
    if (parsed === null) throw new BadRequestError('Amount must be greater than zero.');
    amount = parsed;
  }

  if (dto.status && !['PENDING', 'PAID', 'OVERDUE', 'PARTIAL'].includes(dto.status)) {
    throw new BadRequestError('Status must be PENDING, PARTIAL, PAID or OVERDUE.');
  }

  let paid = parsePaid(dto.paidAmount);
  if (paid === undefined) {
    if (dto.status === 'PENDING') paid = 0;
    // A loan settled in full stays settled in full when its amount is corrected
    else if (dto.status === 'PAID') paid = oldPaid > oldAmount ? Math.max(amount, oldPaid) : amount;
    else paid = oldPaid;
  }

  return {
    personName: sanitizeString(dto.personName) || existing.personName,
    description: dto.description !== undefined ? sanitizeString(dto.description) : existing.description,
    dueAt: dto.dueAt !== undefined ? parseDueDate(dto.dueAt) : existing.dueAt,
    amount: new Prisma.Decimal(amount),
    paidAmount: new Prisma.Decimal(paid),
    status: statusFor(amount, paid, (dto.status as LoanStatus) || existing.status),
    // Records left behind by a deleted account stay unassigned unless an account is chosen
    accountId: dto.accountId
      ? (await AccountBalanceService.resolveAccount(existing.uid, dto.accountId, tx)).aid
      : existing.accountId,
  };
}

/**
 * Make a loan's repayment transaction match the loan after a change:
 * created when it becomes settled, updated while it stays settled, removed when reopened.
 */
export async function syncSettlement(
  tx: Prisma.TransactionClient,
  ledger: Ledger,
  previous: LoanRow,
  current: LoanRow,
  kind: LoanKind,
  loanId: string
): Promise<Transaction | null> {
  const linked = ledger.settlements.get(loanId) || [];

  if (current.status !== 'PAID') {
    await removeSettlement(tx, ledger, loanId);
    return null;
  }

  if (linked.length > 0) {
    const [settlement, ...extra] = linked;
    await tx.transaction.deleteMany({ where: { tid: { in: extra.map((t) => t.tid) } } });
    await tx.transaction.update({
      where: { tid: settlement.tid },
      data: {
        ...(LedgerService.isSettlementId(settlement.tid) ? {} : { tid: LedgerService.createSettlementId(loanId) }),
        type: SETTLEMENT_TYPE[kind],
        amount: current.paidAmount,
        ...(settlement.type !== SETTLEMENT_TYPE[kind] ? { category: SETTLEMENT_CATEGORY[kind] } : {}),
        ...(previous.personName !== current.personName ? { description: current.personName } : {}),
        ...(settlement.accountId === previous.accountId ? { accountId: current.accountId } : {}),
      },
    });
    return null;
  }

  // Loans that were already settled without a repayment transaction stay that way
  if (previous.status === 'PAID') return null;

  const account = await AccountBalanceService.resolveAccount(current.uid, current.accountId, tx);
  return await tx.transaction.create({
    data: {
      tid: LedgerService.createSettlementId(loanId),
      uid: current.uid,
      accountId: account.aid,
      type: SETTLEMENT_TYPE[kind],
      amount: current.paidAmount,
      category: SETTLEMENT_CATEGORY[kind],
      description: current.personName,
      occurredAt: new Date(),
    },
  });
}

export async function removeSettlement(tx: Prisma.TransactionClient, ledger: Ledger, loanId: string) {
  const linked = ledger.settlements.get(loanId) || [];
  if (linked.length > 0) {
    await tx.transaction.deleteMany({ where: { tid: { in: linked.map((t) => t.tid) } } });
  }
}
