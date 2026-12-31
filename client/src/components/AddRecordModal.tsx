import React, { useState, useEffect, useRef } from 'react';
import { CategoryPicker } from './CategoryPicker';
import { LuX, LuUsers, LuPenLine, LuPlus, LuMinus, LuTrash2, LuUser, LuWallet } from 'react-icons/lu';
import { formatRupee } from '../lib/formatters';
import type { AccountItem } from '../types/account.types';
import { CustomDropdown } from './CustomDropdown';

export type RecordKind = 'expense' | 'income' | 'lent' | 'borrowed' | 'split';

interface CustomPersonEntry {
  id: string;
  name: string;
  amount: string;
}

const getTodayDateString = () => {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const createClientRequestId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

interface AddRecordModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialKind?: RecordKind;
  token?: string | null;
  accounts?: AccountItem[];
  selectedAccountId?: string | 'ALL';
  onSuccess: (newRecord?: any) => void | Promise<void>;
}

export const AddRecordModal: React.FC<AddRecordModalProps> = React.memo(({
  isOpen,
  onClose,
  initialKind = 'expense',
  accounts = [],
  selectedAccountId = 'ALL',
  onSuccess,
}) => {
  const [kind, setKind] = useState<RecordKind>(initialKind);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  const [amount, setAmount] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(initialKind === 'income' ? 'Salary' : 'Dining');
  const [otherCategory, setOtherCategory] = useState('');
  const [personName, setPersonName] = useState('');
  const [dueAt, setDueAt] = useState('');
  // Borrowed: the lender paid for something directly instead of handing over money
  const [paidByLender, setPaidByLender] = useState(false);
  const [recordDate, setRecordDate] = useState<string>(getTodayDateString);
  
  const isSpecificAccount = Boolean(selectedAccountId && selectedAccountId !== 'ALL');
  const [modalAccountId, setModalAccountId] = useState<string>(() => {
    if (isSpecificAccount) return selectedAccountId as string;
    const defaultAcc = accounts.find((a) => a.isDefault) || accounts[0];
    return defaultAcc ? (defaultAcc.aid || defaultAcc.id) : '';
  });
  
  // Split mode state
  const [splitType, setSplitType] = useState<'EQUAL' | 'CUSTOM'>('EQUAL');
  const [splitPeopleCount, setSplitPeopleCount] = useState('4');
  const [equalFriendNames, setEqualFriendNames] = useState<string[]>(['', '', '']);
  const [customPeople, setCustomPeople] = useState<CustomPersonEntry[]>([
    { id: '1', name: '', amount: '' },
  ]);
  
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    document.body.classList.add('modal-open');
    document.documentElement.classList.add('modal-open');
    return () => {
      if (!document.querySelector('.modal-overlay')) {
        document.body.classList.remove('modal-open');
        document.documentElement.classList.remove('modal-open');
      }
    };
  }, [isOpen]);

  // Synchronously reset & align state when modal opens or initialKind changes
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    isSubmittingRef.current = false;
    setSubmitting(false);
    if (isOpen) {
      setKind(initialKind);
      setAmount('');
      setTitle('');
      setError('');
      setCategory(initialKind === 'income' ? 'Salary' : 'Dining');
      setOtherCategory('');
      setPersonName('');
      setDueAt('');
      setPaidByLender(false);
      setRecordDate(getTodayDateString());
      setSplitPeopleCount('4');
      setEqualFriendNames(['', '', '']);
      if (isSpecificAccount) {
        setModalAccountId(selectedAccountId as string);
      } else {
        const defaultAcc = accounts.find((a) => a.isDefault) || accounts[0];
        setModalAccountId(defaultAcc ? (defaultAcc.aid || defaultAcc.id) : '');
      }
    }
  }

  if (!isOpen) return null;

  const count = Math.max(2, parseInt(splitPeopleCount) || 4);

  const handleSetEqualPeopleCount = (newCount: number) => {
    const validCount = Math.max(2, Math.min(100, newCount));
    setSplitPeopleCount(String(validCount));
    setEqualFriendNames((prev) => {
      const friendsNeeded = validCount - 1;
      const next = [...prev];
      if (next.length < friendsNeeded) {
        while (next.length < friendsNeeded) {
          next.push('');
        }
      } else if (next.length > friendsNeeded) {
        return next.slice(0, friendsNeeded);
      }
      return next;
    });
  };

  const handleAddEqualFriend = () => {
    handleSetEqualPeopleCount(count + 1);
  };

  const handleRemoveEqualFriend = (index: number) => {
    if (count <= 2) return;
    setEqualFriendNames((prev) => prev.filter((_, i) => i !== index));
    setSplitPeopleCount(String(count - 1));
  };

  const handleAddCustomPerson = () => {
    setCustomPeople((prev) => [
      ...prev,
      { id: String(Date.now() + Math.random()), name: '', amount: '' },
    ]);
  };

  const handleRemoveCustomPerson = (id: string) => {
    if (customPeople.length <= 1) {
      setCustomPeople([{ id: '1', name: '', amount: '' }]);
    } else {
      setCustomPeople((prev) => prev.filter((p) => p.id !== id));
    }
  };

  const handleCustomPersonChange = (id: string, field: 'name' | 'amount', val: string) => {
    setCustomPeople((prev) =>
      prev.map((p) => (p.id === id ? { ...p, [field]: val } : p))
    );
  };

  const handleEqualFriendNameChange = (index: number, val: string) => {
    setEqualFriendNames((prev) => {
      const next = [...prev];
      next[index] = val;
      return next;
    });
  };

  const numericAmount = parseFloat(amount) || 0;
  const equalPerPerson = numericAmount > 0 ? Math.round((numericAmount / count) * 100) / 100 : 0;
  const equalTotalLent = numericAmount > 0 ? Math.round(equalPerPerson * (count - 1) * 100) / 100 : 0;
  const equalUserShare = Math.max(0, Math.round((numericAmount - equalTotalLent) * 100) / 100);

  const customTotalLent = customPeople.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
  const customUserShare = Math.max(0, Math.round((numericAmount - customTotalLent) * 100) / 100);

  const todayStr = getTodayDateString();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError('');

    if (isNaN(numericAmount) || numericAmount <= 0) {
      setError('Please enter a valid amount greater than 0');
      return;
    }

    if (recordDate && recordDate > todayStr) {
      setError('Date cannot be in the future. Please select today or an earlier date.');
      return;
    }

    const selectedCategory = category === 'Other' ? otherCategory.trim() || 'Other' : category;
    const effectiveAccountId = isSpecificAccount ? (selectedAccountId as string) : modalAccountId;

    const now = new Date();
    const [rYear, rMonth, rDay] = (recordDate || todayStr).split('-').map(Number);
    const localDateObj = recordDate === todayStr || !recordDate
      ? now
      : new Date(rYear, rMonth - 1, rDay, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
    const dateIso = localDateObj.toISOString();
    const createdIso = now.toISOString();
    const formattedDisplayDate = localDateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const baseReqId = createClientRequestId();

    if (kind === 'expense' || kind === 'income') {
      isSubmittingRef.current = true;
      setSubmitting(true);
      const apiPayload = {
        type: kind === 'income' ? 'INCOME' : 'EXPENSE',
        amount: numericAmount,
        description: title.trim() || (kind === 'income' ? 'Income' : selectedCategory),
        category: selectedCategory,
        accountId: effectiveAccountId || undefined,
        occurredAt: dateIso,
        clientRequestId: baseReqId,
      };

      const optimisticData = {
        id: `temp-t-${Date.now()}`,
        name: title.trim() || (kind === 'income' ? 'Income' : selectedCategory),
        category: selectedCategory,
        date: formattedDisplayDate,
        occurredAt: dateIso,
        createdAt: createdIso,
        amount: numericAmount,
        type: (kind === 'income' ? 'INCOME' : 'EXPENSE') as 'INCOME' | 'EXPENSE',
        accountId: effectiveAccountId || undefined,
      };

      onSuccess({
        kind: 'transaction',
        apiPayload,
        optimisticData,
      });
    } else if (kind === 'lent' || kind === 'borrowed') {
      isSubmittingRef.current = true;
      setSubmitting(true);
      const person = personName.trim() || (kind === 'lent' ? 'Friend' : 'Lender');
      const expenseData = kind === 'borrowed' && paidByLender
        ? {
            id: `temp-t-${Date.now()}`,
            name: title.trim() || `Paid by ${person}`,
            category: selectedCategory,
            date: formattedDisplayDate,
            occurredAt: dateIso,
            createdAt: createdIso,
            amount: numericAmount,
            type: 'EXPENSE' as const,
            accountId: effectiveAccountId || undefined,
          }
        : undefined;
      
      const apiPayload = {
        personName: person,
        amount: numericAmount,
        description: title.trim() || undefined,
        dueAt: dueAt || undefined,
        accountId: effectiveAccountId || undefined,
        clientRequestId: baseReqId,
        ...(kind === 'lent' ? { lentAt: dateIso } : { borrowedAt: dateIso }),
        ...(expenseData ? { expense: { description: expenseData.name, category: expenseData.category } } : {}),
      };

      const optimisticData = {
        id: `temp-loan-${Date.now()}`,
        kind,
        personName: person,
        title: kind === 'lent' ? `You lent to ${person}` : `You borrowed from ${person}`,
        subtext: title.trim() || 'Personal loan',
        amount: numericAmount,
        paidAmount: 0,
        status: 'PENDING' as const,
        statusLabel: kind === 'lent' ? 'Yet to receive' : 'Yet to pay',
        accountId: effectiveAccountId || undefined,
        date: dateIso,
        dueDate: dueAt || undefined,
      };

      onSuccess({
        kind,
        apiPayload,
        optimisticData,
        expenseData,
      });
    } else if (kind === 'split') {
      if (splitType === 'EQUAL') {
        isSubmittingRef.current = true;
        setSubmitting(true);
        const friendsCount = count - 1;
        const lentEntries = [];

        const itemTitle = title.trim() || selectedCategory || 'Expense';
        const lentTitle = title.trim() || selectedCategory || 'Split bill';

        for (let i = 0; i < friendsCount; i++) {
          const friend = equalFriendNames[i]?.trim() || `Friend ${i + 1}`;
          const tempId = `temp-split-${Date.now()}-${i}`;
          lentEntries.push({
            apiPayload: {
              personName: friend,
              amount: equalPerPerson,
              description: lentTitle,
              dueAt: dueAt || undefined,
              lentAt: dateIso,
              accountId: effectiveAccountId || undefined,
              isSplit: true,
              clientRequestId: `${baseReqId}-lent-${i}`,
            },
            optimisticData: {
              id: tempId,
              kind: 'lent' as const,
              isSplit: true,
              personName: friend,
              title: `You lent to ${friend}`,
              subtext: lentTitle,
              amount: equalPerPerson,
              paidAmount: 0,
              status: 'PENDING' as const,
              statusLabel: 'Yet to receive',
              accountId: effectiveAccountId || undefined,
              date: dateIso,
              dueDate: dueAt || undefined,
            },
          });
        }

        // Record the ENTIRE split amount as a transaction (user already paid that amount)
        const splitTransaction = {
          apiPayload: {
            type: 'EXPENSE' as const,
            amount: numericAmount,
            description: itemTitle,
            category: selectedCategory,
            accountId: effectiveAccountId || undefined,
            occurredAt: dateIso,
            clientRequestId: `${baseReqId}-tx`,
          },
          optimisticData: {
            id: `temp-t-${Date.now()}`,
            name: itemTitle,
            category: selectedCategory,
            date: formattedDisplayDate,
            occurredAt: dateIso,
            createdAt: createdIso,
            amount: numericAmount,
            personalAmount: equalUserShare,
            splitLentAmount: equalTotalLent,
            type: 'EXPENSE' as const,
            accountId: effectiveAccountId || undefined,
          },
        };

        onSuccess({
          kind: 'split',
          splitData: {
            userShareTransaction: splitTransaction,
            splitTransaction,
            lentEntries,
          },
        });
      } else {
        // Custom Split Mode
        const validPeople = customPeople
          .map((p, idx) => ({
            name: p.name.trim() || `Friend ${idx + 1}`,
            amount: parseFloat(p.amount) || 0,
          }))
          .filter((p) => p.amount > 0);

        if (validPeople.length === 0) {
          setError('Please enter at least one friend with an amount greater than ₹0.');
          return;
        }

        if (customTotalLent > numericAmount) {
          setError(`Total lent amount (${formatRupee(customTotalLent)}) cannot exceed total bill amount (${formatRupee(numericAmount)}).`);
          return;
        }

        isSubmittingRef.current = true;
        setSubmitting(true);
        const itemTitle = title.trim() || selectedCategory || 'Expense';
        const lentTitle = title.trim() || selectedCategory || 'Split bill';

        const lentEntries = validPeople.map((p, idx) => {
          const tempId = `temp-split-${Date.now()}-${idx}`;
          return {
            apiPayload: {
              personName: p.name,
              amount: p.amount,
              description: lentTitle,
              dueAt: dueAt || undefined,
              lentAt: dateIso,
              accountId: effectiveAccountId || undefined,
              isSplit: true,
              clientRequestId: `${baseReqId}-lent-${idx}`,
            },
            optimisticData: {
              id: tempId,
              kind: 'lent' as const,
              isSplit: true,
              personName: p.name,
              title: `You lent to ${p.name}`,
              subtext: lentTitle,
              amount: p.amount,
              paidAmount: 0,
              status: 'PENDING' as const,
              statusLabel: 'Yet to receive',
              accountId: effectiveAccountId || undefined,
              date: dateIso,
              dueDate: dueAt || undefined,
            },
          };
        });

        // Record the ENTIRE split amount as a transaction (user already paid that amount)
        const splitTransaction = {
          apiPayload: {
            type: 'EXPENSE' as const,
            amount: numericAmount,
            description: itemTitle,
            category: selectedCategory,
            accountId: effectiveAccountId || undefined,
            occurredAt: dateIso,
            clientRequestId: `${baseReqId}-tx`,
          },
          optimisticData: {
            id: `temp-t-${Date.now()}`,
            name: itemTitle,
            category: selectedCategory,
            date: formattedDisplayDate,
            occurredAt: dateIso,
            createdAt: createdIso,
            amount: numericAmount,
            personalAmount: customUserShare,
            splitLentAmount: customTotalLent,
            type: 'EXPENSE' as const,
            accountId: effectiveAccountId || undefined,
          },
        };

        onSuccess({
          kind: 'split',
          splitData: {
            userShareTransaction: splitTransaction,
            splitTransaction,
            lentEntries,
          },
        });
      }
    }

    onClose();
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: kind === 'split' ? 520 : 440 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Add New Record</h3>
          <button className="modal-close-btn" onClick={onClose} aria-label="Close modal">
            <LuX size={18} />
          </button>
        </div>

        {/* Tab switcher */}
        <div className="modal-tabs">
          <button
            type="button"
            className={`modal-tab-btn ${kind === 'expense' ? 'active' : ''}`}
            onClick={() => setKind('expense')}
          >
            Expense
          </button>
          <button
            type="button"
            className={`modal-tab-btn ${kind === 'income' ? 'active' : ''}`}
            onClick={() => setKind('income')}
          >
            Income
          </button>
          <button
            type="button"
            className={`modal-tab-btn ${kind === 'lent' ? 'active' : ''}`}
            onClick={() => setKind('lent')}
          >
            Lent
          </button>
          <button
            type="button"
            className={`modal-tab-btn ${kind === 'borrowed' ? 'active' : ''}`}
            onClick={() => setKind('borrowed')}
          >
            Borrowed
          </button>
          <button
            type="button"
            className={`modal-tab-btn ${kind === 'split' ? 'active' : ''}`}
            onClick={() => setKind('split')}
          >
            Split
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {/* Account Selector (Only shown in 'All Accounts' mode; in specific account mode, it is automatically assigned without asking) */}
          {accounts.length > 0 && !isSpecificAccount && (
            <div className="form-group" style={{ marginBottom: '0.85rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <LuWallet size={14} color="var(--primary)" />
                <span>Account</span>
              </label>
              <CustomDropdown
                variant="form"
                value={modalAccountId}
                onChange={setModalAccountId}
                options={accounts.map((acc) => ({
                  value: acc.aid || acc.id || '',
                  label: acc.name,
                  badge: acc.type,
                  sublabel: `${acc.accountNumber ? `•••• ${acc.accountNumber} • ` : ''}Balance: ${formatRupee(Number(acc.balance ?? acc.initialBalance ?? 0))}`,
                }))}
                icon={<LuWallet size={16} />}
                placeholder="Select an account"
                aria-label="Select account"
              />
            </div>
          )}

          {/* How the money was borrowed */}
          {kind === 'borrowed' && (
            <div className="form-group">
              <label>How did you borrow?</label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button
                  type="button"
                  className="select-pill"
                  aria-pressed={!paidByLender}
                  style={{
                    flex: 1,
                    background: !paidByLender ? '#10b981' : '#ffffff',
                    color: !paidByLender ? '#ffffff' : '#334155',
                    borderColor: !paidByLender ? '#10b981' : '#cbd5e1',
                  }}
                  onClick={() => setPaidByLender(false)}
                >
                  Money came to me
                </button>
                <button
                  type="button"
                  className="select-pill"
                  aria-pressed={paidByLender}
                  style={{
                    flex: 1,
                    background: paidByLender ? '#10b981' : '#ffffff',
                    color: paidByLender ? '#ffffff' : '#334155',
                    borderColor: paidByLender ? '#10b981' : '#cbd5e1',
                  }}
                  onClick={() => {
                    setPaidByLender(true);
                    if (category === 'Salary') setCategory('Dining');
                  }}
                >
                  They paid for me
                </button>
              </div>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.4rem 0 0' }}>
                {paidByLender
                  ? 'Saves the loan and the expense. Your balance changes only when you pay them back.'
                  : 'Adds the amount to your balance until you pay it back.'}
              </p>
            </div>
          )}

          {/* Amount input */}
          <div className="form-group">
            <label>{kind === 'split' ? 'Total Bill Amount (₹)' : 'Amount (₹)'}</label>
            <input
              type="number"
              step="any"
              min="1"
              placeholder="0"
              className="form-control"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
              autoFocus
            />
          </div>

          {/* Title / Description */}
          <div className="form-group">
            <label>
              {kind === 'expense'
                ? 'Description / Merchant'
                : kind === 'income'
                ? 'Source'
                : kind === 'split'
                ? 'Split Title / Event'
                : kind === 'borrowed' && paidByLender
                ? 'What did they pay for?'
                : 'Reason / Note'}
            </label>
            <input
              type="text"
              placeholder={
                kind === 'expense'
                  ? 'Starbucks, Amazon, Zomato...'
                  : kind === 'income'
                  ? 'Salary, Client Payment...'
                  : kind === 'split'
                  ? 'Goa Trip, Dinner with Friends, Concert Tickets...'
                  : 'For trip expenses, Concert tickets...'
              }
              className="form-control"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          {/* Category for Transactions and Split personal expenses */}
          {(kind === 'expense' || kind === 'income' || kind === 'split' || (kind === 'borrowed' && paidByLender)) && (
            <div className="form-group">
              <label>Category</label>
              <CategoryPicker value={category} onChange={setCategory} otherValue={otherCategory} onOtherChange={setOtherCategory} />
            </div>
          )}

          {/* Date of Transaction / Income */}
          {(kind === 'expense' || kind === 'income') && (
            <div className="form-group">
              <label>{kind === 'income' ? 'Income Date' : 'Transaction Date'}</label>
              <input
                type="date"
                className="form-control"
                value={recordDate}
                max={todayStr}
                onChange={(e) => {
                  const val = e.target.value;
                  setRecordDate(val);
                  if (val > todayStr) setError('Date cannot be in the future.');
                  else setError('');
                }}
                required
              />
            </div>
          )}

          {/* Person Name for Lent / Borrowed */}
          {(kind === 'lent' || kind === 'borrowed') && (
            <div className="form-group">
              <label>{kind === 'lent' ? 'Who did you lend to?' : 'Who did you borrow from?'}</label>
              <input
                type="text"
                placeholder={kind === 'lent' ? 'e.g. Rohan' : 'e.g. Priya'}
                className="form-control"
                value={personName}
                onChange={(e) => setPersonName(e.target.value)}
                required
              />
            </div>
          )}

          {/* Loan Date for Lent / Borrowed */}
          {(kind === 'lent' || kind === 'borrowed') && (
            <div className="form-group">
              <label>{kind === 'lent' ? 'Date Lent' : 'Date Borrowed'}</label>
              <input
                type="date"
                className="form-control"
                value={recordDate}
                max={todayStr}
                onChange={(e) => {
                  const val = e.target.value;
                  setRecordDate(val);
                  if (val > todayStr) setError('Date cannot be in the future.');
                  else setError('');
                }}
                required
              />
            </div>
          )}

          {/* Due date for loans */}
          {(kind === 'lent' || kind === 'borrowed') && (
            <div className="form-group">
              <label>Due Date (Optional)</label>
              <input
                type="date"
                className="form-control"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
              />
            </div>
          )}

          {/* SPLIT CONFIGURATION SECTION */}
          {kind === 'split' && (
            <div
              style={{
                background: '#f0fdf4',
                border: '1.5px solid #a7f3d0',
                borderRadius: 'var(--radius-lg)',
                padding: '0.9rem',
                marginBottom: '1rem',
              }}
            >
              {/* Split Mode Toggle */}
              <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.85rem' }}>
                <button
                  type="button"
                  className="select-pill"
                  style={{
                    flex: 1,
                    justifyContent: 'center',
                    fontSize: '0.8rem',
                    background: splitType === 'EQUAL' ? '#10b981' : '#ffffff',
                    color: splitType === 'EQUAL' ? '#ffffff' : '#334155',
                    borderColor: splitType === 'EQUAL' ? '#10b981' : '#cbd5e1',
                    fontWeight: 700,
                  }}
                  onClick={() => setSplitType('EQUAL')}
                >
                  <LuUsers size={14} style={{ display: 'inline', marginRight: '0.35rem' }} /> Equal Split
                </button>
                <button
                  type="button"
                  className="select-pill"
                  style={{
                    flex: 1,
                    justifyContent: 'center',
                    fontSize: '0.8rem',
                    background: splitType === 'CUSTOM' ? '#10b981' : '#ffffff',
                    color: splitType === 'CUSTOM' ? '#ffffff' : '#334155',
                    borderColor: splitType === 'CUSTOM' ? '#10b981' : '#cbd5e1',
                    fontWeight: 700,
                  }}
                  onClick={() => setSplitType('CUSTOM')}
                >
                  <LuPenLine size={14} style={{ display: 'inline', marginRight: '0.35rem' }} /> Custom Split
                </button>
              </div>

              {/* Split Bill Date */}
              <div className="form-group" style={{ marginBottom: '0.85rem' }}>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#065f46' }}>
                  Date of Split Bill
                </label>
                <input
                  type="date"
                  className="form-control"
                  style={{ fontSize: '0.8rem', padding: '0.35rem 0.5rem', margin: 0 }}
                  value={recordDate}
                  max={todayStr}
                  onChange={(e) => {
                    const val = e.target.value;
                    setRecordDate(val);
                    if (val > todayStr) setError('Date cannot be in the future.');
                    else setError('');
                  }}
                  required
                />
              </div>

              {/* Split Due Date */}
              <div className="form-group" style={{ marginBottom: '0.85rem' }}>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#065f46' }}>
                  Due Date (Optional)
                </label>
                <input
                  type="date"
                  className="form-control"
                  style={{ fontSize: '0.8rem', padding: '0.35rem 0.5rem', margin: 0 }}
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                />
              </div>

              {splitType === 'EQUAL' ? (
                <>
                  <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                      <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#065f46', margin: 0 }}>
                        Total People Sharing (Including You):
                      </label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                        <button
                          type="button"
                          onClick={() => handleSetEqualPeopleCount(count - 1)}
                          disabled={count <= 2}
                          style={{
                            background: count <= 2 ? '#f1f5f9' : '#e0f2fe',
                            border: '1px solid #bae6fd',
                            color: count <= 2 ? '#94a3b8' : '#0369a1',
                            borderRadius: 'var(--radius-sm)',
                            width: '24px',
                            height: '24px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: count <= 2 ? 'not-allowed' : 'pointer',
                          }}
                          title="Decrease people"
                        >
                          <LuMinus size={12} />
                        </button>
                        <input
                          type="number"
                          min="2"
                          max="100"
                          value={splitPeopleCount}
                          onChange={(e) => {
                            const val = parseInt(e.target.value);
                            if (!isNaN(val)) {
                              handleSetEqualPeopleCount(val);
                            } else {
                              setSplitPeopleCount(e.target.value);
                            }
                          }}
                          style={{
                            width: '44px',
                            textAlign: 'center',
                            fontSize: '0.82rem',
                            fontWeight: 800,
                            padding: '0.2rem 0.2rem',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid #6ee7b7',
                            color: '#065f46',
                            background: '#ffffff',
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => handleSetEqualPeopleCount(count + 1)}
                          style={{
                            background: '#dcfce7',
                            border: '1px solid #86efac',
                            color: '#15803d',
                            borderRadius: 'var(--radius-sm)',
                            width: '24px',
                            height: '24px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                          title="Add person"
                        >
                          <LuPlus size={12} />
                        </button>
                      </div>
                    </div>

                    {/* Quick Preset Pills */}
                    <div style={{ display: 'flex', gap: '0.35rem', overflowX: 'auto', paddingBottom: '0.2rem' }}>
                      {[2, 3, 4, 5, 6, 8, 10, 12].map((num) => (
                        <button
                          key={num}
                          type="button"
                          className="select-pill"
                          style={{
                            minWidth: '32px',
                            justifyContent: 'center',
                            fontSize: '0.75rem',
                            padding: '0.25rem 0.5rem',
                            background: count === num ? '#047857' : '#ffffff',
                            color: count === num ? '#ffffff' : '#065f46',
                            borderColor: count === num ? '#047857' : '#6ee7b7',
                            fontWeight: 700,
                          }}
                          onClick={() => handleSetEqualPeopleCount(num)}
                        >
                          {num}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Individual names for equal split */}
                  <div style={{ marginBottom: '0.85rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                      <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#065f46', margin: 0 }}>
                        Friends' Names ({equalFriendNames.length} {equalFriendNames.length === 1 ? 'Friend' : 'Friends'}):
                      </label>
                      <button
                        type="button"
                        onClick={handleAddEqualFriend}
                        style={{
                          background: '#dcfce7',
                          border: '1px solid #86efac',
                          color: '#15803d',
                          borderRadius: 'var(--radius-sm)',
                          padding: '0.2rem 0.5rem',
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                        }}
                      >
                        <LuPlus size={13} /> Add Friend
                      </button>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', maxHeight: '190px', overflowY: 'auto', paddingRight: '0.2rem' }}>
                      {equalFriendNames.map((name, idx) => (
                        <div
                          key={idx}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.45rem',
                            background: '#ffffff',
                            padding: '0.45rem 0.55rem',
                            borderRadius: 'var(--radius-md)',
                            border: '1px solid #cbd5e1',
                          }}
                        >
                          <LuUser size={14} style={{ color: '#64748b' }} />
                          <input
                            type="text"
                            placeholder={`Friend ${idx + 1} Name`}
                            className="form-control"
                            style={{ flex: 1, fontSize: '0.82rem', padding: '0.3rem 0.5rem', margin: 0 }}
                            value={name}
                            onChange={(e) => handleEqualFriendNameChange(idx, e.target.value)}
                          />
                          <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#047857', whiteSpace: 'nowrap' }}>
                            {formatRupee(equalPerPerson)}
                          </span>
                          {count > 2 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveEqualFriend(idx)}
                              style={{
                                background: '#fee2e2',
                                border: 'none',
                                color: '#dc2626',
                                borderRadius: 'var(--radius-sm)',
                                width: '24px',
                                height: '24px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                flexShrink: 0,
                              }}
                              title={`Remove Friend ${idx + 1}`}
                            >
                              <LuTrash2 size={12} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                /* Custom Split Section */
                <div style={{ marginBottom: '0.85rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                    <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#065f46', margin: 0 }}>
                      Friends & Custom Amounts:
                    </label>
                    <button
                      type="button"
                      onClick={handleAddCustomPerson}
                      style={{
                        background: '#dcfce7',
                        border: '1px solid #86efac',
                        color: '#15803d',
                        borderRadius: 'var(--radius-sm)',
                        padding: '0.2rem 0.5rem',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.25rem',
                      }}
                    >
                      <LuPlus size={13} /> Add Person
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', maxHeight: '180px', overflowY: 'auto', paddingRight: '0.2rem' }}>
                    {customPeople.map((person, index) => (
                      <div
                        key={person.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.45rem',
                          background: '#ffffff',
                          padding: '0.45rem 0.55rem',
                          borderRadius: 'var(--radius-md)',
                          border: '1px solid #cbd5e1',
                        }}
                      >
                        <LuUser size={14} style={{ color: '#64748b' }} />
                        <input
                          type="text"
                          placeholder={`Friend ${index + 1} Name`}
                          className="form-control"
                          style={{ flex: 1.4, fontSize: '0.82rem', padding: '0.35rem 0.5rem', margin: 0 }}
                          value={person.name}
                          onChange={(e) => handleCustomPersonChange(person.id, 'name', e.target.value)}
                        />
                        <div style={{ position: 'relative', flex: 1 }}>
                          <span style={{ position: 'absolute', left: '0.5rem', top: '50%', transform: 'translateY(-50%)', fontSize: '0.8rem', color: '#64748b', fontWeight: 700 }}>
                            ₹
                          </span>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            placeholder="Amount"
                            className="form-control"
                            style={{ paddingLeft: '1.25rem', paddingRight: '0.4rem', fontSize: '0.82rem', paddingBlock: '0.35rem', margin: 0, fontWeight: 700 }}
                            value={person.amount}
                            onChange={(e) => handleCustomPersonChange(person.id, 'amount', e.target.value)}
                          />
                        </div>
                        {customPeople.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveCustomPerson(person.id)}
                            style={{
                              background: '#fee2e2',
                              border: 'none',
                              color: '#dc2626',
                              borderRadius: 'var(--radius-sm)',
                              width: '26px',
                              height: '26px',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                            title="Remove person"
                          >
                            <LuTrash2 size={13} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Live Calculation Card */}
              <div
                style={{
                  background: '#ffffff',
                  border: '1px solid #6ee7b7',
                  borderRadius: 'var(--radius-md)',
                  padding: '0.65rem 0.85rem',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '0.5rem',
                }}
              >
                <div>
                  <div style={{ fontSize: '0.7rem', color: '#64748b' }}>Your Personal Share</div>
                  <div style={{ fontSize: '1rem', fontWeight: 800, color: '#dc2626' }}>
                    {formatRupee(splitType === 'EQUAL' ? equalUserShare : customUserShare)}
                  </div>
                  <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Counted in Insights & Budgets</div>
                </div>

                <div style={{ borderLeft: '1px solid #e2e8f0', paddingLeft: '0.5rem' }}>
                  <div style={{ fontSize: '0.7rem', color: '#64748b' }}>Total Lent to Friends</div>
                  <div style={{ fontSize: '1rem', fontWeight: 800, color: '#059669' }}>
                    {formatRupee(splitType === 'EQUAL' ? equalTotalLent : customTotalLent)}
                  </div>
                  <div style={{ fontSize: '0.68rem', color: '#059669', fontWeight: 600 }}>
                    {splitType === 'EQUAL'
                      ? `${equalFriendNames.length} individual entries`
                      : `${customPeople.filter(p => (parseFloat(p.amount) || 0) > 0).length} individual entries`}
                  </div>
                </div>
              </div>
            </div>
          )}

          {error && (
            <p style={{ color: 'var(--expense)', fontSize: '0.82rem', marginBottom: '0.75rem' }}>
              {error}
            </p>
          )}

          <button
            type="submit"
            className="btn-submit-primary"
            disabled={submitting}
          >
            {submitting
              ? 'Saving...'
              : kind === 'split'
              ? `Save Split (${splitType === 'EQUAL' ? count : customPeople.length + 1} People)`
              : `Save ${kind.charAt(0).toUpperCase() + kind.slice(1)}`}
          </button>
        </form>
      </div>
    </div>
  );
});

