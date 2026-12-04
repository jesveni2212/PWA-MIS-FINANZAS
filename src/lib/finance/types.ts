export type AccountType = "cash" | "bank" | "credit_card";

export type OperationType = "income" | "expense" | "card_purchase" | "transfer" | "card_payment";

export type PurchaseItemDraft = {
  description: string;
  quantity: string;
  unitPrice: string;
};

export type PurchaseItem = {
  id?: string;
  transactionId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
};

export type PersonalAccount = {
  id: string;
  spaceId: string;
  accountType: AccountType;
  institution: string;
  name: string;
  currency: string;
  currentBalance: number;
  /** Missing in pre-retirement offline snapshots. */
  retiredAt?: string | null;
  accountNumber?: string | null;
  creditLimit?: number | null;
  closingDay?: number | null;
  dueDay?: number | null;
  statementClosingDate?: string | null;
  paymentDueDate?: string | null;
  paymentAccountId?: string | null;
};

export type PersonalTransaction = {
  purgedSourceLabel?: string | null;
  purgedDestinationLabel?: string | null;
  id: string;
  operationType: OperationType;
  sourceAccountId: string | null;
  destinationAccountId: string | null;
  amount: number;
  currency: string | null;
  occurredOn: string;
  category: string | null;
  note: string | null;
  merchant: string | null;
  items: PurchaseItem[];
  /** Undefined is a legacy snapshot; null explicitly means no application. */
  benefitApplication?: { benefitId: string | null; originalBenefitId: string; eligiblePurchase: number; estimatedRebate: number } | null;
  syncStatus?: "synced" | "pending" | "review";
  canDiscardLocally?: boolean;
  clientOperationId?: string;
};

export type PersonalLedger = {
  accounts: PersonalAccount[];
  transactions: PersonalTransaction[];
};

export type PersonalTransactionDraft = {
  operationType: OperationType;
  sourceAccountId: string | null;
  destinationAccountId: string | null;
  amount: number;
  occurredOn: string;
  category?: string | null;
  note?: string | null;
  merchant?: string | null;
  items?: PurchaseItemDraft[];
  clientOperationId?: string;
};
