import { cacheService } from '../services/cacheService';

const inFlightRequests = new Map<string, Promise<any>>();
const IDEMPOTENCY_TTL_SEC = 15 * 60; // 15 minutes

/**
 * Deduplicates concurrent and retried mutations bearing the same clientRequestId.
 * - Concurrent identical requests await the exact same in-flight Promise.
 * - Sequential retries / refresh replays receive the cached result without re-executing DB writes.
 */
export async function runIdempotent<T>(
  scope: string,
  userId: string,
  clientRequestId: string | undefined | null,
  execute: () => Promise<T>
): Promise<T> {
  const reqId = typeof clientRequestId === 'string' ? clientRequestId.trim() : '';
  if (!reqId) {
    return execute();
  }

  const key = `idemp:${scope}:${userId}:${reqId}`;

  const cached = await cacheService.get<T>(key);
  if (cached !== null && cached !== undefined) {
    return cached;
  }

  const existingInFlight = inFlightRequests.get(key);
  if (existingInFlight) {
    return existingInFlight as Promise<T>;
  }

  const promise = (async () => {
    try {
      const result = await execute();
      await cacheService.set(key, result, IDEMPOTENCY_TTL_SEC);
      return result;
    } finally {
      inFlightRequests.delete(key);
    }
  })();

  inFlightRequests.set(key, promise);
  return promise;
}
