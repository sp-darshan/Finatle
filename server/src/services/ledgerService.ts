import { Account, LoanStatus, Prisma, TransactionType } from '@prisma/client';
import { prisma } from '../config/db';
import { BadRequestError, UnauthorizedError } from '../errors/AppError';
import { cacheService } from './cacheService';

export type LoanKind = 'lent' | 'borrowed';

interface LedgerTransactionRow {
  tid: string;
  accountId: string | null;
  type: TransactionType;
  amount: Prisma.Decimal;
  category: string | null;
  description: string | null;
  createdAt: Date;
}

interface LedgerLoanRow {
  accountId: string | null;
  personName: string;
  amount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  status: LoanStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface LedgerRows {
  accounts: Account[];
  transactions: LedgerTransactionRow[];
  moneyLent: (LedgerLoanRow & { lid: string; isSplit: boolean })[];
  moneyBorrowed: (LedgerLoanRow & { bid: string })[];
}

export interface Ledger {
  /** Accounts whose `balance` is derived from the records, not the stored column */
  accounts: Account[];
  /** Repayment transactions belonging to each loan, by loan ID */
  settlements: Map<string, LedgerTransactionRow[]>;
  /** The loan each repayment transaction belongs to, by transaction ID */
  loanBySettlement: Map<string, { kind: LoanKind; loanId: string }>;
}

const SETTLEMENT_PREFIX = 'settle_';
export const SETTLEMENT_CATEGORY: Record<LoanKind, string> = {
  lent: 'Other (Paid Back)',
  borrowed: 'Other',
};
export const SETTLEMENT_TYPE: Record<LoanKind, TransactionType> = {
  lent: 'INCOME',
  borrowed: 'EXPENSE',
};

/** Sums are done in whole paise so they never pick up floating point errors */
const toPaise = (value: unknown) => Math.round(Number(value || 0) * 100);
const normalize = (value?: string | null) => (value || '').trim().toLowerCase();

const paidPaise = (loan: LedgerLoanRow) =>
  toPaise(loan.paidAmount) || (loan.status === 'PAID' ? toPaise(loan.amount) : 0);

/**
 * LedgerService
 * The only place where account balances are calculated.
 *
 * balance = opening balance + income - expenses
 *           - lent (unless split, where the bill already left the account) + repaid to you
 *           + borrowed - repaid by you
 *
 * A settled loan also has a repayment transaction. It is tied to the loan through its ID,
 * and its amount is taken off the loan's repaid part so the money is counted once.
 */
export class LedgerService {
  /**
   * ID for a loan's repayment transaction. The loan ID inside it is the link between the two;
   * the suffix keeps a re-settled loan from reusing the ID of a deleted repayment.
   */
  static createSettlementId(loanId: string): string {
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return `${SETTLEMENT_PREFIX}${loanId}_${suffix}`;
  }

  static isSettlementId(transactionId: string): boolean {
    return transactionId.startsWith(SETTLEMENT_PREFIX);
  }

  /** Calculate balances and loan/repayment links from a user's records */
  static compute(rows: LedgerRows): Ledger {
    const settlements: Ledger['settlements'] = new Map();
    const loanBySettlement: Ledger['loanBySettlement'] = new Map();

    const loans = [
      ...rows.moneyLent.map((loan) => ({ loan, kind: 'lent' as const, loanId: loan.lid, isSplit: loan.isSplit })),
      ...rows.moneyBorrowed.map((loan) => ({ loan, kind: 'borrowed' as const, loanId: loan.bid, isSplit: false })),
    ];

    const link = (kind: LoanKind, loanId: string, transaction: LedgerTransactionRow) => {
      settlements.set(loanId, [...(settlements.get(loanId) || []), transaction]);
      loanBySettlement.set(transaction.tid, { kind, loanId });
    };

    const kindByLoanId = new Map(loans.map((entry) => [entry.loanId, entry.kind]));
    for (const transaction of rows.transactions) {
      if (!this.isSettlementId(transaction.tid)) continue;
      const loanId = transaction.tid.split('_')[1];
      const kind = kindByLoanId.get(loanId);
      if (kind) link(kind, loanId, transaction);
    }

    // Money lent that was settled before repayments were linked by ID. The user may since have
    // renamed, merged or recategorised the repayment, so its transaction is not always recognisable.
    const unlinked = rows.transactions
      .filter((t) => !this.isSettlementId(t.tid) && t.type === 'INCOME' && normalize(t.category).includes('paid back'))
      .map((transaction) => ({ transaction, remaining: toPaise(transaction.amount) }));
    const settledLoans = loans
      .filter(({ loan, kind, loanId }) => kind === 'lent' && loan.status === 'PAID' && !settlements.has(loanId))
      .sort((a, b) => a.loan.createdAt.getTime() - b.loan.createdAt.getTime());
    const isFrom = (t: LedgerTransactionRow, loan: LedgerLoanRow) =>
      normalize(t.description) === normalize(loan.personName) && t.createdAt >= loan.createdAt;

    // 1. A repayment left as it was: same person and amount, closest to when the loan last changed
    for (const { loan, kind, loanId } of settledLoans) {
      const distance = (t: LedgerTransactionRow) => Math.abs(t.createdAt.getTime() - loan.updatedAt.getTime());
      const match = unlinked
        .filter(({ transaction: t, remaining }) => isFrom(t, loan) && remaining > 0 && toPaise(t.amount) === paidPaise(loan))
        .sort((a, b) => distance(a.transaction) - distance(b.transaction))[0];
      if (match) {
        link(kind, loanId, match.transaction);
        match.remaining = 0;
      }
    }

    // 2. Otherwise decide whether the money is already among the transactions in another form
    const recordedElsewhere = new Set<string>();
    for (const { loan, loanId, isSplit } of settledLoans) {
      if (settlements.has(loanId)) continue;
      // One entry can cover several loans of the same person
      const combined = unlinked.find(({ transaction, remaining }) => isFrom(transaction, loan) && remaining >= paidPaise(loan));
      if (combined) combined.remaining -= paidPaise(loan);
      // Settling a split share has always added a transaction, so a missing one was edited by the user
      if (combined || isSplit) recordedElsewhere.add(loanId);
    }

    // Older repayments of borrowed money are left alone: they keep counting as ordinary expenses,
    // which is how the balance has always shown them.

    const totals = new Map(rows.accounts.map((a) => [a.aid, toPaise(a.initialBalance)]));
    const add = (accountId: string | null, paise: number) => {
      if (accountId && totals.has(accountId)) totals.set(accountId, totals.get(accountId)! + paise);
    };

    for (const t of rows.transactions) {
      add(t.accountId, t.type === 'INCOME' ? toPaise(t.amount) : -toPaise(t.amount));
    }
    for (const { loan, kind, loanId, isSplit } of loans) {
      const recorded = recordedElsewhere.has(loanId)
        ? paidPaise(loan)
        : (settlements.get(loanId) || []).reduce((sum, t) => sum + toPaise(t.amount), 0);
      const repaid = paidPaise(loan) - recorded;
      const principal = isSplit ? 0 : toPaise(loan.amount);
      add(loan.accountId, kind === 'lent' ? repaid - principal : principal - repaid);
    }

    return {
      accounts: rows.accounts.map((a) => ({
        ...a,
        balance: new Prisma.Decimal(totals.get(a.aid)!).div(100),
      })),
      settlements,
      loanBySettlement,
    };
  }

  /** Load a user's records and calculate their ledger */
  static async load(userId: string, db: Prisma.TransactionClient = prisma): Promise<Ledger> {
    const [accounts, transactions, moneyLent, moneyBorrowed] = await Promise.all([
      db.account.findMany({ where: { uid: userId }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] }),
      db.transaction.findMany({
        where: { uid: userId },
        select: {
          tid: true,
          accountId: true,
          type: true,
          amount: true,
          category: true,
          description: true,
          createdAt: true,
        },
      }),
      db.moneyLent.findMany({ where: { uid: userId } }),
      db.moneyBorrowed.findMany({ where: { uid: userId } }),
    ]);
    return this.compute({ accounts, transactions, moneyLent, moneyBorrowed });
  }

  /**
   * Run a change to a user's money records as one unit.
   * Changes for the same user run one at a time, and everything is undone if any step fails
   * or if the change would push an account below zero.
   */
  static async change<T>(
    userId: string,
    apply: (tx: Prisma.TransactionClient, ledger: Ledger) => Promise<T>,
    options: { allowNegative?: boolean } = {}
  ): Promise<{ value: T; accounts: Account[] }> {
    const result = await prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ uid: string }[]>`SELECT uid FROM users WHERE uid = ${userId} FOR UPDATE`;
        if (locked.length === 0) throw new UnauthorizedError();

        const before = await this.load(userId, tx);
        const value = await apply(tx, before);
        const after = await this.load(userId, tx);

        const previousBalance = new Map(before.accounts.map((a) => [a.aid, a.balance]));
        if (!options.allowNegative) {
          const overdrawn = after.accounts.find(
            (a) => a.balance.isNegative() && a.balance.lessThan(previousBalance.get(a.aid) ?? 0)
          );
          if (overdrawn) {
            throw new BadRequestError(`Insufficient balance in "${overdrawn.name}" for this change.`);
          }
        }

        // Keep the stored column in step with the calculated balance
        for (const account of after.accounts) {
          await tx.account.updateMany({
            where: { aid: account.aid, NOT: { balance: account.balance } },
            data: { balance: account.balance },
          });
        }

        return { value, accounts: after.accounts };
      },
      { maxWait: 15000, timeout: 30000 }
    );

    await cacheService.invalidateUserFinance(userId);
    return result;
  }
}
