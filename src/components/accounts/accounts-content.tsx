"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useBalancesHidden } from "@/components/app-shell";
import { AccountCard } from "@/components/accounts/account-card";
import { AccountForm } from "@/components/accounts/account-form";
import { usePersonalFinance } from "@/components/finance/personal-finance-provider";
import { accountLabel, calculateCardCycle, nextCardPaymentDate } from "@/lib/finance/card-cycle";
import { PARAGUAY_TIME_ZONE, todayInParaguay } from "@/lib/finance/local-date";
import type { PersonalAccount } from "@/lib/finance/types";
import { createReminder } from "@/lib/reminders/repository";
import { createClient } from "@/lib/supabase/client";

export function AccountsContent() {
  const balancesHidden = useBalancesHidden();
  const { ledger, lastUpdatedAt, refresh } = usePersonalFinance();
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const reminderLocks = useRef(new Set<string>());
  const [lockedReminders, setLockedReminders] = useState<ReadonlySet<string>>(new Set());
  const [today, setToday] = useState(() => todayInParaguay());

  useEffect(() => {
    const updateToday = () => setToday(todayInParaguay());
    window.addEventListener("focus", updateToday);
    const interval = window.setInterval(updateToday, 60_000);
    return () => {
      window.removeEventListener("focus", updateToday);
      window.clearInterval(interval);
    };
  }, []);
  const reloadAccounts = useCallback(async () => {
    setRefreshing(true);
    setError(false);
    try {
      await refresh();
    } catch {
      setError(true);
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  const accounts = ledger.accounts;
  const available = accounts.filter((account) => account.accountType !== "credit_card");
  const creditCards = accounts.filter((account) => account.accountType === "credit_card");
  const setMessage = (id: string, message: string) => setMessages((current) => ({ ...current, [id]: message }));

  async function deleteCard(account: PersonalAccount, expectedBenefits: number | null): Promise<number | null> {
    let message = "No pudimos comprobar o eliminar la tarjeta. Intentá de nuevo.";
    try {
      const { data, error } = await createClient().rpc("delete_personal_credit_card", {
        p_account_id: account.id, p_expected_benefits: expectedBenefits,
      });
      if (error?.code === "23503") message = "No se puede eliminar: tiene movimientos. Primero anulalos.";
      if (error || (data !== null && (typeof data !== "number" || !Number.isSafeInteger(data) || data < 0))) {
        throw new Error("Invalid card deletion response");
      }
      return data as number | null;
    } catch {
      setMessage(account.id, message);
      throw new Error("Card deletion failed");
    }
  }

  async function deleteAccount(account: PersonalAccount, expectedBenefits?: number): Promise<number | null | void> {
    if (account.accountType === "credit_card") {
      const count = await deleteCard(account, expectedBenefits ?? null);
      if (count !== null) return count;
      await reloadAccounts();
      return null;
    }
    const { error: deleteError } = await createClient().from("accounts").delete().eq("id", account.id);
    if (deleteError) {
      setMessage(account.id, deleteError.code === "23503"
        ? "No se puede eliminar: tiene movimientos. Primero anulalos."
        : "No pudimos eliminar la cuenta. Intentá de nuevo.");
      return;
    }
    await reloadAccounts();
  }

  async function createPaymentReminder(account: PersonalAccount) {
    const currentDate = todayInParaguay();
    const cycle = calculateCardCycle(account, currentDate);
    if (!cycle || reminderLocks.current.has(account.id)) return;
    reminderLocks.current.add(account.id);
    setLockedReminders(new Set(reminderLocks.current));
    const name = `Pago de tarjeta ${accountLabel(account)}`;
    try {
      const { data: existing, error: lookupError } = await createClient().from("financial_reminders")
        .select("id").eq("name", name).limit(1);
      if (lookupError || !existing) throw new Error("No se pudo consultar el recordatorio.");
      if (existing.length > 0) {
        setMessage(account.id, "Ya existe un recordatorio para el pago de esta tarjeta.");
        return;
      }

      const id = await createReminder({
        name,
        category: "Tarjeta de crédito",
        amount: null,
        currency: null,
        recurrenceRule: { type: "monthly", day: cycle.dueDay },
        startDate: nextCardPaymentDate(cycle, currentDate),
        notifyDaysBefore: 3,
        timezone: PARAGUAY_TIME_ZONE,
      });
      if (!id) throw new Error("No se pudo confirmar la creación del recordatorio.");
      setMessage(account.id, "Recordatorio creado para el pago de esta tarjeta.");
    } catch {
      reminderLocks.current.delete(account.id);
      setLockedReminders(new Set(reminderLocks.current));
      setMessage(account.id, "No pudimos crear el recordatorio. Intentá de nuevo.");
    }
  }

  const renderAccount = (account: PersonalAccount) => <li key={account.id}>
    {editingId === account.id
      ? <AccountForm account={account} accounts={accounts} onCancel={() => setEditingId(null)} onCreated={async () => { await reloadAccounts(); setEditingId(null); }} />
      : <AccountCard
        account={account}
        actionMessage={messages[account.id]}
        cycle={calculateCardCycle(account, today)}
        hidden={balancesHidden}
        onCreateReminder={() => createPaymentReminder(account)}
        onDelete={(expectedBenefits) => deleteAccount(account, expectedBenefits)}
        onPrepareDelete={account.accountType === "credit_card" ? async () => {
          setMessage(account.id, "");
          const count = await deleteCard(account, null);
          if (count === null) throw new Error("Expected a benefit count");
          return count;
        } : undefined}
        onEdit={() => setEditingId(account.id)}
        paymentAccount={accounts.find((candidate) => candidate.id === account.paymentAccountId) ?? null}
        reminderLocked={lockedReminders.has(account.id)}
        statementRevision={lastUpdatedAt}
        today={today}
      />}
  </li>;

  return <div className="grid gap-10">
    {error ? <div className="grid justify-items-start gap-3" role="status"><p>No pudimos actualizar tus cuentas. Volvé a intentar.</p><button className="rounded-xl border border-border px-4 py-2 font-semibold disabled:opacity-60" disabled={refreshing} onClick={() => void reloadAccounts()} type="button">Reintentar</button></div> : null}
    <AccountForm accounts={accounts} onCreated={reloadAccounts} />
    <section aria-labelledby="available-accounts-heading" className="grid gap-4"><div className="flex items-baseline justify-between gap-3"><h2 className="font-serif text-2xl font-semibold" id="available-accounts-heading">Disponible</h2><span className="text-sm text-muted">{available.length} cuentas</span></div>{available.length ? <ul className="grid gap-3 sm:grid-cols-2">{available.map(renderAccount)}</ul> : <p className="rounded-2xl border border-border p-5 text-muted">Todavía no creaste cuentas disponibles.</p>}</section>
    <section aria-labelledby="credit-accounts-heading" className="grid gap-4"><div className="flex items-baseline justify-between gap-3"><h2 className="font-serif text-2xl font-semibold" id="credit-accounts-heading">Tarjetas de crédito</h2><span className="text-sm text-muted">{creditCards.length} tarjetas</span></div>{creditCards.length ? <ul className="grid gap-3 sm:grid-cols-2">{creditCards.map(renderAccount)}</ul> : <p className="rounded-2xl border border-border p-5 text-muted">Todavía no registraste tarjetas de crédito.</p>}</section>
  </div>;
}
