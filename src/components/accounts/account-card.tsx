"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { MoneyValue } from "@/components/ui/money-value";
import { accountLabel, daysUntil, type CardCycle } from "@/lib/finance/card-cycle";
import { formatCivilDate } from "@/lib/finance/local-date";
import { formatMoneyInput } from "@/lib/finance/money";
import { loadCardStatementAmount } from "@/lib/finance/personal-ledger";
import { minorUnitsToDecimal, roundMoneyDraft, roundToMinorUnits } from "@/lib/finance/personal-ledger-decimal";
import type { PersonalAccount } from "@/lib/finance/types";

type AccountCardProps = {
  account: PersonalAccount;
  hidden: boolean;
  cycle?: CardCycle | null;
  today: string;
  statementRevision?: string | null;
  reminderLocked?: boolean;
  paymentAccount?: PersonalAccount | null;
  actionMessage?: string;
  onEdit?: () => void;
  onPrepareDelete?: () => Promise<number>;
  onDelete?: (expectedBenefits?: number) => void | number | null | Promise<void | number | null>;
  onCreateReminder?: () => void | Promise<void>;
};

const buttonClass = "rounded-lg border border-border px-3 py-1.5 text-sm font-semibold hover:border-signal";

export function AccountCard({
  account, hidden, cycle, today, statementRevision, reminderLocked, paymentAccount, actionMessage, onEdit, onPrepareDelete, onDelete, onCreateReminder,
}: AccountCardProps) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [benefitCount, setBenefitCount] = useState<number>();
  const [countChanged, setCountChanged] = useState(false);
  async function prepareDelete() {
    setDeleteBusy(true);
    setCountChanged(false);
    try {
      setBenefitCount(await onPrepareDelete?.());
      setConfirmingDelete(true);
    } catch { /* The parent displays the server error. */ }
    finally { setDeleteBusy(false); }
  }
  async function confirmDelete() {
    setDeleteBusy(true);
    try {
      const count = await onDelete?.(benefitCount);
      if (typeof count === "number") {
        setBenefitCount(count);
        setCountChanged(true);
      } else setConfirmingDelete(false);
    } catch { /* Keep the confirmation open so the user can retry. */ }
    finally { setDeleteBusy(false); }
  }
  const [connection, setConnection] = useState({ online: true, revision: 0 });
  const [statement, setStatement] = useState<{ key: string; amount: string | null } | null>(null);
  const { id } = account;
  const lastClosing = cycle?.statement.closing;
  const statementKey = JSON.stringify([id, lastClosing, today, statementRevision, connection.revision]);

  useEffect(() => {
    const updateConnection = () => setConnection((previous) => ({
      online: navigator.onLine !== false,
      revision: previous.revision + 1,
    }));
    const events = ["online", "offline", "focus"];
    for (const event of events) window.addEventListener(event, updateConnection);
    if (navigator.onLine === false) updateConnection();
    return () => {
      for (const event of events) window.removeEventListener(event, updateConnection);
    };
  }, []);

  useEffect(() => {
    if (!lastClosing || !connection.online || navigator.onLine === false) return;

    const controller = new AbortController();
    async function load(closing: string) {
      const amount = await loadCardStatementAmount(id, closing, today, controller.signal).catch(() => null);
      if (!controller.signal.aborted) setStatement({ key: statementKey, amount });
    }
    void load(lastClosing);
    return () => controller.abort();
  }, [connection.online, id, lastClosing, statementKey, today]);

  const statementLoading = connection.online && statement?.key !== statementKey;
  const amountToPay = connection.online && statement?.key === statementKey ? statement.amount : null;
  const statementAmount = amountToPay === null ? null : roundMoneyDraft(amountToPay, account.currency === "PYG" ? 0 : 2);
  const isCreditCard = account.accountType === "credit_card";
  const label = isCreditCard ? "Tarjeta de crédito" : account.accountType === "cash" ? "Efectivo disponible" : "Cuenta disponible";
  const daysToDue = cycle ? daysUntil(cycle.statement.due, today) : null;
  const dueSoon = daysToDue !== null && daysToDue >= 0 && daysToDue <= 5 && /[1-9]/.test(statementAmount ?? "");
  const creditLimit = !account.creditLimit ? null : roundToMinorUnits(String(account.creditLimit), 2);
  const cardDebt = roundToMinorUnits(String(account.currentBalance), 2);
  const available = creditLimit !== null && cardDebt !== null ? creditLimit - cardDebt : null;
  const availableAmount = available === null ? null : roundMoneyDraft(
    minorUnitsToDecimal(available > 0n ? available : 0n, 2), account.currency === "PYG" ? 0 : 2,
  );
  const cardDigits = account.accountNumber?.replace(/\D/g, "").slice(-4);
  const shownNumber = isCreditCard ? cardDigits && `•••• ${cardDigits}` : account.accountNumber;
  const cardLink = (type: "card_purchase" | "card_payment") => `/movimientos?tipo=${type}&cuenta=${account.id}`;

  return <article className="flex min-h-36 flex-col justify-between gap-4 rounded-2xl border border-border bg-panel-raised p-5 shadow-lg shadow-black/10">
    <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{label}</p><h3 className="mt-2 text-lg font-semibold">{account.accountType === "cash" ? account.name : `${account.institution} · ${account.name}`}</h3>{shownNumber ? <p className="mt-1 text-sm text-muted">N.º {shownNumber}</p> : null}</div><span className={isCreditCard ? "rounded-full bg-danger/15 px-2 py-1 text-xs font-semibold text-danger" : "rounded-full bg-brand-soft px-2 py-1 text-xs font-semibold text-signal"}>{isCreditCard ? "Deuda" : "Disponible"}</span></div>
    <div className="flex items-end justify-between gap-3"><p className="text-sm text-muted">{isCreditCard ? "Por pagar" : "Saldo actual"}</p><MoneyValue amount={account.currentBalance} className="text-xl font-semibold tracking-tight" currency={account.currency} hidden={hidden} /></div>
    {isCreditCard ? <div className="grid gap-1 text-sm text-muted">
      {availableAmount !== null ? <p className="flex justify-between gap-3"><span>Disponible para gastar</span>{hidden ? <span aria-label="Saldo oculto">••••••</span> : <span>{account.currency} {formatMoneyInput(availableAmount)}</span>}</p> : null}
      {paymentAccount ? <p>Se paga desde {accountLabel(paymentAccount)}</p> : null}
      {cycle ? <>
        <p className={dueSoon ? "font-semibold text-danger" : undefined}>
          Extracto cerrado el {formatCivilDate(cycle.statement.closing)}{cycle.statement.estimated ? " (fecha estimada)" : ""}:
          {statementAmount === null ? " vence el " : <> pagá {hidden ? <span aria-label="Saldo oculto">••••••</span> : <span>{account.currency} {formatMoneyInput(statementAmount)}</span>} (importe estimado) antes del </>}
          <time dateTime={cycle.statement.due}>{formatCivilDate(cycle.statement.due)}</time>.
        </p>
        {statementAmount === null ? <p role="status">{statementLoading ? "Calculando el importe del extracto…" : "No pudimos calcular el importe del extracto."}</p> : null}
        <p>Próximo cierre {formatCivilDate(cycle.next.closing)}, vence {formatCivilDate(cycle.next.due)}.</p>
      </> : <p>Configurá cierre y vencimiento para ver cuánto y cuándo pagar.</p>}
    </div> : null}
    {actionMessage ? <p aria-live="polite" className="text-sm text-signal">{actionMessage}</p> : null}
    <div className="flex flex-wrap gap-2">
      {isCreditCard ? <>
        <Link className={buttonClass} href={cardLink("card_purchase")}>Registrar gasto</Link>
        {account.currentBalance > 0 ? <Link className={buttonClass} href={cardLink("card_payment")}>Pagar</Link> : null}
        {cycle && onCreateReminder ? <button className={`${buttonClass} disabled:opacity-60`} disabled={reminderLocked} onClick={() => void onCreateReminder()} type="button">Recordarme el pago</button> : null}
      </> : null}
      {onEdit ? <button className={buttonClass} onClick={onEdit} type="button">Editar</button> : null}
      {onDelete && !confirmingDelete ? <button className={`${buttonClass} text-danger`} disabled={deleteBusy} onClick={() => void prepareDelete()} type="button">Dar de baja</button> : null}
      {onDelete && confirmingDelete ? <>
        <p className="w-full text-sm text-danger" role="status">Solo se admite saldo exactamente cero. Con movimientos, tenés 30 días para recuperar la cuenta; después se eliminará definitivamente. Sin movimientos se elimina ahora. Los beneficios se eliminan y no vuelven. Los movimientos pendientes de otros dispositivos serán rechazados.</p>
        {countChanged || (benefitCount !== undefined && benefitCount > 0) ? <p className="w-full text-sm text-danger" role="status">{countChanged ? "La cantidad cambió. Revisá y confirmá de nuevo." : ""}{countChanged && benefitCount ? " " : ""}{benefitCount === 1 ? "Se eliminará 1 beneficio de esta tarjeta (aunque esté en borrador, vencido o desactivado)." : benefitCount ? `Se eliminarán ${benefitCount} beneficios de esta tarjeta, incluidos borradores, vencidos y desactivados.` : ""}</p> : null}
        <button className={`${buttonClass} bg-danger/15 text-danger`} disabled={deleteBusy} onClick={() => void confirmDelete()} type="button">Confirmar baja</button>
        <button className={buttonClass} disabled={deleteBusy} onClick={() => setConfirmingDelete(false)} type="button">Cancelar</button>
      </> : null}
    </div>
  </article>;
}
