import type { PersonalAccount } from "@/lib/finance/types";
import { minorUnitsToDecimal, roundToMinorUnits } from "@/lib/finance/personal-ledger-decimal";

export type CardCycle = {
  lastClosing: string;
  nextClosing: string;
  dueDate: string;
};

const iso = (date: Date) => date.toISOString().slice(0, 10);

function clampedDate(year: number, month: number, day: number): Date {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, lastDay)));
}

function closingOnOrBefore(today: Date, day: number): Date {
  const thisMonth = clampedDate(today.getUTCFullYear(), today.getUTCMonth(), day);
  return thisMonth <= today ? thisMonth : clampedDate(today.getUTCFullYear(), today.getUTCMonth() - 1, day);
}

export function calculateCardCycle(account: PersonalAccount, todayIso: string): CardCycle | null {
  const closingDay = account.closingDay;
  const dueDay = account.dueDay;
  if (account.accountType !== "credit_card" || !closingDay || !dueDay) return null;

  const today = new Date(`${todayIso}T00:00:00.000Z`);
  const lastClosing = closingOnOrBefore(today, closingDay);
  const nextClosing = clampedDate(lastClosing.getUTCFullYear(), lastClosing.getUTCMonth() + 1, closingDay);
  let due = clampedDate(lastClosing.getUTCFullYear(), lastClosing.getUTCMonth(), dueDay);
  if (due <= lastClosing) due = clampedDate(lastClosing.getUTCFullYear(), lastClosing.getUTCMonth() + 1, dueDay);

  return { lastClosing: iso(lastClosing), nextClosing: iso(nextClosing), dueDate: iso(due) };
}

export function nextCardPaymentDate(todayIso: string, dueDay: number): string {
  const today = new Date(`${todayIso}T00:00:00.000Z`);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const due = clampedDate(year, month, dueDay);
  return iso(due >= today ? due : clampedDate(year, month + 1, dueDay));
}

/** The balance and purchases use the database's two-decimal scale, including legacy PYG amounts. */
export function calculateCardStatementAmount(balance: string, purchases: readonly string[]): string | null {
  const balanceMinor = roundToMinorUnits(balance, 2);
  if (balanceMinor === null) return null;

  let remaining = balanceMinor;
  for (const purchase of purchases) {
    const amountMinor = roundToMinorUnits(purchase, 2);
    if (amountMinor === null || amountMinor <= 0n) return null;
    remaining -= amountMinor;
  }
  return minorUnitsToDecimal(remaining > 0n ? remaining : 0n, 2);
}

export function daysUntil(targetIso: string, todayIso: string): number {
  return Math.round((Date.parse(`${targetIso}T00:00:00.000Z`) - Date.parse(`${todayIso}T00:00:00.000Z`)) / 86_400_000);
}

export function accountLabel(account: Pick<PersonalAccount, "accountType" | "institution" | "name" | "accountNumber">): string {
  const base = account.accountType === "cash" ? account.name : `${account.institution} · ${account.name}`;
  const number = account.accountNumber?.trim();
  return number ? `${base} (${number.length > 4 ? `…${number.slice(-4)}` : number})` : base;
}
