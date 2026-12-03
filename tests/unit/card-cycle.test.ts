import { describe, expect, it } from "vitest";
import { accountLabel, calculateCardCycle, daysUntil, nextCardPaymentDate } from "@/lib/finance/card-cycle";
import type { PersonalAccount } from "@/lib/finance/types";

const legacy: PersonalAccount = { id: "c1", spaceId: "s", accountType: "credit_card", institution: "GNB", name: "Visa", currency: "PYG", currentBalance: 1_000_000, closingDay: 20, dueDay: 5 };
const dated: PersonalAccount = { ...legacy, statementClosingDate: "2026-12-17", paymentDueDate: "2027-01-05" };

describe("calculateCardCycle", () => {
  it("finds both pairs for the example and estimates the prior statement", () => {
    const cycle = calculateCardCycle(dated, "2026-12-02");
    expect(cycle).toEqual({
      statement: { closing: "2026-11-17", due: "2026-12-05", estimated: true },
      next: { closing: "2026-12-17", due: "2027-01-05" },
      dueDay: 5,
    });
    if (!cycle) throw new Error("Expected a cycle");
    expect(nextCardPaymentDate(cycle, "2026-12-02")).toBe("2026-12-05");
    expect(nextCardPaymentDate(cycle, "2026-12-05")).toBe("2026-12-05");
    expect(nextCardPaymentDate(cycle, "2026-12-06")).toBe("2027-01-05");
  });

  it("recognizes the anchor on closing day and keeps offsets longer than one month", () => {
    expect(calculateCardCycle({ ...dated, paymentDueDate: "2027-02-05" }, "2026-12-17")).toEqual({
      statement: { closing: "2026-12-17", due: "2027-02-05", estimated: false },
      next: { closing: "2027-01-17", due: "2027-03-05" },
      dueDay: 5,
    });
  });

  it("projects from the anchors through leap February and restores the original days in March", () => {
    const monthEnd = { ...dated, statementClosingDate: "2028-01-30", paymentDueDate: "2028-01-31" };
    expect(calculateCardCycle(monthEnd, "2028-03-01")).toEqual({
      statement: { closing: "2028-02-29", due: "2028-02-29", estimated: false },
      next: { closing: "2028-03-30", due: "2028-03-31" },
      dueDay: 31,
    });
  });

  it("uses legacy days in the same or following month", () => {
    expect(calculateCardCycle(legacy, "2026-11-07")?.statement).toEqual({
      closing: "2026-10-20", due: "2026-11-05", estimated: true,
    });
    expect(calculateCardCycle({ ...legacy, closingDay: 5, dueDay: 20 }, "2026-11-07")?.statement).toEqual({
      closing: "2026-11-05", due: "2026-11-20", estimated: true,
    });
    expect(calculateCardCycle({ ...legacy, closingDay: 31 }, "2026-03-01")?.statement.closing).toBe("2026-02-28");
  });

  it("requires a configured card and a valid date", () => {
    expect(calculateCardCycle({ ...legacy, closingDay: null }, "2026-11-07")).toBeNull();
    expect(calculateCardCycle(dated, "2026-02-29")).toBeNull();
    expect(calculateCardCycle({ ...dated, accountType: "bank" }, "2026-11-07")).toBeNull();
  });
});

describe("helpers", () => {
  it("counts days between dates", () => expect(daysUntil("2026-11-10", "2026-11-07")).toBe(3));
  it("labels accounts with the last digits of the number", () => {
    expect(accountLabel({ accountType: "bank", institution: "Ueno", name: "Caja", accountNumber: "1234567" })).toBe("Ueno · Caja (…4567)");
    expect(accountLabel({ accountType: "cash", institution: "Efectivo", name: "Billetera", accountNumber: null })).toBe("Billetera");
  });
});
