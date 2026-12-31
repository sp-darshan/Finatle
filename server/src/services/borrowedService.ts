import { MoneyBorrowed, Prisma } from '@prisma/client';
import { CreateLoanDto, UpdateLoanDto } from '../types/finance.types';
import { BadRequestError } from '../errors/AppError';
import { parseDueDate, parseMoney, parseRecordDate, sanitizeString } from '../utils/parsers';
import { AccountBalanceService } from './accountBalanceService';
import { Ledger } from './ledgerService';
import { LoanChange, initialPayment, removeSettlement, resolveLoanUpdate, syncSettlement } from './loanPayments';

/**
 * BorrowedService
 * Record changes for Money Borrowed (payables). Every method runs inside LedgerService.change,
 * which works out the effect on account balances and rejects overdrafts.
 */
export class BorrowedService {
  static async create(tx: Prisma.TransactionClient, userId: string, dto: CreateLoanDto): Promise<MoneyBorrowed> {
    const amount = parseMoney(dto.amount);
    const personName = sanitizeString(dto.personName);
    if (!personName || !amount) {
      throw new BadRequestError('Person name and an amount greater than zero are required.');
    }

    const { paid, status } = initialPayment(amount, dto.paidAmount);
    const account = await AccountBalanceService.resolveAccount(userId, dto.accountId, tx);

    return await tx.moneyBorrowed.create({
      data: {
        uid: userId,
        accountId: account.aid,
        personName,
        amount: new Prisma.Decimal(amount),
        paidAmount: new Prisma.Decimal(paid),
        description: sanitizeString(dto.description),
        dueAt: parseDueDate(dto.dueAt),
        borrowedAt: parseRecordDate(dto.borrowedAt, 'Loan'),
        status,
      },
    });
  }

  static async update(
    tx: Prisma.TransactionClient,
    ledger: Ledger,
    borrowed: MoneyBorrowed,
    dto: UpdateLoanDto
  ): Promise<LoanChange> {
    const loan = await tx.moneyBorrowed.update({
      where: { bid: borrowed.bid },
      data: {
        ...(await resolveLoanUpdate(tx, borrowed, dto)),
        borrowedAt: parseRecordDate(dto.borrowedAt, 'Loan') || borrowed.borrowedAt,
      },
    });
    return { loan, transaction: await syncSettlement(tx, ledger, borrowed, loan, 'borrowed', borrowed.bid) };
  }

  static async remove(tx: Prisma.TransactionClient, ledger: Ledger, borrowed: MoneyBorrowed) {
    await removeSettlement(tx, ledger, borrowed.bid);
    await tx.moneyBorrowed.delete({ where: { bid: borrowed.bid } });
  }
}
