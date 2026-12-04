import { parsePersonalLedgerPayload, personalLedgerLoadError } from "@/lib/finance/ledger-payload";
import { createClient } from "@/lib/supabase/client";
import type {
  OperationType,
  PersonalAccount,
  PersonalLedger,
  PersonalTransactionDraft,
  PurchaseItem,
  PurchaseItemDraft,
} from "@/lib/finance/types";

const saveError = "No pudimos guardar la operación. Revisá los datos e intentá de nuevo.";
const itemError = "Revisá los ítems de compra.";

function nullableText(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized || null;
}

export function normalizePurchaseItems(items: PurchaseItemDraft[]): PurchaseItem[] {
  return items.map((item) => {
    const description = item.description.trim();
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);

    if (!description || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error(itemError);
    }

    return { description, quantity, unitPrice };
  });
}

export function validateOperationAccounts(
  operationType: OperationType,
  sourceAccountId: string | null,
  destinationAccountId: string | null,
  accounts: PersonalAccount[],
): string | null {
  const source = sourceAccountId ? accounts.find((account) => account.id === sourceAccountId) : undefined;
  const destination = destinationAccountId ? accounts.find((account) => account.id === destinationAccountId) : undefined;
  if (source?.retiredAt || destination?.retiredAt) return "La cuenta está dada de baja. Recuperala antes de usarla.";
  const validSource = source && source.accountType !== "credit_card";
  const validDestination = destination && destination.accountType !== "credit_card";

  if (operationType === "income") {
    return sourceAccountId || !validDestination ? "Seleccioná una cuenta de destino disponible válida." : null;
  }

  if (operationType === "expense") {
    return !validSource || destinationAccountId ? "Seleccioná una cuenta de origen disponible válida." : null;
  }

  if (operationType === "card_purchase") {
    return !source || source.accountType !== "credit_card" || destinationAccountId
      ? "Seleccioná una tarjeta de crédito válida." : null;
  }

  if (!source || !destination || sourceAccountId === destinationAccountId) {
    return "Seleccioná cuentas de origen y destino diferentes.";
  }

  if (operationType === "transfer") {
    if (!validSource) return "Seleccioná una cuenta de origen disponible válida.";
    if (!validDestination) return "Seleccioná una cuenta de destino disponible válida.";
  } else if (operationType === "card_payment") {
    if (!validSource) return "Seleccioná una cuenta de origen disponible válida.";
    if (destination.accountType !== "credit_card") return "Seleccioná una tarjeta de destino válida.";
  }

  return source.currency !== destination.currency ? "Las cuentas deben usar la misma moneda." : null;
}

export async function loadPersonalLedger(): Promise<PersonalLedger> {
  try {
    const { data, error } = await createClient().rpc("get_personal_ledger", { p_limit: 200 });
    if (error) throw new Error(personalLedgerLoadError);
    return parsePersonalLedgerPayload(data);
  } catch {
    throw new Error(personalLedgerLoadError);
  }
}

export async function loadCardStatementAmount(
  cardId: string,
  closing: string,
  today: string,
  signal: AbortSignal,
): Promise<string | null> {
  const { data, error } = await createClient().rpc("get_card_statement_amount", {
    p_account_id: cardId,
    p_closing_on: closing,
    p_today: today,
  }).abortSignal(signal);
  return !error && typeof data === "string" && /^\d+(?:\.\d{1,2})?$/.test(data) ? data : null;
}

export async function recordPersonalTransaction(draft: PersonalTransactionDraft, accounts: PersonalAccount[]): Promise<string> {
  const validationError = validateOperationAccounts(draft.operationType, draft.sourceAccountId, draft.destinationAccountId, accounts);
  if (validationError) throw new Error(validationError);
  return sendPersonalTransaction(draft);
}

function transactionArgs(draft: PersonalTransactionDraft) {
  if (!Number.isFinite(draft.amount) || draft.amount <= 0 || !draft.occurredOn) throw new Error(saveError);
  const items = normalizePurchaseItems(draft.items ?? []);
  return {
    p_operation_type: draft.operationType,
    p_source_account_id: draft.sourceAccountId,
    p_destination_account_id: draft.destinationAccountId,
    p_amount: draft.amount,
    p_occurred_on: draft.occurredOn,
    p_category: nullableText(draft.category),
    p_note: nullableText(draft.note),
    p_merchant: nullableText(draft.merchant),
    p_items: items.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unit_price: item.unitPrice,
    })),
  };
}

async function transactionRpc(rpc: string, args: Record<string, unknown>, message: string): Promise<unknown> {
  const { data, error, status } = await createClient().rpc(rpc, args);
  if (error) {
    const conflict = error.code === "PT409";
    // Only known PostgreSQL validation errors confirm this attempt rolled back.
    const rejected = /^(22|23)[A-Z0-9]{3}$/.test(error.code)
      || (error.code === "42501" && ["Source account ownership is required", "Destination account ownership is required"].includes(error.message));
    throw Object.assign(new Error(conflict ? "Ese movimiento ya cambió. Sincronizá para ver la versión actual."
      : error.message === "Account is retired" ? "La cuenta está dada de baja. Recuperala antes de usarla."
      : error.message === "Movement has a purged account" ? "Este movimiento conserva una cuenta eliminada y no se puede modificar."
      : message), {
      status,
      rejected,
      conflict,
    });
  }
  return data;
}

// Outbox retries must reach the reservation lookup even if an account is gone.
export async function sendPersonalTransaction(draft: PersonalTransactionDraft): Promise<string> {
  const id = await transactionRpc("record_personal_transaction", {
    ...transactionArgs(draft),
    p_client_operation_id: draft.clientOperationId ?? crypto.randomUUID(),
  }, saveError);
  if (typeof id !== "string") throw new TypeError(saveError);
  return id;
}

export async function lookupPersonalTransactionOperation(clientOperationId: string): Promise<string | null> {
  const message = "No pudimos comprobar si se recibió el movimiento.";
  const id = await transactionRpc("get_personal_transaction_operation", { p_client_operation_id: clientOperationId }, message);
  if (typeof id !== "string" && id !== null) throw new TypeError(message);
  return id;
}

export async function editPersonalTransaction(transactionId: string, requestId: string, draft: PersonalTransactionDraft): Promise<void> {
  const message = "No pudimos confirmar la edición. Intentá guardar de nuevo.";
  const id = await transactionRpc("edit_personal_transaction", {
    ...transactionArgs(draft),
    p_transaction_id: transactionId,
    p_request_id: requestId,
  }, message);
  if (typeof id !== "string") throw new TypeError(message);
}

export async function voidPersonalTransaction(transactionId: string): Promise<void> {
  const message = "No pudimos confirmar la anulación. Sincronizá para comprobar el movimiento.";
  const id = await transactionRpc("void_personal_transaction", { p_transaction_id: transactionId }, message);
  if (id !== transactionId) throw new TypeError(message);
}
