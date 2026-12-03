import { beforeEach, describe, expect, it, vi } from "vitest";

import { canDiscardPending, syncPendingTransactions, type PendingTransaction } from "@/lib/offline/sync";

const pending = (id: string, delivery?: PendingTransaction["delivery"]): PendingTransaction => ({
  id,
  userId: "user-1",
  draft: { operationType: "expense", sourceAccountId: "cash-1", destinationAccountId: null, amount: 10, occurredOn: "2026-09-09", clientOperationId: id },
  createdAt: "2026-09-09T00:00:00.000Z",
  attempts: 0,
  status: "pending",
  lastError: null,
  delivery,
});

function dependencies() {
  return {
    claim: vi.fn(async (record: PendingTransaction): Promise<PendingTransaction | null> => record),
    send: vi.fn().mockResolvedValue("transaction-1"),
    confirm: vi.fn(),
    update: vi.fn(),
  };
}

describe("syncPendingTransactions", () => {
  beforeEach(() => vi.stubGlobal("navigator", { onLine: true }));

  it("claims each row before sending and skips rows removed by another tab", async () => {
    const outbox = dependencies();
    const discarded = pending("discarded", "unsent");
    const first = pending("first");
    const later = pending("later");

    outbox.claim.mockImplementationOnce(async () => null);
    await expect(syncPendingTransactions([discarded, first, later], outbox)).resolves.toBeUndefined();

    expect(outbox.send.mock.calls.map(([draft]) => draft.clientOperationId)).toEqual(["first", "later"]);
    expect(outbox.confirm.mock.calls).toEqual([[first], [later]]);
    expect(outbox.claim.mock.invocationCallOrder[1]).toBeLessThan(outbox.send.mock.invocationCallOrder[0]);
    expect(outbox.confirm.mock.invocationCallOrder[0]).toBeLessThan(outbox.send.mock.invocationCallOrder[1]);
  });

  it("retains an uncertain result and stops before later operations", async () => {
    const outbox = dependencies();
    const retry = pending("retry", "unsent");
    outbox.send.mockRejectedValueOnce(new TypeError("network down"));

    await expect(syncPendingTransactions([retry, pending("later")], outbox)).resolves.toBeUndefined();

    expect(outbox.update).toHaveBeenCalledWith(retry, { status: "pending", lastError: "network down", delivery: "uncertain" });
    expect(outbox.send).toHaveBeenCalledTimes(1);
    expect(outbox.confirm).not.toHaveBeenCalled();
  });

  it("allows local discard only after a definitive first rejection or before any send", async () => {
    const outbox = dependencies();
    const fresh = pending("fresh", "unsent");
    const legacy = pending("legacy");
    const rejected = Object.assign(new Error("invalid payload"), { rejected: true });
    outbox.send.mockRejectedValue(rejected);

    await expect(syncPendingTransactions([fresh, legacy], outbox)).resolves.toBeUndefined();

    expect(outbox.update).toHaveBeenCalledWith(fresh, { status: "review", lastError: "invalid payload", delivery: "rejected" });
    expect(outbox.update).toHaveBeenCalledWith(legacy, { status: "review", lastError: "invalid payload", delivery: "uncertain" });
    expect(canDiscardPending(fresh)).toBe(true);
    expect(canDiscardPending(legacy)).toBe(false);
    expect(canDiscardPending(pending("timeout", "uncertain"))).toBe(false);
    expect(canDiscardPending(pending("rejected", "rejected"))).toBe(true);
  });

  it("does not claim or send when the browser reports offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const outbox = dependencies();

    await expect(syncPendingTransactions([pending("one")], outbox)).resolves.toBeUndefined();

    expect(outbox.claim).not.toHaveBeenCalled();
    expect(outbox.send).not.toHaveBeenCalled();
  });
});
