"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { applyPendingTransaction } from "@/lib/finance/local-ledger";
import {
  editPersonalTransaction,
  loadPersonalLedger,
  lookupPersonalTransactionOperation,
  normalizePurchaseItems,
  recordPersonalTransaction,
  sendPersonalTransaction,
  validateOperationAccounts,
  voidPersonalTransaction,
} from "@/lib/finance/personal-ledger";
import {
  OfflineStorageUnavailableError,
  changePendingTransaction,
  enqueueTransaction,
  listPendingTransactions,
  readLedgerCache,
  removePendingTransaction,
  writeLedgerCache,
} from "@/lib/offline/storage";
import { canDiscardPending, isDefinitiveRejection, syncPendingTransactions, type PendingTransaction, type SyncResult } from "@/lib/offline/sync";
import type { PersonalAccount, PersonalLedger, PersonalTransactionDraft } from "@/lib/finance/types";

export type PersonalFinanceContextValue = {
  ledger: PersonalLedger;
  freshness: "server" | "cached" | "offline";
  lastUpdatedAt: string | null;
  syncRevision: number;
  pendingCount: number;
  reviewCount: number;
  isOnline: boolean;
  isSyncing: boolean;
  storageWarning: boolean;
  refresh: () => Promise<void>;
  synchronize: (report?: boolean) => Promise<SyncResult>;
  syncReport: SyncResult | null;
  editTransaction: (id: string, requestId: string, draft: PersonalTransactionDraft) => Promise<void>;
  voidTransaction: (id: string) => Promise<void>;
  discardTransaction: (clientOperationId: string) => Promise<"discarded" | "confirmed">;
  recordTransaction: (draft: PersonalTransactionDraft, accounts: PersonalAccount[]) => Promise<void>;
};

type PersonalFinanceProviderProps = {
  userId: string;
  initialLedger: PersonalLedger;
  initialLedgerUpdatedAt: string | null;
  children: ReactNode;
};

type MemorySnapshot = { ledger: PersonalLedger; updatedAt: string };

const PersonalFinanceContext = createContext<PersonalFinanceContextValue | null>(null);
const latestLedgerByUser = typeof window === "undefined" ? null : new Map<string, MemorySnapshot>();

function online(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine !== false;
}

function createClientOperationId(): string {
  if (!globalThis.crypto?.randomUUID) throw new Error("No pudimos preparar el movimiento sin conexiÃ³n.");
  return globalThis.crypto.randomUUID();
}

function localPending(userId: string, draft: PendingTransaction["draft"], delivery: "unsent" | "uncertain"): PendingTransaction {
  return { id: `memory:${draft.clientOperationId}`, userId, draft, createdAt: new Date().toISOString(), attempts: 0, status: "pending", lastError: null, delivery };
}

function isMemoryPending(record: PendingTransaction): boolean {
  return record.id.startsWith("memory:");
}

function pendingCounts(records: PendingTransaction[]): Pick<SyncResult, "pendingCount" | "reviewCount"> {
  const reviewCount = records.filter((record) => record.status === "review").length;
  return { pendingCount: records.length - reviewCount, reviewCount };
}

function mergePendingTransactions(baseLedger: PersonalLedger, pending: PendingTransaction[]): PersonalLedger {
  return pending.reduce((nextLedger, operation) => {
    const next = applyPendingTransaction(nextLedger, operation.draft, operation.id, operation.delivery !== "rejected");
    if (next === nextLedger) return next;
    return {
      ...next,
      transactions: next.transactions.map((transaction) => transaction.clientOperationId === operation.draft.clientOperationId
        ? { ...transaction, syncStatus: operation.status, canDiscardLocally: canDiscardPending(operation) }
        : transaction),
    };
  }, baseLedger);
}

function newerThanServer(snapshot: MemorySnapshot, initialLedgerUpdatedAt: string | null): boolean {
  return initialLedgerUpdatedAt === null || snapshot.updatedAt > initialLedgerUpdatedAt;
}

export function PersonalFinanceProvider(props: PersonalFinanceProviderProps) {
  return <PersonalFinanceProviderForUser key={props.userId} {...props} />;
}

function PersonalFinanceProviderForUser({ userId, initialLedger, initialLedgerUpdatedAt, children }: PersonalFinanceProviderProps) {
  const memorySnapshot = latestLedgerByUser?.get(userId) ?? null;
  const initialSnapshot = memorySnapshot && newerThanServer(memorySnapshot, initialLedgerUpdatedAt)
    ? memorySnapshot
    : { ledger: initialLedger, updatedAt: initialLedgerUpdatedAt };
  const baseLedgerRef = useRef(initialSnapshot.ledger);
  const pendingRef = useRef<PendingTransaction[]>([]);
  const serverSnapshotUpdatedAtRef = useRef(initialLedgerUpdatedAt);
  const snapshotGenerationRef = useRef(0);
  const syncPromiseRef = useRef<Promise<SyncResult> | null>(null);
  const outboxBenefitsNeedRefresh = useRef(false);
  const [ledger, setLedger] = useState(() => initialSnapshot.ledger);
  const [freshness, setFreshness] = useState<PersonalFinanceContextValue["freshness"]>(() => initialSnapshot === memorySnapshot ? "cached" : initialLedgerUpdatedAt === null ? "offline" : "server");
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(initialSnapshot.updatedAt);
  const [syncRevision, setSyncRevision] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncReport, setSyncReport] = useState<SyncResult | null>(null);
  const reportSyncRef = useRef(false);
  const [storageWarning, setStorageWarning] = useState(false);
  const [{ pendingCount, reviewCount }, setPendingCounts] = useState(() => pendingCounts([]));
  const [isOnline, setIsOnline] = useState(false);
  const cacheWriteQueueRef = useRef(Promise.resolve());

  const showStorageWarning = useCallback((error: unknown) => {
    if (error instanceof OfflineStorageUnavailableError) setStorageWarning(true);
  }, []);

  const renderPending = useCallback((baseLedger: PersonalLedger, pending = pendingRef.current) => {
    setLedger(mergePendingTransactions(baseLedger, pending));
  }, []);

  const setPending = useCallback((nextPending: PendingTransaction[]) => {
    pendingRef.current = nextPending;
    setPendingCounts(pendingCounts(nextPending));
    renderPending(baseLedgerRef.current, nextPending);
  }, [renderPending]);

  const persistCache = useCallback((nextLedger: PersonalLedger, updatedAt: string, generation: number) => {
    const write = cacheWriteQueueRef.current.then(async () => {
      if (snapshotGenerationRef.current !== generation) return;
      try {
        await writeLedgerCache(userId, nextLedger, updatedAt);
      } catch (error) {
        showStorageWarning(error);
      }
    });
    cacheWriteQueueRef.current = write.catch(() => undefined);
    return write;
  }, [showStorageWarning, userId]);

  const refreshLedger = useCallback(async (): Promise<boolean> => {
    const refreshGeneration = snapshotGenerationRef.current;
    try {
      const nextLedger = await loadPersonalLedger();
      if (snapshotGenerationRef.current !== refreshGeneration) return false;
      const acceptedGeneration = refreshGeneration + 1;
      snapshotGenerationRef.current = acceptedGeneration;
      const updatedAt = new Date().toISOString();
      baseLedgerRef.current = nextLedger;
      latestLedgerByUser?.set(userId, { ledger: nextLedger, updatedAt });
      renderPending(nextLedger);
      setFreshness(online() ? "server" : "offline");
      setLastUpdatedAt(updatedAt);
      await persistCache(nextLedger, updatedAt, acceptedGeneration);
      return snapshotGenerationRef.current === acceptedGeneration;
    } catch (error) {
      if (snapshotGenerationRef.current === refreshGeneration) setFreshness(online() ? "cached" : "offline");
      throw error;
    }
  }, [persistCache, renderPending, userId]);

  const refresh = useCallback(async (): Promise<void> => {
    await refreshLedger();
    setSyncRevision((revision) => revision + 1);
  }, [refreshLedger]);

  const readOutbox = useCallback(async () => {
    const before = new Set(pendingRef.current.map((record) => record.id));
    const stored = await listPendingTransactions(userId, true);
    const current = new Set(pendingRef.current.map((record) => record.id));
    // Opening IndexedDB can overlap with a local enqueue or discard.
    const retained = stored.filter((record) => !before.has(record.id) || current.has(record.id));
    const seen = new Set(retained.map((record) => record.id));
    const added = pendingRef.current.filter((record) => !seen.has(record.id) && (isMemoryPending(record) || !before.has(record.id)));
    const records = [...retained, ...added]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
    setPending(records);
    return records;
  }, [setPending, userId]);

  const changeOutbox = useCallback(async (
    operation: PendingTransaction,
    change: (current: PendingTransaction) => PendingTransaction | null,
  ) => {
    if (!isMemoryPending(operation)) return changePendingTransaction(userId, operation.id, change);
    const current = pendingRef.current.find((record) => record.id === operation.id);
    if (!current) return null;
    const next = change(current);
    setPending(pendingRef.current.flatMap((record) => record.id === operation.id ? next ? [next] : [] : [record]));
    return current;
  }, [setPending, userId]);

  const removeOutbox = useCallback(async (operation: PendingTransaction) => {
    if (!isMemoryPending(operation)) await removePendingTransaction(userId, operation.id);
    setPending(pendingRef.current.filter((record) => record.id !== operation.id));
  }, [setPending, userId]);

  const synchronize = useCallback((report = false): Promise<SyncResult> => {
    if (report) {
      reportSyncRef.current = true;
      setSyncReport(null);
    }
    if (syncPromiseRef.current) return syncPromiseRef.current;
    const sync = (async (): Promise<SyncResult> => {
      setIsSyncing(true);
      let syncedCount = 0;
      let updated = false;
      try {
        const records = await readOutbox().catch((error: unknown) => {
          showStorageWarning(error);
          return pendingRef.current.filter(isMemoryPending);
        });
        if (!online()) {
          setFreshness("offline");
          return { ...pendingCounts(pendingRef.current), syncedCount, updated };
        }
        try {
          await syncPendingTransactions(records, {
            claim: async (record) => {
              const previous = await changeOutbox(record, (current) => current.status === "pending"
                ? { ...current, attempts: current.attempts + 1, delivery: "uncertain" }
                : current);
              return previous?.status === "pending" ? previous : null;
            },
            send: sendPersonalTransaction,
            confirm: async (record) => {
              syncedCount += 1;
              outboxBenefitsNeedRefresh.current = true;
              await removeOutbox(record);
            },
            update: async (record, failure) => {
              await changeOutbox(record, (current) => current.attempts === record.attempts + 1
                ? { ...current, ...failure }
                : current);
            },
          });
        } catch (error) {
          showStorageWarning(error);
        }
        try {
          updated = await refreshLedger();
        } catch {
          // refreshLedger keeps the existing snapshot marked as cached or offline.
        }
        try {
          const outbox = await readOutbox();
          // Confirmed rows can still be present after an interrupted cleanup.
          const confirmed = new Set(baseLedgerRef.current.transactions.map((movement) => movement.clientOperationId));
          for (const record of outbox) {
            if (confirmed.has(record.draft.clientOperationId)) await removeOutbox(record);
          }
        } catch (error) {
          showStorageWarning(error);
        }
        if (updated && outboxBenefitsNeedRefresh.current) {
          outboxBenefitsNeedRefresh.current = false;
          setSyncRevision((revision) => revision + 1);
        }
        return { ...pendingCounts(pendingRef.current), syncedCount, updated };
      } finally {
        setIsSyncing(false);
      }
    })();
    syncPromiseRef.current = sync;
    const finish = () => {
      reportSyncRef.current = false;
      if (syncPromiseRef.current === sync) syncPromiseRef.current = null;
    };
    void sync.then((result) => {
      if (reportSyncRef.current) setSyncReport(result);
      finish();
    }, finish);
    return sync;
  }, [changeOutbox, readOutbox, refreshLedger, removeOutbox, showStorageWarning]);

  const queueTransaction = useCallback(async (draft: PendingTransaction["draft"], delivery: "unsent" | "uncertain") => {
    let operation: PendingTransaction;
    try {
      operation = await enqueueTransaction(userId, draft, delivery);
    } catch (error) {
      showStorageWarning(error);
      operation = localPending(userId, draft, delivery);
    }
    setPending([...pendingRef.current.filter((record) => record.id !== operation.id), operation]);
  }, [setPending, showStorageWarning, userId]);

  const refreshAfterMovement = useCallback(async () => {
    // An earlier request may already have read the pre-mutation ledger.
    if (syncPromiseRef.current) await syncPromiseRef.current;
    return synchronize();
  }, [synchronize]);

  const recordTransaction = useCallback(async (draft: PersonalTransactionDraft, accounts: PersonalAccount[]) => {
    const validationError = validateOperationAccounts(draft.operationType, draft.sourceAccountId, draft.destinationAccountId, accounts);
    if (validationError) throw new Error(validationError);
    if (!Number.isFinite(draft.amount) || draft.amount <= 0 || !draft.occurredOn) {
      throw new Error("No pudimos guardar la operación. Revisá los datos e intentá de nuevo.");
    }
    normalizePurchaseItems(draft.items ?? []);
    const draftWithOperationId = { ...draft, clientOperationId: draft.clientOperationId ?? createClientOperationId() };

    if (!online()) {
      await queueTransaction(draftWithOperationId, "unsent");
      setFreshness("offline");
      return;
    }

    try {
      await recordPersonalTransaction(draftWithOperationId, accounts);
    } catch (error) {
      if (isDefinitiveRejection(error)) throw error;
      await queueTransaction(draftWithOperationId, "uncertain");
      setFreshness(online() ? "cached" : "offline");
      return;
    }

    await refreshAfterMovement();
  }, [queueTransaction, refreshAfterMovement]);

  const editTransaction = useCallback(async (id: string, requestId: string, draft: PersonalTransactionDraft) => {
    if (!online()) throw new Error("Conectate a internet para editar el movimiento.");
    try {
      await editPersonalTransaction(id, requestId, draft);
    } catch (error) {
      if (!isDefinitiveRejection(error)) setFreshness(online() ? "cached" : "offline");
      throw error;
    }
    setSyncRevision((revision) => revision + 1);
    await refreshAfterMovement();
  }, [refreshAfterMovement]);

  const voidTransaction = useCallback(async (id: string) => {
    if (!online()) throw new Error("Conectate a internet para anular el movimiento.");
    try {
      await voidPersonalTransaction(id);
    } catch (error) {
      setFreshness(online() ? "cached" : "offline");
      throw error;
    }
    setSyncRevision((revision) => revision + 1);
    await refreshAfterMovement();
  }, [refreshAfterMovement]);

  const discardTransaction = useCallback(async (clientOperationId: string): Promise<"discarded" | "confirmed"> => {
    const operation = pendingRef.current.find((record) => record.draft.clientOperationId === clientOperationId);
    if (!operation) throw new Error("El movimiento local cambió. Sincronizá para actualizarlo.");

    const previous = await changeOutbox(operation, (current) => canDiscardPending(current) ? null : current);
    if (previous && canDiscardPending(previous)) {
      setPending(pendingRef.current.filter((record) => record.id !== operation.id));
      return "discarded";
    }

    if (!online() || !await lookupPersonalTransactionOperation(clientOperationId)) {
      throw new Error("Todavía no pudimos confirmar el resultado. Sincronizá y volvé a comprobar.");
    }
    await removeOutbox(operation);
    setSyncRevision((revision) => revision + 1);
    await refreshAfterMovement();
    return "confirmed";
  }, [changeOutbox, refreshAfterMovement, removeOutbox, setPending]);

  useEffect(() => {
    if (initialLedgerUpdatedAt === null) return;
    const previousServerSnapshotUpdatedAt = serverSnapshotUpdatedAtRef.current;
    if (previousServerSnapshotUpdatedAt !== null && initialLedgerUpdatedAt <= previousServerSnapshotUpdatedAt) return;
    serverSnapshotUpdatedAtRef.current = initialLedgerUpdatedAt;
    snapshotGenerationRef.current += 1;

    const newerMemorySnapshot = latestLedgerByUser?.get(userId);
    if (newerMemorySnapshot && newerMemorySnapshot.updatedAt > initialLedgerUpdatedAt) return;

    const adoptedGeneration = snapshotGenerationRef.current;
    baseLedgerRef.current = initialLedger;
    latestLedgerByUser?.set(userId, { ledger: initialLedger, updatedAt: initialLedgerUpdatedAt });
    let active = true;
    queueMicrotask(() => {
      if (!active || snapshotGenerationRef.current !== adoptedGeneration) return;
      renderPending(initialLedger);
      setFreshness("server");
      setLastUpdatedAt(initialLedgerUpdatedAt);
      void persistCache(initialLedger, initialLedgerUpdatedAt, adoptedGeneration);
    });
    return () => { active = false; };
  }, [initialLedger, initialLedgerUpdatedAt, persistCache, renderPending, userId]);

  useEffect(() => {
    let active = true;
    const hydrate = async () => {
      const generation = snapshotGenerationRef.current;
      const cache = await readLedgerCache(userId);
      if (!active || generation !== snapshotGenerationRef.current) return;
      setIsOnline(online());
      if (cache && newerThanServer(cache, initialLedgerUpdatedAt)) {
        baseLedgerRef.current = cache.ledger;
        latestLedgerByUser?.set(userId, { ledger: cache.ledger, updatedAt: cache.updatedAt });
        setFreshness("cached");
        setLastUpdatedAt(cache.updatedAt);
        renderPending(cache.ledger);
      } else {
        renderPending(baseLedgerRef.current);
        if (initialLedgerUpdatedAt !== null) {
          await persistCache(baseLedgerRef.current, initialLedgerUpdatedAt, snapshotGenerationRef.current);
        }
      }
    };
    const onOnline = () => { setIsOnline(true); void synchronize(); };
    const onOffline = () => { setIsOnline(false); setFreshness("offline"); };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        setIsOnline(online());
        void synchronize();
      }
    };

    void hydrate().finally(() => {
      if (!active) return;
      void synchronize();
    });
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [initialLedgerUpdatedAt, persistCache, renderPending, synchronize, userId]);

  const value = useMemo<PersonalFinanceContextValue>(() => ({
    ledger,
    freshness,
    lastUpdatedAt,
    pendingCount,
    reviewCount,
    isOnline,
    isSyncing,
    storageWarning,
    refresh,
    synchronize,
    syncReport,
    recordTransaction,
    editTransaction,
    voidTransaction,
    discardTransaction,
    syncRevision,
  }), [discardTransaction, editTransaction, freshness, isOnline, isSyncing, lastUpdatedAt, ledger, pendingCount,
    recordTransaction, refresh, reviewCount, storageWarning, synchronize, syncReport, syncRevision, voidTransaction]);

  return <PersonalFinanceContext.Provider value={value}>
    {children}
    {storageWarning ? <p aria-live="polite" className="sr-only">El almacenamiento sin conexiÃ³n no estÃ¡ disponible; el movimiento se conservarÃ¡ mientras esta pestaÃ±a siga abierta.</p> : null}
  </PersonalFinanceContext.Provider>;
}

export function usePersonalFinance(): PersonalFinanceContextValue {
  const value = useContext(PersonalFinanceContext);
  if (!value) throw new Error("usePersonalFinance must be used within PersonalFinanceProvider.");
  return value;
}

export function useOptionalPersonalFinance(): PersonalFinanceContextValue | null {
  return useContext(PersonalFinanceContext);
}
