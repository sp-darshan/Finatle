import { Prisma } from '@prisma/client';
import { prisma } from '../config/db';
import { CalculationService } from './calculationService';
import { AccountBalanceService } from './accountBalanceService';
import { CreateTransactionDto, UpdateTransactionDto } from '../types/finance.types';
import { BadRequestError, NotFoundError, UnauthorizedError } from '../errors/AppError';
import { parseAmount, parseQuantity, sanitizeString } from '../utils/parsers';
import { cacheService } from './cacheService';
import { FinanceService } from './financeService';
import { runIdempotent } from '../utils/idempotency';

export class TransactionService {
  /**
   * Create a new transaction (income or expense) and sync account balance
   */
  static async createTransaction(userId: string | undefined, dto: CreateTransactionDto) {
    if (!userId) throw new UnauthorizedError();

    return runIdempotent('tx', userId, dto.clientRequestId, async () => {
    const { type, occurredAt } = dto;
    const amount = parseAmount(dto.amount);
    const description = sanitizeString(dto.description);
    const category = sanitizeString(dto.category);

    if (!amount || !['INCOME', 'EXPENSE'].includes(type)) {
      throw new BadRequestError('Type must be INCOME or EXPENSE and amount must be greater than zero.');
    }


    const targetAccount = await AccountBalanceService.resolveAccount(userId, dto.accountId);

    const state = await CalculationService.getFinancialState(userId, targetAccount.aid);
    const transactionImpact = type === 'INCOME' ? amount : -amount;

    if (CalculationService.violatesBalanceRules(state.netSavings + transactionImpact, state.actualBalance + transactionImpact)) {
      throw new BadRequestError('Insufficient balance in this account for this transaction.');
    }

    const overallState = await CalculationService.getFinancialState(userId);
    if (CalculationService.violatesBalanceRules(overallState.netSavings + transactionImpact, overallState.actualBalance + transactionImpact)) {
      throw new BadRequestError('Insufficient overall balance: Net savings cannot be negative.');
    }
    // Validate items breakdown total matches transaction amount if items are provided
    if (Array.isArray(dto.items) && dto.items.length > 0) {
      const validItems = dto.items.filter((it) => it && (it.name || Number(it.price) > 0));
      if (validItems.length > 0) {
        const itemsSum = Math.round(validItems.reduce((sum, it) => sum + (parseAmount(it.price) || 0) * (parseQuantity(it.quantity) || 1), 0) * 100) / 100;
        if (Math.abs(itemsSum - amount) > 0.01) {
          throw new BadRequestError(`Receipt breakdown items sum (₹${itemsSum.toFixed(2)}) does not tally with transaction amount (₹${amount.toFixed(2)}).`);
        }
      }
    }

    const balanceChange = type === 'INCOME' ? amount : -amount;
    const now = new Date();
    let finalOccurredAt = now;
    if (occurredAt) {
      const parsedDate = new Date(occurredAt);
      if (!isNaN(parsedDate.getTime())) {
        if (parsedDate.getTime() > now.getTime() + 14 * 60 * 60 * 1000) {
          throw new BadRequestError('Transaction date cannot be in the future.');
        }
        const isDateOnly = typeof occurredAt === 'string' && occurredAt.trim().length <= 10;
        const isToday =
          parsedDate.getUTCFullYear() === now.getUTCFullYear() &&
          parsedDate.getUTCMonth() === now.getUTCMonth() &&
          parsedDate.getUTCDate() === now.getUTCDate();
        finalOccurredAt = isDateOnly && isToday ? now : parsedDate;
      }
    }

    const result = await prisma.$transaction(
      async (tx) => {
        const transaction = await tx.transaction.create({
          data: {
            uid: userId,
            accountId: targetAccount.aid,
            type,
            amount: new Prisma.Decimal(amount),
            description,
            category,
            occurredAt: finalOccurredAt,
            items: Array.isArray(dto.items) && dto.items.length > 0
              ? {
                  create: dto.items
                    .filter((it) => it && (it.name || Number(it.price) > 0))
                    .map((it) => ({
                      name: sanitizeString(it.name) || 'Item',
                      price: new Prisma.Decimal(parseAmount(it.price) || 0),
                      quantity: new Prisma.Decimal(parseQuantity(it.quantity) || 1),
                    })),
                }
              : undefined,
          },
          include: {
            items: true,
          },
        });

        const updatedAccount = await AccountBalanceService.adjustBalance(tx, targetAccount.aid, balanceChange);

        return { transaction: { ...transaction, id: transaction.tid, tid: transaction.tid, accountId: targetAccount.aid }, account: updatedAccount };
      },
      {
        maxWait: 15000,
        timeout: 30000,
      }
    );

    await cacheService.delete(`accounts:${userId}`);
    await cacheService.invalidateUserFinance(userId);

    return result;
    });
  }

  /**
   * Update an existing transaction with balance recalculation and account migration
   */
  static async updateTransaction(
    userId: string | undefined,
    transactionId: string,
    dto: UpdateTransactionDto
  ): Promise<any> {
    if (!userId) throw new UnauthorizedError();

    let existing = await prisma.transaction.findFirst({
      where: { tid: transactionId, uid: userId },
    });

    // 1. If ID is an optimistic temporary ID or client-side placeholder
    if (!existing && (transactionId.startsWith('temp-') || transactionId === 'undefined' || transactionId === 'null')) {
      const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
      existing = await prisma.transaction.findFirst({
        where: {
          uid: userId,
          createdAt: { gte: fiveMinutesAgo },
          ...(dto.type ? { type: dto.type } : {}),
          ...(dto.accountId ? { accountId: dto.accountId } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });

      // If no matching transaction exists yet, create it directly
      if (!existing) {
        return await TransactionService.createTransaction(userId, {
          type: dto.type || 'EXPENSE',
          amount: dto.amount !== undefined ? dto.amount : 0,
          description: dto.description,
          category: dto.category,
          accountId: dto.accountId,
          items: dto.items,
          occurredAt: dto.occurredAt,
        } as any);
      }
    }

    // 2. If ID matches a Loan record (e.g. from a settled loan or split record)
    if (!existing) {
      const lentMatch = await prisma.moneyLent.findFirst({ where: { lid: transactionId, uid: userId } });
      const borrowedMatch = !lentMatch ? await prisma.moneyBorrowed.findFirst({ where: { bid: transactionId, uid: userId } }) : null;
      if (lentMatch || borrowedMatch) {
        const { LoanService } = await import('./loanService');
        const loanMatch = lentMatch || borrowedMatch!;
        const isLent = Boolean(lentMatch);
        const loanResult = await LoanService.updateLoan(userId, transactionId, {
          personName: dto.description || (loanMatch as any).personName,
          description: dto.description,
          amount: dto.amount,
          accountId: dto.accountId,
          kind: isLent ? 'lent' : 'borrowed',
        });
        return {
          transaction: {
            id: (loanMatch as any).lid || (loanMatch as any).bid,
            tid: (loanMatch as any).lid || (loanMatch as any).bid,
            amount: dto.amount !== undefined ? Number(dto.amount) : Number(loanMatch.amount),
            description: dto.description || loanMatch.personName,
            category: dto.category || (isLent ? 'Money Lent' : 'Money Borrowed'),
            type: dto.type || (isLent ? 'EXPENSE' : 'INCOME'),
            accountId: dto.accountId || loanMatch.accountId,
          },
          account: loanResult.account,
        };
      }
    }

    // 3. Fallback: fuzzy match recently created transaction with same description
    if (!existing && dto.description) {
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
      const fuzzyMatch = await prisma.transaction.findFirst({
        where: {
          uid: userId,
          createdAt: { gte: tenMinutesAgo },
          description: { contains: dto.description.trim(), mode: 'insensitive' },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (fuzzyMatch) {
        existing = fuzzyMatch;
      }
    }

    if (!existing) {
      throw new NotFoundError('Transaction not found');
    }

    const newType = dto.type || existing.type;
    if (!['INCOME', 'EXPENSE'].includes(newType)) {
      throw new BadRequestError('Type must be INCOME or EXPENSE.');
    }

    const parsedNewAmount = dto.amount !== undefined ? parseAmount(dto.amount) : null;
    const newAmount = parsedNewAmount !== null ? parsedNewAmount : Number(existing.amount);
    if (!newAmount || newAmount <= 0) {
      throw new BadRequestError('Amount must be greater than zero.');
    }

    const sourceAccountId = existing.accountId;
    let targetAccountId = dto.accountId !== undefined ? dto.accountId : sourceAccountId;

    const targetAccount = await AccountBalanceService.resolveAccount(userId, targetAccountId);
    targetAccountId = targetAccount.aid;

    const oldImpact = existing.type === 'INCOME' ? Number(existing.amount) : -Number(existing.amount);
    const newImpact = newType === 'INCOME' ? newAmount : -newAmount;

    // Strict account-scoped validation
    if (sourceAccountId === targetAccountId) {
      const netDifference = newImpact - oldImpact;
      const state = await CalculationService.getFinancialState(userId, targetAccountId);
      if (CalculationService.violatesBalanceRules(state.netSavings + netDifference, state.actualBalance + netDifference)) {
        throw new BadRequestError('Insufficient balance in this account for this update.');
      }
    } else {
      // 1. Validate source account upon transaction removal
      if (sourceAccountId) {
        const sourceState = await CalculationService.getFinancialState(userId, sourceAccountId);
        if (CalculationService.violatesBalanceRules(sourceState.netSavings - oldImpact, sourceState.actualBalance - oldImpact)) {
          throw new BadRequestError('Insufficient balance in source account to transfer this transaction.');
        }
      }
      // 2. Validate destination account upon transaction addition
      const targetState = await CalculationService.getFinancialState(userId, targetAccountId);
      if (CalculationService.violatesBalanceRules(targetState.netSavings + newImpact, targetState.actualBalance + newImpact)) {
        throw new BadRequestError('Insufficient balance in destination account for this transaction.');
      }
    }

    // 3. Overall user validation
    const overallState = await CalculationService.getFinancialState(userId);
    const overallDiff = newImpact - oldImpact;
    if (CalculationService.violatesBalanceRules(overallState.netSavings + overallDiff, overallState.actualBalance + overallDiff)) {
      throw new BadRequestError('Insufficient overall balance for this transaction.');
    }

    // Validate items breakdown total matches transaction amount if items are provided
    if (Array.isArray(dto.items) && dto.items.length > 0) {
      const validItems = dto.items.filter((it) => it && (it.name || Number(it.price) > 0));
      if (validItems.length > 0) {
        const itemsSum = Math.round(validItems.reduce((sum, it) => sum + (parseAmount(it.price) || 0) * (parseQuantity(it.quantity) || 1), 0) * 100) / 100;
        if (Math.abs(itemsSum - newAmount) > 0.01) {
          throw new BadRequestError(`Receipt breakdown items sum (₹${itemsSum.toFixed(2)}) does not tally with transaction amount (₹${newAmount.toFixed(2)}).`);
        }
      }
    }

    const result = await prisma.$transaction(
      async (tx) => {
        // Update line items breakdown if provided in dto
        if (Array.isArray(dto.items)) {
          await tx.transactionItem.deleteMany({
            where: { transactionId: existing.tid },
          });

          const validItems = dto.items.filter((it) => it && (it.name || Number(it.price) > 0));
          if (validItems.length > 0) {
            await tx.transactionItem.createMany({
              data: validItems.map((it) => ({
                transactionId: existing.tid,
                name: sanitizeString(it.name) || 'Item',
                price: new Prisma.Decimal(parseAmount(it.price) || 0),
                quantity: new Prisma.Decimal(parseQuantity(it.quantity) || 1),
              })),
            });
          }
        }

        let finalOccurredAt = existing.occurredAt;
        if (dto.occurredAt) {
          const parsedDate = new Date(dto.occurredAt);
          if (!isNaN(parsedDate.getTime())) {
            if (parsedDate.getTime() > Date.now() + 14 * 60 * 60 * 1000) {
              throw new BadRequestError('Transaction date cannot be in the future.');
            }
            finalOccurredAt = parsedDate;
          }
        }

        const transaction = await tx.transaction.update({
          where: { tid: existing.tid },
          data: {
            type: newType as any,
            accountId: targetAccountId,
            amount: new Prisma.Decimal(newAmount),
            description: dto.description !== undefined ? sanitizeString(dto.description) : existing.description,
            category: dto.category !== undefined ? sanitizeString(dto.category) : existing.category,
            occurredAt: finalOccurredAt,
          },
          include: {
            items: true,
          },
        });

        if (sourceAccountId === targetAccountId) {
          const netDifference = newImpact - oldImpact;
          await AccountBalanceService.adjustBalance(tx, targetAccountId, netDifference);
        } else {
          if (sourceAccountId) {
            await AccountBalanceService.adjustBalance(tx, sourceAccountId, -oldImpact);
          }
          await AccountBalanceService.adjustBalance(tx, targetAccountId, newImpact);
        }

        return { transaction: { ...transaction, id: transaction.tid, tid: transaction.tid, accountId: targetAccountId }, account: targetAccount };
      },
      {
        maxWait: 15000,
        timeout: 30000,
      }
    );

    await cacheService.delete(`accounts:${userId}`);
    await cacheService.invalidateUserFinance(userId);

    return result;
  }

  /**
   * Delete a transaction and reverse its balance impact
   */
  static async deleteTransaction(userId: string | undefined, transactionId: string) {
    if (!userId) throw new UnauthorizedError();

    // Invalidate cache immediately to prevent concurrent refresh from reading stale summary
    await cacheService.delete(`accounts:${userId}`);
    await cacheService.invalidateUserFinance(userId);

    const existing = await prisma.transaction.findFirst({
      where: { tid: transactionId, uid: userId },
    });

    if (!existing) {
      // Idempotent: already deleted or not found
      return { message: 'Transaction deleted successfully' };
    }

    const reverseImpact = existing.type === 'INCOME' ? -Number(existing.amount) : Number(existing.amount);
    const targetAccountId = existing.accountId || undefined;
    const state = await CalculationService.getFinancialState(userId, targetAccountId);
    if (CalculationService.violatesBalanceRules(state.netSavings + reverseImpact, state.actualBalance + reverseImpact)) {
      throw new BadRequestError('Insufficient balance in this account to delete this transaction.');
    }

    const overallState = await CalculationService.getFinancialState(userId);
    if (CalculationService.violatesBalanceRules(overallState.netSavings + reverseImpact, overallState.actualBalance + reverseImpact)) {
      throw new BadRequestError('Insufficient overall balance: Net savings cannot be negative.');
    }

    await prisma.$transaction(
      async (tx) => {
        await tx.transaction.delete({ where: { tid: existing.tid } });

        const targetAccount = await AccountBalanceService.resolveAccount(userId, existing.accountId, tx);
        if (targetAccount) {
          await AccountBalanceService.adjustBalance(tx, targetAccount.aid, reverseImpact);
        }
      },
      {
        maxWait: 15000,
        timeout: 30000,
      }
    );

    await cacheService.delete(`accounts:${userId}`);
    await cacheService.invalidateUserFinance(userId);

    return { message: 'Transaction deleted successfully' };
  }
}
