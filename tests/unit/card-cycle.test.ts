import { describe, expect, it } from "vitest";
import { accountLabel, calculateCardCycle, calculateCardStatementAmount, daysUntil, nextCardPaymentDate } from "@/lib/finance/card-cycle";
import type { PersonalAccount } from "@/lib/finance/types";

const card: PersonalAccount = { id: "c1", spaceId: "s", accountType: "credit_card", institution: "GNB", name: "Visa", currency: "PYG", currentBalance: 1_000_000, closingDay: 20, dueDay: 5 };

describe("calculateCardCycle", () => {
  it("returns null without closing and due days", () => {
    expect(calculateCardCycle({ ...card, closingDay: null }, "2026-11-07")).toBeNull();
  });

  it("puts the due date in the month after closing when due day is earlier", () => {
    const cycle = calculateCardCycle(card, "2026-11-07");
    expect(cycle).toMatchObject({ lastClosing: "2026-10-20", nextClosing: "2026-11-20", dueDate: "2026-11-05" });
  });

  it("keeps the due date in the same month when due day is later than closing", () => {
    const cycle = calculateCardCycle({ ...card, closingDay: 5, dueDay: 20 }, "2026-11-07");
    expect(cycle).toMatchObject({ lastClosing: "2026-11-05", dueDate: "2026-11-20" });
  });

  it("clamps closing days to short months", () => {
    expect(calculateCardCycle({ ...card, closingDay: 31, dueDay: 10 }, "2026-03-01")?.lastClosing).toBe("2026-02-28");
  });
});

describe("calculateCardStatementAmount", () => {
  it("subtracts exact decimals without losing minor units even for large balances", () => {
    expect(calculateCardStatementAmount("0.50", ["0.10", "0.20"])).toBe("0.20");
    expect(calculateCardStatementAmount("900719925474099.35", ["0.01"])).toBe("900719925474099.34");
  });

  it("floors the remaining statement at zero and rejects invalid amounts", () => {
    expect(calculateCardStatementAmount("10.00", ["20.00"])).toBe("0.00");
    expect(calculateCardStatementAmount("10.00", ["NaN"])).toBeNull();
    expect(calculateCardStatementAmount("NaN", [])).toBeNull();
  });
});

describe("nextCardPaymentDate", () => {
  it("includes today's due day and clamps short months", () => {
    expect(nextCardPaymentDate("2026-11-05", 5)).toBe("2026-11-05");
    expect(nextCardPaymentDate("2026-11-07", 5)).toBe("2026-12-05");
    expect(nextCardPaymentDate("2026-02-28", 31)).toBe("2026-02-28");
    expect(nextCardPaymentDate("2026-12-31", 5)).toBe("2027-01-05");
  });
});

describe("helpers", () => {
  it("counts days between dates", () => expect(daysUntil("2026-11-10", "2026-11-07")).toBe(3));
  it("labels accounts with the last digits of the number", () => {
    expect(accountLabel({ accountType: "bank", institution: "Ueno", name: "Caja", accountNumber: "1234567" })).toBe("Ueno · Caja (…4567)");
    expect(accountLabel({ accountType: "cash", institution: "Efectivo", name: "Billetera", accountNumber: null })).toBe("Billetera");
  });
});
