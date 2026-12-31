import { Prisma } from '@prisma/client';
import { BadRequestError } from '../errors/AppError';

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * AccountBalanceService
 * Resolves which account a record belongs to. Balances themselves come from LedgerService.
 */
export class AccountBalanceService {
  /**
   * Resolve target account for a user.
   * If a real accountId is provided, it must be one of the user's accounts.
   * Otherwise (none, or a client-side placeholder), finds default account or first account.
   * If no account exists for user, creates a default 'Cash' account.
   */
  static async resolveAccount(
    userId: string,
    accountId: string | null | undefined,
    db: Prisma.TransactionClient
  ) {
    if (typeof accountId === 'string' && UUID_PATTERN.test(accountId)) {
      const account = await db.account.findFirst({ where: { aid: accountId, uid: userId } });
      if (!account) throw new BadRequestError('The selected account no longer exists. Please choose another account.');
      return account;
    }

    const existing = await db.account.findFirst({
      where: { uid: userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    if (existing) return existing;

    return await db.account.create({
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
  }
}
