export type BenefitStatus = "draft" | "active" | "expired" | "disabled";
export type BenefitType = "rebate";
export type BenefitRecurrence = "monthly" | "weekly";
export type BenefitCapPeriod = "monthly" | "validity";
export type BenefitChannel = "all" | "physical" | "app" | "web";
export type BenefitPaymentMethod = "physical_card" | "wallet" | "qr" | "app" | "payment_link";

export const benefitPaymentMethods: { value: BenefitPaymentMethod; label: string; hint?: string }[] = [
  { value: "physical_card", label: "Tarjeta física" },
  { value: "wallet", label: "Apple Pay / Google Pay" },
  { value: "qr", label: "QR" },
  { value: "app", label: "A través de la aplicación", hint: "Ej.: Petrobras Premmia, Enex" },
  { value: "payment_link", label: "A través de link de pago", hint: "Ej.: Real Online" },
];

export type PersonalBenefit = {
  id: string;
  accountId: string;
  accountLabel: string;
  merchantName: string;
  merchantAliases: string[];
  benefitType: BenefitType;
  rateBps: number;
  purchaseCap: number;
  rebateCap: number;
  usedPurchase: number;
  usedRebate: number;
  currency: string;
  recurrence: BenefitRecurrence;
  capPeriod: BenefitCapPeriod;
  weekdays: number[];
  validFrom: string;
  validUntil: string;
  channel: BenefitChannel;
  conditions: string | null;
  sourceUrl: string | null;
  sourceCheckedAt: string | null;
  status: BenefitStatus;
  paymentMethods?: BenefitPaymentMethod[];
};

export type PersonalBenefitDraft = Omit<
  PersonalBenefit,
  "id" | "usedPurchase" | "usedRebate" | "status"
> & { status?: BenefitStatus };

export type BenefitSummary = {
  benefitCount: number;
  activeCount: number;
  totalPurchaseCap: number;
  totalRebateCap: number;
  usedPurchase: number;
  usedRebate: number;
  currency: string;
};

export type BenefitMatchInput = {
  accountId: string;
  merchant: string;
  amount: number;
  occurredOn: string;
  currency: string;
  channel?: BenefitChannel;
};

export type BenefitPreview = {
  eligiblePurchase: number;
  estimatedRebate: number;
  purchaseRemaining: number;
  rebateRemaining: number;
};
