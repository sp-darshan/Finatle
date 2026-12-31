/**
 * Standard Indian Rupee and financial formatters with 2 decimal precision without whole-number rounding.
 */

export const formatRupee = (val: number | string | null | undefined): string => {
  const num = Number(val) || 0;
  const isNeg = num < 0;
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return isNeg ? `-₹${formatted}` : `₹${formatted}`;
};

export const formatAmount = (val: number | string | null | undefined): string => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

/**
 * Returns the user's personal expense amount for insights, charts, and budgets.
 * For split transactions where the user paid the full bill on behalf of friends,
 * this returns only the user's personal share while keeping `transaction.amount`
 * as the full cash outflow paid to the merchant.
 * For repayments of borrowed money this is `expenseAmount`: only what was paid on top of the loan.
 */
export const getPersonalExpenseAmount = (t: {
  type?: string;
  amount: number | string;
  personalAmount?: number | null;
  expenseAmount?: number;
}): number => {
  if (t.type === 'EXPENSE' && typeof t.expenseAmount === 'number') {
    return t.expenseAmount;
  }
  if (t.type === 'EXPENSE' && typeof t.personalAmount === 'number' && !isNaN(t.personalAmount)) {
    return Math.max(0, t.personalAmount);
  }
  return Number(t.amount) || 0;
};
