import { Account, MoneyBorrowed, MoneyLent, Prisma } from '@prisma/client';
import { prisma } from '../config/db';
import { LentService } from './lentService';
import { BorrowedService } from './borrowedService';
import { LedgerService, Ledger, LoanKind } from './ledgerService';
import { LoanChange, LoanRow, resolveLoanUpdate, syncSettlement } from './loanPayments';
import { CreateLoanDto, UpdateLoanDto, UpdateLoanStatusDto } from '../types/finance.types';
import { NotFoundError, UnauthorizedError } from '../errors/AppError';
import { parseRecordDate, sanitizeString } from '../utils/parsers';
import { runIdempotent } from '../utils/idempotency';

type FoundLoan = { kind: 'lent'; loan: MoneyLent } | { kind: 'borrowed'; loan: MoneyBorrowed };

export const isTemporaryId = (id: string) => id.startsWith('temp-') || id === 'undefined' || id === 'null';

/** Shape of a loan in API responses */
export function presentLoan(loan: LoanRow) {
  return { ...loan, id: 'lid' in loan ? loan.lid : loan.bid };
}

const accountOf = (accounts: Account[], accountId: string | null) =>
  accounts.find((a) => a.aid === accountId) ?? null;

/**
 * LoanService (Unified Facade)
 * Finds loans and applies changes to them as one unit, using LentService and BorrowedService
 * for the record changes themselves.
 */
export class LoanService {
  /**
   * Create a new loan record (either Money Lent or Money Borrowed)
   */
  static async createLoan(userId: string | undefined, dto: CreateLoanDto, kind: LoanKind) {
    if (!userId) throw new UnauthorizedError();

    return runIdempotent(kind, userId, dto.clientRequestId, async () => {
      const { value, accounts } = await LedgerService.change(userId, async (tx) => {
        if (kind === 'lent') {
          return { loan: await LentService.create(tx, userId, dto) as LoanRow, transaction: null };
        }

        const loan = await BorrowedService.create(tx, userId, dto);
        // Borrowing by having the lender pay: what they paid for cancels out the borrowed money,
        // so the balance only changes when the lender is repaid
        const transaction = dto.expense
          ? await tx.transaction.create({
              data: {
                uid: userId,
                accountId: loan.accountId,
                type: 'EXPENSE',
                amount: loan.amount,
                description: sanitizeString(dto.expense.description) || `Paid by ${loan.personName}`,
                category: sanitizeString(dto.expense.category) || 'Other',
                occurredAt: loan.borrowedAt,
              },
            })
          : null;
        return { loan: loan as LoanRow, transaction };
      });
      return {
        loan: presentLoan(value.loan),
        account: accountOf(accounts, value.loan.accountId),
        transaction: value.transaction && { ...value.transaction, id: value.transaction.tid },
      };
    });
  }

  /**
   * Update repayment status for a loan (supports temporary optimistic IDs)
   */
  static async updateLoanStatus(userId: string | undefined, loanId: string, dto: UpdateLoanStatusDto) {
    if (!userId) throw new UnauthorizedError();
    return await this.applyUpdate(userId, loanId, { status: dto.status, paidAmount: dto.paidAmount });
  }

  /**
   * Update full details of a loan record, including switching it between lent and borrowed
   */
  static async updateLoan(userId: string | undefined, loanId: string, dto: UpdateLoanDto): Promise<any> {
    if (!userId) throw new UnauthorizedError();

    if (!(await this.findLoan(prisma, userId, loanId))) {
      if (isTemporaryId(loanId)) {
        return await this.createLoan(userId, dto as CreateLoanDto, dto.kind === 'borrowed' ? 'borrowed' : 'lent');
      }

      // Check if ID matches a Transaction record
      const txMatch = await prisma.transaction.findFirst({ where: { tid: loanId, uid: userId } });
      if (txMatch) {
        const { TransactionService } = await import('./transactionService');
        const txResult = await TransactionService.updateTransaction(userId, loanId, {
          amount: dto.amount,
          description: dto.description || dto.personName,
          accountId: dto.accountId,
        });
        return {
          loan: {
            id: txMatch.tid,
            lid: txMatch.tid,
            personName: dto.personName || txMatch.description || 'Record',
            amount: Number(dto.amount ?? txMatch.amount),
            paidAmount: Number(dto.paidAmount ?? 0),
            status: dto.status || 'PAID',
            accountId: dto.accountId || txMatch.accountId,
          },
          account: txResult.account,
          transaction: txResult.transaction,
        };
      }
    }

    return await this.applyUpdate(userId, loanId, dto);
  }

  /**
   * Delete a loan record together with its repayment transaction
   */
  static async deleteLoan(userId: string | undefined, loanId: string) {
    if (!userId) throw new UnauthorizedError();

    await LedgerService.change(userId, async (tx, ledger) => {
      const found = await this.findLoan(tx, userId, loanId);
      if (!found) return; // Idempotent: already deleted or not found
      if (found.kind === 'lent') await LentService.remove(tx, ledger, found.loan);
      else await BorrowedService.remove(tx, ledger, found.loan);
    });

    return { message: 'Loan deleted successfully' };
  }

  private static async applyUpdate(userId: string, loanId: string, dto: UpdateLoanDto) {
    const { value, accounts } = await LedgerService.change(userId, async (tx, ledger) => {
      const found = await this.findLoan(tx, userId, loanId);
      if (!found) throw new NotFoundError('Loan record not found');

      if ((dto.kind === 'lent' || dto.kind === 'borrowed') && dto.kind !== found.kind) {
        return await this.switchKind(tx, ledger, found, dto);
      }
      return found.kind === 'lent'
        ? await LentService.update(tx, ledger, found.loan, dto)
        : await BorrowedService.update(tx, ledger, found.loan, dto);
    });

    return {
      loan: presentLoan(value.loan),
      account: accountOf(accounts, value.loan.accountId),
      transaction: value.transaction,
    };
  }

  /** Move a loan between lent and borrowed, keeping its ID, date and repayment */
  private static async switchKind(
    tx: Prisma.TransactionClient,
    ledger: Ledger,
    found: FoundLoan,
    dto: UpdateLoanDto
  ): Promise<LoanChange> {
    const shared = {
      ...(await resolveLoanUpdate(tx, found.loan, dto)),
      uid: found.loan.uid,
      createdAt: found.loan.createdAt,
    };
    const requestedDate = parseRecordDate(dto.lentAt || dto.borrowedAt, 'Loan');

    if (found.kind === 'lent') {
      const loanId = found.loan.lid;
      await tx.moneyLent.delete({ where: { lid: loanId } });
      const loan = await tx.moneyBorrowed.create({
        data: { ...shared, bid: loanId, borrowedAt: requestedDate || found.loan.lentAt },
      });
      return { loan, transaction: await syncSettlement(tx, ledger, found.loan, loan, 'borrowed', loanId) };
    }

    const loanId = found.loan.bid;
    await tx.moneyBorrowed.delete({ where: { bid: loanId } });
    const loan = await tx.moneyLent.create({
      data: { ...shared, lid: loanId, lentAt: requestedDate || found.loan.borrowedAt },
    });
    return { loan, transaction: await syncSettlement(tx, ledger, found.loan, loan, 'lent', loanId) };
  }

  /** Find a loan by ID. A temporary optimistic ID resolves to the loan created most recently. */
  private static async findLoan(
    db: Prisma.TransactionClient,
    userId: string,
    loanId: string
  ): Promise<FoundLoan | null> {
    const recent = {
      where: { uid: userId, createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' as const },
    };

    const lent = isTemporaryId(loanId)
      ? await db.moneyLent.findFirst(recent)
      : await db.moneyLent.findFirst({ where: { lid: loanId, uid: userId } });
    if (lent) return { kind: 'lent', loan: lent };

    const borrowed = isTemporaryId(loanId)
      ? await db.moneyBorrowed.findFirst(recent)
      : await db.moneyBorrowed.findFirst({ where: { bid: loanId, uid: userId } });
    return borrowed ? { kind: 'borrowed', loan: borrowed } : null;
  }
}
