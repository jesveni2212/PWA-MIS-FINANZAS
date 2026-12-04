import type { PersonalAccount, PersonalTransaction } from "@/lib/finance/types";

const recoveryMilliseconds = 30 * 24 * 60 * 60 * 1000;

export function recoveryDaysRemaining(retiredAt: string, now: number): number {
  const deadline = Date.parse(retiredAt) + recoveryMilliseconds;
  return Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - now) / 86_400_000)) : 0;
}

export function movementHasRetiredAccount(transaction: PersonalTransaction, accounts: PersonalAccount[]): boolean {
  return Boolean(transaction.purgedSourceLabel || transaction.purgedDestinationLabel)
    || accounts.some((account) => account.retiredAt
      && (account.id === transaction.sourceAccountId || account.id === transaction.destinationAccountId));
}
