import { isCivilDate } from "@/lib/finance/local-date";
import type { PersonalAccount } from "@/lib/finance/types";

type CardCycleDates = {
  closing: string;
  due: string;
};

export type CardCycle = {
  statement: CardCycleDates & { estimated: boolean };
  next: CardCycleDates;
  /** The original due day, even when a short month clips a projected date. */
  dueDay: number;
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const civilTime = (date: string) => new Date(`${date}T00:00:00.000Z`);
const monthIndex = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();

function clampedDate(month: number, day: number): string {
  const first = new Date(0);
  first.setUTCFullYear(Math.floor(month / 12), month % 12, 1);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  first.setUTCDate(Math.min(day, last.getUTCDate()));
  return iso(first);
}

type CycleAccount = Pick<PersonalAccount, "accountType" | "closingDay" | "dueDay" | "statementClosingDate" | "paymentDueDate">;

export function calculateCardCycle(account: CycleAccount, today: string): CardCycle | null {
  if (account.accountType !== "credit_card" || !isCivilDate(today)) return null;
  const { statementClosingDate, paymentDueDate } = account;
  const anchor = isCivilDate(statementClosingDate) && isCivilDate(paymentDueDate) && paymentDueDate > statementClosingDate
    ? { closing: civilTime(statementClosingDate), due: civilTime(paymentDueDate) }
    : null;
  const closingDay = anchor?.closing.getUTCDate() ?? account.closingDay;
  const dueDay = anchor?.due.getUTCDate() ?? account.dueDay;
  if (!closingDay || !dueDay) return null;

  const dueMonthOffset = anchor ? monthIndex(anchor.due) - monthIndex(anchor.closing) : Number(dueDay <= closingDay);
  const currentMonth = monthIndex(civilTime(today));
  const statementMonth = currentMonth - Number(clampedDate(currentMonth, closingDay) > today);
  const project = (month: number): CardCycleDates => ({
    closing: clampedDate(month, closingDay),
    due: clampedDate(month + dueMonthOffset, dueDay),
  });
  const statement = project(statementMonth);

  return {
    statement: { ...statement, estimated: !anchor || statement.closing < iso(anchor.closing) },
    next: project(statementMonth + 1),
    dueDay,
  };
}

export function nextCardPaymentDate(cycle: CardCycle, today: string): string {
  return cycle.statement.due >= today ? cycle.statement.due : cycle.next.due;
}

export function daysUntil(targetIso: string, todayIso: string): number {
  return (civilTime(targetIso).getTime() - civilTime(todayIso).getTime()) / 86_400_000;
}

export function accountLabel(account: Pick<PersonalAccount, "accountType" | "institution" | "name" | "accountNumber">): string {
  const base = account.accountType === "cash" ? account.name : `${account.institution} · ${account.name}`;
  const number = account.accountNumber?.trim();
  return number ? `${base} (${number.length > 4 ? `…${number.slice(-4)}` : number})` : base;
}
