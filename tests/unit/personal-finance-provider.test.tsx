import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PersonalFinanceProvider, usePersonalFinance, type PersonalFinanceContextValue } from "@/components/finance/personal-finance-provider";
import type { PendingTransaction } from "@/lib/offline/sync";

const { enqueueTransaction, listPendingTransactions, loadPersonalLedger, readLedgerCache, sendPersonalTransaction, removePendingTransaction, changePendingTransaction, lookupPersonalTransactionOperation, writeLedgerCache } = vi.hoisted(() => ({
  enqueueTransaction: vi.fn(),
  listPendingTransactions: vi.fn().mockResolvedValue([]),
  loadPersonalLedger: vi.fn(),
  readLedgerCache: vi.fn().mockResolvedValue(null),
  sendPersonalTransaction: vi.fn(),
  lookupPersonalTransactionOperation: vi.fn(),
  removePendingTransaction: vi.fn(),
  changePendingTransaction: vi.fn(),
  writeLedgerCache: vi.fn(),
}));

vi.mock("@/lib/finance/personal-ledger", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/finance/personal-ledger")>(),
  loadPersonalLedger,
  sendPersonalTransaction,
  lookupPersonalTransactionOperation,
}));
vi.mock("@/lib/offline/storage", () => ({
  enqueueTransaction,
  listPendingTransactions,
  removePendingTransaction,
  changePendingTransaction,
  writeLedgerCache,
  readLedgerCache,
  OfflineStorageUnavailableError: class OfflineStorageUnavailableError extends Error {},
}));

const initialLedger = {
  accounts: [{
    id: "account-1",
    spaceId: "space-1",
    accountType: "bank" as const,
    institution: "Banco",
    name: "Caja",
    currency: "PYG",
    currentBalance: 500000,
  }],
  transactions: [],
};

function LedgerReader() {
  const { ledger } = usePersonalFinance();
  return <p>{ledger.accounts[0]?.name}</p>;
}

function RefreshableLedgerReader() {
  const { ledger, refresh } = usePersonalFinance();

  return <>
    <p>{ledger.accounts[0]?.name}</p>
    <button onClick={() => void refresh()} type="button">Actualizar</button>
  </>;
}

function OfflineTransactionWriter() {
  const { ledger, pendingCount, recordTransaction } = usePersonalFinance();
  return <>
    <p>{ledger.accounts[0]?.currentBalance}</p>
    <p>pendientes: {pendingCount}</p>
    <button onClick={() => void recordTransaction({ operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 100, occurredOn: "2026-09-09" }, initialLedger.accounts)} type="button">Guardar sin conexiÃ³n</button>
  </>;
}

function LedgerAndPendingReader() {
  const { ledger, pendingCount } = usePersonalFinance();
  return <p>{ledger.accounts[0]?.name} / pendientes: {pendingCount}</p>;
}

function SyncRevisionReader() {
  const { syncRevision } = usePersonalFinance();
  return <p>revisión de sync: {syncRevision}</p>;
}

function SyncRevisionAndPendingReader() {
  const { ledger, syncRevision, pendingCount } = usePersonalFinance();
  return <>
    <p>revisión de sync: {syncRevision}</p>
    <p>{ledger.accounts[0]?.name} / pendientes: {pendingCount}</p>
  </>;
}

const outbox = new Map<string, PendingTransaction>();

function seedOutbox(records: PendingTransaction[]) {
  for (const record of records) outbox.set(record.id, record);
}

let finance: PersonalFinanceContextValue;
function FinanceReader() {
  const value = usePersonalFinance();
  useEffect(() => { finance = value; }, [value]);
  return null;
}

describe("PersonalFinanceProvider", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    enqueueTransaction.mockReset();
    listPendingTransactions.mockReset();
    loadPersonalLedger.mockReset();
    readLedgerCache.mockReset();
    sendPersonalTransaction.mockReset();
    removePendingTransaction.mockReset();
    changePendingTransaction.mockReset();
    lookupPersonalTransactionOperation.mockReset();
    lookupPersonalTransactionOperation.mockResolvedValue(null);
    writeLedgerCache.mockReset();
    outbox.clear();
    listPendingTransactions.mockImplementation(async (userId: string) => [...outbox.values()].filter((record) => record.userId === userId));
    changePendingTransaction.mockImplementation(async (
      userId: string, id: string, change: (record: PendingTransaction) => PendingTransaction | null,
    ) => {
      const previous = outbox.get(id);
      if (previous?.userId !== userId) return null;
      const next = change(previous);
      if (next) outbox.set(id, next);
      else outbox.delete(id);
      return previous;
    });
    removePendingTransaction.mockImplementation(async (_userId: string, id: string) => { outbox.delete(id); });
    loadPersonalLedger.mockResolvedValue(initialLedger);
    readLedgerCache.mockResolvedValue(null);
    sendPersonalTransaction.mockResolvedValue("transaction-1");
  });

  afterEach(() => cleanup());

  it("renders the initial ledger synchronously without a loading-only state", () => {
    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-1">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );

    expect(screen.getByText("Caja")).toBeInTheDocument();
    expect(screen.queryByText(/cargando/i)).not.toBeInTheDocument();
  });

  it("keeps a new server snapshot visible after a prior provider refresh", async () => {
    const refreshedLedger = {
      ...initialLedger,
      accounts: [{ ...initialLedger.accounts[0]!, name: "Caché anterior" }],
    };
    const freshServerLedger = {
      ...initialLedger,
      accounts: [{ ...initialLedger.accounts[0]!, name: "Servidor nuevo" }],
    };
    loadPersonalLedger.mockResolvedValue(refreshedLedger);

    const firstRender = render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-refresh">
        <RefreshableLedgerReader />
      </PersonalFinanceProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Actualizar" }));
    await waitFor(() => expect(screen.getByText("Caché anterior")).toBeInTheDocument());
    firstRender.unmount();

    render(
      <PersonalFinanceProvider initialLedger={freshServerLedger} initialLedgerUpdatedAt="2999-09-09T00:00:00.000Z" userId="user-refresh">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );

    expect(screen.getByText("Servidor nuevo")).toBeInTheDocument();
  });

  it("hydrates a newer per-user cache after mount", async () => {
    loadPersonalLedger.mockImplementation(() => new Promise(() => undefined));
    readLedgerCache.mockResolvedValueOnce({
      ledger: { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "CachÃ© local" }] },
      updatedAt: "2999-09-09T00:00:00.000Z",
    });

    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-cache">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );

    await waitFor(() => expect(screen.getByText("CachÃ© local")).toBeInTheDocument());
  });

  it("keeps an offline movement and its optimistic balance while the outbox loads", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    const stored: PendingTransaction = {
      id: "pending-1",
      userId: "user-offline",
      draft: { operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 100, occurredOn: "2026-09-09", clientOperationId: "22222222-2222-4222-8222-222222222222" },
      createdAt: "2026-09-09T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      lastError: null,
      delivery: "unsent",
    };
    enqueueTransaction.mockImplementationOnce(async () => {
      seedOutbox([stored]);
      return stored;
    });
    vi.stubGlobal("crypto", { randomUUID: vi.fn().mockReturnValue("22222222-2222-4222-8222-222222222222") });

    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-offline">
        <OfflineTransactionWriter />
      </PersonalFinanceProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Guardar sin conexiÃ³n" }));

    await waitFor(() => expect(screen.getByText("499900")).toBeInTheDocument());
    expect(screen.getByText("pendientes: 1")).toBeInTheDocument();
    expect(enqueueTransaction).toHaveBeenCalledWith("user-offline", expect.objectContaining({ clientOperationId: "22222222-2222-4222-8222-222222222222" }), "unsent");
  });

  it("uses a newer in-memory snapshot but never replaces a newer server snapshot", async () => {
    const memoryLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Memoria nueva" }] };
    loadPersonalLedger.mockResolvedValue(memoryLedger);
    const first = render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-memory">
        <RefreshableLedgerReader />
      </PersonalFinanceProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actualizar" }));
    await waitFor(() => expect(screen.getByText("Memoria nueva")).toBeInTheDocument());
    first.unmount();

    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2000-01-01T00:00:00.000Z" userId="user-memory">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );
    expect(screen.getByText("Memoria nueva")).toBeInTheDocument();
  });

  it("adopts a newer same-user server snapshot before cache persistence", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    const olderLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Servidor anterior" }] };
    const newerLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Servidor actualizado" }] };
    const view = render(
      <PersonalFinanceProvider initialLedger={olderLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-refresh-same">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );
    expect(screen.getByText("Servidor anterior")).toBeInTheDocument();

    view.rerender(
      <PersonalFinanceProvider initialLedger={newerLedger} initialLedgerUpdatedAt="2026-09-09T00:01:00.000Z" userId="user-refresh-same">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("Servidor actualizado")).toBeInTheDocument());
    await waitFor(() => expect(writeLedgerCache).toHaveBeenLastCalledWith(
      "user-refresh-same",
      expect.objectContaining({ accounts: [expect.objectContaining({ name: "Servidor actualizado" })] }),
      "2026-09-09T00:01:00.000Z",
    ));
  });

  it("discards an older refresh that resolves after a newer same-user server snapshot", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    let resolveRefresh!: (ledger: typeof initialLedger) => void;
    const staleRefreshLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Respuesta anterior" }] };
    const newerLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Servidor mÃ¡s nuevo" }] };
    loadPersonalLedger.mockImplementation(() => new Promise((resolve) => { resolveRefresh = resolve; }));
    const view = render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-refresh-race">
        <RefreshableLedgerReader />
      </PersonalFinanceProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actualizar" }));
    await waitFor(() => expect(loadPersonalLedger).toHaveBeenCalledTimes(1));

    view.rerender(
      <PersonalFinanceProvider initialLedger={newerLedger} initialLedgerUpdatedAt="2026-09-09T00:01:00.000Z" userId="user-refresh-race">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("Servidor mÃ¡s nuevo")).toBeInTheDocument());
    writeLedgerCache.mockClear();
    resolveRefresh(staleRefreshLedger);

    await waitFor(() => expect(screen.getByText("Servidor mÃ¡s nuevo")).toBeInTheDocument());
    expect(writeLedgerCache).not.toHaveBeenCalledWith(
      "user-refresh-race",
      expect.objectContaining({ accounts: [expect.objectContaining({ name: "Respuesta anterior" })] }),
      expect.any(String),
    );
  });

  it("serializes cache writes when a newer server snapshot arrives during refresh persistence", async () => {
    let releaseOldCache!: () => void;
    const writes: Array<{ ledger: typeof initialLedger; updatedAt: string }> = [];
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    listPendingTransactions.mockImplementationOnce(() => new Promise(() => undefined));
    const staleRefreshLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Respuesta vieja" }] };
    const newerLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Servidor vigente" }] };
    loadPersonalLedger.mockResolvedValue(staleRefreshLedger);
    writeLedgerCache.mockImplementation((_userId, ledger, updatedAt) => {
      writes.push({ ledger, updatedAt });
      if (writes.length === 1) return new Promise<void>((resolve) => { releaseOldCache = resolve; });
      return Promise.resolve();
    });

    const view = render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt={null} userId="user-refresh-cache-race">
        <RefreshableLedgerReader />
      </PersonalFinanceProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actualizar" }));
    await waitFor(() => expect(screen.getByText("Respuesta vieja")).toBeInTheDocument());
    await waitFor(() => expect(writes).toHaveLength(1));

    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    view.rerender(
      <PersonalFinanceProvider initialLedger={newerLedger} initialLedgerUpdatedAt="2999-09-09T00:01:00.000Z" userId="user-refresh-cache-race">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("Servidor vigente")).toBeInTheDocument());
    expect(writes).toHaveLength(1);

    releaseOldCache();
    await waitFor(() => expect(writes.length).toBeGreaterThan(1));
    expect(writes.slice(1).every(({ ledger, updatedAt }) =>
      ledger.accounts[0]?.name === "Servidor vigente" && updatedAt === "2999-09-09T00:01:00.000Z",
    )).toBe(true);
  });

  it("resets visible ledger and pending state when the active user changes", async () => {
    loadPersonalLedger.mockImplementation(() => new Promise(() => undefined));
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    seedOutbox([{
      id: "pending-a", userId: "user-a", draft: { operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 1, occurredOn: "2026-09-09", clientOperationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }, createdAt: "2026-09-09T00:00:00.000Z", attempts: 0, status: "pending", lastError: null,
    }]);
    const firstLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Cuenta A" }] };
    const secondLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Cuenta B" }] };
    const view = render(
      <PersonalFinanceProvider initialLedger={firstLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-a">
        <LedgerAndPendingReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("Cuenta A / pendientes: 1")).toBeInTheDocument());

    view.rerender(
      <PersonalFinanceProvider initialLedger={secondLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-b">
        <LedgerAndPendingReader />
      </PersonalFinanceProvider>,
    );
    expect(screen.getByText("Cuenta B / pendientes: 0")).toBeInTheDocument();
  });

  it("uses cached data after a server-load failure", async () => {
    loadPersonalLedger.mockImplementation(() => new Promise(() => undefined));
    readLedgerCache.mockResolvedValueOnce({
      ledger: { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "CachÃ© tras error" }] },
      updatedAt: "2026-09-09T00:00:00.000Z",
    });

    render(
      <PersonalFinanceProvider initialLedger={{ accounts: [], transactions: [] }} initialLedgerUpdatedAt={null} userId="user-server-failure">
        <LedgerReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("CachÃ© tras error")).toBeInTheDocument());
  });

  it("shares one in-flight synchronization pass across repeated browser events", async () => {
    let completeSend!: (value: string) => void;
    sendPersonalTransaction.mockImplementation(() => new Promise<string>((resolve) => { completeSend = resolve; }));
    seedOutbox([{
      id: "pending-sync", userId: "user-sync", draft: { operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 1, occurredOn: "2026-09-09", clientOperationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }, createdAt: "2026-09-09T00:00:00.000Z", attempts: 0, status: "pending", lastError: null,
    }]);

    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-sync">
        <LedgerAndPendingReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(sendPersonalTransaction).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    expect(sendPersonalTransaction).toHaveBeenCalledTimes(1);

    completeSend("transaction-1");
    await waitFor(() => expect(screen.getByText("Caja / pendientes: 0")).toBeInTheDocument());
  });

  it("joins a manual sync to the automatic pass and refreshes once with an empty outbox", async () => {
    let finish!: (value: typeof initialLedger) => void;
    loadPersonalLedger.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt={null} userId="user-manual-sync">
        <FinanceReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(loadPersonalLedger).toHaveBeenCalledTimes(1));

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      const first = finance.synchronize(true);
      expect(finance.synchronize()).toBe(first);
      finish(initialLedger);
      await expect(first).resolves.toEqual({ syncedCount: 0, pendingCount: 0, reviewCount: 0, updated: true });
    });
    expect(loadPersonalLedger).toHaveBeenCalledTimes(1);
    expect(finance.syncReport?.updated).toBe(true);
  });

  it("keeps an operation claimed by another tab until the reservation confirms its outcome", async () => {
    const operation: PendingTransaction = {
      id: "pending-discard", userId: "user-discard", createdAt: "2026-09-09T00:00:00.000Z",
      attempts: 0, status: "pending", lastError: null, delivery: "unsent",
      draft: { operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 1,
        occurredOn: "2026-09-09", clientOperationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
    };
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    seedOutbox([operation]);
    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt={null} userId="user-discard">
        <FinanceReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(finance.pendingCount).toBe(1));
    outbox.set(operation.id, { ...operation, attempts: 1, delivery: "uncertain" });
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });

    await act(async () => {
      await expect(finance.discardTransaction(operation.draft.clientOperationId)).rejects.toThrow(/confirmar el resultado/i);
    });
    expect(outbox.has(operation.id)).toBe(true);
    expect(removePendingTransaction).not.toHaveBeenCalled();
    expect(lookupPersonalTransactionOperation).toHaveBeenCalledWith(operation.draft.clientOperationId);

    lookupPersonalTransactionOperation.mockResolvedValueOnce("voided-original");
    await act(async () => {
      await expect(finance.discardTransaction(operation.draft.clientOperationId)).resolves.toBe("confirmed");
    });
    expect(finance.pendingCount).toBe(0);
    expect(sendPersonalTransaction).not.toHaveBeenCalled();
  });

  it("increments syncRevision only after the authoritative refresh finishes", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    let completeSend!: (value: string) => void;
    let completeRefresh!: (ledger: typeof initialLedger) => void;
    sendPersonalTransaction.mockImplementation(() => new Promise<string>((resolve) => { completeSend = resolve; }));
    loadPersonalLedger.mockImplementation(() => new Promise((resolve) => { completeRefresh = resolve; }));
    seedOutbox([{
      id: "pending-revision", userId: "user-revision", draft: { operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 1, occurredOn: "2026-09-09", clientOperationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }, createdAt: "2026-09-09T00:00:00.000Z", attempts: 0, status: "pending", lastError: null,
    }]);

    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-revision">
        <SyncRevisionReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("revisión de sync: 0")).toBeInTheDocument());

    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(sendPersonalTransaction).toHaveBeenCalledTimes(1));
    completeSend("transaction-1");
    await waitFor(() => expect(loadPersonalLedger).toHaveBeenCalledTimes(1));
    expect(screen.getByText("revisión de sync: 0")).toBeInTheDocument();

    completeRefresh(initialLedger);
    await waitFor(() => expect(screen.getByText("revisión de sync: 1")).toBeInTheDocument());
  });

  it("does not increment syncRevision when the authoritative refresh fails", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    loadPersonalLedger.mockRejectedValueOnce(new Error("ledger unavailable"));
    seedOutbox([{
      id: "pending-revision-failure", userId: "user-revision-failure", draft: { operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 1, occurredOn: "2026-09-09", clientOperationId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }, createdAt: "2026-09-09T00:00:00.000Z", attempts: 0, status: "pending", lastError: null,
    }]);

    render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-revision-failure">
        <SyncRevisionAndPendingReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("Caja / pendientes: 1")).toBeInTheDocument());

    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(sendPersonalTransaction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("Caja / pendientes: 0")).toBeInTheDocument());
    await waitFor(() => expect(loadPersonalLedger).toHaveBeenCalledTimes(1));

    expect(screen.getByText("revisión de sync: 0")).toBeInTheDocument();
    expect(removePendingTransaction).toHaveBeenCalledWith("user-revision-failure", "pending-revision-failure");
  });

  it("does not increment syncRevision when the authoritative refresh becomes stale", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    let completeRefresh!: (ledger: typeof initialLedger) => void;
    loadPersonalLedger.mockImplementation(() => new Promise((resolve) => { completeRefresh = resolve; }));
    seedOutbox([{
      id: "pending-revision-stale", userId: "user-revision-stale", draft: { operationType: "expense", sourceAccountId: "account-1", destinationAccountId: null, amount: 1, occurredOn: "2026-09-09", clientOperationId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }, createdAt: "2026-09-09T00:00:00.000Z", attempts: 0, status: "pending", lastError: null,
    }]);

    const view = render(
      <PersonalFinanceProvider initialLedger={initialLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="user-revision-stale">
        <SyncRevisionAndPendingReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("Caja / pendientes: 1")).toBeInTheDocument());

    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(sendPersonalTransaction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(loadPersonalLedger).toHaveBeenCalledTimes(1));

    const newerLedger = { ...initialLedger, accounts: [{ ...initialLedger.accounts[0]!, name: "Servidor vigente" }] };
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    view.rerender(
      <PersonalFinanceProvider initialLedger={newerLedger} initialLedgerUpdatedAt="2026-09-09T00:01:00.000Z" userId="user-revision-stale">
        <SyncRevisionAndPendingReader />
      </PersonalFinanceProvider>,
    );
    await waitFor(() => expect(screen.getByText("Servidor vigente / pendientes: 0")).toBeInTheDocument());

    completeRefresh(initialLedger);
    await waitFor(() => expect(screen.getByText("revisión de sync: 0")).toBeInTheDocument());
    expect(screen.getByText("Servidor vigente / pendientes: 0")).toBeInTheDocument();
  });
});
