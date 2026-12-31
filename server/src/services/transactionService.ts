import { Prisma, Transaction } from '@prisma/client';
import { prisma } from '../config/db';
import { AccountBalanceService } from './accountBalanceService';
import { Ledger, LedgerService } from './ledgerService';
import { LentService } from './lentService';
import { BorrowedService } from './borrowedService';
import { isTemporaryId, presentLoan } from './loanService';
import {
  ConvertTransactionDto,
  CreateTransactionDto,
  CreateTransactionItemDto,
  UpdateTransactionDto,
} from '../types/finance.types';
import { BadRequestError, NotFoundError, UnauthorizedError } from '../errors/AppError';
import { parseAmount, parseMoney, parseQuantity, parseRecordDate, sanitizeString } from '../utils/parsers';
import { runIdempotent } from '../utils/idempotency';

/** Clean up receipt items and check that they add up to the transaction amount */
function parseItems(items: CreateTransactionItemDto[] | undefined, amount: number) {
  const valid = (Array.isArray(items) ? items : [])
    .filter((it) => it && (it.name || Number(it.price) > 0))
    .map((it) => ({
      name: sanitizeString(it.name) || 'Item',
      price: parseAmount(it.price) || 0,
      quantity: parseQuantity(it.quantity) || 1,
    }));

  if (valid.length > 0) {
    const sum = Math.round(valid.reduce((total, it) => total + it.price * it.quantity, 0) * 100) / 100;
    if (Math.abs(sum - amount) > 0.01) {
      throw new BadRequestError(`Receipt breakdown items sum (₹${sum.toFixed(2)}) does not tally with transaction amount (₹${amount.toFixed(2)}).`);
    }
  }
  return valid;
}

const present = <T extends Transaction>(transaction: T) => ({ ...transaction, id: transaction.tid });

export class TransactionService {
  /**
   * Create a new transaction (income or expense)
   */
  static async createTransaction(userId: string | undefined, dto: CreateTransactionDto) {
    if (!userId) throw new UnauthorizedError();

    return runIdempotent('tx', userId, dto.clientRequestId, async () => {
      const amount = parseMoney(dto.amount);
      if (!amount || !['INCOME', 'EXPENSE'].includes(dto.type)) {
        throw new BadRequestError('Type must be INCOME or EXPENSE and amount must be greater than zero.');
      }
      const items = parseItems(dto.items, amount);

      const now = new Date();
      let occurredAt = parseRecordDate(dto.occurredAt, 'Transaction') || now;
      const isDateOnly = typeof dto.occurredAt === 'string' && dto.occurredAt.trim().length <= 10;
      if (isDateOnly && occurredAt.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) {
        occurredAt = now;
      }

      const { value, accounts } = await LedgerService.change(userId, async (tx) => {
        const account = await AccountBalanceService.resolveAccount(userId, dto.accountId, tx);
        return await tx.transaction.create({
          data: {
            uid: userId,
            accountId: account.aid,
            type: dto.type,
            amount: new Prisma.Decimal(amount),
            description: sanitizeString(dto.description),
            category: sanitizeString(dto.category),
            occurredAt,
            items: items.length > 0 ? { create: items } : undefined,
          },
          include: { items: true },
        });
      });

      return { transaction: present(value), account: accounts.find((a) => a.aid === value.accountId) };
    });
  }

  /**
   * Update an existing transaction, including moving it to another account
   */
  static async updateTransaction(
    userId: string | undefined,
    transactionId: string,
    dto: UpdateTransactionDto
  ): Promise<any> {
    if (!userId) throw new UnauthorizedError();

    let targetId = transactionId;
    let existing = await prisma.transaction.findFirst({ where: { tid: transactionId, uid: userId } });

    // 1. If ID is an optimistic temporary ID or client-side placeholder
    if (!existing && isTemporaryId(transactionId)) {
      existing = await prisma.transaction.findFirst({
        where: {
          uid: userId,
          createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
          ...(dto.type ? { type: dto.type } : {}),
          ...(dto.accountId ? { accountId: dto.accountId } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });

      // If no matching transaction exists yet, create it directly
      if (!existing) {
        return await this.createTransaction(userId, {
          type: dto.type || 'EXPENSE',
          amount: dto.amount !== undefined ? dto.amount : 0,
          description: dto.description,
          category: dto.category,
          accountId: dto.accountId,
          items: dto.items,
          occurredAt: dto.occurredAt,
        });
      }
      targetId = existing.tid;
    }

    // 2. If ID matches a Loan record (e.g. from a settled loan or split record)
    if (!existing) {
      const lent = await prisma.moneyLent.findFirst({ where: { lid: transactionId, uid: userId } });
      const loan = lent || (await prisma.moneyBorrowed.findFirst({ where: { bid: transactionId, uid: userId } }));
      if (loan) {
        const { LoanService } = await import('./loanService');
        const loanResult = await LoanService.updateLoan(userId, transactionId, {
          personName: dto.description || loan.personName,
          description: dto.description,
          amount: dto.amount,
          accountId: dto.accountId,
          kind: lent ? 'lent' : 'borrowed',
        });
        return {
          transaction: {
            id: transactionId,
            tid: transactionId,
            amount: dto.amount !== undefined ? Number(dto.amount) : Number(loan.amount),
            description: dto.description || loan.personName,
            category: dto.category || (lent ? 'Money Lent' : 'Money Borrowed'),
            type: dto.type || (lent ? 'EXPENSE' : 'INCOME'),
            accountId: dto.accountId || loan.accountId,
          },
          account: loanResult.account,
        };
      }
      throw new NotFoundError('Transaction not found');
    }

    const { value, accounts } = await LedgerService.change(userId, (tx, ledger) =>
      this.applyUpdate(tx, ledger, userId, targetId, dto)
    );
    return { transaction: present(value), account: accounts.find((a) => a.aid === value.accountId) };
  }

  /**
   * Delete a transaction. Deleting a loan's repayment reopens the loan.
   */
  static async deleteTransaction(userId: string | undefined, transactionId: string) {
    if (!userId) throw new UnauthorizedError();

    await LedgerService.change(userId, async (tx, ledger) => {
      // Idempotent: nothing happens if it was already deleted or not found
      const { count } = await tx.transaction.deleteMany({ where: { tid: transactionId, uid: userId } });
      const settled = count > 0 ? ledger.loanBySettlement.get(transactionId) : undefined;
      if (!settled) return;

      const reopened = { status: 'PENDING' as const, paidAmount: 0 };
      if (settled.kind === 'lent') {
        await tx.moneyLent.update({ where: { lid: settled.loanId }, data: reopened });
      } else {
        await tx.moneyBorrowed.update({ where: { bid: settled.loanId }, data: reopened });
      }
    });

    return { message: 'Transaction deleted successfully' };
  }

  /**
   * Turn a transaction into a loan, or into a bill split with friends.
   * Either every record changes or none does.
   */
  static async convertTransaction(
    userId: string | undefined,
    transactionId: string,
    dto: ConvertTransactionDto
  ) {
    if (!userId) throw new UnauthorizedError();
    if (!['lent', 'borrowed', 'split'].includes(dto?.to)) {
      throw new BadRequestError('A transaction can be converted to lent, borrowed or split.');
    }

    return runIdempotent('convert', userId, dto.clientRequestId, async () => {
      const { value } = await LedgerService.change(userId, async (tx, ledger) => {
        const existing = await tx.transaction.findFirst({ where: { tid: transactionId, uid: userId } });
        if (!existing) throw new NotFoundError('Transaction not found');
        if (ledger.loanBySettlement.has(existing.tid)) {
          throw new BadRequestError('This is a loan repayment, so it cannot be converted. Edit the loan instead.');
        }

        if (dto.to === 'split') {
          const shares = Array.isArray(dto.lent) ? dto.lent : [];
          if (shares.length === 0) throw new BadRequestError('Add at least one person to split with.');

          const transaction = await this.applyUpdate(tx, ledger, userId, existing.tid, {
            ...dto.transaction,
            type: 'EXPENSE',
          });
          const loans = [];
          for (const share of shares) {
            loans.push(
              await LentService.create(tx, userId, {
                ...share,
                paidAmount: 0,
                accountId: transaction.accountId,
                isSplit: true,
              })
            );
          }
          const shared = loans.reduce((sum, loan) => sum.add(loan.amount), new Prisma.Decimal(0));
          if (shared.greaterThan(transaction.amount)) {
            throw new BadRequestError('The shares add up to more than the bill.');
          }
          return { transaction: present(transaction), loans: loans.map(presentLoan) };
        }

        const loanDto = {
          personName: '',
          amount: Number(existing.amount),
          ...dto.loan,
          accountId: dto.loan?.accountId || existing.accountId,
        };
        await tx.transaction.delete({ where: { tid: existing.tid } });
        const loan =
          dto.to === 'lent'
            ? await LentService.create(tx, userId, { ...loanDto, isSplit: false })
            : await BorrowedService.create(tx, userId, loanDto);
        return { transaction: null, loans: [presentLoan(loan)] };
      });
      return value;
    });
  }

  private static async applyUpdate(
    tx: Prisma.TransactionClient,
    ledger: Ledger,
    userId: string,
    transactionId: string,
    dto: UpdateTransactionDto
  ) {
    const existing = await tx.transaction.findFirst({ where: { tid: transactionId, uid: userId } });
    if (!existing) throw new NotFoundError('Transaction not found');

    const type = dto.type || existing.type;
    if (!['INCOME', 'EXPENSE'].includes(type)) {
      throw new BadRequestError('Type must be INCOME or EXPENSE.');
    }
    const amount = dto.amount !== undefined ? parseMoney(dto.amount) : Number(existing.amount);
    if (!amount) {
      throw new BadRequestError('Amount must be greater than zero.');
    }

    const settled = ledger.loanBySettlement.get(existing.tid);
    if (settled && (type !== existing.type || amount !== Number(existing.amount))) {
      throw new BadRequestError('This is a loan repayment. Change its amount by editing the loan in Loans & Settlements.');
    }

    // Records left behind by a deleted account stay unassigned unless an account is chosen
    const accountId = dto.accountId
      ? (await AccountBalanceService.resolveAccount(userId, dto.accountId, tx)).aid
      : existing.accountId;

    if (Array.isArray(dto.items)) {
      const items = parseItems(dto.items, amount);
      await tx.transactionItem.deleteMany({ where: { transactionId: existing.tid } });
      if (items.length > 0) {
        await tx.transactionItem.createMany({ data: items.map((it) => ({ ...it, transactionId: existing.tid })) });
      }
    }

    return await tx.transaction.update({
      where: { tid: existing.tid },
      data: {
        // Older repayments are matched by name and category, so link them by ID before those can change
        ...(settled && !LedgerService.isSettlementId(existing.tid)
          ? { tid: LedgerService.createSettlementId(settled.loanId) }
          : {}),
        type,
        accountId,
        amount: new Prisma.Decimal(amount),
        description: dto.description !== undefined ? sanitizeString(dto.description) : existing.description,
        category: dto.category !== undefined ? sanitizeString(dto.category) : existing.category,
        occurredAt: parseRecordDate(dto.occurredAt, 'Transaction') || existing.occurredAt,
      },
      include: { items: true },
    });
  }
}
