import { describe, expect, it } from "vitest";
import { accountLabel, calculateCardCycle, daysUntil } from "@/lib/finance/card-cycle";
import type { PersonalAccount, PersonalTransaction } from "@/lib/finance/types";

const card: PersonalAccount = { id: "c1", spaceId: "s", accountType: "credit_card", institution: "GNB", name: "Visa", currency: "PYG", currentBalance: 1_000_000, closingDay: 20, dueDay: 5 };
const purchase = (occurredOn: string, amount: number): PersonalTransaction => ({ id: occurredOn, operationType: "card_purchase", sourceAccountId: "c1", destinationAccountId: null, amount, currency: "PYG", occurredOn, category: null, note: null, merchant: null, items: [] });

describe("calculateCardCycle", () => {
  it("returns null without closing and due days", () => {
    expect(calculateCardCycle({ ...card, closingDay: null }, [], "2026-11-07")).toBeNull();
  });

  it("puts the due date in the month after closing when due day is earlier", () => {
    const cycle = calculateCardCycle(card, [], "2026-11-07");
    expect(cycle).toMatchObject({ lastClosing: "2026-10-20", nextClosing: "2026-11-20", dueDate: "2026-11-05" });
  });

  it("keeps the due date in the same month when due day is later than closing", () => {
    const cycle = calculateCardCycle({ ...card, closingDay: 5, dueDay: 20 }, [], "2026-11-07");
    expect(cycle).toMatchObject({ lastClosing: "2026-11-05", dueDate: "2026-11-20" });
  });

  it("excludes purchases made after the last closing from the amount", () => {
    const cycle = calculateCardCycle(card, [purchase("2026-10-25", 300_000), purchase("2026-10-10", 700_000)], "2026-11-07");
    expect(cycle?.amountToPay).toBe(700_000);
  });

  it("clamps closing days to short months", () => {
    expect(calculateCardCycle({ ...card, closingDay: 31, dueDay: 10 }, [], "2026-03-01")?.lastClosing).toBe("2026-02-28");
  });
});

describe("helpers", () => {
  it("counts days between dates", () => expect(daysUntil("2026-11-10", "2026-11-07")).toBe(3));
  it("labels accounts with the last digits of the number", () => {
    expect(accountLabel({ accountType: "bank", institution: "Ueno", name: "Caja", accountNumber: "1234567" })).toBe("Ueno · Caja (…4567)");
    expect(accountLabel({ accountType: "cash", institution: "Efectivo", name: "Billetera", accountNumber: null })).toBe("Billetera");
  });
});
