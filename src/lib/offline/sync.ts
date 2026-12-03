import type { PersonalTransactionDraft } from "@/lib/finance/types";

export type PendingTransaction = {
  id: string;
  userId: string;
  draft: PersonalTransactionDraft & { clientOperationId: string };
  createdAt: string;
  attempts: number;
  status: "pending" | "review";
  lastError: string | null;
  // Older rows may already have been sent, even when attempts is zero.
  delivery?: "unsent" | "uncertain" | "rejected";
};

export function canDiscardPending(record: PendingTransaction): boolean {
  return record.delivery === "unsent" || record.delivery === "rejected";
}

export type SyncFailure = Pick<PendingTransaction, "status" | "lastError" | "delivery">;

type SyncDependencies = {
  claim: (record: PendingTransaction) => Promise<PendingTransaction | null>;
  send: (draft: PendingTransaction["draft"]) => Promise<string>;
  confirm: (record: PendingTransaction) => Promise<void>;
  update: (record: PendingTransaction, failure: SyncFailure) => Promise<void>;
};

export type SyncResult = {
  syncedCount: number;
  pendingCount: number;
  reviewCount: number;
  updated: boolean;
};

export function isDefinitiveRejection(error: unknown): boolean {
  return typeof error === "object" && error !== null && "rejected" in error && error.rejected === true;
}

export async function syncPendingTransactions(records: PendingTransaction[], dependencies: SyncDependencies): Promise<void> {
  for (const record of records) {
    if (typeof navigator === "undefined" || navigator.onLine === false) break;
    if (record.status === "review") continue;

    // Persist uncertainty before issuing the request. A different tab can then
    // discard an unsent row or observe a claimed row, never both.
    const claimed = await dependencies.claim(record);
    if (!claimed) continue;
    try {
      await dependencies.send(claimed.draft);
    } catch (error) {
      const rejected = isDefinitiveRejection(error);
      await dependencies.update(claimed, {
        lastError: error instanceof Error ? error.message : "No pudimos sincronizar el movimiento.",
        status: rejected ? "review" : "pending",
        delivery: rejected && claimed.delivery === "unsent" ? "rejected" : "uncertain",
      });
      if (!rejected) break;
      continue;
    }

    await dependencies.confirm(claimed);
  }
}
