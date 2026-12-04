import { isCivilDate } from "@/lib/finance/local-date";
import type {
  AccountType,
  OperationType,
  PersonalAccount,
  PersonalLedger,
  PersonalTransaction,
  PurchaseItem,
} from "@/lib/finance/types";

export const personalLedgerLoadError = "No pudimos cargar tus finanzas personales. Volvé a intentar.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAccountType(value: unknown): value is AccountType {
  return value === "cash" || value === "bank" || value === "credit_card";
}

function isOperationType(value: unknown): value is OperationType {
  return value === "income" || value === "expense" || value === "card_purchase" || value === "transfer" || value === "card_payment";
}

function requiredText(value: unknown): string {
  if (typeof value !== "string") throw new Error(personalLedgerLoadError);
  return value;
}

function nullableText(value: unknown): string | null {
  if (value !== null && typeof value !== "string") throw new Error(personalLedgerLoadError);
  return value;
}

function numberValue(value: unknown): number {
  if ((typeof value !== "number" && typeof value !== "string") || value === "") throw new Error(personalLedgerLoadError);
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(personalLedgerLoadError);
  return number;
}

function optionalNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : numberValue(value);
}

function optionalText(value: unknown): string | null {
  return value === null || value === undefined ? null : requiredText(value);
}

function optionalDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!isCivilDate(value)) throw new Error(personalLedgerLoadError);
  return value;
}

function optionalTimestamp(value: unknown): string | null {
  const timestamp = optionalText(value);
  if (timestamp !== null && !Number.isFinite(Date.parse(timestamp))) throw new Error(personalLedgerLoadError);
  return timestamp;
}

function nullableId(value: unknown): string | null {
  return nullableText(value);
}

function parsePurchaseItem(value: unknown): PurchaseItem {
  if (!isRecord(value)) throw new Error(personalLedgerLoadError);
  const id = value.id === undefined ? undefined : requiredText(value.id);
  const transactionId = value.transaction_id === undefined ? undefined : requiredText(value.transaction_id);

  return {
    ...(id === undefined ? {} : { id }),
    ...(transactionId === undefined ? {} : { transactionId }),
    description: requiredText(value.description),
    quantity: numberValue(value.quantity),
    unitPrice: numberValue(value.unit_price),
  };
}

function parseBenefitApplication(value: unknown): PersonalTransaction["benefitApplication"] {
  if (value === null || value === undefined) return value;
  if (!isRecord(value)) throw new Error(personalLedgerLoadError);
  return {
    benefitId: nullableText(value.benefit_id),
    originalBenefitId: requiredText(value.original_benefit_id),
    eligiblePurchase: numberValue(value.eligible_purchase),
    estimatedRebate: numberValue(value.estimated_rebate),
  };
}

export function parsePersonalLedgerPayload(payload: unknown): PersonalLedger {
  try {
    if (!isRecord(payload) || !Array.isArray(payload.accounts) || !Array.isArray(payload.transactions)) {
      throw new Error(personalLedgerLoadError);
    }

    const accounts: PersonalAccount[] = payload.accounts.map((value) => {
      if (!isRecord(value) || !isAccountType(value.account_type)) throw new Error(personalLedgerLoadError);

      return {
        id: requiredText(value.id),
        spaceId: requiredText(value.space_id),
        accountType: value.account_type,
        institution: requiredText(value.institution),
        name: requiredText(value.name),
        currency: requiredText(value.currency),
        currentBalance: numberValue(value.current_balance),
        ...(value.retired_at === undefined ? {} : { retiredAt: optionalTimestamp(value.retired_at) }),
        accountNumber: optionalText(value.account_number),
        creditLimit: optionalNumber(value.credit_limit),
        closingDay: optionalNumber(value.statement_closing_day),
        dueDay: optionalNumber(value.payment_due_day),
        ...(value.statement_closing_date === undefined ? {} : { statementClosingDate: optionalDate(value.statement_closing_date) }),
        ...(value.payment_due_date === undefined ? {} : { paymentDueDate: optionalDate(value.payment_due_date) }),
        paymentAccountId: optionalText(value.payment_account_id),
      };
    });
    const currencyByAccountId = new Map(accounts.map((account) => [account.id, account.currency]));
    const transactions: PersonalTransaction[] = payload.transactions.map((value) => {
      if (!isRecord(value) || !isOperationType(value.operation_type)) throw new Error(personalLedgerLoadError);
      const sourceAccountId = nullableId(value.source_account_id);
      const destinationAccountId = nullableId(value.destination_account_id);
      const clientOperationId = optionalText(value.client_operation_id);
      const items = value.items === undefined ? [] : value.items;
      if (!Array.isArray(items)) throw new Error(personalLedgerLoadError);

      return {
        id: requiredText(value.id),
        operationType: value.operation_type,
        ...(clientOperationId === null ? {} : { clientOperationId }),
        ...(value.purged_source_label === undefined ? {} : { purgedSourceLabel: optionalText(value.purged_source_label) }),
        ...(value.purged_destination_label === undefined ? {} : { purgedDestinationLabel: optionalText(value.purged_destination_label) }),
        sourceAccountId,
        destinationAccountId,
        amount: numberValue(value.amount),
        currency: currencyByAccountId.get(sourceAccountId ?? "") ?? currencyByAccountId.get(destinationAccountId ?? "") ?? null,
        occurredOn: requiredText(value.occurred_on),
        category: nullableText(value.category),
        note: nullableText(value.note),
        merchant: nullableText(value.merchant),
        items: items.map(parsePurchaseItem),
        ...(value.benefit_application === undefined ? {} : { benefitApplication: parseBenefitApplication(value.benefit_application) }),
      };
    });

    return { accounts, transactions };
  } catch {
    throw new Error(personalLedgerLoadError);
  }
}
