import type { PersonalAccount, PersonalTransaction } from "@/lib/finance/types";

export type CardCycle = {
  lastClosing: string;
  nextClosing: string;
  dueDate: string;
  /** Statement amount to pay by dueDate to avoid interest. */
  amountToPay: number;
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

/**
 * Derives the current statement cycle of a card. Purchases after the last
 * closing belong to the next statement, so they are excluded from the amount.
 */
export function calculateCardCycle(account: PersonalAccount, transactions: PersonalTransaction[], todayIso: string): CardCycle | null {
  const closingDay = account.closingDay;
  const dueDay = account.dueDay;
  if (account.accountType !== "credit_card" || !closingDay || !dueDay) return null;

  const today = new Date(`${todayIso}T00:00:00.000Z`);
  const lastClosing = closingOnOrBefore(today, closingDay);
  const nextClosing = clampedDate(lastClosing.getUTCFullYear(), lastClosing.getUTCMonth() + 1, closingDay);
  let due = clampedDate(lastClosing.getUTCFullYear(), lastClosing.getUTCMonth(), dueDay);
  if (due <= lastClosing) due = clampedDate(lastClosing.getUTCFullYear(), lastClosing.getUTCMonth() + 1, dueDay);

  const lastClosingIso = iso(lastClosing);
  const afterClosing = transactions
    .filter((transaction) => transaction.operationType === "card_purchase" && transaction.sourceAccountId === account.id && transaction.occurredOn > lastClosingIso)
    .reduce((total, transaction) => total + transaction.amount, 0);

  return {
    lastClosing: lastClosingIso,
    nextClosing: iso(nextClosing),
    dueDate: iso(due),
    amountToPay: Math.max(0, account.currentBalance - afterClosing),
  };
}

export function daysUntil(targetIso: string, todayIso: string): number {
  return Math.round((Date.parse(`${targetIso}T00:00:00.000Z`) - Date.parse(`${todayIso}T00:00:00.000Z`)) / 86_400_000);
}

export function accountLabel(account: Pick<PersonalAccount, "accountType" | "institution" | "name" | "accountNumber">): string {
  const base = account.accountType === "cash" ? account.name : `${account.institution} · ${account.name}`;
  const number = account.accountNumber?.trim();
  return number ? `${base} (${number.length > 4 ? `…${number.slice(-4)}` : number})` : base;
}
