import { movementHasRetiredAccount } from "@/lib/finance/account-retirement";
import { formatCivilDate } from "@/lib/finance/local-date";
import { useId, useRef, useState } from "react";

import { usePersonalFinance } from "@/components/finance/personal-finance-provider";
import { OperationForm } from "@/components/movements/operation-form";
import { MoneyValue } from "@/components/ui/money-value";
import { formatMoneyInput } from "@/lib/finance/money";
import { minorUnitsToDecimal, purchaseQuantityInThousandths, roundToMinorUnits } from "@/lib/finance/personal-ledger-decimal";
import type { PersonalAccount, PersonalTransaction, PurchaseItem } from "@/lib/finance/types";

type Props = {
  transaction: PersonalTransaction;
  accounts: PersonalAccount[];
  hidden?: boolean;
  onNotice: (notice: string) => void;
};

const actionClass = "min-h-11 rounded-xl border border-border px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal disabled:opacity-60";
const operationLabels: Record<PersonalTransaction["operationType"], string> = {
  income: "Ingreso",
  expense: "Gasto",
  card_purchase: "Compra con tarjeta",
  transfer: "Transferencia",
  card_payment: "Pago de tarjeta",
};

function accountLabel(id: string | null, accounts: PersonalAccount[]): string {
  if (!id) return "No especificada";
  const account = accounts.find((item) => item.id === id);
  return account ? `${account.institution} · ${account.name}${account.retiredAt ? " (dada de baja)" : ""}` : "Cuenta personal";
}

export function transactionTitle(transaction: PersonalTransaction, accounts: PersonalAccount[]): string {
  const title = (id: string | null, purged?: string | null) => {
    const account = accounts.find((item) => item.id === id);
    return purged ?? (account ? account.institution + (account.retiredAt ? " (dada de baja)" : "") : "una cuenta");
  };
  const source = title(transaction.sourceAccountId, transaction.purgedSourceLabel);
  const destination = title(transaction.destinationAccountId, transaction.purgedDestinationLabel);
  if (transaction.operationType === "income") return `Ingreso a ${destination}`;
  if (transaction.operationType === "expense") return `Gasto desde ${source}`;
  if (transaction.operationType === "card_purchase") return `Compra con ${source}`;
  if (transaction.operationType === "transfer") return `Transferencia de ${source} a ${destination}`;
  return `Pago de ${destination} desde ${source}`;
}

function itemTotal(item: PurchaseItem, currency: string): string {
  const quantity = purchaseQuantityInThousandths(String(item.quantity));
  const price = roundToMinorUnits(String(item.unitPrice), 2);
  if (quantity === null || price === null) return "—";
  const decimals = currency === "PYG" ? 0 : 2;
  const scale = currency === "PYG" ? 100_000n : 1000n;
  const total = (quantity * price + scale / 2n) / scale;
  return `${currency} ${formatMoneyInput(minorUnitsToDecimal(total, decimals))}`;
}

export function TransactionDetail({ transaction, accounts, hidden = false, onNotice }: Props) {
  const { isOnline, voidTransaction, discardTransaction } = usePersonalFinance();
  const [action, setAction] = useState<"edit" | "void" | "discard" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const currency = transaction.currency ?? "PYG";
  const locked = movementHasRetiredAccount(transaction, accounts);
  const pending = transaction.syncStatus === "pending" || transaction.syncStatus === "review";
  const canDiscard = transaction.canDiscardLocally === true;

  function showAction(next: typeof action, trigger: HTMLButtonElement) {
    triggerRef.current = trigger;
    setAction(next);
    setError("");
  }

  function closeAction() {
    setAction(null);
    setError("");
    triggerRef.current?.focus();
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action === "void") {
        await voidTransaction(transaction.id);
        onNotice("Movimiento anulado.");
      } else if (transaction.clientOperationId) {
        const result = await discardTransaction(transaction.clientOperationId);
        onNotice(result === "discarded" ? "Movimiento local descartado." : "El servidor ya había recibido el movimiento.");
      }
      setAction(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No pudimos completar la acción. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-4 grid gap-3 border-t border-border pt-4 text-sm">
    <p className="font-semibold">{operationLabels[transaction.operationType]}</p>
    <dl className="grid gap-2 sm:grid-cols-2">
      <div><dt className="text-muted">Fecha</dt><dd><time dateTime={transaction.occurredOn}>{formatCivilDate(transaction.occurredOn)}</time></dd></div>
      <div><dt className="text-muted">Importe</dt><dd><MoneyValue amount={transaction.amount} currency={currency} hidden={hidden} /></dd></div>
      <div><dt className="text-muted">Cuenta de origen</dt><dd>{transaction.purgedSourceLabel ?? accountLabel(transaction.sourceAccountId, accounts)}</dd></div>
      <div><dt className="text-muted">Cuenta de destino</dt><dd>{transaction.purgedDestinationLabel ?? accountLabel(transaction.destinationAccountId, accounts)}</dd></div>
      {transaction.category && <div><dt className="text-muted">Categoría</dt><dd>{transaction.category}</dd></div>}
      {transaction.merchant && <div><dt className="text-muted">Comercio</dt><dd>{transaction.merchant}</dd></div>}
      {transaction.note && <div className="sm:col-span-2"><dt className="text-muted">Nota</dt><dd>{transaction.note}</dd></div>}
    </dl>
    {transaction.items.length > 0 && <div>
      <h3 className="font-semibold">Ítems de compra</h3>
      <ul className="mt-2 grid gap-2">
        {transaction.items.map((item, index) => <li className="flex justify-between gap-4" key={item.id ?? index}>
          <span>{item.description} × {item.quantity}</span>
          {hidden ? <MoneyValue amount={0} currency={currency} hidden /> : <span>{itemTotal(item, currency)}</span>}
        </li>)}
      </ul>
    </div>}
    {locked && !pending && <p className="text-muted">Este movimiento toca una cuenta dada de baja y no se puede editar ni anular.</p>}
    {pending ? transaction.clientOperationId && <div className="flex flex-wrap items-center gap-2">
      <button aria-controls={action === "discard" ? panelId : undefined} aria-expanded={action === "discard"}
        className={actionClass} disabled={busy || (!canDiscard && !isOnline)}
        onClick={(event) => showAction("discard", event.currentTarget)} type="button">
        {canDiscard ? "Descartar" : "Comprobar envío"}
      </button>
      {!canDiscard && !isOnline && <p className="text-muted">Conectate para comprobar el envío.</p>}
    </div> : isOnline && !locked && <div className="flex flex-wrap gap-2">
      <button aria-controls={action === "edit" ? panelId : undefined} aria-expanded={action === "edit"} className={actionClass}
        disabled={busy} onClick={(event) => showAction("edit", event.currentTarget)} type="button">Editar</button>
      <button aria-controls={action === "void" ? panelId : undefined} aria-expanded={action === "void"} className={`${actionClass} text-danger`}
        disabled={busy || action === "edit"} onClick={(event) => showAction("void", event.currentTarget)} type="button">Anular</button>
    </div>}
    {action === "edit" && !locked && <div id={panelId}>
      <OperationForm accounts={accounts} editing={{ original: transaction, onCancel: closeAction, onSaved: () => {
        closeAction();
        onNotice("Movimiento actualizado.");
      } }} />
    </div>}
    {(action === "discard" || (action === "void" && !locked)) && <div aria-label={action === "void" ? "Confirmar anulación" : "Confirmar movimiento local"}
      className="grid gap-3 rounded-xl border border-border bg-background/60 p-4" id={panelId} role="group">
      <p>{action === "void" ? "¿Anular este movimiento? Se actualizarán los saldos y los beneficios asociados."
        : canDiscard ? "¿Descartar este movimiento de la cola local?"
        : "Consultaremos al servidor si ya recibió este movimiento."}</p>
      <div className="flex flex-wrap gap-2">
        <button autoFocus className={actionClass} disabled={busy} onClick={closeAction} type="button">Cancelar</button>
        <button className={`${actionClass} ${action === "void" || canDiscard ? "text-danger" : ""}`}
          disabled={busy || (!isOnline && (action === "void" || !canDiscard))} onClick={() => void confirm()} type="button">
          {busy ? "Comprobando…" : action === "void" ? "Confirmar anulación" : canDiscard ? "Confirmar descarte" : "Consultar servidor"}
        </button>
      </div>
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>}
  </div>;
}
