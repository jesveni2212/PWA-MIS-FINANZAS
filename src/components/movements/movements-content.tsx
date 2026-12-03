"use client";

import { formatCivilDate } from "@/lib/finance/local-date";
import { useState } from "react";

import { useBalancesHidden } from "@/components/app-shell";
import { usePersonalFinance } from "@/components/finance/personal-finance-provider";
import { OperationForm } from "@/components/movements/operation-form";
import { TransactionDetail, transactionTitle } from "@/components/movements/transaction-detail";
import { MoneyValue } from "@/components/ui/money-value";
import type { OperationType } from "@/lib/finance/types";

type Props = { initialOperationType?: OperationType; initialAccountId?: string };

export function MovementsContent({ initialOperationType, initialAccountId }: Props) {
  const balancesHidden = useBalancesHidden();
  const { ledger } = usePersonalFinance();
  const [notice, setNotice] = useState("");
  const { accounts, transactions } = ledger;

  return <div className="grid gap-10">
    <OperationForm accounts={accounts} initialAccountId={initialAccountId} initialOperationType={initialOperationType} />
    <section aria-labelledby="recent-movements-heading" className="grid gap-4">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="font-serif text-2xl font-semibold" id="recent-movements-heading">Últimos movimientos</h2>
        <span className="text-sm text-muted">{transactions.length} registrados</span>
      </div>
      <p className={notice ? "text-sm font-medium text-signal" : "sr-only"} role="status">{notice}</p>
      {transactions.length === 0
        ? <p aria-live="polite" className="rounded-2xl border border-dashed border-border p-5 text-muted">Todavía no registraste movimientos personales.</p>
        : <ul aria-label="Lista de movimientos personales" className="grid gap-3">
          {transactions.map((transaction) => <li className="rounded-2xl border border-border bg-panel p-4" key={transaction.id}>
            <details>
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4">
                <div>
                  <p className="font-semibold">{transactionTitle(transaction, accounts)}</p>
                  <p className="mt-1 text-sm text-muted">
                    {transaction.category ? <><span>{transaction.category}</span> · </> : null}
                    <time dateTime={transaction.occurredOn}>{formatCivilDate(transaction.occurredOn)}</time>
                  </p>
                </div>
                <div className="grid justify-items-end gap-1">
                  {transaction.syncStatus === "review" && <span className="text-xs font-semibold text-danger">Revisar</span>}
                  {transaction.syncStatus === "pending" && <span className="text-xs font-semibold text-signal">Pendiente</span>}
                  <MoneyValue amount={transaction.amount} className={transaction.operationType === "income" ? "font-semibold text-signal" : "font-semibold"} currency={transaction.currency ?? "PYG"} hidden={balancesHidden} />
                </div>
              </summary>
              <TransactionDetail accounts={accounts} hidden={balancesHidden} onNotice={setNotice} transaction={transaction} />
            </details>
          </li>)}
        </ul>}
    </section>
  </div>;
}
