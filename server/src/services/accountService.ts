import { UnauthorizedError, BadRequestError, NotFoundError } from '../errors/AppError';
import { cacheKeys, cacheService } from './cacheService';
import { FinanceService, presentAccount } from './financeService';
import { LedgerService } from './ledgerService';

export interface CreateAccountPayload {
  name: string;
  type?: 'CASH' | 'BANK' | 'WALLET' | 'SAVINGS' | 'OTHER';
  initialBalance?: number | string;
  accountNumber?: string;
  institution?: string;
  color?: string;
  isDefault?: boolean;
}

export interface UpdateAccountPayload {
  name?: string;
  type?: 'CASH' | 'BANK' | 'WALLET' | 'SAVINGS' | 'OTHER';
  initialBalance?: number | string;
  accountNumber?: string;
  institution?: string;
  color?: string;
  isDefault?: boolean;
}

const ACCOUNT_TYPES = ['CASH', 'BANK', 'WALLET', 'SAVINGS', 'OTHER'];

function parseOpeningBalance(value: unknown): number {
  const balance = Math.round(Number(value || 0) * 100) / 100;
  if (!Number.isFinite(balance) || Math.abs(balance) >= 1e12) {
    throw new BadRequestError('Opening balance is not a valid amount.');
  }
  return balance;
}

function checkType(type: unknown) {
  if (type !== undefined && !ACCOUNT_TYPES.includes(type as string)) {
    throw new BadRequestError(`Account type must be one of ${ACCOUNT_TYPES.join(', ')}.`);
  }
}

export class AccountService {
  /**
   * Fetch all user accounts, creating a default Cash account if none exists
   */
  static async getAccounts(userId?: string) {
    if (!userId) throw new UnauthorizedError();

    const cacheKey = cacheKeys.accounts(userId);
    const cached = await cacheService.get<any[]>(cacheKey);
    if (cached) return cached;
    const version = cacheService.getUserVersion(userId);

    let { accounts } = await LedgerService.load(userId);
    if (accounts.length === 0) {
      accounts = await FinanceService.createFirstAccount(userId);
    }

    const result = accounts.map(presentAccount);
    await cacheService.setIfCurrent(userId, version, cacheKey, result, 60);
    return result;
  }

  /**
   * Create a new bank/cash/wallet account
   */
  static async createAccount(userId?: string, payload?: CreateAccountPayload) {
    if (!userId) throw new UnauthorizedError();
    if (!payload?.name?.trim()) {
      throw new BadRequestError('Account name is required.');
    }
    checkType(payload.type);
    const openingBalance = parseOpeningBalance(payload.initialBalance);

    const { value } = await LedgerService.change(
      userId,
      async (tx) => {
        // If marked as default, clear any existing default flag for this user
        if (payload.isDefault) {
          await tx.account.updateMany({ where: { uid: userId, isDefault: true }, data: { isDefault: false } });
        }
        return await tx.account.create({
          data: {
            uid: userId,
            name: payload.name.trim(),
            type: payload.type || 'BANK',
            balance: openingBalance,
            initialBalance: openingBalance,
            accountNumber: payload.accountNumber?.trim() || null,
            institution: payload.institution?.trim() || null,
            color: payload.color || '#3b82f6',
            isDefault: Boolean(payload.isDefault),
          },
        });
      },
      { allowNegative: true }
    );

    return presentAccount(value);
  }

  /**
   * Update an existing account details
   */
  static async updateAccount(userId?: string, accountId?: string, payload?: UpdateAccountPayload) {
    if (!userId) throw new UnauthorizedError();
    if (!accountId) throw new BadRequestError('Account ID is required.');
    checkType(payload?.type);

    const { accounts } = await LedgerService.change(
      userId,
      async (tx) => {
        const existing = await tx.account.findFirst({ where: { aid: accountId, uid: userId } });
        if (!existing) throw new NotFoundError('Account not found.');

        if (payload?.isDefault) {
          await tx.account.updateMany({
            where: { uid: userId, isDefault: true, aid: { not: accountId } },
            data: { isDefault: false },
          });
        }

        await tx.account.update({
          where: { aid: accountId },
          data: {
            name: payload?.name?.trim() || undefined,
            type: payload?.type,
            color: payload?.color,
            ...(payload?.accountNumber !== undefined ? { accountNumber: payload.accountNumber?.trim() || null } : {}),
            ...(payload?.institution !== undefined ? { institution: payload.institution?.trim() || null } : {}),
            ...(payload?.isDefault !== undefined ? { isDefault: Boolean(payload.isDefault) } : {}),
            ...(payload?.initialBalance !== undefined
              ? { initialBalance: parseOpeningBalance(payload.initialBalance) }
              : {}),
          },
        });
      },
      // An opening balance is a statement of fact, so correcting it is never refused
      { allowNegative: true }
    );

    return presentAccount(accounts.find((a) => a.aid === accountId)!);
  }

  /**
   * Delete an account together with its balance. Its transactions and settled loans stay in the
   * history without an account, so they no longer count toward any balance.
   */
  static async deleteAccount(userId?: string, accountId?: string) {
    if (!userId) throw new UnauthorizedError();
    if (!accountId) throw new BadRequestError('Account ID is required.');

    await LedgerService.change(userId, async (tx, ledger) => {
      const existing = ledger.accounts.find((a) => a.aid === accountId);
      if (!existing) return; // Idempotent: already deleted
      if (ledger.accounts.length <= 1) {
        throw new BadRequestError('You must maintain at least one active account.');
      }

      const open = { uid: userId, accountId, status: { not: 'PAID' as const } };
      const openLoans = (await tx.moneyLent.count({ where: open })) + (await tx.moneyBorrowed.count({ where: open }));
      if (openLoans > 0) {
        throw new BadRequestError(
          `"${existing.name}" still has ${openLoans} open loan${openLoans === 1 ? '' : 's'}. Settle or move ${openLoans === 1 ? 'it' : 'them'} to another account first.`
        );
      }

      await tx.account.delete({ where: { aid: accountId } });

      // If the deleted account was default, set another account as default
      if (existing.isDefault) {
        const next = ledger.accounts.find((a) => a.aid !== accountId)!;
        await tx.account.update({ where: { aid: next.aid }, data: { isDefault: true } });
      }
    });

    return { success: true, message: 'Account deleted successfully.' };
  }
}
