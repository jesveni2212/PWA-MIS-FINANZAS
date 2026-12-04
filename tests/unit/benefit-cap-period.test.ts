import { describe, expect, it } from "vitest";

import { benefitMonthStart, calculateBenefitPreview, projectBenefitUsage, remainingBenefitAmount, sumBenefitAmounts } from "@/lib/benefits/matching";
import { benefitValiditySummary } from "@/lib/benefits/validity-summary";
import type { BenefitMatchInput, PersonalBenefit } from "@/lib/benefits/types";
import type { PersonalTransaction } from "@/lib/finance/types";
import { parsePersonalLedgerPayload } from "@/lib/finance/ledger-payload";

const rule: PersonalBenefit = {
  id: "promotion", accountId: "card", accountLabel: "Continental · Crédito", merchantName: "Salemma",
  merchantAliases: [], benefitType: "rebate", rateBps: 3000, purchaseCap: 100.10, rebateCap: 30.03,
  usedPurchase: 0, usedRebate: 0, currency: "USD", recurrence: "monthly", capPeriod: "monthly",
  weekdays: [3], validFrom: "2027-02-01", validUntil: "2027-12-31", channel: "all", conditions: null,
  sourceUrl: null, sourceCheckedAt: null, status: "active",
};
const feb: BenefitMatchInput = { accountId: "card", merchant: "Salemma", amount: 200, currency: "USD", occurredOn: "2027-02-03" };
const march: BenefitMatchInput = { ...feb, occurredOn: "2027-03-03" };
const original: PersonalTransaction = {
  id: "purchase", operationType: "card_purchase", sourceAccountId: "card", destinationAccountId: null,
  amount: 200, currency: "USD", occurredOn: feb.occurredOn, category: null, note: null, merchant: "Salemma", items: [],
  benefitApplication: { benefitId: rule.id, originalBenefitId: rule.id, eligiblePurchase: 100.10, estimatedRebate: 30.03 },
};

describe("cap periods and purchase projections", () => {
  it("consumes February's pending cap without spending March's monthly cap", () => {
    const febRule = projectBenefitUsage([rule], [feb], feb)!;
    expect(calculateBenefitPreview(febRule, feb).estimatedRebate).toBe(0);
    const marchRule = projectBenefitUsage([rule], [feb], march)!;
    expect(calculateBenefitPreview(marchRule, march).estimatedRebate).toBe(30.03);
  });

  it("projects pending purchases across months for a whole-validity cap", () => {
    const projected = projectBenefitUsage([{ ...rule, capPeriod: "validity" }], [feb], march)!;
    expect(calculateBenefitPreview(projected, march)).toMatchObject({ eligiblePurchase: 0, estimatedRebate: 0 });
  });

  it("deducts only the edited purchase's application in the same monthly cap", () => {
    const projected = projectBenefitUsage([{ ...rule, usedPurchase: 100.10, usedRebate: 30.03 }], [], feb, original)!;
    expect(projected).toMatchObject({ usedPurchase: 0, usedRebate: 0 });
    expect(calculateBenefitPreview(projected, feb).estimatedRebate).toBe(30.03);
  });

  it("uses the destination month's usage when editing the date across months", () => {
    const fullMarch = { ...rule, usedPurchase: 100.10, usedRebate: 30.03 };
    expect(calculateBenefitPreview(projectBenefitUsage([fullMarch], [], march, original)!, march).estimatedRebate).toBe(0);
    expect(calculateBenefitPreview(projectBenefitUsage([rule], [], march, original)!, march).estimatedRebate).toBe(30.03);
  });

  it("reclaims the original application across months with a whole-validity cap", () => {
    const projected = projectBenefitUsage([{ ...rule, capPeriod: "validity", usedPurchase: 100.10, usedRebate: 30.03 }], [], march, original)!;
    expect(calculateBenefitPreview(projected, march).estimatedRebate).toBe(30.03);
  });

  it("does not deduct the original allocation from a different benefit or currency", () => {
    for (const changed of [{ ...rule, id: "other" }, { ...rule, currency: "PYG" }]) {
      const projected = projectBenefitUsage([{ ...changed, usedPurchase: 50, usedRebate: 15 }], [], { ...feb, currency: changed.currency }, original)!;
      expect(projected.usedPurchase).toBe(50);
    }
  });

  it("does not project an ambiguous pending purchase", () => {
    const projected = projectBenefitUsage([rule, { ...rule, id: "other", validUntil: "2027-02-28" }], [feb], march)!;
    expect(projected.usedPurchase).toBe(0);
  });

  it("accumulates decimal amounts using integer minor units", () => {
    expect(sumBenefitAmounts(0.1, 0.2)).toBe(0.3);
    expect(remainingBenefitAmount(0.3, 0.1)).toBe(0.2);
    expect(remainingBenefitAmount(0.1, 0.3)).toBe(0);
  });

  it("describes arbitrary civil-date ranges without shifting them across time zones", () => {
    expect(benefitValiditySummary([3], "2027-02-01", "2027-12-31"))
      .toBe("Todos los miércoles, del 01/02/2027 al 31/12/2027");
    expect(benefitValiditySummary([3, 1, 3], "2027-02-01", "2027-12-31"))
      .toBe("Todos los lunes y miércoles, del 01/02/2027 al 31/12/2027");
    expect(benefitMonthStart("2027-03-03")).toBe("2027-03-01");
  });

  it("reads an orphaned application and distinguishes it from legacy ledger metadata", () => {
    const movement = {
      id: "purchase", operation_type: "card_purchase", source_account_id: "card", destination_account_id: null,
      amount: "200", occurred_on: "2027-02-03", category: null, note: null, merchant: "Salemma", items: [],
    };
    const accounts = [{ id: "card", space_id: "space", account_type: "credit_card", institution: "Continental", name: "Crédito", currency: "USD", current_balance: "200" }];
    const decode = (transaction: object) => parsePersonalLedgerPayload({ accounts, transactions: [transaction] }).transactions[0];
    expect(decode(movement).benefitApplication).toBeUndefined();
    expect(decode({ ...movement, benefit_application: null }).benefitApplication).toBeNull();
    expect(decode({ ...movement, benefit_application: { benefit_id: null, original_benefit_id: "promotion", eligible_purchase: "100.10", estimated_rebate: "30.03" } }).benefitApplication)
      .toEqual({ benefitId: null, originalBenefitId: "promotion", eligiblePurchase: 100.10, estimatedRebate: 30.03 });
  });
});
