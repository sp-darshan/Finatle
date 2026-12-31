import { BadRequestError } from '../errors/AppError';

export function parseAmount(value: unknown): number | null {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

export function parseQuantity(value: unknown): number | null {
  const qty = Number(value);
  return Number.isFinite(qty) && qty > 0 ? qty : null;
}

export function parseOptionalAge(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = parseInt(String(value), 10);
  return isNaN(parsed) || parsed < 0 ? -1 : parsed; // -1 represents invalid
}

export function sanitizeString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const MAX_MONEY = 999_999_999_999.99; // Largest value the DECIMAL(14, 2) columns can hold

/** Parse an amount of money, rounded to paise. Returns null unless it is greater than zero. */
export function parseMoney(value: unknown): number | null {
  const amount = Math.round(Number(value) * 100) / 100;
  return Number.isFinite(amount) && amount > 0 && amount <= MAX_MONEY ? amount : null;
}

/** Parse the date of a record. Returns undefined when missing or unreadable. */
export function parseRecordDate(value: unknown, label: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value as string);
  if (isNaN(date.getTime())) return undefined;
  if (date.getTime() > Date.now() + 14 * 60 * 60 * 1000) {
    throw new BadRequestError(`${label} date cannot be in the future.`);
  }
  return date;
}

/** Parse an optional due date. Empty clears it. */
export function parseDueDate(value: unknown): Date | null {
  if (!value) return null;
  const date = new Date(value as string);
  if (isNaN(date.getTime())) throw new BadRequestError('Due date is not valid.');
  return date;
}
