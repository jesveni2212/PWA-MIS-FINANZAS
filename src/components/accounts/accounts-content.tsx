"use client";

import { useCallback, useState } from "react";

import { useBalancesHidden } from "@/components/app-shell";
import { AccountCard } from "@/components/accounts/account-card";
import { AccountForm } from "@/components/accounts/account-form";
import { usePersonalFinance } from "@/components/finance/personal-finance-provider";
import { accountLabel, calculateCardCycle } from "@/lib/finance/card-cycle";
import type { PersonalAccount } from "@/lib/finance/types";
import { createReminder } from "@/lib/reminders/repository";
import { createClient } from "@/lib/supabase/client";

export function AccountsContent() {
  const balancesHidden = useBalancesHidden();
  const { ledger, refresh } = usePersonalFinance();
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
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

  async function deleteAccount(account: PersonalAccount) {
    const { error: deleteError } = await createClient().from("accounts").delete().eq("id", account.id);
    if (deleteError) {
      setMessage(account.id, deleteError.code === "23503"
        ? "No se puede eliminar: tiene movimientos registrados."
        : "No pudimos eliminar la cuenta. Intentá de nuevo.");
      return;
    }
    await reloadAccounts();
  }

  async function createPaymentReminder(account: PersonalAccount) {
    const cycle = calculateCardCycle(account, ledger.transactions, today);
    if (!cycle || !account.dueDay) return;
    try {
      await createReminder({
        name: `Pago de tarjeta ${accountLabel(account)}`,
        category: "Tarjeta de crédito",
        amount: null,
        currency: null,
        recurrenceRule: { type: "monthly", day: account.dueDay },
        startDate: cycle.dueDate,
        notifyDaysBefore: 3,
        timezone: "America/Asuncion",
      });
      setMessage(account.id, "Listo: te avisamos 3 días antes de cada vencimiento.");
    } catch {
      setMessage(account.id, "No pudimos crear el recordatorio. Intentá de nuevo.");
    }
  }

  const renderAccount = (account: PersonalAccount) => <li key={account.id}>
    {editingId === account.id
      ? <AccountForm account={account} accounts={accounts} onCancel={() => setEditingId(null)} onCreated={async () => { await reloadAccounts(); setEditingId(null); }} />
      : <AccountCard
        account={account}
        actionMessage={messages[account.id]}
        cycle={calculateCardCycle(account, ledger.transactions, today)}
        hidden={balancesHidden}
        onCreateReminder={() => createPaymentReminder(account)}
        onDelete={() => deleteAccount(account)}
        onEdit={() => setEditingId(account.id)}
        paymentAccount={accounts.find((candidate) => candidate.id === account.paymentAccountId) ?? null}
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
