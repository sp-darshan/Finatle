import { TransactionType, LoanStatus } from '@prisma/client';

export interface CreateTransactionItemDto {
  name: string;
  price: number | string;
  quantity?: number | string;
}

export interface CreateTransactionDto {
  type: TransactionType | 'INCOME' | 'EXPENSE';
  amount: number | string;
  description?: string | null;
  category?: string | null;
  accountId?: string | null;
  occurredAt?: string | Date;
  items?: CreateTransactionItemDto[];
  clientRequestId?: string;
}

export interface UpdateTransactionDto {
  type?: TransactionType | 'INCOME' | 'EXPENSE';
  amount?: number | string;
  description?: string | null;
  category?: string | null;
  accountId?: string | null;
  occurredAt?: string | Date;
  items?: CreateTransactionItemDto[];
}

export interface CreateLoanDto {
  personName: string;
  amount: number | string;
  paidAmount?: number | string;
  description?: string | null;
  dueAt?: string | Date | null;
  lentAt?: string | Date | null;
  borrowedAt?: string | Date | null;
  accountId?: string | null;
  isSplit?: boolean;
  /** For borrowed: the lender paid for this directly, so it is recorded as an expense as well */
  expense?: { description?: string | null; category?: string | null };
  clientRequestId?: string;
}

export interface ConvertTransactionDto {
  to: 'lent' | 'borrowed' | 'split';
  /** For lent and borrowed: the loan that replaces the transaction */
  loan?: Partial<CreateLoanDto>;
  /** For split: changes to the transaction, which keeps the full bill amount */
  transaction?: UpdateTransactionDto;
  /** For split: each friend's share */
  lent?: CreateLoanDto[];
  clientRequestId?: string;
}

export interface UpdateLoanDto {
  personName?: string;
  amount?: number | string;
  paidAmount?: number | string;
  description?: string | null;
  dueAt?: string | Date | null;
  lentAt?: string | Date | null;
  borrowedAt?: string | Date | null;
  status?: LoanStatus | 'PENDING' | 'PAID' | 'OVERDUE' | 'PARTIAL';
  kind?: 'lent' | 'borrowed';
  accountId?: string | null;
  isSplit?: boolean;
}

export interface UpdateLoanStatusDto {
  status?: LoanStatus | 'PENDING' | 'PAID' | 'OVERDUE' | 'PARTIAL';
  paidAmount?: number | string;
}
