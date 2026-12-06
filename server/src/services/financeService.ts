import { prisma } from '../config/db';
import { UnauthorizedError } from '../errors/AppError';
import { cacheService } from './cacheService';

export class FinanceService {
  /**
   * Fetch complete financial summary (account, latest transactions, loans) with caching
   */
  static async getFinanceSummary(userId?: string) {
    if (!userId) throw new UnauthorizedError();

    const cacheKey = `finance:${userId}:summary`;
    const cached = await cacheService.get<any>(cacheKey);
    if (cached) {
      return cached;
    }

    const [accounts, transactions, moneyLent, moneyBorrowed, budgets] = await Promise.all([
      prisma.account.findMany({
        where: { uid: userId },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      }),
      prisma.transaction.findMany({
        where: { uid: userId },
        include: { items: true },
        orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
      }),
      prisma.moneyLent.findMany({
        where: { uid: userId },
        orderBy: [{ lentAt: 'desc' }, { createdAt: 'desc' }],
      }),
      prisma.moneyBorrowed.findMany({
        where: { uid: userId },
        orderBy: [{ borrowedAt: 'desc' }, { createdAt: 'desc' }],
      }),
      prisma.budget.findMany({
        where: { uid: userId },
        orderBy: { category: 'asc' },
      }),
    ]);

    // Ensure at least one account exists
    let resolvedAccounts = accounts;
    if (resolvedAccounts.length === 0) {
      const defaultAcc = await prisma.account.create({
        data: {
          uid: userId,
          name: 'Cash',
          type: 'CASH',
          balance: 0,
          initialBalance: 0,
          color: '#10b981',
          isDefault: true,
        },
      });
      resolvedAccounts = [defaultAcc];
    }

    const cleanText = (text?: string | null) =>
      text ? text.replace(/\s*\((?:my share|custom split(?:\s+with\s+[^)]+)?|\d+\s+people split(?:\s*•\s*[^)]*)?|split bill)\)/gi, '').trim() : text;

    const mappedAccounts = resolvedAccounts.map((acc) => ({
      id: acc.aid,
      aid: acc.aid,
      name: acc.name,
      type: acc.type,
      balance: Number(acc.balance),
      initialBalance: Number(acc.initialBalance),
      accountNumber: acc.accountNumber || undefined,
      institution: acc.institution || undefined,
      color: acc.color || '#10b981',
      isDefault: acc.isDefault,
      createdAt: acc.createdAt.toISOString(),
      updatedAt: acc.updatedAt.toISOString(),
    }));

    const totalBalance = mappedAccounts.reduce((acc, a) => acc + a.balance, 0);

    // Correlate split MoneyLent records (isSplit: true) with their parent EXPENSE transaction
    // so analytics/charts/budgets count only the user's personal share while transactions preserve total paid.
    const splitLoans = moneyLent.filter((l) => Boolean(l.isSplit));
    const txSplitLentTotals = new Map<string, number>();

    if (splitLoans.length > 0) {
      const expenseTxs = transactions.filter((t) => t.type === 'EXPENSE');
      const usedLoanIds = new Set<string>();

      const normalizeText = (s?: string | null) =>
        (cleanText(s) || '').trim().toLowerCase();
      const dayKey = (d: Date) =>
        `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;

      // Pass 1: Exact timestamp match (lentAt within 100ms of occurredAt on same account)
      for (const tx of expenseTxs) {
        const txOcc = tx.occurredAt.getTime();
        const matched = splitLoans.filter(
          (l) =>
            !usedLoanIds.has(l.lid) &&
            (l.accountId || null) === (tx.accountId || null) &&
            Math.abs(l.lentAt.getTime() - txOcc) <= 100
        );
        if (matched.length > 0) {
          const sum = matched.reduce((s, l) => s + Number(l.amount || 0), 0);
          if (sum > 0 && sum <= Number(tx.amount) + 0.01) {
            txSplitLentTotals.set(tx.tid, sum);
            matched.forEach((l) => usedLoanIds.add(l.lid));
          }
        }
      }

      // Pass 2: Legacy split records grouped by creation time bucket & description/day
      const remainingLoans = splitLoans.filter((l) => !usedLoanIds.has(l.lid));
      const groups = new Map<string, typeof remainingLoans>();
      for (const l of remainingLoans) {
        const bucket = Math.floor(l.createdAt.getTime() / 30000);
        const key = `${l.accountId || ''}|${dayKey(l.lentAt)}|${normalizeText(l.description)}|${bucket}`;
        const arr = groups.get(key) || [];
        arr.push(l);
        groups.set(key, arr);
      }

      for (const group of groups.values()) {
        const groupSum = group.reduce((s, l) => s + Number(l.amount || 0), 0);
        const sample = group[0];
        const loanDesc = normalizeText(sample.description);
        const loanDay = dayKey(sample.lentAt);

        const candidate = expenseTxs.find((tx) => {
          if (txSplitLentTotals.has(tx.tid)) return false;
          if ((tx.accountId || null) !== (sample.accountId || null)) return false;
          if (Number(tx.amount) + 0.01 < groupSum) return false;
          // Require either close creation timestamp (within 60s) or same day + matching description with strictly smaller lent total
          const closeCreated = Math.abs(tx.createdAt.getTime() - sample.createdAt.getTime()) <= 60000;
          const sameDay = dayKey(tx.occurredAt) === loanDay;
          const txDesc = normalizeText(tx.description);
          const descMatches = txDesc === loanDesc || loanDesc === `${txDesc} split` || loanDesc === 'split bill';
          if (closeCreated && sameDay && Number(tx.amount) > groupSum) return true;
          return sameDay && descMatches && Number(tx.amount) > groupSum;
        });

        if (candidate) {
          txSplitLentTotals.set(candidate.tid, groupSum);
          group.forEach((l) => usedLoanIds.add(l.lid));
        }
      }
    }

    const result = {
      account: { balance: totalBalance },
      accounts: mappedAccounts,
      transactions: transactions.map((t) => {
        const splitLent = txSplitLentTotals.get(t.tid);
        const personalAmount =
          splitLent !== undefined
            ? Math.max(0, Math.round((Number(t.amount) - splitLent) * 100) / 100)
            : undefined;
        return {
          ...t,
          description: cleanText(t.description),
          ...(splitLent !== undefined ? { splitLentAmount: splitLent, personalAmount } : {}),
          items: Array.isArray(t.items)
            ? t.items.map((it) => ({
                ...it,
                price: Number(it.price) || 0,
                quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
              }))
            : [],
        };
      }),
      moneyLent: moneyLent.map((l) => ({ ...l, description: cleanText(l.description) })),
      moneyBorrowed: moneyBorrowed.map((b) => ({ ...b, description: cleanText(b.description) })),
      budgets: budgets.map((b) => ({
        id: b.id,
        category: b.category,
        limit: Number(b.limit),
        period: b.period,
      })),
    };

    // Store in cache with 30s TTL
    await cacheService.set(cacheKey, result, 30);

    return result;
  }

  /**
   * Fetch user accounts and aggregate balance
   */
  static async getAccountBalance(userId?: string) {
    if (!userId) throw new UnauthorizedError();

    const accounts = await prisma.account.findMany({
      where: { uid: userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });

    const mappedAccounts = accounts.map((acc) => ({
      id: acc.aid,
      aid: acc.aid,
      name: acc.name,
      type: acc.type,
      balance: Number(acc.balance),
      initialBalance: Number(acc.initialBalance),
      accountNumber: acc.accountNumber || undefined,
      institution: acc.institution || undefined,
      color: acc.color || '#10b981',
      isDefault: acc.isDefault,
    }));

    const totalBalance = mappedAccounts.reduce((acc, a) => acc + a.balance, 0);

    return {
      account: { uid: userId, balance: totalBalance },
      accounts: mappedAccounts,
    };
  }

  /**
   * Pre-warm user finance summary directly in Redis after any mutation
   */
  static async warmUserFinance(userId?: string) {
    if (!userId) return;
    try {
      await this.getFinanceSummary(userId);
    } catch {
      // Ignore background warming error
    }
  }
}
