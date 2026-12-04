import { minorUnitsToDecimal, roundToMinorUnits } from "@/lib/finance/personal-ledger-decimal";
import { normalizePurchaseItems } from "@/lib/finance/personal-ledger";
import type { PersonalLedger, PersonalTransaction, PersonalTransactionDraft } from "@/lib/finance/types";

function nullableText(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized || null;
}

export function applyPendingTransaction(ledger: PersonalLedger, draft: PersonalTransactionDraft, pendingId: string, affectBalances = true): PersonalLedger {
  void pendingId;
  const clientOperationId = draft.clientOperationId;
  if (!clientOperationId || ledger.transactions.some((transaction) => transaction.clientOperationId === clientOperationId || transaction.id === `pending:${clientOperationId}`)) {
    return ledger;
  }

  const accounts = ledger.accounts.map((account) => ({ ...account }));
  const source = draft.sourceAccountId ? accounts.find((account) => account.id === draft.sourceAccountId) : undefined;
  const destination = draft.destinationAccountId ? accounts.find((account) => account.id === draft.destinationAccountId) : undefined;
  // Keep the rejected row visible for review, without applying its amount.
  const blockedAccount = Boolean(source?.retiredAt || destination?.retiredAt)
    || Boolean(draft.sourceAccountId && !source) || Boolean(draft.destinationAccountId && !destination);
  const amount = roundToMinorUnits(String(draft.amount), 2);
  if (amount === null) return ledger;

  const deltas = new Map<string, bigint>();
  const addDelta = (accountId: string | null, delta: bigint) => {
    if (accountId) deltas.set(accountId, (deltas.get(accountId) ?? 0n) + delta);
  };

  if (draft.operationType === "income") addDelta(draft.destinationAccountId, amount);
  if (draft.operationType === "expense") addDelta(draft.sourceAccountId, -amount);
  if (draft.operationType === "card_purchase") addDelta(draft.sourceAccountId, amount);
  if (draft.operationType === "transfer") {
    addDelta(draft.sourceAccountId, -amount);
    addDelta(draft.destinationAccountId, amount);
  }
  if (draft.operationType === "card_payment") {
    addDelta(draft.sourceAccountId, -amount);
    addDelta(draft.destinationAccountId, -amount);
  }

  const transaction: PersonalTransaction = {
    id: `pending:${clientOperationId}`,
    clientOperationId,
    syncStatus: "pending",
    operationType: draft.operationType,
    sourceAccountId: draft.sourceAccountId,
    destinationAccountId: draft.destinationAccountId,
    amount: draft.amount,
    currency: source?.currency ?? destination?.currency ?? null,
    occurredOn: draft.occurredOn,
    category: nullableText(draft.category),
    note: nullableText(draft.note),
    merchant: nullableText(draft.merchant),
    items: normalizePurchaseItems(draft.items ?? []),
  };

  return {
    accounts: accounts.map((account) => {
      const delta = affectBalances && !blockedAccount ? deltas.get(account.id) : undefined;
      const balance = roundToMinorUnits(String(account.currentBalance), 2);
      return delta === undefined || balance === null ? account
        : { ...account, currentBalance: Number(minorUnitsToDecimal(balance + delta, 2)) };
    }),
    transactions: [transaction, ...ledger.transactions.map((existing) => ({ ...existing, items: [...existing.items] }))],
  };
}
