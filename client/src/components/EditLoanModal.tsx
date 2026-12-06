import React, { useState, useEffect, useRef } from 'react';
import { LuX, LuCheck, LuWallet } from 'react-icons/lu';
import { PencilEditIcon, TrashIcon } from './Icons';
import type { LoanItem } from './LoansSettlements';
import type { AccountItem } from './Sidebar';
import type { TransactionItem } from './RecentTransactions';
import { formatRupee } from '../lib/formatters';
import { CustomDropdown } from './CustomDropdown';

interface EditLoanModalProps {
  isOpen: boolean;
  onClose: () => void;
  loan: LoanItem | null;
  accounts?: AccountItem[];
  selectedAccountId?: string | 'ALL';
  token?: string | null;
  onSuccess: (action?: {
    type: 'update' | 'delete';
    data?: LoanItem;
    originalId?: string;
    apiPayload?: any;
    extraTransaction?: {
      optimisticData: TransactionItem;
      apiPayload: any;
    };
  }) => void | Promise<void>;
}

const formatIsoToInputDate = (d?: string | Date | null) => {
  if (!d) return '';
  const dateObj = new Date(d);
  if (isNaN(dateObj.getTime())) return '';
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getTodayDateString = () => formatIsoToInputDate(new Date());

export const EditLoanModal: React.FC<EditLoanModalProps> = ({
  isOpen,
  onClose,
  loan,
  accounts = [],
  selectedAccountId: activeAccountId,
  onSuccess,
}) => {
  const [kind, setKind] = useState<'lent' | 'borrowed'>('lent');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [personName, setPersonName] = useState('');
  const [amount, setAmount] = useState('');
  const [paidAmount, setPaidAmount] = useState('0');
  const [description, setDescription] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [loanDate, setLoanDate] = useState('');
  const [status, setStatus] = useState<'PENDING' | 'PAID' | 'PARTIAL'>('PENDING');
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const deleteTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState('');

  const lastInitializedLoanIdRef = useRef<string | null>(null);
  const isSubmittingRef = useRef(false);

  useEffect(() => {
    if (!isOpen || !loan) {
      lastInitializedLoanIdRef.current = null;
      isSubmittingRef.current = false;
      return;
    }

    // Guard against re-initialization when background accounts update
    if (lastInitializedLoanIdRef.current === loan.id) {
      return;
    }
    lastInitializedLoanIdRef.current = loan.id;

    if (loan) {
      setKind(loan.kind === 'borrowed' ? 'borrowed' : 'lent');
      const activeFallback = (activeAccountId && activeAccountId !== 'ALL') ? activeAccountId : '';
      const defaultAccId = activeFallback || accounts.find((a) => a.isDefault)?.aid || accounts.find((a) => a.isDefault)?.id || accounts[0]?.aid || accounts[0]?.id || '';
      setSelectedAccountId(loan.accountId || defaultAccId);
      setPersonName(loan.personName || '');
      setAmount(String(loan.amount || ''));
      setPaidAmount(String(loan.paidAmount !== undefined ? loan.paidAmount : (loan.status === 'PAID' ? loan.amount : 0)));
      setDescription(loan.subtext === 'Personal loan' ? '' : (loan.subtext || ''));
      setDueAt(loan.dueDate ? new Date(loan.dueDate).toISOString().split('T')[0] : '');
      setLoanDate(loan.date ? (formatIsoToInputDate(loan.date) || formatIsoToInputDate(new Date())) : formatIsoToInputDate(new Date()));
      setStatus(loan.status as any || 'PENDING');
      setError('');
      setIsConfirmingDelete(false);
    }
  }, [loan, accounts, activeAccountId, isOpen]);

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

  if (!isOpen || !loan) return null;

  const totalNum = parseFloat(amount) || 0;
  const paidNum = parseFloat(paidAmount) || 0;
  const remainingNum = Math.max(0, totalNum - paidNum);
  const extraPaid = Math.max(0, paidNum - totalNum);


  const todayStr = getTodayDateString();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setError('');

    const numericAmount = parseFloat(amount);
    if (isNaN(numericAmount) || numericAmount <= 0) {
      setError('Please enter a valid amount greater than 0');
      return;
    }

    if (loanDate && loanDate > todayStr) {
      setError('Loan date cannot be in the future. Please select today or an earlier date.');
      return;
    }

    if (!personName.trim()) {
      setError('Please enter the person or group name');
      return;
    }

    isSubmittingRef.current = true;

    const rawPaid = parseFloat(paidAmount) || 0;
    const numericPaid = isNaN(rawPaid) ? 0 : Math.max(0, rawPaid);
    const computedStatus = (rawPaid >= numericAmount) ? 'PAID' : numericPaid > 0 ? 'PARTIAL' : 'PENDING';

    const effectiveAccId = selectedAccountId || (activeAccountId && activeAccountId !== 'ALL' ? activeAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid || undefined;

    const [lYear, lMonth, lDay] = (loanDate || new Date().toISOString().split('T')[0]).split('-').map(Number);
    const loanDateObj = new Date(lYear, lMonth - 1, lDay, 12, 0, 0);
    const loanDateIso = loanDateObj.toISOString();

    const apiPayload = {
      kind,
      personName: personName.trim(),
      amount: numericAmount,
      paidAmount: numericPaid,
      description: description.trim(),
      dueAt: dueAt || undefined,
      ...(kind === 'lent' ? { lentAt: loanDateIso } : { borrowedAt: loanDateIso }),
      status: computedStatus,
      accountId: effectiveAccId,
    };

    const optimisticData: LoanItem = {
      ...loan,
      kind,
      personName: personName.trim(),
      title: kind === 'lent' ? `You lent to ${personName.trim()}` : `You borrowed from ${personName.trim()}`,
      subtext: description.trim() || 'Personal loan',
      amount: numericAmount,
      paidAmount: numericPaid,
      status: computedStatus,
      statusLabel: computedStatus === 'PAID' ? 'Settled' : computedStatus === 'PARTIAL' ? `Part (₹${numericPaid})` : kind === 'lent' ? 'Yet to receive' : 'Yet to pay',
      accountId: effectiveAccId,
      date: loanDateIso,
      dueDate: dueAt || undefined,
    };

    let extraTransaction = undefined;
    const nowIso = new Date().toISOString();
    const todayFormatted = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    if (kind === 'lent' && computedStatus === 'PAID' && loan.status !== 'PAID') {
      const settledAmount = numericPaid > 0 ? numericPaid : (remainingNum > 0 ? remainingNum : numericAmount);
      extraTransaction = {
        optimisticData: {
          id: `temp-paid-back-${Date.now()}`,
          name: personName.trim(),
          category: 'Other (Paid Back)',
          date: todayFormatted,
          occurredAt: nowIso,
          createdAt: nowIso,
          amount: settledAmount,
          type: 'INCOME' as const,
          accountId: effectiveAccId,
        },
        apiPayload: null,
      };
    } else if (kind === 'borrowed' && computedStatus === 'PAID' && loan.status !== 'PAID') {
      const settledAmount = numericPaid > 0 ? numericPaid : (remainingNum > 0 ? remainingNum : numericAmount);
      extraTransaction = {
        optimisticData: {
          id: `temp-paid-back-${Date.now()}`,
          name: personName.trim(),
          category: 'Other',
          date: todayFormatted,
          occurredAt: nowIso,
          createdAt: nowIso,
          amount: settledAmount,
          type: 'EXPENSE' as const,
          accountId: effectiveAccId,
        },
        apiPayload: null,
      };
    }

    onSuccess({
      type: 'update',
      data: optimisticData,
      originalId: loan.id,
      apiPayload,
      extraTransaction,
    });
    onClose();
  };

  const handleSetPaidPreset = (fraction: number) => {
    if (totalNum > 0) {
      if (fraction === 1 && paidNum >= totalNum) {
        setStatus('PAID');
        return;
      }
      const val = Math.round(totalNum * fraction * 100) / 100;
      setPaidAmount(String(val));
      if (val >= totalNum) setStatus('PAID');
      else if (val > 0) setStatus('PARTIAL');
      else setStatus('PENDING');
    }
  };


  const handleDelete = () => {
    if (!isConfirmingDelete) {
      setIsConfirmingDelete(true);
      if (deleteTimeoutRef.current) clearTimeout(deleteTimeoutRef.current);
      deleteTimeoutRef.current = setTimeout(() => {
        setIsConfirmingDelete(false);
      }, 4000);
      return;
    }

    if (deleteTimeoutRef.current) clearTimeout(deleteTimeoutRef.current);

    onSuccess({
      type: 'delete',
      originalId: loan.id,
    });
    onClose();
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <PencilEditIcon size={22} />
            <h3>Edit Loan / Settlement</h3>
          </div>
          <button className="modal-close-btn" onClick={onClose} aria-label="Close modal">
            <LuX size={18} />
          </button>
        </div>

        {/* Kind tabs */}
        <div className="modal-tabs">
          <button
            type="button"
            className={`modal-tab-btn ${kind === 'lent' ? 'active' : ''}`}
            onClick={() => setKind('lent')}
          >
            Lent (Gave Money)
          </button>
          <button
            type="button"
            className={`modal-tab-btn ${kind === 'borrowed' ? 'active' : ''}`}
            onClick={() => setKind('borrowed')}
          >
            Borrowed (You Owe)
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {/* Account Selector */}
          {accounts.length > 0 && (
            <div className="form-group" style={{ marginBottom: '0.85rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <LuWallet size={14} color="var(--primary)" />
                <span>Account</span>
              </label>
              <CustomDropdown
                variant="form"
                value={selectedAccountId}
                onChange={setSelectedAccountId}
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
          {/* Person / Friend Name */}
          <div className="form-group">
            <label>Person / Contact Name</label>
            <input
              type="text"
              placeholder="e.g. Alex, Rahul, Roommates"
              className="form-control"
              value={personName}
              onChange={(e) => setPersonName(e.target.value)}
              required
              autoFocus
            />
          </div>

          {/* Total Amount input */}
          <div className="form-group">
            <label>Total Principal Amount (₹)</label>
            <input
              type="number"
              step="any"
              min="0.01"
              placeholder="0"
              className="form-control"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>

          {/* Paid / Settled Amount (Partial Settlement) */}
          <div className="form-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label>Amount Settled (₹)</label>
              <span style={{ fontSize: '0.75rem', fontWeight: 700, color: extraPaid > 0 ? '#059669' : remainingNum > 0 ? '#dc2626' : '#059669' }}>
                {extraPaid > 0 ? `Extra Paid: +${formatRupee(extraPaid)}` : remainingNum > 0 ? `Remaining: ${formatRupee(remainingNum)}` : 'Settled in full'}
              </span>
            </div>
            <input
              type="number"
              step="any"
              min="0"
              placeholder="0"
              className="form-control"
              value={paidAmount}
              onChange={(e) => {
                setPaidAmount(e.target.value);
                const p = parseFloat(e.target.value) || 0;
                if (totalNum > 0 && p >= totalNum) setStatus('PAID');
                else if (p > 0) setStatus('PARTIAL');
                else setStatus('PENDING');
              }}
            />
            {kind === 'lent' && extraPaid > 0 && (
              <div style={{
                marginTop: '0.4rem',
                padding: '0.45rem 0.65rem',
                borderRadius: '6px',
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                fontSize: '0.75rem',
                color: '#065f46',
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
              }}>
                <span>Full settled amount of <strong>{formatRupee(paidNum)}</strong> will be recorded in Transactions under "Other (Paid Back)" for {personName.trim() || 'contact'}.</span>
              </div>
            )}
            {/* Quick Settle Presets */}
            <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.35rem' }}>
              <button
                type="button"
                className="select-pill"
                style={{ fontSize: '0.72rem', padding: '0.2rem 0.6rem' }}
                onClick={() => handleSetPaidPreset(0)}
              >
                ₹0 (Unpaid)
              </button>
              <button
                type="button"
                className="select-pill"
                style={{ fontSize: '0.72rem', padding: '0.2rem 0.6rem' }}
                onClick={() => handleSetPaidPreset(0.5)}
              >
                50% ({formatRupee(totalNum * 0.5)})
              </button>
              <button
                type="button"
                className="select-pill"
                style={{ fontSize: '0.72rem', padding: '0.2rem 0.6rem', background: '#d1fae5', color: '#047857', borderColor: '#6ee7b7' }}
                onClick={() => handleSetPaidPreset(1)}
              >
                100% (Full)
              </button>
            </div>
          </div>

          {/* Description */}
          <div className="form-group">
            <label>Description / Reason</label>
            <input
              type="text"
              placeholder="e.g. Dinner split, Uber ride, House rent..."
              className="form-control"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {/* Loan Date for Lent / Borrowed */}
          <div className="form-group">
            <label>{kind === 'lent' ? 'Date Lent' : 'Date Borrowed'}</label>
            <input
              type="date"
              className="form-control"
              value={loanDate}
              max={todayStr}
              onChange={(e) => {
                const val = e.target.value;
                setLoanDate(val);
                if (val > todayStr) setError('Loan date cannot be in the future.');
                else setError('');
              }}
              required
            />
          </div>

          {/* Due date for loans */}
          <div className="form-group">
            <label>Due Date (Optional)</label>
            <input
              type="date"
              className="form-control"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
            />
          </div>

          {/* Status Selection */}
          <div className="form-group">
            <label>Settlement Status</label>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.2rem' }}>
              <button
                type="button"
                className={`select-pill ${status === 'PENDING' ? 'active' : ''}`}
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  background: status === 'PENDING' ? '#fee2e2' : '#f8fafc',
                  color: status === 'PENDING' ? '#dc2626' : '#64748b',
                  borderColor: status === 'PENDING' ? '#fca5a5' : '#e2e8f0',
                  fontWeight: 700,
                }}
                onClick={() => handleSetPaidPreset(0)}
              >
                {kind === 'lent' ? 'Yet to receive' : 'Yet to pay'}
              </button>
              <button
                type="button"
                className={`select-pill ${status === 'PARTIAL' ? 'active' : ''}`}
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  background: status === 'PARTIAL' ? '#fef3c7' : '#f8fafc',
                  color: status === 'PARTIAL' ? '#b45309' : '#64748b',
                  borderColor: status === 'PARTIAL' ? '#fde68a' : '#e2e8f0',
                  fontWeight: 700,
                }}
                onClick={() => {
                  if (paidNum === 0 || paidNum >= totalNum) handleSetPaidPreset(0.5);
                  setStatus('PARTIAL');
                }}
              >
                Partial (Part Paid)
              </button>
              <button
                type="button"
                className={`select-pill ${status === 'PAID' ? 'active' : ''}`}
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  background: status === 'PAID' ? '#d1fae5' : '#f8fafc',
                  color: status === 'PAID' ? '#047857' : '#64748b',
                  borderColor: status === 'PAID' ? '#6ee7b7' : '#e2e8f0',
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                }}
                onClick={() => handleSetPaidPreset(1)}
              >
                <LuCheck size={14} /> Fully Settled
              </button>
            </div>
          </div>


          {error && (
            <p style={{ color: 'var(--expense)', fontSize: '0.82rem', marginBottom: '0.75rem' }}>
              {error}
            </p>
          )}

          <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1.25rem' }}>
            <button
              type="button"
              style={{
                padding: '0.75rem 1rem',
                background: isConfirmingDelete ? '#dc2626' : '#fee2e2',
                color: isConfirmingDelete ? '#ffffff' : '#dc2626',
                border: 'none',
                borderRadius: 'var(--radius-md)',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                transition: 'all 0.2s ease',
              }}
              onClick={handleDelete}
            >
              <TrashIcon size={16} />
              <span>{isConfirmingDelete ? 'Confirm Delete?' : 'Delete'}</span>
            </button>

            <button
              type="submit"
              className="btn-submit-primary"
              style={{ flex: 1, margin: 0 }}
            >
              Save Changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
