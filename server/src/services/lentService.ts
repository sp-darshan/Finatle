import { MoneyLent, Prisma } from '@prisma/client';
import { CreateLoanDto, UpdateLoanDto } from '../types/finance.types';
import { BadRequestError } from '../errors/AppError';
import { parseDueDate, parseMoney, parseRecordDate, sanitizeString } from '../utils/parsers';
import { AccountBalanceService } from './accountBalanceService';
import { Ledger } from './ledgerService';
import { LoanChange, initialPayment, removeSettlement, resolveLoanUpdate, syncSettlement } from './loanPayments';

/**
 * LentService
 * Record changes for Money Lent (receivables). Every method runs inside LedgerService.change,
 * which works out the effect on account balances and rejects overdrafts.
 */
export class LentService {
  static async create(tx: Prisma.TransactionClient, userId: string, dto: CreateLoanDto): Promise<MoneyLent> {
    const amount = parseMoney(dto.amount);
    const personName = sanitizeString(dto.personName);
    if (!personName || !amount) {
      throw new BadRequestError('Person name and an amount greater than zero are required.');
    }

    const { paid, status } = initialPayment(amount, dto.paidAmount);
    const account = await AccountBalanceService.resolveAccount(userId, dto.accountId, tx);

    return await tx.moneyLent.create({
      data: {
        uid: userId,
        accountId: account.aid,
        personName,
        amount: new Prisma.Decimal(amount),
        paidAmount: new Prisma.Decimal(paid),
        description: sanitizeString(dto.description),
        dueAt: parseDueDate(dto.dueAt),
        lentAt: parseRecordDate(dto.lentAt, 'Loan'),
        status,
        // The full bill of a split already left the account, so its shares do not reduce it again
        isSplit: Boolean(dto.isSplit),
      },
    });
  }

  static async update(
    tx: Prisma.TransactionClient,
    ledger: Ledger,
    lent: MoneyLent,
    dto: UpdateLoanDto
  ): Promise<LoanChange> {
    const loan = await tx.moneyLent.update({
      where: { lid: lent.lid },
      data: {
        ...(await resolveLoanUpdate(tx, lent, dto)),
        lentAt: parseRecordDate(dto.lentAt, 'Loan') || lent.lentAt,
      },
    });
    return { loan, transaction: await syncSettlement(tx, ledger, lent, loan, 'lent', lent.lid) };
  }

  static async remove(tx: Prisma.TransactionClient, ledger: Ledger, lent: MoneyLent) {
    await removeSettlement(tx, ledger, lent.lid);
    await tx.moneyLent.delete({ where: { lid: lent.lid } });
  }
}
