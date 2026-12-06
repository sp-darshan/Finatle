import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { HeroLanding } from './components/HeroLanding';
import { Sidebar } from './components/Sidebar';
import type { TabType } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { MetricCards } from './components/MetricCards';
import { ExpenseDonutChart } from './components/ExpenseDonutChart';
import type { CategoryExpense } from './components/ExpenseDonutChart';
import { IncomeExpenseBarChart } from './components/IncomeExpenseBarChart';
import { RecentTransactions } from './components/RecentTransactions';
import type { TransactionItem } from './components/RecentTransactions';
import { LoansSettlements } from './components/LoansSettlements';
import type { LoanItem } from './components/LoansSettlements';
import { MobileDashboard } from './components/MobileDashboard';
import { AddRecordModal } from './components/AddRecordModal';
import type { RecordKind } from './components/AddRecordModal';
import { EditTransactionModal } from './components/EditTransactionModal';
import type { EditTransactionAction } from './components/EditTransactionModal';
import { EditLoanModal } from './components/EditLoanModal';
import { BillScannerModal } from './components/BillScannerModal';
import type { ScannedBillPayload } from './components/BillScannerModal';
import { PWAInstallPrompt } from './components/PWAInstallPrompt';
import { AuthModal } from './components/AuthModal';
import { BudgetManager } from './components/BudgetManager';
import type { BudgetLimit } from './components/BudgetManager';
import { SettingsView } from './components/SettingsView';
import { Toast } from './components/Toast';
import { AddAccountModal } from './components/AddAccountModal';
import { CustomDropdown } from './components/CustomDropdown';
import { DEFAULT_ACCOUNTS, getStoredAccounts, saveStoredAccounts } from './types/account.types';
import type { AccountItem } from './types/account.types';
import { apiFetch } from './lib/api';
import { useGreeting } from './lib/greeting';
import { getPersonalExpenseAmount } from './lib/formatters';

const VALID_TABS: TabType[] = ['dashboard', 'transactions', 'budgets', 'analytics', 'loans', 'settings'];

const getTxDayTime = (tx: { occurredAt?: string; date?: string; createdAt?: string }): number => {
  const raw = tx.occurredAt || tx.date || tx.createdAt;
  if (!raw) return 0;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return 0;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

const sortTransactionsDesc = <T extends { occurredAt?: string; date?: string; createdAt?: string }>(list: T[]): T[] => {
  return [...list].sort((a, b) => {
    const dayA = getTxDayTime(a);
    const dayB = getTxDayTime(b);
    if (dayB !== dayA) return dayB - dayA;
    const createdA = new Date(a.createdAt || a.occurredAt || a.date || 0).getTime();
    const createdB = new Date(b.createdAt || b.occurredAt || b.date || 0).getTime();
    if (createdB !== createdA) return createdB - createdA;
    const occA = new Date(a.occurredAt || a.date || 0).getTime();
    const occB = new Date(b.occurredAt || b.date || 0).getTime();
    return occB - occA;
  });
};

function parseTabFromUrl(): TabType | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (VALID_TABS.includes(hash as TabType)) return hash as TabType;

  const path = window.location.pathname.replace(/^\//, '').trim().toLowerCase();
  if (VALID_TABS.includes(path as TabType)) return path as TabType;

  return null;
}

const tabToMobileNav = (tab: TabType): string => {
  if (tab === 'dashboard') return 'home';
  if (tab === 'analytics') return 'insights';
  return tab;
};

const mobileNavToTab = (nav: string): TabType => {
  if (nav === 'home') return 'dashboard';
  if (nav === 'insights') return 'analytics';
  return nav as TabType;
};

function getInitialTab(): TabType {
  const urlTab = parseTabFromUrl();
  if (urlTab) return urlTab;

  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('finatle_active_tab') as TabType | null;
    if (saved && VALID_TABS.includes(saved)) {
      return saved;
    }
  }

  return 'dashboard';
}

function cleanSplitText(text?: string | null): string {
  if (!text) return '';
  return text.replace(/\s*\((?:my share|custom split(?:\s+with\s+[^)]+)?|\d+\s+people split(?:\s*•\s*[^)]*)?|split bill)\)/gi, '').trim();
}

const TOMBSTONE_MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes persistent deletion buffer

function getPersistentTombstones(kind: 'tx' | 'loan' | 'account' | 'budget', uid: string): Set<string> {
  if (typeof window === 'undefined') return new Set();
  const key = `finatle_tombstones_${kind}_${uid}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const map: Record<string, number> = JSON.parse(raw);
    const now = Date.now();
    const active = new Set<string>();
    let changed = false;
    for (const [id, ts] of Object.entries(map)) {
      if (now - ts < TOMBSTONE_MAX_AGE_MS) {
        active.add(id);
      } else {
        delete map[id];
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem(key, JSON.stringify(map));
    }
    return active;
  } catch {
    return new Set();
  }
}

function addPersistentTombstone(kind: 'tx' | 'loan' | 'account' | 'budget', id: string, uid: string) {
  if (typeof window === 'undefined' || !id) return;
  const key = `finatle_tombstones_${kind}_${uid}`;
  try {
    const raw = localStorage.getItem(key);
    const map: Record<string, number> = raw ? JSON.parse(raw) : {};
    map[id] = Date.now();
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function removePersistentTombstone(kind: 'tx' | 'loan' | 'account' | 'budget', id: string, uid: string) {
  if (typeof window === 'undefined' || !id) return;
  const key = `finatle_tombstones_${kind}_${uid}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const map: Record<string, number> = JSON.parse(raw);
    delete map[id];
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // ignore
  }
}

interface PendingOperation {
  id: string;
  type: 'DELETE_TX' | 'DELETE_LOAN' | 'DELETE_ACCOUNT' | 'DELETE_BUDGET' | 'CREATE_TX' | 'CREATE_LOAN';
  url: string;
  method: 'DELETE' | 'PUT' | 'POST';
  payload?: any;
  tempId?: string;
  clientRequestId?: string;
  timestamp: number;
}

const activePendingReplayIds = new Set<string>();
let activeFlushPromise: Promise<void> | null = null;

function dedupeById<T extends { id: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of list) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function getPendingOperations(uid: string): PendingOperation[] {
  if (typeof window === 'undefined') return [];
  const key = `finatle_pending_ops_${uid}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const list: PendingOperation[] = JSON.parse(raw);
    const now = Date.now();
    const valid = list.filter((op) => now - op.timestamp < 5 * 60 * 1000);
    if (valid.length !== list.length) {
      localStorage.setItem(key, JSON.stringify(valid));
    }
    return valid;
  } catch {
    return [];
  }
}

function addPendingOperation(uid: string, op: PendingOperation) {
  if (typeof window === 'undefined') return;
  const key = `finatle_pending_ops_${uid}`;
  try {
    const list = getPendingOperations(uid).filter((item) => item.id !== op.id);
    list.push(op);
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // ignore
  }
}

function removePendingOperation(uid: string, id: string) {
  if (typeof window === 'undefined') return;
  const key = `finatle_pending_ops_${uid}`;
  try {
    const list = getPendingOperations(uid).filter((item) => item.id !== id);
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export function App() {
  const { greeting, timeString, dateString } = useGreeting();
  // Navigation & View state (persisted across refresh and URL back/forward)
  const [currentTab, setCurrentTab] = useState<TabType>(getInitialTab);
  const [mobileNav, setMobileNav] = useState<string>(tabToMobileNav(getInitialTab()));
  const [isAddRecordOpen, setIsAddRecordOpen] = useState(false);
  const [addRecordKind, setAddRecordKind] = useState<RecordKind>('expense');
  const [editingTransaction, setEditingTransaction] = useState<TransactionItem | null>(null);
  const [editingLoan, setEditingLoan] = useState<LoanItem | null>(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isPWAOpen, setIsPWAOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [searchQuery, setSearchQuery] = useState('');
  const [dashboardDateRange, setDashboardDateRange] = useState('This Month');
  const [isMobileScreen, setIsMobileScreen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth <= 768;
  });

  // User state
  const [user, setUser] = useState<{ uid: string; email: string; name?: string | null; age?: number | null; phone?: string | null } | null>(() => {
    if (typeof window === 'undefined') return null;
    const saved = localStorage.getItem('user');
    try {
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('token');
  });
  const [loadingUser, setLoadingUser] = useState(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(localStorage.getItem('token'));
  });

  // Financial state strictly from DB / Cache, protected against resurrected tombstones
  const [transactions, setTransactions] = useState<TransactionItem[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const u = localStorage.getItem('user');
      const uid = u ? JSON.parse(u).uid : 'default';
      const tombstones = getPersistentTombstones('tx', uid);
      const cached = localStorage.getItem(`finatle_cache_tx_${uid}`);
      const raw: TransactionItem[] = cached ? JSON.parse(cached) : [];
      return sortTransactionsDesc(
        raw
          .filter((t) => !tombstones.has(t.id))
          .map((t) => ({ ...t, name: cleanSplitText(t.name) }))
      );
    } catch {
      return [];
    }
  });
  const [loans, setLoans] = useState<LoanItem[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const u = localStorage.getItem('user');
      const uid = u ? JSON.parse(u).uid : 'default';
      const tombstones = getPersistentTombstones('loan', uid);
      const cached = localStorage.getItem(`finatle_cache_loans_${uid}`);
      const raw: LoanItem[] = cached ? JSON.parse(cached) : [];
      return raw
        .filter((l) => !tombstones.has(l.id))
        .map((l) => ({ ...l, title: cleanSplitText(l.title), subtext: cleanSplitText(l.subtext) }));
    } catch {
      return [];
    }
  });
  const [accounts, setAccounts] = useState<AccountItem[]>(() => {
    if (typeof window === 'undefined') return DEFAULT_ACCOUNTS;
    try {
      const u = localStorage.getItem('user');
      const uid = u ? JSON.parse(u).uid : null;
      const tombstones = getPersistentTombstones('account', uid || 'default');
      const stored = getStoredAccounts(uid);
      return stored.filter((a) => !tombstones.has(a.id) && (!a.aid || !tombstones.has(a.aid)));
    } catch {
      return DEFAULT_ACCOUNTS;
    }
  });
  const [isAddAccountOpen, setIsAddAccountOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountItem | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | 'ALL'>(() => {
    if (typeof window === 'undefined') return 'ALL';
    try {
      const u = localStorage.getItem('user');
      const uid = u ? JSON.parse(u).uid : 'default';
      const saved = localStorage.getItem(`finatle_selected_account_${uid}`) || localStorage.getItem('finatle_selected_account');
      return (saved as string | 'ALL') || 'ALL';
    } catch {
      return 'ALL';
    }
  });

  // Sync selectedAccountId to localStorage whenever it changes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
    localStorage.setItem(`finatle_selected_account_${uid}`, selectedAccountId);
    localStorage.setItem('finatle_selected_account', selectedAccountId);
  }, [selectedAccountId, user?.uid]);

  const [budgets, setBudgets] = useState<BudgetLimit[]>([]);
  const [toast, setToast] = useState<{ message: string; type?: 'error' | 'success' | 'info'; id: number } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshRequestRef = useRef(0);
  
  const initialUid = user?.uid || (typeof window !== 'undefined' && localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
  const pendingDeletedTxIdsRef = useRef<Set<string>>(getPersistentTombstones('tx', initialUid));
  const pendingDeletedLoanIdsRef = useRef<Set<string>>(getPersistentTombstones('loan', initialUid));
  const pendingDeletedAccountIdsRef = useRef<Set<string>>(getPersistentTombstones('account', initialUid));
  const recentlyAddedTxIdsRef = useRef<Set<string>>(new Set());
  const recentlyAddedLoanIdsRef = useRef<Set<string>>(new Set());
  const pendingEditedTxRef = useRef<Map<string, TransactionItem>>(new Map());
  // Tracks transactions modified locally on the dashboard with their timestamp
  // Ensures local dashboard edits always take precedence over server/cache payloads
  const locallyModifiedTxRef = useRef<Map<string, { tx: TransactionItem; timestamp: number }>>(new Map());
  const tempIdToRealIdMap = useRef<Map<string, string>>(new Map());
  const pageUnloadingRef = useRef(false);

  useEffect(() => {
    const markUnloading = () => {
      pageUnloadingRef.current = true;
    };
    window.addEventListener('beforeunload', markUnloading);
    window.addEventListener('pagehide', markUnloading);
    return () => {
      window.removeEventListener('beforeunload', markUnloading);
      window.removeEventListener('pagehide', markUnloading);
    };
  }, []);

  const showToast = useCallback((message: string, type: 'error' | 'success' | 'info' = 'error') => {
    if (!message) return;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, type, id: Date.now() });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 4500);
  }, []);

  const hideToast = useCallback(() => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  // Flush any interrupted pending operations (including in-transit creates) sequentially with idempotency
  const flushPendingOperations = useCallback(async (authToken: string) => {
    if (!authToken) return;
    if (activeFlushPromise) {
      await activeFlushPromise;
      return;
    }
    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
    const pendingOps = getPendingOperations(uid).filter((op) => !activePendingReplayIds.has(op.id));
    if (pendingOps.length === 0) return;

    activeFlushPromise = Promise.all(
      pendingOps.map(async (op) => {
        activePendingReplayIds.add(op.id);
        let shouldRemove = true;
        try {
          const res = await apiFetch(op.url, {
            method: op.method,
            headers: {
              Authorization: `Bearer ${authToken}`,
              'Content-Type': 'application/json',
            },
            body: op.payload ? JSON.stringify(op.payload) : undefined,
            keepalive: true,
          });

          if (op.type === 'CREATE_TX' && op.tempId) {
            if (res.ok) {
              const data = await res.json().catch(() => ({}));
              if (data.transaction) {
                const realTxId = data.transaction.tid || data.transaction.id || op.tempId;
                tempIdToRealIdMap.current.set(op.tempId, realTxId);
                recentlyAddedTxIdsRef.current.add(realTxId);
                setTransactions((prev) => {
                  const existingTemp = prev.find((t) => t.id === op.tempId);
                  const realItem: TransactionItem = {
                    id: realTxId,
                    name: cleanSplitText(data.transaction.description) || existingTemp?.name || data.transaction.category || 'Transaction',
                    category: (data.transaction.category === 'General' || !data.transaction.category) ? 'Groceries' : data.transaction.category,
                    date: data.transaction.occurredAt
                      ? new Date(data.transaction.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                      : (existingTemp?.date || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })),
                    occurredAt: data.transaction.occurredAt || existingTemp?.occurredAt,
                    createdAt: data.transaction.createdAt || existingTemp?.createdAt,
                    amount: Number(data.transaction.amount ?? existingTemp?.amount ?? 0),
                    type: data.transaction.type || existingTemp?.type || 'EXPENSE',
                    accountId: data.transaction.accountId || existingTemp?.accountId || null,
                    items: Array.isArray(data.transaction.items) && data.transaction.items.length > 0
                      ? data.transaction.items.map((it: any) => ({
                          id: it.id,
                          name: it.name,
                          price: Number(it.price) || 0,
                          quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
                        }))
                      : (existingTemp?.items || []),
                  };
                  const replaced = prev.map((t) => (t.id === op.tempId ? realItem : t));
                  const updated = sortTransactionsDesc(dedupeById(replaced));
                  localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                  return updated;
                });
              }
            } else if (res.status >= 400 && res.status < 500) {
              // Rejected by server validation (e.g. insufficient balance) - drop optimistic placeholder
              setTransactions((prev) => {
                const updated = prev.filter((t) => t.id !== op.tempId);
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
            } else {
              shouldRemove = false;
            }
          } else if (op.type === 'CREATE_LOAN' && op.tempId) {
            if (res.ok) {
              const data = await res.json().catch(() => ({}));
              if (data.loan) {
                const realLoanId = data.loan.lid || data.loan.bid || data.loan.id || op.tempId;
                recentlyAddedLoanIdsRef.current.add(realLoanId);
                setLoans((prev) => {
                  const replaced = prev.map((l) => (l.id === op.tempId ? { ...l, id: realLoanId } : l));
                  const updated = dedupeById(replaced);
                  localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                  return updated;
                });
              }
            } else if (res.status >= 400 && res.status < 500) {
              setLoans((prev) => {
                const updated = prev.filter((l) => l.id !== op.tempId);
                localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                return updated;
              });
            } else {
              shouldRemove = false;
            }
          }
        } catch {
          // Network failure or offline: keep CREATE_* ops queued for retry on next online load unless unloading
          if (op.type === 'CREATE_TX' || op.type === 'CREATE_LOAN') {
            shouldRemove = false;
          }
        } finally {
          activePendingReplayIds.delete(op.id);
          if (shouldRemove && !pageUnloadingRef.current) {
            removePendingOperation(uid, op.id);
          }
        }
      })
    ).then(() => undefined).finally(() => {
      activeFlushPromise = null;
    });

    await activeFlushPromise;
  }, [user?.uid]);

  useEffect(() => {
    if (!token) return;
    flushPendingOperations(token).finally(() => {
      fetchUserData(token);
    });
  }, [token, flushPendingOperations]);

  // Auto detect mobile window size efficiently
  useEffect(() => {
    const handleResize = () => {
      const isMobile = window.innerWidth <= 768;
      setIsMobileScreen((prev) => (prev !== isMobile ? isMobile : prev));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Lock background scroll when any modal or dialog is open
  useEffect(() => {
    const isAnyModalOpen = isAddRecordOpen || !!editingTransaction || !!editingLoan || isScannerOpen || isPWAOpen || isAuthOpen;
    if (isAnyModalOpen) {
      document.body.classList.add('modal-open');
      document.documentElement.classList.add('modal-open');
    } else {
      document.body.classList.remove('modal-open');
      document.documentElement.classList.remove('modal-open');
    }
    return () => {
      document.body.classList.remove('modal-open');
      document.documentElement.classList.remove('modal-open');
    };
  }, [isAddRecordOpen, editingTransaction, editingLoan, isScannerOpen, isPWAOpen, isAuthOpen]);

  // Synchronize mobileNav when currentTab changes (e.g. via deep link or desktop click)
  useEffect(() => {
    setMobileNav(tabToMobileNav(currentTab));
  }, [currentTab]);

  // Synchronize currentTab on popstate / hash change
  useEffect(() => {
    const handleLocationChange = () => {
      const newTab = getInitialTab();
      setCurrentTab(newTab);
      setMobileNav(tabToMobileNav(newTab));
    };
    window.addEventListener('popstate', handleLocationChange);
    window.addEventListener('hashchange', handleLocationChange);
    return () => {
      window.removeEventListener('popstate', handleLocationChange);
      window.removeEventListener('hashchange', handleLocationChange);
    };
  }, []);

  // Load budgets from localStorage for active user
  useEffect(() => {
    const storageKey = user?.uid ? `finatle_budgets_${user.uid}` : 'finatle_budgets_local';
    const saved = localStorage.getItem(storageKey) || localStorage.getItem('finatle_budgets_local');
    if (saved) {
      try {
        setBudgets(JSON.parse(saved));
      } catch {
        setBudgets([]);
      }
    }
  }, [user?.uid]);

  // Restore and verify the stored session with the backend.
  useEffect(() => {
    const savedToken = localStorage.getItem('token');
    if (!savedToken) {
      setLoadingUser(false);
      return;
    }

    // Session verification (financial data is fetched after pending op flush in the token effect)

    apiFetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${savedToken}` },
    })
      .then(async (res) => {
        if (res.ok) {
          const data = await res.json();
          if (data.user) {
            setUser(data.user);
            localStorage.setItem('user', JSON.stringify(data.user));
          }
          return;
        }

        // ONLY log out if backend explicitly rejects token as 401 or 403
        if (res.status === 401 || res.status === 403) {
          localStorage.removeItem('token');
          localStorage.removeItem('user');
          localStorage.removeItem('finatle_active_tab');
          setUser(null);
          setToken(null);
        }
      })
      .catch((err) => {
        // Network errors or aborted requests during rapid reloads should NOT wipe cached session
        console.warn('[Session] Background session verification notice:', err);
      })
      .finally(() => {
        setLoadingUser(false);
      });
  }, []);

  // Multi-Device Security: Cleanly log out if password was changed on another device
  useEffect(() => {
    const handleRevocation = (e: any) => {
      const message = e.detail?.message || 'Your session expired because your password was changed from another device. Please log in again.';
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      localStorage.removeItem('finatle_active_tab');
      setToken(null);
      setUser(null);
      showToast(message, 'error');
    };

    window.addEventListener('finatle:session_revoked', handleRevocation);
    return () => window.removeEventListener('finatle:session_revoked', handleRevocation);
  }, [showToast]);

  const fetchUserData = async (authToken: string, refreshLoans = true) => {
    if (activeFlushPromise) {
      await activeFlushPromise;
    }
    const refreshRequest = ++refreshRequestRef.current;
    try {
      const summaryRes = await apiFetch('/api/finance/summary', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (summaryRes.ok) {
        const data = await summaryRes.json();
        if (refreshRequest !== refreshRequestRef.current) return;
        
        const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
        const txTombstones = getPersistentTombstones('tx', uid);
        const loanTombstones = getPersistentTombstones('loan', uid);
        const accTombstones = getPersistentTombstones('account', uid);
        const budgetTombstones = getPersistentTombstones('budget', uid);

        // Transactions strictly from DB / Cache (sorted by date day first, then exact entry order)
        if (data.transactions && Array.isArray(data.transactions)) {
          const sorted = sortTransactionsDesc(data.transactions);

          const mapped: TransactionItem[] = sorted
            .filter((t: any) => 
              !txTombstones.has(t.tid) && 
              !txTombstones.has(t.id) && 
              !pendingDeletedTxIdsRef.current.has(t.tid) && 
              !pendingDeletedTxIdsRef.current.has(t.id)
            )
            .map((t: any) => ({
              id: t.tid || t.id,
              name: cleanSplitText(t.description) || t.category || 'Transaction',
              category: (t.category === 'General' || !t.category) ? 'Groceries' : t.category,
              date: new Date(t.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
              occurredAt: t.occurredAt,
              createdAt: t.createdAt,
              amount: Number(t.amount),
              ...(typeof t.personalAmount === 'number' ? { personalAmount: Number(t.personalAmount) } : {}),
              ...(typeof t.splitLentAmount === 'number' ? { splitLentAmount: Number(t.splitLentAmount) } : {}),
              type: t.type,
              accountId: t.accountId || null,
              items: Array.isArray(t.items)
                ? t.items.map((it: any) => ({
                    id: it.id,
                    name: it.name,
                    price: Number(it.price) || 0,
                    quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
                  }))
                : [],
            }));

          setTransactions((prev) => {
            const serverIds = new Set(mapped.map((t) => t.id));
            serverIds.forEach((id) => recentlyAddedTxIdsRef.current.delete(id));
            const activePendingOpIds = new Set(getPendingOperations(uid).map((op) => op.id));

            // Only keep optimistic temp items that are actively in-flight in this session or queued for replay;
            // stale/orphaned temp- entries from prior sessions are purged so they never duplicate DB rows.
            const pendingOptimistic = prev.filter((t) => 
              (recentlyAddedTxIdsRef.current.has(t.id) || activePendingOpIds.has(t.id)) && 
              !txTombstones.has(t.id) && 
              !pendingDeletedTxIdsRef.current.has(t.id)
            );
            const serverMappedWithPendingEdits = mapped.map((t) => {
              // 1. Check if explicitly in pending edited ref
              if (pendingEditedTxRef.current.has(t.id)) {
                return pendingEditedTxRef.current.get(t.id)!;
              }

              // 2. Check if recently modified locally on dashboard (within 2 minutes)
              // Dashboard is Primary: Local changes must NEVER be reverted by stale server/cache data
              const localEdit = locallyModifiedTxRef.current.get(t.id);
              if (localEdit && Date.now() - localEdit.timestamp < 120000) {
                return {
                  ...t,
                  ...localEdit.tx,
                  id: t.id,
                  items: (localEdit.tx.items && localEdit.tx.items.length > 0) ? localEdit.tx.items : (t.items || []),
                };
              }

              // 3. Check prev local state for existing items or split metadata
              const localTx = prev.find((p) => p.id === t.id);
              if (localTx) {
                const preservedItems = (Array.isArray(localTx.items) && localTx.items.length > 0 && (!t.items || t.items.length === 0))
                  ? localTx.items
                  : t.items;
                const preservedPersonal = t.personalAmount !== undefined ? t.personalAmount : localTx.personalAmount;
                const preservedSplitLent = t.splitLentAmount !== undefined ? t.splitLentAmount : localTx.splitLentAmount;
                if (preservedItems !== t.items || preservedPersonal !== t.personalAmount || preservedSplitLent !== t.splitLentAmount) {
                  return {
                    ...t,
                    items: preservedItems,
                    ...(preservedPersonal !== undefined ? { personalAmount: preservedPersonal } : {}),
                    ...(preservedSplitLent !== undefined ? { splitLentAmount: preservedSplitLent } : {}),
                  };
                }
              }
              return t;
            });
            const merged = sortTransactionsDesc(dedupeById([
              ...pendingOptimistic.filter((p) => !serverIds.has(p.id) && !serverIds.has(tempIdToRealIdMap.current.get(p.id) || '')),
              ...serverMappedWithPendingEdits,
            ]));
            localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(merged));
            return merged;
          });
        } else {
          setTransactions((prev) => {
            const activePendingOpIds = new Set(getPendingOperations(uid).map((op) => op.id));
            const pendingOptimistic = prev.filter((t) => 
              (recentlyAddedTxIdsRef.current.has(t.id) || activePendingOpIds.has(t.id)) && 
              !txTombstones.has(t.id) && 
              !pendingDeletedTxIdsRef.current.has(t.id)
            );
            localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(pendingOptimistic));
            return pendingOptimistic;
          });
        }

        // Loans & Settlements strictly from DB / Cache with paidAmount
        const mappedLoans: LoanItem[] = [];
        if (data.moneyLent && Array.isArray(data.moneyLent)) {
          data.moneyLent
            .filter((l: any) => 
              !loanTombstones.has(l.lid) && 
              !loanTombstones.has(l.id) && 
              !pendingDeletedLoanIdsRef.current.has(l.lid) && 
              !pendingDeletedLoanIdsRef.current.has(l.id)
            )
            .forEach((l: any) => {
              const amount = Number(l.amount);
              const paid = l.paidAmount !== undefined && l.paidAmount !== null && Number(l.paidAmount) > 0
                ? Number(l.paidAmount)
                : (l.status === 'PAID' ? amount : 0);
              const defaultAcc = accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid || null;
              mappedLoans.push({
                id: l.lid || l.id,
                kind: 'lent',
                personName: l.personName,
                title: `You lent to ${l.personName}`,
                subtext: cleanSplitText(l.description) || 'Personal expense',
                amount,
                paidAmount: paid,
                accountId: l.accountId || defaultAcc,
                date: l.lentAt || l.createdAt,
                dueDate: l.dueAt,
                status: l.status,
                statusLabel: l.status === 'PAID' ? 'Settled' : l.status === 'PARTIAL' ? `Part (₹${paid})` : 'Yet to receive',
                isSplit: Boolean(l.isSplit),
                createdAt: l.createdAt,
              } as any);
            });
        }
        if (data.moneyBorrowed && Array.isArray(data.moneyBorrowed)) {
          data.moneyBorrowed
            .filter((b: any) => 
              !loanTombstones.has(b.bid) && 
              !loanTombstones.has(b.id) && 
              !pendingDeletedLoanIdsRef.current.has(b.bid) && 
              !pendingDeletedLoanIdsRef.current.has(b.id)
            )
            .forEach((b: any) => {
              const amount = Number(b.amount);
              const paid = b.paidAmount !== undefined && b.paidAmount !== null && Number(b.paidAmount) > 0
                ? Number(b.paidAmount)
                : (b.status === 'PAID' ? amount : 0);
              const defaultAcc = accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid || null;
              mappedLoans.push({
                id: b.bid || b.id,
                kind: 'borrowed',
                personName: b.personName,
                title: `You borrowed from ${b.personName}`,
                subtext: cleanSplitText(b.description) || 'Personal loan',
                amount,
                paidAmount: paid,
                accountId: b.accountId || defaultAcc,
                date: b.borrowedAt || b.createdAt,
                dueDate: b.dueAt,
                status: b.status,
                statusLabel: b.status === 'PAID' ? 'Settled' : b.status === 'PARTIAL' ? `Part (₹${paid})` : 'Yet to pay',
                createdAt: b.createdAt,
              } as any);
            });
        }

        // Sort mappedLoans by most recent date so recent loans are never pushed to the bottom
        mappedLoans.sort((a, b) => {
          const timeA = new Date(a.date || (a as any).createdAt || 0).getTime();
          const timeB = new Date(b.date || (b as any).createdAt || 0).getTime();
          if (timeB !== timeA) return timeB - timeA;
          const createdA = new Date((a as any).createdAt || 0).getTime();
          const createdB = new Date((b as any).createdAt || 0).getTime();
          return createdB - createdA;
        });

        if (refreshLoans) {
          setLoans((prev) => {
            const prevMap = new Map(prev.map((l) => [l.id, l]));
            const serverIds = new Set(mappedLoans.map((l) => l.id));
            serverIds.forEach((id) => recentlyAddedLoanIdsRef.current.delete(id));
            const activePendingOpIds = new Set(getPendingOperations(uid).map((op) => op.id));

            const pendingOptimistic = prev.filter((l) => 
              (recentlyAddedLoanIdsRef.current.has(l.id) || activePendingOpIds.has(l.id)) && 
              !loanTombstones.has(l.id) && 
              !pendingDeletedLoanIdsRef.current.has(l.id)
            );
            const defaultAcc = accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid || null;
            const merged = dedupeById([
              ...pendingOptimistic.filter((p) => !serverIds.has(p.id)),
              ...mappedLoans.map((ml) => {
                const existing = prevMap.get(ml.id);
                return {
                  ...existing,
                  ...ml,
                  accountId: ml.accountId || existing?.accountId || defaultAcc,
                };
              }),
            ]);

            // Ensure chronological ordering (most recent first) across both lent and borrowed
            merged.sort((a, b) => {
              const timeA = new Date(a.date || (a as any).createdAt || 0).getTime();
              const timeB = new Date(b.date || (b as any).createdAt || 0).getTime();
              if (timeB !== timeA) return timeB - timeA;
              const createdA = new Date((a as any).createdAt || 0).getTime();
              const createdB = new Date((b as any).createdAt || 0).getTime();
              return createdB - createdA;
            });

            localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(merged));
            return merged;
          });
        }

        // Category Budgets from DB / Cache
        if (data.budgets && Array.isArray(data.budgets)) {
          const mappedBudgets: BudgetLimit[] = data.budgets
            .filter((b: any) => !budgetTombstones.has((b.category || '').toLowerCase()))
            .map((b: any) => ({
              category: (b.category === 'General' || !b.category) ? 'Groceries' : b.category,
              limit: Number(b.limit),
              period: b.period || 'monthly',
            }));
          setBudgets(mappedBudgets);
          localStorage.setItem(`finatle_budgets_${uid}`, JSON.stringify(mappedBudgets));
        }

        // Accounts from DB / Cache
        if (data.accounts && Array.isArray(data.accounts)) {
          const mappedAccounts: AccountItem[] = data.accounts
            .filter((a: any) => 
              !accTombstones.has(a.aid) && 
              !accTombstones.has(a.id) && 
              !pendingDeletedAccountIdsRef.current.has(a.aid) && 
              !pendingDeletedAccountIdsRef.current.has(a.id)
            )
            .map((a: any) => ({
              id: a.aid || a.id,
              aid: a.aid,
              name: a.name,
              type: a.type,
              balance: Number(a.balance ?? a.initialBalance ?? 0),
              initialBalance: Number(a.initialBalance ?? 0),
              color: a.color || '#3b82f6',
              accountNumber: a.accountNumber || undefined,
              institution: a.institution || undefined,
              isDefault: Boolean(a.isDefault),
              createdAt: a.createdAt,
              updatedAt: a.updatedAt,
            }));

          setAccounts((prev) => {
            const pendingOptimistic = prev.filter((a) => 
              (a.id.startsWith('temp-') || (a.aid && a.aid.startsWith('temp-'))) && 
              !accTombstones.has(a.id) && 
              (!a.aid || !accTombstones.has(a.aid)) &&
              !pendingDeletedAccountIdsRef.current.has(a.id)
            );
            const serverIds = new Set(mappedAccounts.map((a) => a.id || a.aid));
            const merged = [...pendingOptimistic.filter((p) => !serverIds.has(p.id)), ...mappedAccounts];
            saveStoredAccounts(merged, uid);
            return merged;
          });
        }
      }
    } catch {
      // Backend unavailable or offline - cached state remains active
    }
  };

  const handleAuthSuccess = (authUser: any, authToken: string) => {
    const uid = authUser?.uid || 'default';
    setUser(authUser);
    setToken(authToken);
    setSelectedAccountId('ALL');
    localStorage.setItem('token', authToken);
    localStorage.setItem('user', JSON.stringify(authUser));
    localStorage.setItem('finatle_selected_account', 'ALL');
    localStorage.setItem(`finatle_selected_account_${uid}`, 'ALL');

    // Instantly hydrate cached records for this user if available
    const cachedTx = localStorage.getItem(`finatle_cache_tx_${uid}`);
    if (cachedTx) {
      try {
        setTransactions(sortTransactionsDesc(JSON.parse(cachedTx)));
      } catch {}
    }
    const cachedLoans = localStorage.getItem(`finatle_cache_loans_${uid}`);
    if (cachedLoans) {
      try {
        setLoans(JSON.parse(cachedLoans));
      } catch {}
    }
    const cachedAccounts = getStoredAccounts(uid);
    if (cachedAccounts && cachedAccounts.length > 0) {
      setAccounts(cachedAccounts);
    }

    fetchUserData(authToken);
  };

  // Keep URL hash and localStorage in sync with active tab
  useEffect(() => {
    localStorage.setItem('finatle_active_tab', currentTab);
    const expectedHash = `#/${currentTab}`;
    if (window.location.hash !== expectedHash) {
      window.history.replaceState(null, '', expectedHash);
    }
  }, [currentTab]);

  // Listen for browser back / forward buttons
  useEffect(() => {
    const handleLocationChange = () => {
      const tab = parseTabFromUrl();
      if (tab && tab !== currentTab) {
        setCurrentTab(tab);
        setMobileNav(tabToMobileNav(tab));
      }
    };
    window.addEventListener('hashchange', handleLocationChange);
    window.addEventListener('popstate', handleLocationChange);
    return () => {
      window.removeEventListener('hashchange', handleLocationChange);
      window.removeEventListener('popstate', handleLocationChange);
    };
  }, [currentTab]);

  // Scroll to top on tab / section transition
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const selectors = ['.main-content', '.page-container', '.mobile-view-wrapper', '.mobile-app-shell', '#root'];
    selectors.forEach((sel) => {
      const el = document.querySelector(sel);
      if (el) el.scrollTop = 0;
    });
  }, [currentTab]);

  const scrollToTop = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const selectors = ['.main-content', '.page-container', '.mobile-view-wrapper', '.mobile-app-shell', '#root'];
    selectors.forEach((sel) => {
      const el = document.querySelector(sel);
      if (el) el.scrollTop = 0;
    });
  }, []);

  const handleSelectTab = useCallback((tab: TabType) => {
    setCurrentTab(tab);
    setMobileNav(tabToMobileNav(tab));
    scrollToTop();
  }, [scrollToTop]);

  const handleSelectMobileNav = useCallback((nav: string) => {
    setMobileNav(nav);
    setCurrentTab(mobileNavToTab(nav));
    scrollToTop();
  }, [scrollToTop]);

  const handleOpenSettings = useCallback(() => {
    setCurrentTab('settings');
    setMobileNav('settings');
    scrollToTop();
  }, [scrollToTop]);

  const handleLogout = useCallback(() => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('finatle_active_tab');
    localStorage.removeItem('finatle_selected_account');
    if (user?.uid) {
      localStorage.removeItem(`finatle_selected_account_${user.uid}`);
    }
    setUser(null);
    setToken(null);
    setSelectedAccountId('ALL');
    setAccounts(DEFAULT_ACCOUNTS);
    setTransactions([]);
    setLoans([]);
    setBudgets([]);
    setCurrentTab('dashboard');
    setMobileNav('home');
    scrollToTop();
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [user?.uid, scrollToTop]);

  const saveBudget = useCallback(async (budget: BudgetLimit) => {
    const updatedCategory = (budget.category === 'General' || !budget.category) ? 'Groceries' : budget.category;
    const cleanBudget = { ...budget, category: updatedCategory };

    setBudgets((previous) => {
      const filtered = previous.filter((item) => item.category.toLowerCase() !== cleanBudget.category.toLowerCase());
      const next = [...filtered, cleanBudget];
      const storageKey = user?.uid ? `finatle_budgets_${user.uid}` : 'finatle_budgets_local';
      localStorage.setItem(storageKey, JSON.stringify(next));
      localStorage.setItem('finatle_budgets_local', JSON.stringify(next));
      return next;
    });

    if (token) {
      try {
        await apiFetch('/api/finance/budgets', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            category: cleanBudget.category,
            limit: cleanBudget.limit,
            period: cleanBudget.period || 'monthly',
          }),
        });
      } catch (err) {
        console.warn('[Budget] Failed to sync budget to database:', err);
      }
    }
  }, [user?.uid, token]);

  const deleteBudget = useCallback(async (category: string) => {
    const targetCategory = (category === 'General' || !category) ? 'Groceries' : category;
    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');

    addPersistentTombstone('budget', targetCategory.toLowerCase(), uid);
    addPendingOperation(uid, {
      id: `budget-${targetCategory.toLowerCase()}`,
      type: 'DELETE_BUDGET',
      url: `/api/finance/budgets/${encodeURIComponent(targetCategory)}`,
      method: 'DELETE',
      timestamp: Date.now(),
    });

    setBudgets((previous) => {
      const next = previous.filter((item) => item.category.toLowerCase() !== targetCategory.toLowerCase());
      const storageKey = user?.uid ? `finatle_budgets_${user.uid}` : 'finatle_budgets_local';
      localStorage.setItem(storageKey, JSON.stringify(next));
      localStorage.setItem('finatle_budgets_local', JSON.stringify(next));
      return next;
    });

    if (token) {
      try {
        await apiFetch(`/api/finance/budgets/${encodeURIComponent(targetCategory)}`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        removePendingOperation(uid, `budget-${targetCategory.toLowerCase()}`);
      } catch (err) {
        console.warn('[Budget] Failed to delete budget from database:', err);
      }
    }
  }, [user?.uid, token]);

  const handleOpenAddAccount = useCallback(() => {
    setEditingAccount(null);
    setIsAddAccountOpen(true);
  }, []);

  const handleEditAccount = useCallback((acc: AccountItem) => {
    setEditingAccount(acc);
    setIsAddAccountOpen(true);
  }, []);

  const handleCloseAccountModal = useCallback(() => {
    setIsAddAccountOpen(false);
    setEditingAccount(null);
  }, []);

  const handleSaveAccount = useCallback(async (account: AccountItem) => {
    const isEdit = accounts.some((a) => (a.aid && a.aid === account.id) || a.id === account.id || (account.aid && a.aid === account.aid));
    const targetId = account.aid || account.id;

    if (token) {
      try {
        const endpoint = isEdit ? `/api/finance/accounts/${targetId}` : '/api/finance/accounts';
        const method = isEdit ? 'PUT' : 'POST';
        const res = await apiFetch(endpoint, {
          method,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            name: account.name,
            type: account.type,
            initialBalance: account.initialBalance,
            accountNumber: account.accountNumber,
            institution: account.institution,
            color: account.color,
            isDefault: account.isDefault,
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || data.error || 'Failed to save account');
        }
        await fetchUserData(token);
        showToast(isEdit ? 'Account updated!' : 'Account created!', 'success');
      } catch (err: any) {
        showToast(err.message || 'Failed to save account', 'error');
      }
    } else {
      // Local state fallback
      setAccounts((prev) => {
        let updated: AccountItem[];
        if (isEdit) {
          updated = prev.map((a) => (a.id === account.id || a.aid === account.id ? { ...a, ...account } : a));
        } else {
          updated = [...prev, { ...account, balance: account.initialBalance }];
        }
        if (account.isDefault) {
          updated = updated.map((a) => ({
            ...a,
            isDefault: (a.id === account.id || a.aid === account.id),
          }));
        }
        const uid = user?.uid || null;
        saveStoredAccounts(updated, uid);
        return updated;
      });
      showToast(isEdit ? 'Account updated!' : 'Account created!', 'success');
    }
  }, [accounts, token, user?.uid, showToast]);

  const handleDeleteAccount = useCallback(async (accountId: string) => {
    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
    const targetAcc = accounts.find((a) => a.id === accountId || a.aid === accountId);
    if (accounts.length <= 1) {
      showToast('Cannot delete your only account', 'error');
      return;
    }

    addPersistentTombstone('account', accountId, uid);
    addPendingOperation(uid, {
      id: accountId,
      type: 'DELETE_ACCOUNT',
      url: `/api/finance/accounts/${accountId}`,
      method: 'DELETE',
      timestamp: Date.now(),
    });
    pendingDeletedAccountIdsRef.current.add(accountId);

    setAccounts((prev) => {
      const updated = prev.filter((a) => a.id !== accountId && a.aid !== accountId);
      if (updated.length > 0 && !updated.some((a) => a.isDefault)) {
        updated[0].isDefault = true;
      }
      saveStoredAccounts(updated, uid);
      return updated;
    });

    if (token) {
      try {
        const res = await apiFetch(`/api/finance/accounts/${accountId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || data.error || 'Failed to delete account');
        }
        removePendingOperation(uid, accountId);
        await fetchUserData(token);
        showToast('Account deleted', 'success');
      } catch (err: any) {
        removePersistentTombstone('account', accountId, uid);
        removePendingOperation(uid, accountId);
        pendingDeletedAccountIdsRef.current.delete(accountId);
        if (targetAcc) {
          setAccounts((prev) => prev.some((a) => a.id === targetAcc.id || a.aid === targetAcc.id) ? prev : [...prev, targetAcc]);
        }
        showToast(err.message || 'Failed to delete account', 'error');
      }
    } else {
      removePendingOperation(uid, accountId);
      showToast('Account deleted', 'success');
    }
  }, [accounts, token, user?.uid, showToast]);

  const handleAddRecordSuccess = useCallback(async (payload?: { kind: string; apiPayload?: any; optimisticData?: any; splitData?: any }) => {
    if (!payload) {
      if (token) await fetchUserData(token);
      return;
    }

    const { kind, apiPayload, optimisticData, splitData } = payload;
    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');

    if (kind === 'split' && splitData) {
      const { userShareTransaction, lentEntries } = splitData;

      // 1. Add split transaction for the user
      if (userShareTransaction) {
        const txAccountId = userShareTransaction.optimisticData.accountId || userShareTransaction.apiPayload?.accountId;
        const optWithAccount: TransactionItem = {
          ...userShareTransaction.optimisticData,
          accountId: txAccountId,
        };

        setTransactions((prev) => {
          const updated = sortTransactionsDesc([optWithAccount, ...prev]);
          localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
          return updated;
        });

        if (txAccountId) {
          const delta = -Number(userShareTransaction.optimisticData.amount);
          setAccounts((prev) => prev.map((a) => (a.aid === txAccountId || a.id === txAccountId) ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + delta } : a));
        }

        if (token) {
          const splitTxPayload = {
            ...userShareTransaction.apiPayload,
            clientRequestId: userShareTransaction.apiPayload?.clientRequestId || `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          };
          recentlyAddedTxIdsRef.current.add(optWithAccount.id);
          addPendingOperation(uid, {
            id: optWithAccount.id,
            type: 'CREATE_TX',
            url: '/api/finance/transactions',
            method: 'POST',
            payload: splitTxPayload,
            tempId: optWithAccount.id,
            clientRequestId: splitTxPayload.clientRequestId,
            timestamp: Date.now(),
          });
          apiFetch('/api/finance/transactions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(splitTxPayload),
            keepalive: true,
          })
            .then(async (res) => {
              if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw new Error(errData.message || errData.error || 'Failed to save transaction');
              }
              removePendingOperation(uid, optWithAccount.id);
              const data = await res.json();
              const realTxId = data.transaction?.tid || data.transaction?.id || userShareTransaction.optimisticData.id;
              tempIdToRealIdMap.current.set(optWithAccount.id, realTxId);
              recentlyAddedTxIdsRef.current.add(realTxId);
              setTransactions((prev) => {
                const currentTx = prev.find((t) => t.id === userShareTransaction.optimisticData.id);
                const existingItems = currentTx?.items || userShareTransaction.optimisticData.items || [];
                const realItem: TransactionItem = {
                  id: realTxId,
                  name: data.transaction?.description || userShareTransaction.optimisticData.name,
                  category: data.transaction?.category || userShareTransaction.optimisticData.category,
                  date: data.transaction?.occurredAt ? new Date(data.transaction.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : userShareTransaction.optimisticData.date,
                  occurredAt: data.transaction?.occurredAt || userShareTransaction.optimisticData.occurredAt,
                  createdAt: data.transaction?.createdAt || userShareTransaction.optimisticData.createdAt,
                  amount: Number(data.transaction?.amount ?? userShareTransaction.optimisticData.amount),
                  ...(userShareTransaction.optimisticData.personalAmount !== undefined
                    ? { personalAmount: userShareTransaction.optimisticData.personalAmount }
                    : {}),
                  ...(userShareTransaction.optimisticData.splitLentAmount !== undefined
                    ? { splitLentAmount: userShareTransaction.optimisticData.splitLentAmount }
                    : {}),
                  type: data.transaction?.type || userShareTransaction.optimisticData.type,
                  accountId: data.transaction?.accountId || txAccountId,
                  items: existingItems,
                };
                const updated = sortTransactionsDesc(dedupeById(prev.map((t) => (t.id === userShareTransaction.optimisticData.id ? realItem : t))));
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
              fetchUserData(token, false);
            })
            .catch((err) => {
              if (pageUnloadingRef.current) return;
              removePendingOperation(uid, optWithAccount.id);
              recentlyAddedTxIdsRef.current.delete(optWithAccount.id);
              console.error('[Optimistic] Split user share transaction failed:', err);
              setTransactions((prev) => {
                const updated = prev.filter((t) => t.id !== userShareTransaction.optimisticData.id);
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
              if (txAccountId) {
                const delta = Number(userShareTransaction.optimisticData.amount);
                setAccounts((prev) => prev.map((a) => (a.aid === txAccountId || a.id === txAccountId) ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + delta } : a));
              }
              showToast(err.message || 'Failed to save split transaction. Reverted.', 'error');
            });
        }
      }

      // 2. Add each individual friend lent entry optimistically to loans
      if (lentEntries && Array.isArray(lentEntries) && lentEntries.length > 0) {
        const optimisticLoans = lentEntries.map((e: any) => e.optimisticData as LoanItem);
        setLoans((prev) => {
          const updated = [...optimisticLoans, ...prev];
          localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
          return updated;
        });

        if (token) {
          Promise.all(
            lentEntries.map((e: any) =>
              apiFetch('/api/finance/lent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify(e.apiPayload),
              })
                .then(async (res) => {
                  if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.message || errData.error || 'Failed to save lent record');
                  }
                  return res.json();
                })
                .then((data) => {
                  if (data.loan) {
                    const realLoanId = data.loan.lid || data.loan.bid || data.loan.id || e.optimisticData.id;
                    const fallbackAcc = (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;
                    const realLoan: LoanItem = {
                      id: realLoanId,
                      kind: 'lent',
                      personName: data.loan.personName,
                      title: `You lent to ${data.loan.personName}`,
                      subtext: data.loan.description || 'Split bill',
                      amount: Number(data.loan.amount),
                      paidAmount: Number(data.loan.paidAmount || 0),
                      status: data.loan.status || 'PENDING',
                      statusLabel: data.loan.status === 'PAID' ? 'Settled' : 'Yet to receive',
                      date: data.loan.lentAt ? new Date(data.loan.lentAt).toISOString() : new Date().toISOString(),
                      dueDate: data.loan.dueAt ? new Date(data.loan.dueAt).toISOString() : undefined,
                      accountId: data.loan.accountId || e.optimisticData.accountId || fallbackAcc,
                      isSplit: true,
                    };
                    setLoans((prev) => {
                      const updated = prev.map((l) => (l.id === e.optimisticData.id ? realLoan : l));
                      localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                      return updated;
                    });
                  }
                })
            )
          )
            .then(() => {
              if (token) fetchUserData(token, true);
            })
            .catch((err) => {
              console.error('[Optimistic] Split friends loan save error:', err);
              if (token) fetchUserData(token, false);
              showToast(err.message || 'Failed to save lent records.', 'error');
            });
        }
      }
      return;
    }

    if (kind === 'transaction' && optimisticData) {
      const txAccountId = optimisticData.accountId || apiPayload?.accountId;
      const optWithAccount: TransactionItem = {
        ...optimisticData,
        accountId: txAccountId,
      };

      recentlyAddedTxIdsRef.current.add(optWithAccount.id);
      setTransactions((prev) => {
        const updated = sortTransactionsDesc([optWithAccount, ...prev]);
        localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
        return updated;
      });

      if (txAccountId) {
        const delta = optimisticData.type === 'INCOME' ? Number(optimisticData.amount) : -Number(optimisticData.amount);
        setAccounts((prev) => prev.map((a) => (a.aid === txAccountId || a.id === txAccountId) ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + delta } : a));
      }

      if (token && apiPayload) {
        const txPayload = {
          ...apiPayload,
          clientRequestId: apiPayload.clientRequestId || `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        };
        addPendingOperation(uid, {
          id: optimisticData.id,
          type: 'CREATE_TX',
          url: '/api/finance/transactions',
          method: 'POST',
          payload: txPayload,
          tempId: optimisticData.id,
          clientRequestId: txPayload.clientRequestId,
          timestamp: Date.now(),
        });
        apiFetch('/api/finance/transactions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(txPayload),
          keepalive: true,
        })
          .then(async (res) => {
            if (!res.ok) {
              const errData = await res.json().catch(() => ({}));
              throw new Error(errData.message || errData.error || 'Unable to save transaction.');
            }
            removePendingOperation(uid, optimisticData.id);
            const data = await res.json();
            if (data.transaction) {
              const realTxId = data.transaction.tid || data.transaction.id || optimisticData.id;
              tempIdToRealIdMap.current.set(optimisticData.id, realTxId);
              recentlyAddedTxIdsRef.current.add(realTxId);

              setTransactions((prev) => {
                const currentTx = prev.find((t) => t.id === optimisticData.id);
                const localEdit = locallyModifiedTxRef.current.get(optimisticData.id);

                // If user edited this transaction on dashboard while creation was in-flight, local edit MUST WIN!
                const effectiveName = localEdit?.tx.name || currentTx?.name || cleanSplitText(data.transaction.description) || data.transaction.category || 'Transaction';
                const effectiveAmount = localEdit?.tx.amount ?? currentTx?.amount ?? Number(data.transaction.amount);
                const effectiveCategory = localEdit?.tx.category || currentTx?.category || data.transaction.category || 'Groceries';
                const existingItems = localEdit?.tx.items || currentTx?.items || optimisticData.items || [];

                const finalItems = existingItems.length > 0 ? existingItems : (Array.isArray(data.transaction.items) && data.transaction.items.length > 0 ? data.transaction.items.map((it: any) => ({
                  id: it.id,
                  name: it.name,
                  price: Number(it.price) || 0,
                  quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
                })) : []);

                const realItem: TransactionItem = {
                  id: realTxId,
                  name: effectiveName,
                  category: (effectiveCategory === 'General' || !effectiveCategory) ? 'Groceries' : effectiveCategory,
                  date: new Date(data.transaction.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                  occurredAt: data.transaction.occurredAt,
                  createdAt: data.transaction.createdAt || currentTx?.createdAt || optimisticData.createdAt,
                  amount: effectiveAmount,
                  type: data.transaction.type,
                  accountId: data.transaction.accountId || txAccountId,
                  items: finalItems,
                };

                // Register under real ID so background sync and cache cannot revert local edits
                locallyModifiedTxRef.current.set(realTxId, { tx: realItem, timestamp: Date.now() });

                // If user modified this transaction while creation was in flight, push updates to DB
                if (localEdit || (currentTx && (currentTx.name !== optimisticData.name || currentTx.amount !== optimisticData.amount || (currentTx.items && currentTx.items.length > 0)))) {
                  apiFetch(`/api/finance/transactions/${realTxId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    body: JSON.stringify({
                      type: realItem.type,
                      amount: realItem.amount,
                      description: realItem.name,
                      category: realItem.category,
                      accountId: realItem.accountId,
                      items: realItem.items,
                      occurredAt: (realItem as any).occurredAt || undefined,
                    }),
                  }).catch(() => {});
                }

                const updated = sortTransactionsDesc(dedupeById(prev.map((t) => (t.id === optimisticData.id ? realItem : t))));
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
            }
            fetchUserData(token, false);
          })
          .catch((err) => {
            if (pageUnloadingRef.current) return;
            removePendingOperation(uid, optimisticData.id);
            console.error('[Optimistic] Add transaction failed, reverting:', err);
            recentlyAddedTxIdsRef.current.delete(optimisticData.id);
            setTransactions((prev) => {
              const updated = prev.filter((t) => t.id !== optimisticData.id);
              localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
              return updated;
            });
            if (txAccountId) {
              const delta = optimisticData.type === 'INCOME' ? -Number(optimisticData.amount) : Number(optimisticData.amount);
              setAccounts((prev) => prev.map((a) => (a.aid === txAccountId || a.id === txAccountId) ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + delta } : a));
            }
            showToast(err.message || 'Unable to save transaction. Reverted.', 'error');
          });
      }
    } else if ((kind === 'lent' || kind === 'borrowed') && optimisticData) {
      recentlyAddedLoanIdsRef.current.add(optimisticData.id);
      setLoans((prev) => {
        const updated = [optimisticData as LoanItem, ...prev];
        updated.sort((a, b) => {
          const timeA = new Date(a.date || (a as any).createdAt || 0).getTime();
          const timeB = new Date(b.date || (b as any).createdAt || 0).getTime();
          if (timeB !== timeA) return timeB - timeA;
          const createdA = new Date((a as any).createdAt || 0).getTime();
          const createdB = new Date((b as any).createdAt || 0).getTime();
          return createdB - createdA;
        });
        localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
        return updated;
      });

      if (token && apiPayload) {
        const endpoint = kind === 'borrowed' ? '/api/finance/borrowed' : '/api/finance/lent';
        const loanPayload = {
          ...apiPayload,
          clientRequestId: apiPayload.clientRequestId || `loan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        };
        addPendingOperation(uid, {
          id: optimisticData.id,
          type: 'CREATE_LOAN',
          url: endpoint,
          method: 'POST',
          payload: loanPayload,
          tempId: optimisticData.id,
          clientRequestId: loanPayload.clientRequestId,
          timestamp: Date.now(),
        });
        apiFetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(loanPayload),
          keepalive: true,
        })
          .then(async (res) => {
            if (!res.ok) {
              const errData = await res.json().catch(() => ({}));
              throw new Error(errData.message || errData.error || 'Unable to save loan.');
            }
            removePendingOperation(uid, optimisticData.id);
            const data = await res.json();
            if (data.loan) {
              const realLoanId = data.loan.lid || data.loan.bid || data.loan.id || optimisticData.id;
              recentlyAddedLoanIdsRef.current.add(realLoanId);
              const fallbackAcc = (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;
              const realItem: LoanItem = {
                id: realLoanId,
                kind,
                personName: data.loan.personName,
                title: kind === 'lent' ? `You lent to ${data.loan.personName}` : `You borrowed from ${data.loan.personName}`,
                subtext: data.loan.description || 'Personal loan',
                amount: Number(data.loan.amount),
                paidAmount: Number(data.loan.paidAmount || 0),
                status: data.loan.status || 'PENDING',
                statusLabel: data.loan.status === 'PAID' ? 'Settled' : kind === 'lent' ? 'Yet to receive' : 'Yet to pay',
                date: data.loan.lentAt ? new Date(data.loan.lentAt).toISOString() : data.loan.borrowedAt ? new Date(data.loan.borrowedAt).toISOString() : new Date().toISOString(),
                dueDate: data.loan.dueAt ? new Date(data.loan.dueAt).toISOString() : undefined,
                accountId: data.loan.accountId || (optimisticData as any).accountId || fallbackAcc,
              };
              setLoans((prev) => {
                const updated = dedupeById(prev.map((l) => (l.id === optimisticData.id ? realItem : l)));
                localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                return updated;
              });
            }
            fetchUserData(token, false);
          })
          .catch((err) => {
            if (pageUnloadingRef.current) return;
            removePendingOperation(uid, optimisticData.id);
            console.error('[Optimistic] Add loan failed, reverting:', err);
            recentlyAddedLoanIdsRef.current.delete(optimisticData.id);
            setLoans((prev) => {
              const updated = prev.filter((l) => l.id !== optimisticData.id);
              localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
              return updated;
            });
            showToast(err.message || 'Unable to save loan. Reverted.', 'error');
          });
      }
    }
  }, [token, user?.uid, showToast]);

  const handleTransactionSuccess = useCallback(async (action?: EditTransactionAction) => {
    if (!action) {
      if (token) await fetchUserData(token, false);
      return;
    }

    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
    const prevTransactions = transactions;
    const prevLoans = loans;
    const prevAccounts = accounts;

    if (action.type === 'delete' && action.originalId) {
      const deleteId = action.originalId;
      addPersistentTombstone('tx', deleteId, uid);
      addPendingOperation(uid, {
        id: deleteId,
        type: 'DELETE_TX',
        url: `/api/finance/transactions/${deleteId}`,
        method: 'DELETE',
        timestamp: Date.now(),
      });
      pendingDeletedTxIdsRef.current.add(deleteId);
      const targetTx = transactions.find((t) => t.id === deleteId);

      setTransactions((prev) => {
        const updated = prev.filter((t) => t.id !== deleteId);
        localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
        return updated;
      });

      if (token) {
        apiFetch(`/api/finance/transactions/${deleteId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        })
          .then(async (res) => {
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.message || data.error || 'Failed to delete transaction.');
            }
            removePendingOperation(uid, deleteId);
            fetchUserData(token, false);
          })
          .catch((err) => {
            console.error('[Optimistic] Delete transaction failed, reverting:', err);
            removePersistentTombstone('tx', deleteId, uid);
            removePendingOperation(uid, deleteId);
            pendingDeletedTxIdsRef.current.delete(deleteId);
            if (targetTx) {
              setTransactions((prev) => prev.some((t) => t.id === targetTx.id) ? prev : [targetTx, ...prev]);
            }
            showToast(err.message || 'Failed to delete transaction. Reverted.', 'error');
          });
      } else {
        removePendingOperation(uid, deleteId);
      }
    } else if (action.type === 'update' && action.data && action.originalId) {
      const updatedData = action.data;
      const targetId = action.originalId;

      // Lock in pending edited and locally modified map so local dashboard edit ALWAYS wins over any background sync/cache
      pendingEditedTxRef.current.set(targetId, updatedData);
      locallyModifiedTxRef.current.set(targetId, { tx: updatedData, timestamp: Date.now() });

      // If this targetId is a temp ID that was already mapped to a real DB id, also register under the real DB id
      const mappedRealId = tempIdToRealIdMap.current.get(targetId);
      if (mappedRealId) {
        pendingEditedTxRef.current.set(mappedRealId, { ...updatedData, id: mappedRealId });
        locallyModifiedTxRef.current.set(mappedRealId, { tx: { ...updatedData, id: mappedRealId }, timestamp: Date.now() });
      }

      const oldTx = prevTransactions.find((t) => t.id === targetId || (mappedRealId && t.id === mappedRealId));

      // Instant local state update (0ms reflection)
      setTransactions((prev) => {
        const updated = sortTransactionsDesc(prev.map((t) => {
          if (t.id === targetId || (mappedRealId && t.id === mappedRealId)) {
            return { ...updatedData, id: t.id };
          }
          return t;
        }));
        localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
        return updated;
      });

      // Instant local account balance recalculation
      if (oldTx) {
        const oldImpact = oldTx.type === 'INCOME' ? Number(oldTx.amount) : -Number(oldTx.amount);
        const newImpact = updatedData.type === 'INCOME' ? Number(updatedData.amount) : -Number(updatedData.amount);
        const oldAccId = oldTx.accountId;
        const newAccId = updatedData.accountId;

        setAccounts((prev) => {
          const updated = prev.map((a) => {
            const accId = a.aid || a.id;
            if (oldAccId === newAccId && accId === oldAccId) {
              return { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + (newImpact - oldImpact) };
            }
            if (accId === oldAccId) {
              return { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) - oldImpact };
            }
            if (accId === newAccId) {
              return { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + newImpact };
            }
            return a;
          });
          localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(updated));
          return updated;
        });
      }

      if (token) {
        const effectiveApiId = mappedRealId || targetId;
        apiFetch(`/api/finance/transactions/${effectiveApiId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            type: updatedData.type,
            amount: updatedData.amount,
            description: updatedData.name,
            category: updatedData.category,
            accountId: updatedData.accountId,
            items: updatedData.items,
            occurredAt: (updatedData as any).occurredAt || undefined,
          }),
        })
          .then(async (res) => {
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.message || data.error || 'Failed to update transaction.');
            }
            const resData = await res.json().catch(() => ({}));
            const serverTx = resData.transaction || resData;

            if (serverTx && (serverTx.tid || serverTx.id)) {
              const realId = serverTx.tid || serverTx.id;
              tempIdToRealIdMap.current.set(targetId, realId);

              const serverItems = Array.isArray(serverTx.items) && serverTx.items.length > 0
                ? serverTx.items.map((it: any) => ({
                    id: it.id,
                    name: it.name,
                    price: Number(it.price) || 0,
                    quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
                  }))
                : (updatedData.items || []);

              const finalTx: TransactionItem = {
                ...updatedData,
                id: realId,
                name: updatedData.name, // Local dashboard edit is PRIMARY
                occurredAt: serverTx.occurredAt || updatedData.occurredAt,
                createdAt: serverTx.createdAt || updatedData.createdAt,
                items: serverItems,
              };

              locallyModifiedTxRef.current.set(realId, { tx: finalTx, timestamp: Date.now() });

              setTransactions((prev) => {
                const updated = sortTransactionsDesc(prev.map((t) => {
                  if (t.id === targetId || t.id === realId) {
                    return finalTx;
                  }
                  return t;
                }));
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
            }

            // NOTE: Do NOT call fetchUserData() immediately here.
            // The dashboard state already has the updated transaction and accurate account balance.
            // Calling fetchUserData immediately triggers a race condition against Redis/memory caches.
            pendingEditedTxRef.current.delete(targetId);
            if (serverTx?.tid && serverTx.tid !== targetId) {
              pendingEditedTxRef.current.delete(serverTx.tid);
            }
          })
          .catch((err) => {
            console.error('[Optimistic] Update transaction failed, reverting:', err);
            pendingEditedTxRef.current.delete(targetId);
            locallyModifiedTxRef.current.delete(targetId);
            setTransactions(prevTransactions);
            setAccounts(prevAccounts);
            localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(prevTransactions));
            localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(prevAccounts));
            showToast(err.message || 'Failed to update transaction. Reverted.', 'error');
          });
      }
    } else if (action.type === 'convert_to_loan' && action.originalId && action.loanData) {
      const { kind, apiPayload, optimisticData } = action.loanData;
      // 1. Remove from transactions optimistically
      setTransactions((prev) => {
        const updated = prev.filter((t) => t.id !== action.originalId);
        localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
        return updated;
      });
      // 2. Add to loans optimistically
      setLoans((prev) => {
        const updated = [optimisticData, ...prev];
        localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
        return updated;
      });

      if (token) {
        const endpoint = kind === 'borrowed' ? '/api/finance/borrowed' : '/api/finance/lent';
        Promise.all([
          apiFetch(`/api/finance/transactions/${action.originalId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          }),
          apiFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(apiPayload),
          }),
        ])
          .then(async ([, createRes]) => {
            if (!createRes.ok) {
              const errData = await createRes.json().catch(() => ({}));
              throw new Error(errData.message || errData.error || 'Failed to create loan record');
            }
            const data = await createRes.json();
            if (data.loan) {
              const realLoanId = data.loan.lid || data.loan.bid || data.loan.id || optimisticData.id;
              const fallbackAcc = (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;
              const realItem: LoanItem = {
                ...optimisticData,
                id: realLoanId,
                accountId: data.loan.accountId || optimisticData.accountId || fallbackAcc,
              };
              setLoans((prev) => {
                const updated = prev.map((l) => (l.id === optimisticData.id ? realItem : l));
                localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                return updated;
              });
            }
            fetchUserData(token, false);
            showToast(`Converted to ${kind === 'lent' ? 'Lent' : 'Borrowed'} record!`, 'success');
          })
          .catch((err) => {
            console.error('[Convert to loan failed]:', err);
            setTransactions(prevTransactions);
            setLoans(prevLoans);
            localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(prevTransactions));
            localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(prevLoans));
            showToast(err.message || 'Failed to convert transaction.', 'error');
          });
      } else {
        showToast(`Converted to ${kind === 'lent' ? 'Lent' : 'Borrowed'} record!`, 'success');
      }
    } else if (action.type === 'convert_to_split' && action.originalId && action.splitData) {
      const { userShareTransaction, lentEntries } = action.splitData;

      // 1. Update user share in transactions optimistically
      if (userShareTransaction) {
        setTransactions((prev) => {
          const updated = prev.map((t) => (t.id === action.originalId ? userShareTransaction.optimisticData : t));
          localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
          return updated;
        });

        if (token) {
          apiFetch(`/api/finance/transactions/${action.originalId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(userShareTransaction.apiPayload),
          }).catch((err) => console.error('[Split update transaction share failed]:', err));
        }
      } else {
        // No user share left (100% split to friends)
        setTransactions((prev) => {
          const updated = prev.filter((t) => t.id !== action.originalId);
          localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
          return updated;
        });

        if (token) {
          apiFetch(`/api/finance/transactions/${action.originalId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          }).catch((err) => console.error('[Split delete full transaction failed]:', err));
        }
      }

      // 2. Add friends' shares to loans optimistically
      if (lentEntries && lentEntries.length > 0) {
        const optimisticLoans = lentEntries.map((e) => e.optimisticData);
        setLoans((prev) => {
          const updated = [...optimisticLoans, ...prev];
          localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
          return updated;
        });

        if (token) {
          Promise.all(
            lentEntries.map((e) =>
              apiFetch('/api/finance/lent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify(e.apiPayload),
              })
                .then(async (res) => {
                  if (res.ok) {
                    const data = await res.json();
                    if (data.loan) {
                      const realLoanId = data.loan.lid || data.loan.bid || data.loan.id || e.optimisticData.id;
                      const fallbackAcc = (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;
                      const realItem: LoanItem = {
                        ...e.optimisticData,
                        id: realLoanId,
                        accountId: data.loan.accountId || e.optimisticData.accountId || fallbackAcc,
                        isSplit: true,
                      };
                      setLoans((prev) => {
                        const updated = prev.map((l) => (l.id === e.optimisticData.id ? realItem : l));
                        localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                        return updated;
                      });
                    }
                  }
                })
            )
          )
            .then(() => {
              if (token) fetchUserData(token, true);
            })
            .catch((err) => console.error('[Split create lent loans failed]:', err));
        }
      }

      showToast('Transaction split and recorded to loans!', 'success');
    }
  }, [token, user?.uid, transactions, loans, showToast]);

  const handleLoanSuccess = useCallback(async (action?: {
    type: 'update' | 'delete';
    data?: LoanItem;
    originalId?: string;
    apiPayload?: any;
    extraTransaction?: {
      optimisticData: TransactionItem;
      apiPayload: any;
    };
  }) => {
    if (!action) {
      if (token) await fetchUserData(token);
      return;
    }

    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
    const prevLoans = loans;

    if (action.type === 'delete' && action.originalId) {
      const deleteId = action.originalId;
      addPersistentTombstone('loan', deleteId, uid);
      const targetLoan = loans.find((l) => l.id === deleteId);
      if (targetLoan) {
        const endpoint = targetLoan.kind === 'borrowed'
          ? `/api/finance/borrowed/${deleteId}`
          : `/api/finance/lent/${deleteId}`;
        addPendingOperation(uid, {
          id: deleteId,
          type: 'DELETE_LOAN',
          url: endpoint,
          method: 'DELETE',
          timestamp: Date.now(),
        });
      }
      pendingDeletedLoanIdsRef.current.add(deleteId);

      setLoans((prev) => {
        const updated = prev.filter((l) => l.id !== deleteId);
        localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
        return updated;
      });

      if (token && targetLoan) {
        const endpoint = targetLoan.kind === 'borrowed'
          ? `/api/finance/borrowed/${deleteId}`
          : `/api/finance/lent/${deleteId}`;

        apiFetch(endpoint, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        })
          .then(async (res) => {
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.message || data.error || 'Failed to delete loan.');
            }
            removePendingOperation(uid, deleteId);
            fetchUserData(token, false);
          })
          .catch((err) => {
            console.error('[Optimistic] Delete loan failed, reverting:', err);
            removePersistentTombstone('loan', deleteId, uid);
            removePendingOperation(uid, deleteId);
            pendingDeletedLoanIdsRef.current.delete(deleteId);
            if (targetLoan) {
              setLoans((prev) => prev.some((l) => l.id === targetLoan.id) ? prev : [targetLoan, ...prev]);
            }
            showToast(err.message || 'Failed to delete loan. Reverted.', 'error');
          });
      } else {
        removePendingOperation(uid, deleteId);
      }
    } else if (action.type === 'update' && action.data && action.originalId) {
      const fallbackAccId = (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;
      const updatedData: LoanItem = {
        ...action.data,
        accountId: action.data.accountId || fallbackAccId,
      };
      setLoans((prev) => {
        const updated = prev.map((l) => (l.id === action.originalId ? updatedData : l));
        updated.sort((a, b) => {
          const timeA = new Date(a.date || (a as any).createdAt || 0).getTime();
          const timeB = new Date(b.date || (b as any).createdAt || 0).getTime();
          if (timeB !== timeA) return timeB - timeA;
          const createdA = new Date((a as any).createdAt || 0).getTime();
          const createdB = new Date((b as any).createdAt || 0).getTime();
          return createdB - createdA;
        });
        localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
        return updated;
      });

      // Handle settled income transaction optimistically
      let currentOptTx: TransactionItem | null = null;
      let currentTargetAccId: string | undefined = undefined;

      if (action.extraTransaction) {
        const extraTx = action.extraTransaction;
        currentTargetAccId = extraTx.optimisticData.accountId || (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts.find((a) => a.isDefault)?.id || accounts[0]?.aid || accounts[0]?.id;
        const optTx: TransactionItem = {
          ...extraTx.optimisticData,
          accountId: currentTargetAccId,
        };
        currentOptTx = optTx;

        recentlyAddedTxIdsRef.current.add(optTx.id);

        setTransactions((prev) => {
          const updated = sortTransactionsDesc([optTx, ...prev]);
          localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
          return updated;
        });

        if (currentTargetAccId) {
          const delta = optTx.type === 'EXPENSE' ? -Number(optTx.amount) : Number(optTx.amount);
          setAccounts((prev) => {
            const updated = prev.map((a) => (a.aid === currentTargetAccId || a.id === currentTargetAccId) ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + delta } : a);
            localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(updated));
            return updated;
          });
        }
      }

      if (token && action.apiPayload) {
        const endpoint = updatedData.kind === 'borrowed'
          ? `/api/finance/borrowed/${action.originalId}`
          : `/api/finance/lent/${action.originalId}`;

        apiFetch(endpoint, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(action.apiPayload),
        })
          .then(async (res) => {
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              throw new Error(data.message || data.error || 'Failed to update loan.');
            }
            const resData = await res.json().catch(() => ({}));
            if (resData.loan) {
              const returnedLoan = resData.loan;
              const realId = returnedLoan.lid || returnedLoan.bid || returnedLoan.id || action.originalId;
              recentlyAddedLoanIdsRef.current.add(realId);
              const finalLoan: LoanItem = {
                ...updatedData,
                id: realId,
                personName: returnedLoan.personName || updatedData.personName,
                amount: Number(returnedLoan.amount ?? updatedData.amount),
                paidAmount: Number(returnedLoan.paidAmount ?? updatedData.paidAmount ?? 0),
                status: returnedLoan.status || updatedData.status,
                statusLabel: returnedLoan.status === 'PAID' ? 'Settled' : returnedLoan.status === 'PARTIAL' ? `Part (₹${returnedLoan.paidAmount})` : updatedData.kind === 'lent' ? 'Yet to receive' : 'Yet to pay',
                date: returnedLoan.lentAt ? new Date(returnedLoan.lentAt).toISOString() : returnedLoan.borrowedAt ? new Date(returnedLoan.borrowedAt).toISOString() : updatedData.date,
                dueDate: returnedLoan.dueAt ? new Date(returnedLoan.dueAt).toISOString() : updatedData.dueDate,
                accountId: returnedLoan.accountId || updatedData.accountId || fallbackAccId,
              };
              setLoans((prev) => {
                const updated = prev.map((l) => (l.id === action.originalId || l.id === realId ? finalLoan : l));
                updated.sort((a, b) => {
                  const timeA = new Date(a.date || (a as any).createdAt || 0).getTime();
                  const timeB = new Date(b.date || (b as any).createdAt || 0).getTime();
                  if (timeB !== timeA) return timeB - timeA;
                  const createdA = new Date((a as any).createdAt || 0).getTime();
                  const createdB = new Date((b as any).createdAt || 0).getTime();
                  return createdB - createdA;
                });
                localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                return updated;
              });
            }

            // Sync the settled transaction created atomically by the server
            if (resData.transaction) {
              const serverTx = resData.transaction;
              const realTxId = serverTx.tid || serverTx.id;
              recentlyAddedTxIdsRef.current.add(realTxId);
              const optId = currentOptTx?.id;

              const isBorrowed = updatedData.kind === 'borrowed' || serverTx.type === 'EXPENSE';
              const realItem: TransactionItem = {
                id: realTxId,
                name: serverTx.description || updatedData.personName,
                category: serverTx.category || (isBorrowed ? 'Other' : 'Other (Paid Back)'),
                date: serverTx.occurredAt
                  ? new Date(serverTx.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                  : (currentOptTx?.date || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })),
                occurredAt: serverTx.occurredAt || currentOptTx?.occurredAt,
                createdAt: serverTx.createdAt || currentOptTx?.createdAt,
                amount: Number(serverTx.amount ?? (currentOptTx?.amount || 0)),
                type: serverTx.type || (isBorrowed ? 'EXPENSE' : 'INCOME'),
                accountId: serverTx.accountId || currentTargetAccId || fallbackAccId,
              };

              setTransactions((prev) => {
                let updated: TransactionItem[];
                if (optId && prev.some((t) => t.id === optId)) {
                  updated = prev.map((t) => (t.id === optId ? realItem : t));
                } else if (!prev.some((t) => t.id === realTxId)) {
                  updated = [realItem, ...prev];
                } else {
                  updated = prev;
                }
                const sortedUpdated = sortTransactionsDesc(updated);
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(sortedUpdated));
                return sortedUpdated;
              });
            }

            if (resData.account) {
              setAccounts((prev) => {
                const updated = prev.map((a) => (a.aid === resData.account.aid || a.id === resData.account.aid)
                  ? { ...a, balance: Number(resData.account.balance) }
                  : a
                );
                localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(updated));
                return updated;
              });
            }

            // Sync all financial data from server
            fetchUserData(token, true);

            return resData;
          })
          .catch((err) => {
            console.error('[Optimistic] Update loan failed, reverting:', err);
            setLoans(prevLoans);
            localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(prevLoans));
            if (currentOptTx) {
              const optId = currentOptTx.id;
              recentlyAddedTxIdsRef.current.delete(optId);
              setTransactions((prev) => {
                const updated = prev.filter((t) => t.id !== optId);
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
              if (currentTargetAccId) {
                const delta = -Number(currentOptTx.amount);
                setAccounts((prev) => {
                  const updated = prev.map((a) => (a.aid === currentTargetAccId || a.id === currentTargetAccId) ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + delta } : a);
                  localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(updated));
                  return updated;
                });
              }
            }
            showToast(err?.message || 'Failed to update loan. Reverted.', 'error');
            throw err;
          });
      }
    }
  }, [token, user?.uid, loans, accounts, selectedAccountId, showToast, fetchUserData]);

  const handleEditTransaction = useCallback((transaction: TransactionItem) => {
    setEditingTransaction(transaction);
  }, []);

  const handleEditLoan = useCallback((loan: LoanItem) => {
    setEditingLoan(loan);
  }, []);

  const handleSettleLoan = useCallback(async (loanId: string, currentStatus: LoanItem['status']) => {
    const isCurrentlyPaid = currentStatus === 'PAID';
    const nextStatus: LoanItem['status'] = isCurrentlyPaid ? 'PENDING' : 'PAID';
    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');

    const targetLoan = loans.find((item) => item.id === loanId);
    const prevLoans = loans;
    const prevTransactions = transactions;
    const prevAccounts = accounts;

    let tempTxId = null;
    let settledAmount = 0;
    let targetAccId: string | undefined = undefined;

    if (targetLoan && targetLoan.kind === 'lent' && nextStatus === 'PAID') {
      tempTxId = `temp-paid-back-${Date.now()}`;
      settledAmount = (targetLoan.amount - (targetLoan.paidAmount || 0)) > 0
        ? (targetLoan.amount - (targetLoan.paidAmount || 0))
        : targetLoan.amount;
      targetAccId = targetLoan.accountId || (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;
      const settleNowIso = new Date().toISOString();

      const optTx: TransactionItem = {
        id: tempTxId,
        name: targetLoan.personName,
        category: 'Other (Paid Back)',
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        occurredAt: settleNowIso,
        createdAt: settleNowIso,
        amount: settledAmount,
        type: 'INCOME',
        accountId: targetAccId,
      };

      recentlyAddedTxIdsRef.current.add(tempTxId);
      setTransactions((prev) => {
        const updated = sortTransactionsDesc([optTx, ...prev]);
        localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
        return updated;
      });

      if (targetAccId) {
        setAccounts((prev) => {
          const updated = prev.map((a) => (a.aid === targetAccId || a.id === targetAccId)
            ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) + settledAmount }
            : a
          );
          localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(updated));
          return updated;
        });
      }
    } else if (targetLoan && targetLoan.kind === 'borrowed' && nextStatus === 'PAID') {
      tempTxId = `temp-paid-back-${Date.now()}`;
      settledAmount = (targetLoan.amount - (targetLoan.paidAmount || 0)) > 0
        ? (targetLoan.amount - (targetLoan.paidAmount || 0))
        : targetLoan.amount;
      targetAccId = targetLoan.accountId || (selectedAccountId !== 'ALL' ? selectedAccountId : undefined) || accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;
      const settleNowIso = new Date().toISOString();

      const optTx: TransactionItem = {
        id: tempTxId,
        name: targetLoan.personName,
        category: 'Other',
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
        occurredAt: settleNowIso,
        createdAt: settleNowIso,
        amount: settledAmount,
        type: 'EXPENSE',
        accountId: targetAccId,
      };

      recentlyAddedTxIdsRef.current.add(tempTxId);
      setTransactions((prev) => {
        const updated = sortTransactionsDesc([optTx, ...prev]);
        localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
        return updated;
      });

      if (targetAccId) {
        setAccounts((prev) => {
          const updated = prev.map((a) => (a.aid === targetAccId || a.id === targetAccId)
            ? { ...a, balance: Math.max(0, Number(a.balance ?? a.initialBalance ?? 0) - settledAmount) }
            : a
          );
          localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(updated));
          return updated;
        });
      }
    }

    setLoans((prev) => {
      const updated = prev.map((item) => item.id === loanId
        ? {
            ...item,
            status: nextStatus,
            paidAmount: isCurrentlyPaid ? 0 : item.amount,
            statusLabel: nextStatus === 'PAID' ? 'Settled' : item.kind === 'lent' ? 'Yet to receive' : 'Yet to pay',
          }
        : item
      );
      localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
      return updated;
    });
    
    if (token) {
      try {
        const response = await apiFetch(`/api/finance/loans/${loanId}/status`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ status: nextStatus }),
        });
        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Unable to update settlement status.');
        }
        const resData = await response.json().catch(() => ({}));
        if (resData.transaction) {
          const realTxId = resData.transaction.tid || resData.transaction.id;
          recentlyAddedTxIdsRef.current.add(realTxId);
          const isBorrowed = targetLoan?.kind === 'borrowed' || resData.transaction.type === 'EXPENSE';
          const realItem: TransactionItem = {
            id: realTxId,
            name: resData.transaction.description || (targetLoan?.personName || 'Settlement'),
            category: resData.transaction.category || (isBorrowed ? 'Other' : 'Other (Paid Back)'),
            date: resData.transaction.occurredAt
              ? new Date(resData.transaction.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
              : new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
            occurredAt: resData.transaction.occurredAt,
            createdAt: resData.transaction.createdAt,
            amount: Number(resData.transaction.amount),
            type: resData.transaction.type || (isBorrowed ? 'EXPENSE' : 'INCOME'),
            accountId: resData.transaction.accountId || targetAccId,
          };
          setTransactions((prev) => {
            let updated: TransactionItem[];
            if (tempTxId && prev.some((t) => t.id === tempTxId)) {
              updated = prev.map((t) => (t.id === tempTxId ? realItem : t));
            } else if (!prev.some((t) => t.id === realTxId)) {
              updated = [realItem, ...prev];
            } else {
              updated = prev;
            }
            const sortedUpdated = sortTransactionsDesc(updated);
            localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(sortedUpdated));
            return sortedUpdated;
          });
        }
        if (resData.account) {
          setAccounts((prev) => {
            const updated = prev.map((a) => (a.aid === resData.account.aid || a.id === resData.account.aid)
              ? { ...a, balance: Number(resData.account.balance) }
              : a
            );
            localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(updated));
            return updated;
          });
        }
        if (resData.loan) {
          const updatedServerLoan = resData.loan;
          setLoans((prev) => {
            const updated = prev.map((item) => (item.id === loanId ? {
              ...item,
              status: updatedServerLoan.status || nextStatus,
              paidAmount: Number(updatedServerLoan.paidAmount !== undefined ? updatedServerLoan.paidAmount : (nextStatus === 'PAID' ? item.amount : 0)),
              statusLabel: updatedServerLoan.status === 'PAID' ? 'Settled' : updatedServerLoan.status === 'PARTIAL' ? `Part (₹${updatedServerLoan.paidAmount})` : item.kind === 'lent' ? 'Yet to receive' : 'Yet to pay',
              accountId: updatedServerLoan.accountId || item.accountId,
            } : item));
            localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
            return updated;
          });
        }
        await fetchUserData(token, true);
      } catch (error: any) {
        setLoans(prevLoans);
        setTransactions(prevTransactions);
        setAccounts(prevAccounts);
        localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(prevLoans));
        localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(prevTransactions));
        localStorage.setItem(`finatle_accounts_${uid}`, JSON.stringify(prevAccounts));
        showToast(error.message || 'Unable to update settlement status.', 'error');
      }
    }
  }, [token, user?.uid, loans, transactions, accounts, selectedAccountId, showToast, fetchUserData]);

  const handleConfirmScannedBill = useCallback(async (scanned: ScannedBillPayload) => {
    if (!token) return;

    const uid = user?.uid || (localStorage.getItem('user') ? JSON.parse(localStorage.getItem('user')!).uid : 'default');
    const tempTxId = `temp-scan-tx-${Date.now()}`;
    const scanOccurredAt = scanned.occurredAt || (scanned.date ? new Date(scanned.date).toISOString() : new Date().toISOString());
    const scanCreatedAt = new Date().toISOString();
    const scanDateFormatted = new Date(scanOccurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const targetAccountId = scanned.accountId || (selectedAccountId !== 'ALL' ? selectedAccountId : undefined);

    try {
      if (scanned.mode === 'SPLIT' && scanned.splitDetails) {
        // 1. Optimistically insert the full bill payment in transactions,
        // while keeping `personalAmount` as the user's personal share for insights/budgets.
        if (scanned.amount > 0) {
          const optimisticTx: TransactionItem = {
            id: tempTxId,
            name: scanned.name,
            category: scanned.category,
            date: scanDateFormatted,
            occurredAt: scanOccurredAt,
            createdAt: scanCreatedAt,
            amount: scanned.amount,
            personalAmount: scanned.splitDetails.userShare,
            splitLentAmount: scanned.splitDetails.lentAmount,
            type: 'EXPENSE',
            accountId: targetAccountId,
            items: scanned.items,
          };
          setTransactions((prev) => {
            const updated = sortTransactionsDesc([optimisticTx, ...prev]);
            localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
            return updated;
          });

          if (targetAccountId) {
            setAccounts((prev) => prev.map((a) => (a.aid === targetAccountId || a.id === targetAccountId) ? { ...a, balance: Number(a.balance ?? a.initialBalance ?? 0) - Number(scanned.amount) } : a));
          }

          const scanSplitPayload = {
            type: 'EXPENSE' as const,
            amount: scanned.amount,
            description: scanned.name,
            category: scanned.category,
            occurredAt: scanOccurredAt,
            accountId: targetAccountId,
            items: scanned.items,
            clientRequestId: scanned.clientRequestId ? `${scanned.clientRequestId}-tx` : `scan-tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          };
          recentlyAddedTxIdsRef.current.add(tempTxId);
          addPendingOperation(uid, {
            id: tempTxId,
            type: 'CREATE_TX',
            url: '/api/finance/transactions',
            method: 'POST',
            payload: scanSplitPayload,
            tempId: tempTxId,
            clientRequestId: scanSplitPayload.clientRequestId,
            timestamp: Date.now(),
          });
          apiFetch('/api/finance/transactions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(scanSplitPayload),
            keepalive: true,
          })
            .then(async (res) => {
              if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw new Error(errData.message || 'Insufficient balance for this transaction.');
              }
              removePendingOperation(uid, tempTxId);
              const data = await res.json();
              if (data.transaction) {
                const realTxId = data.transaction.tid || data.transaction.id || tempTxId;
                tempIdToRealIdMap.current.set(tempTxId, realTxId);
                recentlyAddedTxIdsRef.current.add(realTxId);
                const realItem: TransactionItem = {
                  id: realTxId,
                  name: data.transaction.description || scanned.name,
                  category: data.transaction.category || scanned.category,
                  date: data.transaction.occurredAt
                    ? new Date(data.transaction.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                    : scanDateFormatted,
                  occurredAt: data.transaction.occurredAt || scanOccurredAt,
                  createdAt: data.transaction.createdAt || scanCreatedAt,
                  amount: Number(data.transaction.amount ?? scanned.amount),
                  personalAmount: scanned.splitDetails?.userShare,
                  splitLentAmount: scanned.splitDetails?.lentAmount,
                  type: 'EXPENSE',
                  accountId: data.transaction.accountId || targetAccountId,
                  items: data.transaction.items || scanned.items,
                };
                setTransactions((prev) => {
                  const updated = sortTransactionsDesc(dedupeById(prev.map((t) => (t.id === tempTxId ? realItem : t))));
                  localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                  return updated;
                });
              }
              fetchUserData(token, false);
            })
            .catch((err) => {
              if (pageUnloadingRef.current) return;
              removePendingOperation(uid, tempTxId);
              recentlyAddedTxIdsRef.current.delete(tempTxId);
              console.error('[Optimistic] Scanned user share sync failed:', err);
              setTransactions((prev) => {
                const updated = prev.filter((t) => t.id !== tempTxId);
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
              showToast(err.message || 'Insufficient balance for this transaction.', 'error');
            });
        }

        // 2. Optimistically insert lent records for friends
        if (scanned.splitDetails.lentEntries && scanned.splitDetails.lentEntries.length > 0) {
          const optimisticLoans: LoanItem[] = scanned.splitDetails.lentEntries.map((entry, idx) => ({
            id: `temp-scan-loan-${Date.now()}-${idx}`,
            kind: 'lent',
            personName: entry.personName,
            title: `You lent to ${entry.personName}`,
            subtext: entry.description || `${scanned.name} split`,
            amount: entry.amount,
            paidAmount: 0,
            date: new Date().toISOString(),
            status: 'PENDING',
            statusLabel: 'Yet to receive',
            accountId: targetAccountId,
            isSplit: true,
          }));

          setLoans((prev) => {
            const updated = [...optimisticLoans, ...prev];
            localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
            return updated;
          });

          Promise.all(
            scanned.splitDetails.lentEntries.map((entry, idx) =>
              apiFetch('/api/finance/lent', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                  personName: entry.personName,
                  amount: entry.amount,
                  description: entry.description || `${scanned.name} split`,
                  lentAt: scanOccurredAt,
                  accountId: targetAccountId,
                  isSplit: true,
                }),
              }).then(async (res) => {
                if (!res.ok) {
                  const errData = await res.json().catch(() => ({}));
                  throw new Error(errData.message || 'Insufficient balance to lend.');
                }
                const data = await res.json();
                if (data.loan) {
                  const realId = data.loan.lid || data.loan.bid || data.loan.id;
                  const tempId = optimisticLoans[idx]?.id;
                  if (tempId && realId) {
                    setLoans((prev) => {
                      const updated = prev.map((l) => (l.id === tempId ? { ...l, id: realId, accountId: data.loan.accountId || targetAccountId, isSplit: true } : l));
                      localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                      return updated;
                    });
                  }
                }
                return data;
              })
            )
          )
            .then(() => {
              fetchUserData(token, false);
            })
            .catch((err) => {
              console.error('[Optimistic] Scanned lent sync failed:', err);
              fetchUserData(token, false);
              showToast(err.message || 'Insufficient balance for lent records.', 'error');
            });
        } else if (scanned.splitDetails.lentAmount > 0) {
          const singleLoanId = `temp-scan-loan-${Date.now()}`;
          const optimisticLoan: LoanItem = {
            id: singleLoanId,
            kind: 'lent',
            personName: scanned.splitDetails.personName,
            title: `You lent to ${scanned.splitDetails.personName}`,
            subtext: scanned.splitDetails.description,
            amount: scanned.splitDetails.lentAmount,
            paidAmount: 0,
            date: new Date().toISOString(),
            status: 'PENDING',
            statusLabel: 'Yet to receive',
            accountId: targetAccountId,
            isSplit: true,
          };

          setLoans((prev) => {
            const updated = [optimisticLoan, ...prev];
            localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
            return updated;
          });

          apiFetch('/api/finance/lent', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              personName: scanned.splitDetails.personName,
              amount: scanned.splitDetails.lentAmount,
              description: scanned.splitDetails.description,
              lentAt: scanOccurredAt,
              accountId: targetAccountId,
              isSplit: true,
            }),
          })
            .then(async (res) => {
              if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                throw new Error(errData.message || 'Insufficient balance to lend.');
              }
              const data = await res.json();
              if (data.loan) {
                const realLoanId = data.loan.lid || data.loan.bid || data.loan.id || singleLoanId;
                const realLoan: LoanItem = {
                  id: realLoanId,
                  kind: 'lent',
                  personName: data.loan.personName,
                  title: `You lent to ${data.loan.personName}`,
                  subtext: data.loan.description || scanned.splitDetails?.description || '',
                  amount: Number(data.loan.amount),
                  paidAmount: 0,
                  date: data.loan.lentAt ? new Date(data.loan.lentAt).toISOString() : new Date().toISOString(),
                  status: 'PENDING',
                  statusLabel: 'Yet to receive',
                  accountId: data.loan.accountId || targetAccountId,
                };
                setLoans((prev) => {
                  const updated = prev.map((l) => (l.id === singleLoanId ? realLoan : l));
                  localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                  return updated;
                });
              }
              fetchUserData(token, false);
            })
            .catch((err) => {
              console.error('[Optimistic] Scanned single lent sync failed:', err);
              setLoans((prev) => {
                const updated = prev.filter((l) => l.id !== singleLoanId);
                localStorage.setItem(`finatle_cache_loans_${uid}`, JSON.stringify(updated));
                return updated;
              });
              showToast(err.message || 'Insufficient balance to lend.', 'error');
            });
        }
      } else {
        // Direct EXPENSE or INCOME transaction - Instant UI update
        const directType: 'INCOME' | 'EXPENSE' = scanned.mode === 'INCOME' ? 'INCOME' : 'EXPENSE';
        const optimisticTx: TransactionItem = {
          id: tempTxId,
          name: scanned.name,
          category: scanned.category,
          date: scanDateFormatted,
          occurredAt: scanOccurredAt,
          createdAt: scanCreatedAt,
          amount: scanned.amount,
          type: directType,
          accountId: targetAccountId,
          items: scanned.items,
        };

        setTransactions((prev) => {
          const updated = sortTransactionsDesc([optimisticTx, ...prev]);
          localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
          return updated;
        });

        // Fire network write in background with idempotency + in-transit persistence
        const directScanPayload = {
          type: directType,
          amount: scanned.amount,
          description: scanned.name,
          category: scanned.category,
          occurredAt: scanOccurredAt,
          accountId: targetAccountId,
          items: scanned.items,
          clientRequestId: scanned.clientRequestId || `scan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        };
        recentlyAddedTxIdsRef.current.add(tempTxId);
        addPendingOperation(uid, {
          id: tempTxId,
          type: 'CREATE_TX',
          url: '/api/finance/transactions',
          method: 'POST',
          payload: directScanPayload,
          tempId: tempTxId,
          clientRequestId: directScanPayload.clientRequestId,
          timestamp: Date.now(),
        });
        apiFetch('/api/finance/transactions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(directScanPayload),
          keepalive: true,
        })
          .then(async (res) => {
            if (!res.ok) {
              const errData = await res.json().catch(() => ({}));
              throw new Error(errData.message || 'Insufficient balance for this transaction.');
            }
            removePendingOperation(uid, tempTxId);
            const data = await res.json();
            if (data.transaction) {
              const realTxId = data.transaction.tid || data.transaction.id || tempTxId;
              tempIdToRealIdMap.current.set(tempTxId, realTxId);
              recentlyAddedTxIdsRef.current.add(realTxId);
              const realItem: TransactionItem = {
                id: realTxId,
                name: data.transaction.description || scanned.name,
                category: data.transaction.category || scanned.category,
                date: data.transaction.occurredAt
                  ? new Date(data.transaction.occurredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                  : scanDateFormatted,
                occurredAt: data.transaction.occurredAt || scanOccurredAt,
                createdAt: data.transaction.createdAt || scanCreatedAt,
                amount: Number(data.transaction.amount),
                type: directType,
                accountId: data.transaction.accountId || targetAccountId,
                items: data.transaction.items || scanned.items,
              };
              setTransactions((prev) => {
                const updated = sortTransactionsDesc(dedupeById(prev.map((t) => (t.id === tempTxId ? realItem : t))));
                localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
                return updated;
              });
            }
            fetchUserData(token, false);
          })
          .catch((err) => {
            if (pageUnloadingRef.current) return;
            removePendingOperation(uid, tempTxId);
            recentlyAddedTxIdsRef.current.delete(tempTxId);
            console.error('[Optimistic] Scanned direct transaction failed:', err);
            setTransactions((prev) => {
              const updated = prev.filter((t) => t.id !== tempTxId);
              localStorage.setItem(`finatle_cache_tx_${uid}`, JSON.stringify(updated));
              return updated;
            });
            showToast(err.message || 'Insufficient balance for this transaction.', 'error');
          });
      }
    } catch (err: any) {
      console.error('Failed to process scanned bill:', err);
      showToast(err.message || 'Failed to process scanned bill.', 'error');
    }
  }, [token, user, selectedAccountId, showToast, fetchUserData]);

  const defaultAccountId = accounts.find((a) => a.isDefault)?.aid || accounts[0]?.aid;

  // Filter transactions strictly by selected account (if not 'ALL')
  const accountTransactions = useMemo(() => {
    if (selectedAccountId === 'ALL' || !selectedAccountId) return transactions;
    return transactions.filter((t) => (t.accountId || defaultAccountId) === selectedAccountId);
  }, [transactions, selectedAccountId, defaultAccountId]);

  // Filter transactions according to search input (memoized)
  const filteredTransactions = useMemo(() => {
    if (!searchQuery.trim()) return accountTransactions;
    const query = searchQuery.toLowerCase();
    return accountTransactions.filter(
      (t) => t.name.toLowerCase().includes(query) || t.category.toLowerCase().includes(query)
    );
  }, [accountTransactions, searchQuery]);

  // Filter loans strictly by selected account (if not 'ALL')
  const accountLoans = useMemo(() => {
    if (selectedAccountId === 'ALL' || !selectedAccountId) return loans;
    return loans.filter((l) => (l.accountId || defaultAccountId) === selectedAccountId);
  }, [loans, selectedAccountId, defaultAccountId]);

  const filteredLoans = useMemo(() => {
    if (!searchQuery.trim()) return accountLoans;
    const query = searchQuery.toLowerCase();
    return accountLoans.filter(
      (l) =>
        l.title.toLowerCase().includes(query) ||
        l.personName.toLowerCase().includes(query) ||
        l.subtext.toLowerCase().includes(query)
    );
  }, [accountLoans, searchQuery]);

  // Calculate real metrics strictly from DB records for the selected account (memoized)
  const {
    totalIncome,
    totalExpense,
    availableBalance,
    pendingSettlementsTotal,
    settlementDetails,
  } = useMemo(() => {
    const inc = accountTransactions
      .filter((t) => t.type === 'INCOME')
      .reduce((sum, t) => sum + Number(t.amount), 0);

    // Personal expense total for insights/cards (uses personal share on split bills)
    const exp = accountTransactions
      .filter((t) => t.type === 'EXPENSE')
      .reduce((sum, t) => sum + getPersonalExpenseAmount(t), 0);

    // Full cash outflow for account balance calculation
    const cashOutflowExp = accountTransactions
      .filter((t) => t.type === 'EXPENSE')
      .reduce((sum, t) => sum + Number(t.amount), 0);

    const paidBackTxNames = new Set(
      transactions
        .filter((t) => t.category && t.category.toLowerCase().includes('paid back'))
        .map((t) => ((t as any).description || (t as any).name || (t as any).title || '').trim().toLowerCase())
    );

    const isLentPaidBack = (loan: any) => {
      const name = (loan.personName || loan.title || '').trim().toLowerCase();
      return loan.kind === 'lent' && loan.status === 'PAID' && name && paidBackTxNames.has(name);
    };

    const getLoanPaid = (l: any) => {
      if (isLentPaidBack(l)) {
        return 0;
      }
      if (l.paidAmount !== undefined && l.paidAmount !== null) {
        return Number(l.paidAmount);
      }
      return l.status === 'PAID' ? Number(l.amount) : 0;
    };

    const lentOut = accountLoans
      .filter((l) => l.kind === 'lent' && !l.isSplit)
      .reduce((sum, l) => sum + Math.max(0, Number(l.amount) - getLoanPaid(l)), 0);

    const borrowedOut = accountLoans
      .filter((l) => l.kind === 'borrowed')
      .reduce(
        (sum, l) =>
          sum +
          Math.max(
            0,
            Number(l.amount) -
              Number(l.paidAmount !== undefined ? l.paidAmount : l.status === 'PAID' ? l.amount : 0)
          ),
        0
      );

    const activeAccount = selectedAccountId !== 'ALL'
      ? accounts.find((a) => (a.aid || a.id) === selectedAccountId)
      : null;

    const totalInitialBalance = activeAccount
      ? Number(activeAccount.initialBalance || 0)
      : accounts.reduce((sum, a) => sum + Number(a.initialBalance || 0), 0);

    const savings = totalInitialBalance + inc - cashOutflowExp - lentOut;

    // Available balance in the current account (all-time true balance: initial balance + all incomes - all expenses - all lent out)
    const allAccountTransactions = selectedAccountId !== 'ALL'
      ? transactions.filter((t) => t.accountId === selectedAccountId)
      : transactions;

    const allAccountLoans = selectedAccountId !== 'ALL'
      ? loans.filter((l) => (l.accountId || defaultAccountId) === selectedAccountId)
      : loans;

    const allTimeInc = allAccountTransactions
      .filter((t) => t.type === 'INCOME')
      .reduce((sum, t) => sum + Number(t.amount), 0);

    const allTimeExp = allAccountTransactions
      .filter((t) => t.type === 'EXPENSE')
      .reduce((sum, t) => sum + Number(t.amount), 0);

    const allTimeLentOut = allAccountLoans
      .filter((l) => l.kind === 'lent' && !l.isSplit)
      .reduce((sum, l) => sum + Math.max(0, Number(l.amount) - getLoanPaid(l)), 0);

    const currentAvailableBal = totalInitialBalance + allTimeInc - allTimeExp - allTimeLentOut;

    const pendingTotal = accountLoans.reduce((sum, l) => {
      const paid = Number(
        l.paidAmount !== undefined ? l.paidAmount : l.status === 'PAID' ? l.amount : 0
      );
      return sum + Math.max(0, Number(l.amount) - paid);
    }, 0);

    const pCount = accountLoans.filter((l) => l.status !== 'PAID').length;
    const lCount = accountLoans.filter((l) => l.kind === 'lent' && l.status !== 'PAID').length;
    const bCount = accountLoans.filter((l) => l.kind === 'borrowed' && l.status !== 'PAID').length;

    const details =
      pCount > 0
        ? `${pCount} records • ${bCount} you owe • ${lCount} owes you`
        : '0 pending settlements';

    return {
      totalIncome: inc,
      totalExpense: exp,
      lentOutstanding: lentOut,
      borrowedOutstanding: borrowedOut,
      netSavings: savings,
      availableBalance: currentAvailableBal,
      pendingSettlementsTotal: pendingTotal,
      pendingSettlementsCount: pCount,
      lentCount: lCount,
      borrowedCount: bCount,
      settlementDetails: details,
    };
  }, [accountTransactions, accountLoans, selectedAccountId, accounts, transactions, loans]);

  const canSettleLoan = useCallback(
    (loan: LoanItem) => {
      const remaining = Math.max(0, loan.amount - (loan.paidAmount || 0)) || loan.amount;
      if (loan.kind === 'lent' && loan.status === 'PAID' && availableBalance < loan.amount) return false;
      if (loan.kind === 'borrowed' && loan.status !== 'PAID' && availableBalance < remaining) return false;
      return true;
    },
    [availableBalance]
  );

  // Compute category breakdown strictly from real DB expenses (memoized)
  const { categoryMap, expenseCategories, expenseSpending } = useMemo(() => {
    const map: Record<string, number> = {};
    accountTransactions
      .filter((t) => t.type === 'EXPENSE')
      .forEach((t) => {
        const cat = (t.category === 'General' || !t.category) ? 'Groceries' : t.category;
        map[cat] = (map[cat] || 0) + getPersonalExpenseAmount(t);
      });

    const cats: CategoryExpense[] = Object.entries(map).map(([name, amount]) => ({
      name,
      amount,
      percentage: totalExpense > 0 ? Math.round((amount / totalExpense) * 10000) / 100 : 0,
      color: '',
    }));

    return {
      categoryMap: map,
      expenseCategories: cats,
      expenseSpending: map,
    };
  }, [accountTransactions, totalExpense]);

  const openAdd = useCallback((kind: RecordKind = 'expense') => {
    setAddRecordKind(kind);
    setIsAddRecordOpen(true);
  }, []);

  const handleCloseAdd = useCallback(() => {
    setIsAddRecordOpen(false);
  }, []);

  const handleOpenAuth = useCallback((mode: 'signin' | 'signup' = 'signup') => {
    setAuthMode(mode);
    setIsAuthOpen(true);
  }, []);

  const handleCloseAuth = useCallback(() => {
    setIsAuthOpen(false);
  }, []);

  const handleOpenScanner = useCallback(() => {
    setIsScannerOpen(true);
  }, []);

  const handleCloseScanner = useCallback(() => {
    setIsScannerOpen(false);
  }, []);

  const handleOpenPWA = useCallback(() => {
    setIsPWAOpen(true);
  }, []);

  const handleClosePWA = useCallback(() => {
    setIsPWAOpen(false);
  }, []);

  const handleOpenLoansTab = useCallback(() => {
    handleSelectTab('loans');
  }, [handleSelectTab]);

  const handleOpenTransactionsTab = useCallback(() => {
    handleSelectTab('transactions');
  }, [handleSelectTab]);

  const handleCloseEditTransaction = useCallback(() => {
    setEditingTransaction(null);
  }, []);

  const handleCloseEditLoan = useCallback(() => {
    setEditingLoan(null);
  }, []);

  // 1. If verifying existing token but user is not cached yet, show clean loader
  if (loadingUser && !user) {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--bg-app)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="animate-spin" style={{ width: 36, height: 36, border: '3px solid rgba(255,255,255,0.1)', borderTopColor: 'var(--primary, #6366f1)', borderRadius: '50%' }} />
      </div>
    );
  }

  // 2. If user is not authenticated, show the Hero Landing Page!
  if (!user) {
    return (
      <>
        <HeroLanding
          onOpenAuth={handleOpenAuth}
        />
        <AuthModal
          isOpen={isAuthOpen}
          initialMode={authMode}
          onClose={handleCloseAuth}
          onAuthSuccess={handleAuthSuccess}
        />
      </>
    );
  }

  // Use the mobile layout automatically on narrow screens.
  if (isMobileScreen) {
    return (
      <div className="mobile-view-wrapper" style={{ minHeight: '100vh', background: 'var(--bg-app)' }}>
        <div style={{ padding: 0, display: 'flex', justifyContent: 'center' }}>
          <MobileDashboard
            balance={availableBalance}
            userName={user?.name?.split(' ')[0] || user?.email?.split('@')[0] || 'Friend'}
            user={user}
            token={token}
            onUpdateUser={(updatedUser) => {
              setUser(updatedUser);
              localStorage.setItem('user', JSON.stringify(updatedUser));
            }}
            onDeleteAccount={handleLogout}
            accounts={accounts}
            selectedAccountId={selectedAccountId}
            onSelectAccount={setSelectedAccountId}
            onOpenAddAccount={handleOpenAddAccount}
            onEditAccount={handleEditAccount}
            transactions={filteredTransactions}
            loans={filteredLoans}
            totalIncome={totalIncome}
            totalExpense={totalExpense}
            expenseCategories={expenseCategories}
            onOpenAddModal={openAdd}
            onOpenScanner={handleOpenScanner}
            onOpenLoans={handleOpenLoansTab}
            onOpenAllTransactions={handleOpenTransactionsTab}
            budgets={budgets}
            spending={expenseSpending}
            onSaveBudget={saveBudget}
            onDeleteBudget={deleteBudget}
            onLogout={handleLogout}
            onOpenSettings={handleOpenSettings}
            onOpenPWA={handleOpenPWA}
            onEditTransaction={handleEditTransaction}
            onEditLoan={handleEditLoan}
            onSettleLoan={handleSettleLoan}
            canSettleLoan={canSettleLoan}
            currentNav={mobileNav}
            onSelectNav={handleSelectMobileNav}
          />
        </div>

        {/* Modals & Dialogs */}
        <AuthModal
          isOpen={isAuthOpen}
          initialMode={authMode}
          onClose={handleCloseAuth}
          onAuthSuccess={handleAuthSuccess}
        />

        <AddAccountModal
          isOpen={isAddAccountOpen}
          onClose={handleCloseAccountModal}
          onSaveAccount={handleSaveAccount}
          onDeleteAccount={handleDeleteAccount}
          editingAccount={editingAccount}
        />

        <AddRecordModal
          isOpen={isAddRecordOpen}
          onClose={handleCloseAdd}
          initialKind={addRecordKind}
          token={token}
          accounts={accounts}
          selectedAccountId={selectedAccountId}
          onSuccess={handleAddRecordSuccess}
        />

        <EditTransactionModal
          isOpen={!!editingTransaction}
          onClose={handleCloseEditTransaction}
          transaction={editingTransaction}
          accounts={accounts}
          token={token}
          onSuccess={handleTransactionSuccess}
        />

        <EditLoanModal
          isOpen={!!editingLoan}
          onClose={handleCloseEditLoan}
          loan={editingLoan}
          accounts={accounts}
          token={token}
          onSuccess={handleLoanSuccess}
        />

        <BillScannerModal
          isOpen={isScannerOpen}
          onClose={handleCloseScanner}
          token={token}
          accounts={accounts}
          selectedAccountId={selectedAccountId}
          onConfirmBill={handleConfirmScannedBill}
        />

        <PWAInstallPrompt
          isOpen={isPWAOpen}
          onClose={handleClosePWA}
        />

        {toast && (
          <Toast
            message={toast.message}
            type={toast.type}
            onClose={hideToast}
          />
        )}
      </div>
    );
  }

  return (
    <div className="app-layout">
      {/* 1. Desktop Sidebar with integrated Accounts */}
      <Sidebar
        currentTab={currentTab}
        onSelectTab={(tab) => {
          handleSelectTab(tab);
          if (tab === 'loans') setIsAddRecordOpen(false);
        }}
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        onSelectAccount={setSelectedAccountId}
        onAddAccount={handleOpenAddAccount}
        onEditAccount={handleEditAccount}
      />

      {/* 2. Main Content Container */}
      <div className="main-content">
        <TopBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          user={user}
          onOpenAuth={() => handleOpenAuth('signin')}
          onLogout={handleLogout}
          onOpenSettings={handleOpenSettings}
          onOpenScanner={() => setIsScannerOpen(true)}
          accounts={accounts}
          selectedAccountId={selectedAccountId}
          onSelectAccount={setSelectedAccountId}
          onOpenAddAccount={handleOpenAddAccount}
        />

        <main className="page-container">
          {currentTab === 'dashboard' && (
            <>
              <div className="dashboard-header-row">
                <div className="header-titles">
                  <h2>{greeting}, {user?.name ? user.name.split(' ')[0] : user?.email ? user.email.split('@')[0] : 'there'}!</h2>
                  <p>{dateString} • {timeString} • Financial summary for {user?.name ? user.name : user?.email || 'your account'}</p>
                </div>


                  <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                    <button
                      className="btn-submit-primary"
                      style={{ padding: '0.5rem 1rem', fontSize: '0.82rem', margin: 0, width: 'auto', display: 'flex', alignItems: 'center', gap: '0.4rem' }}
                      onClick={() => openAdd('expense')}
                    >
                      <span>+ Add Record</span>
                    </button>
                    <CustomDropdown
                      variant="pill"
                      size="sm"
                      value={dashboardDateRange}
                      onChange={setDashboardDateRange}
                      options={[
                        'This Month',
                        'Last Month',
                        'This Quarter',
                        'This Year',
                        'All Time',
                      ]}
                      aria-label="Filter date range"
                    />
                  </div>
                </div>

                {/* 4 Metric Cards */}
                <MetricCards
                  income={totalIncome}
                  expenses={totalExpense}
                  availableBalance={availableBalance}
                  accountName={selectedAccountId !== 'ALL' ? accounts.find((a) => (a.aid || a.id) === selectedAccountId)?.name : 'All Accounts'}
                  pendingSettlements={pendingSettlementsTotal}
                  settlementDetails={settlementDetails}
                  onCardClick={(type) => {
                    if (type === 'income' || type === 'expenses') openAdd(type === 'income' ? 'income' : 'expense');
                    if (type === 'settlements') openAdd('lent');
                  }}
                />

                {/* Charts Grid */}
                <div className="charts-grid">
                  <ExpenseDonutChart transactions={accountTransactions} totalExpense={totalExpense} categories={expenseCategories} />
                  <IncomeExpenseBarChart transactions={accountTransactions} />
                </div>

                {/* Bottom Row: Transactions & Loans/Settlements */}
                <div className="bottom-grid">
                  <RecentTransactions
                    transactions={filteredTransactions}
                    limit={6}
                    onViewAll={() => handleSelectTab('transactions')}
                    onAddTransaction={() => openAdd('expense')}
                    onEditTransaction={handleEditTransaction}
                  />
                  <LoansSettlements
                    loans={filteredLoans}
                    limit={5}
                    onViewAll={() => handleSelectTab('loans')}
                    onSettle={handleSettleLoan}
                    canSettle={canSettleLoan}
                    onAddNew={() => openAdd('lent')}
                    onEditLoan={(loan) => setEditingLoan(loan)}
                  />
                </div>
              </>
            )}

            {currentTab === 'transactions' && (
              <div>
                <div className="dashboard-header-row">
                  <div className="header-titles">
                    <h2>All Transactions</h2>
                    <p>Review and filter all your incoming and outgoing payments</p>
                  </div>
                  <button
                    className="btn-submit-primary"
                    style={{ width: 'auto', margin: 0, padding: '0.55rem 1.25rem' }}
                    onClick={() => openAdd('expense')}
                  >
                    + New Transaction
                  </button>
                </div>
                <RecentTransactions
                  transactions={filteredTransactions}
                  onAddTransaction={() => openAdd('expense')}
                  onEditTransaction={handleEditTransaction}
                />
              </div>
            )}

            {currentTab === 'loans' && (
              <div>
                <div className="dashboard-header-row">
                  <div className="header-titles">
                    <h2>Loans & Group Splits</h2>
                    <p>Track money lent to friends, borrowed amounts, and shared trip split expenses</p>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      className="btn-submit-primary"
                      style={{ width: 'auto', margin: 0, padding: '0.55rem 1rem', background: '#0284c7' }}
                      onClick={() => openAdd('lent')}
                    >
                      + Lent Money
                    </button>
                    <button
                      className="btn-submit-primary"
                      style={{ width: 'auto', margin: 0, padding: '0.55rem 1rem', background: '#ef4444' }}
                      onClick={() => openAdd('borrowed')}
                    >
                      + Borrowed Money
                    </button>
                    <button
                      className="btn-submit-primary"
                      style={{ width: 'auto', margin: 0, padding: '0.55rem 1rem' }}
                      onClick={() => openAdd('split')}
                    >
                      + Split Expense
                    </button>
                  </div>
                </div>
                <LoansSettlements
                  loans={filteredLoans}
                  onSettle={handleSettleLoan}
                  canSettle={canSettleLoan}
                  onAddNew={() => openAdd('lent')}
                  onEditLoan={(loan) => setEditingLoan(loan)}
                />
              </div>
            )}

            {currentTab === 'budgets' && (
              <section className="dashboard-card">
                <div className="card-header"><h3>Monthly Category Budgets</h3></div>
                <BudgetManager categories={Object.keys(categoryMap)} spending={expenseSpending} budgets={budgets} onSave={saveBudget} onDelete={deleteBudget} />
              </section>
            )}

            {currentTab === 'analytics' && (
              <div className="charts-grid">
                <ExpenseDonutChart transactions={accountTransactions} totalExpense={totalExpense} categories={expenseCategories} />
                <IncomeExpenseBarChart transactions={transactions} />
              </div>
            )}

            {currentTab === 'settings' && (
              <SettingsView
                user={user}
                token={token}
                transactions={transactions}
                onUpdateUser={(updatedUser) => {
                  setUser(updatedUser);
                  localStorage.setItem('user', JSON.stringify(updatedUser));
                }}
                onTokenUpdate={(newToken) => {
                  setToken(newToken);
                  localStorage.setItem('token', newToken);
                }}
                onLogout={handleLogout}
                onDeleteAccount={handleLogout}
              />
            )}
          </main>
      </div>


      {/* Modals & Dialogs */}
      <AuthModal
        isOpen={isAuthOpen}
        initialMode={authMode}
        onClose={handleCloseAuth}
        onAuthSuccess={handleAuthSuccess}
      />

      <AddAccountModal
        isOpen={isAddAccountOpen}
        onClose={handleCloseAccountModal}
        onSaveAccount={handleSaveAccount}
        onDeleteAccount={handleDeleteAccount}
        editingAccount={editingAccount}
      />

      <AddRecordModal
        isOpen={isAddRecordOpen}
        onClose={handleCloseAdd}
        initialKind={addRecordKind}
        token={token}
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        onSuccess={handleAddRecordSuccess}
      />

      <EditTransactionModal
        isOpen={!!editingTransaction}
        onClose={handleCloseEditTransaction}
        transaction={editingTransaction}
        accounts={accounts}
        token={token}
        onSuccess={handleTransactionSuccess}
      />

      <EditLoanModal
        isOpen={!!editingLoan}
        onClose={handleCloseEditLoan}
        loan={editingLoan}
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        token={token}
        onSuccess={handleLoanSuccess}
      />

      <BillScannerModal
        isOpen={isScannerOpen}
        onClose={handleCloseScanner}
        token={token}
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        onConfirmBill={handleConfirmScannedBill}
      />

      <PWAInstallPrompt
        isOpen={isPWAOpen}
        onClose={handleClosePWA}
      />

      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={hideToast}
        />
      )}
    </div>
  );
}

export default App;

