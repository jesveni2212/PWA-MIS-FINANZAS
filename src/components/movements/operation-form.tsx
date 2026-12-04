"use client";

import { DateInput } from "@/components/ui/date-input";
import { FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useOptionalPersonalBenefits } from "@/components/benefits/personal-benefits-provider";
import { usePersonalFinance } from "@/components/finance/personal-finance-provider";
import { PurchaseItemEditor } from "@/components/movements/purchase-item-editor";
import { MoneyInput } from "@/components/ui/money-input";
import { MoneyValue } from "@/components/ui/money-value";
import { accountLabel } from "@/lib/finance/card-cycle";
import { isCivilDate, todayInParaguay } from "@/lib/finance/local-date";
import { minorUnitsToDecimal, purchaseQuantityInThousandths, quantityError, roundMoneyDraft, roundToMinorUnits } from "@/lib/finance/personal-ledger-decimal";
import { findMatchingBenefit, sumBenefitAmounts } from "@/lib/benefits/matching";
import type { BenefitMatchInput, BenefitPreview, PersonalBenefit } from "@/lib/benefits/types";
import type { OperationType, PersonalAccount, PersonalTransaction, PersonalTransactionDraft, PurchaseItemDraft } from "@/lib/finance/types";

const operationTypes: OperationType[] = ["income", "expense", "card_purchase", "transfer", "card_payment"];
const labels: Record<OperationType, string> = { income: "Ingreso", expense: "Gasto", card_purchase: "Compra con tarjeta", transfer: "Transferencia", card_payment: "Pago de tarjeta" };
const saveError = "No pudimos guardar la operación. Revisá los datos e intentá de nuevo.";
type Props = {
  accounts: PersonalAccount[];
  initialOperationType?: OperationType;
  initialAccountId?: string;
  editing?: { original: PersonalTransaction; onCancel: () => void; onSaved: () => void };
};

type BenefitEvaluation = {
  benefit: PersonalBenefit | null;
  preview: BenefitPreview | null;
  rulesAreCached: boolean;
};

function BenefitPreviewResult({ benefit, preview, rulesAreCached }: { benefit: PersonalBenefit; preview: BenefitPreview; rulesAreCached: boolean }) {
  const accumulatedPurchase = sumBenefitAmounts(benefit.usedPurchase, preview.eligiblePurchase);
  const accumulatedRebate = sumBenefitAmounts(benefit.usedRebate, preview.estimatedRebate);

  return (
    <div className="grid gap-4 rounded-xl border border-signal/30 bg-brand-soft p-4" role="status">
      <div>
        <p className="text-sm font-semibold text-signal">Beneficio encontrado</p>
        <p className="mt-1 text-sm text-muted">{benefit.accountLabel} · {benefit.merchantName}</p><p className="mt-1 text-sm text-muted">{benefit.capPeriod === "monthly" ? "Tope por mes: usado y disponible del mes de la fecha de compra." : "Tope por toda la vigencia."}</p>
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">Reintegro estimado</dt>
          <dd className="mt-1 font-semibold"><MoneyValue amount={preview.estimatedRebate} currency={benefit.currency} /></dd>
        </div>
        <div>
          <dt className="text-muted">Compra computable</dt>
          <dd className="mt-1 font-semibold"><MoneyValue amount={preview.eligiblePurchase} currency={benefit.currency} /></dd>
        </div>
        <div>
          <dt className="text-muted">Compras acumuladas</dt>
          <dd className="mt-1 font-semibold"><MoneyValue amount={accumulatedPurchase} currency={benefit.currency} /> / <MoneyValue amount={benefit.purchaseCap} currency={benefit.currency} /></dd>
        </div>
        <div>
          <dt className="text-muted">Reintegro acumulado</dt>
          <dd className="mt-1 font-semibold"><MoneyValue amount={accumulatedRebate} currency={benefit.currency} /> / <MoneyValue amount={benefit.rebateCap} currency={benefit.currency} /></dd>
        </div>
        <div>
          <dt className="text-muted">Disponible para compras</dt>
          <dd className="mt-1 font-semibold"><MoneyValue amount={preview.purchaseRemaining} currency={benefit.currency} /></dd>
        </div>
        <div>
          <dt className="text-muted">Disponible de reintegro</dt>
          <dd className="mt-1 font-semibold"><MoneyValue amount={preview.rebateRemaining} currency={benefit.currency} /></dd>
        </div>
      </dl>
      <p className="text-xs leading-5 text-muted" role="note">
        {rulesAreCached ? "Cálculo con datos guardados. " : ""}
        El reintegro es informativo y no se acredita al saldo de la cuenta.
      </p>
    </div>
  );
}

function BenefitNoMatch() {
  return <div className="rounded-xl border border-border bg-background/50 p-4 text-sm text-muted" role="status">No coincide con un beneficio activo para esta compra.</div>;
}

export function OperationForm({ accounts, initialOperationType, initialAccountId, editing }: Props) {
  const { recordTransaction, editTransaction, isOnline } = usePersonalFinance();
  const personalBenefits = useOptionalPersonalBenefits();
  const formId = useId();
  const editRequestRef = useRef<{ payload: string; id: string } | null>(null);
  const original = editing?.original;
  const initialType = original?.operationType ?? initialOperationType ?? "expense";
  const presetCard = accounts.find((account) => !account.retiredAt && account.id === initialAccountId && account.accountType === "credit_card");
  const [operationType, setOperationType] = useState(initialType);
  const [source, setSource] = useState(() => original ? original.sourceAccountId ?? "" :
    initialType === "card_purchase" ? presetCard?.id ?? "" : initialType === "card_payment" ? presetCard?.paymentAccountId ?? "" : "");
  const [destination, setDestination] = useState(() => original ? original.destinationAccountId ?? "" :
    initialType === "card_payment" ? presetCard?.id ?? "" : "");
  const [amount, setAmount] = useState(() => original ? String(original.amount) : "");
  const [date, setDate] = useState(() => original?.occurredOn ?? todayInParaguay());
  const [category, setCategory] = useState(original?.category ?? "");
  const [note, setNote] = useState(original?.note ?? "");
  const [merchant, setMerchant] = useState(original?.merchant ?? "");
  const [items, setItems] = useState<PurchaseItemDraft[]>(() => original?.items.map((item) => ({
    description: item.description, quantity: String(item.quantity), unitPrice: String(item.unitPrice),
  })) ?? []);
  const [message, setMessage] = useState("");
  const [benefitsStale, setBenefitsStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const available = useMemo(() => accounts.filter((account) => !account.retiredAt && account.accountType !== "credit_card"), [accounts]);
  const cards = useMemo(() => accounts.filter((account) => !account.retiredAt && account.accountType === "credit_card"), [accounts]);
  const selectedCard = useMemo(() => cards.find((account) => account.id === source) ?? null, [cards, source]);
  const amountAccount = accounts.find((account) => account.id === (operationType === "income" ? destination : source));
  const currency = amountAccount?.currency === "USD" ? "USD" : "PYG";
  const amountDecimals = currency === "USD" ? 2 : 0;
  const categoryNeeded = operationType === "income" || operationType === "expense" || operationType === "card_purchase";
  const purchase = operationType === "expense" || operationType === "card_purchase";
  const supermarket = purchase && /super/.test(category.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase());
  const benefitInput = useMemo<BenefitMatchInput | null>(() => {
    const numericAmount = Number(amount);
    const trimmedMerchant = merchant.trim();
    if (operationType !== "card_purchase" || !selectedCard || !Number.isFinite(numericAmount) || numericAmount <= 0 || !trimmedMerchant || !isCivilDate(date)) return null;
    return { accountId: selectedCard.id, merchant: trimmedMerchant, amount: numericAmount, occurredOn: date, currency: selectedCard.currency };
  }, [amount, date, merchant, operationType, selectedCard]);
  const ensurePreviewPeriod = personalBenefits?.ensurePreviewPeriod;
  useEffect(() => {
    if (operationType === "card_purchase" && isCivilDate(date)) void ensurePreviewPeriod?.(date);
  }, [date, ensurePreviewPeriod, operationType]);
  const benefitEvaluation = useMemo<BenefitEvaluation | null>(() => {
    if (!personalBenefits || !benefitInput || (personalBenefits.canPreview ? !personalBenefits.canPreview(benefitInput, original) : personalBenefits.error)) return null;
    const benefit = personalBenefits.previewBenefit ? personalBenefits.previewBenefit(benefitInput, original) : findMatchingBenefit(personalBenefits.benefits, benefitInput);
    return { benefit, preview: personalBenefits.preview(benefitInput, original), rulesAreCached: personalBenefits.previewIsCached?.(benefitInput) ?? personalBenefits.freshness !== "server" };
  }, [benefitInput, original, personalBenefits]);

  const select = (label: string, value: string, change: (value: string) => void, options: PersonalAccount[]) => <label className="grid gap-2 text-sm font-semibold" htmlFor={`${formId}-${label}`}>
    {label}<select className="rounded-xl border border-border bg-surface px-4 py-3" id={`${formId}-${label}`} value={value} onChange={(event) => change(event.target.value)}><option value="">Seleccioná una cuenta</option>{options.map((account) => <option key={account.id} value={account.id}>{accountLabel(account)}</option>)}</select>
  </label>;

  function changeAmountAccount(accountId: string) {
    const changeAccount = operationType === "income" ? setDestination : setSource;
    changeAccount(accountId);
    const account = accounts.find((candidate) => candidate.id === accountId);
    if (!account) return;

    const decimals = account.currency === "USD" ? 2 : 0;
    setAmount((value) => roundMoneyDraft(value, decimals));
    setItems((current) => current.map((item) => ({ ...item, unitPrice: roundMoneyDraft(item.unitPrice, decimals) })));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || (editing && !isOnline)) return;
    const amountUnits = roundToMinorUnits(amount, amountDecimals);
    const maxMoneyUnits = 10n ** BigInt(12 + amountDecimals) - 1n;
    if (amountUnits === null || amountUnits <= 0n || amountUnits > maxMoneyUnits || !date) {
      setMessage(saveError);
      return;
    }
    const normalizedItems: PurchaseItemDraft[] = [];
    if (purchase) {
      for (const item of items) {
        if (purchaseQuantityInThousandths(item.quantity) === null) {
          setMessage(quantityError);
          return;
        }
        const unitPrice = roundToMinorUnits(item.unitPrice || "0", amountDecimals);
        if (unitPrice === null || unitPrice < 0n || unitPrice > maxMoneyUnits) {
          setMessage("Revisá los precios unitarios de los ítems de compra.");
          return;
        }
        normalizedItems.push({ ...item, unitPrice: minorUnitsToDecimal(unitPrice, amountDecimals) });
      }
    }

    setSaving(true); setMessage(""); setBenefitsStale(false);
    const draft: PersonalTransactionDraft = { operationType, sourceAccountId: operationType === "income" ? null : source || null, destinationAccountId: operationType === "expense" || operationType === "card_purchase" ? null : destination || null, amount: Number(minorUnitsToDecimal(amountUnits, amountDecimals)), occurredOn: date, category: categoryNeeded ? category.trim() || null : null, note: note.trim() || null, merchant: purchase ? merchant.trim() || null : null, ...(purchase ? { items: normalizedItems } : {}) };
    try {
      if (editing) {
        const payload = JSON.stringify(draft);
        if (editRequestRef.current?.payload !== payload) {
          editRequestRef.current = { payload, id: crypto.randomUUID() };
        }
        await editTransaction(editing.original.id, editRequestRef.current.id, draft);
        editing.onSaved();
        return;
      }
      await recordTransaction(draft, accounts);
      let refreshFailed = false;
      if (personalBenefits) {
        try { await personalBenefits.refresh(); }
        catch { refreshFailed = true; }
      }
      setSource(""); setDestination(""); setAmount(""); setDate(todayInParaguay()); setCategory(""); setNote(""); setMerchant(""); setItems([]);
      setBenefitsStale(refreshFailed); setMessage("Operación guardada.");
    } catch (error) { setMessage(error instanceof Error && error.message ? error.message : saveError); }
    finally { setSaving(false); }
  }

  const sourceLabel = operationType === "expense" ? "Cuenta de origen disponible" : operationType === "card_payment" ? "Cuenta desde la que pagás" : "Cuenta de origen";
  const destinationLabel = operationType === "income" ? "Cuenta de destino disponible" : operationType === "card_payment" ? "Tarjeta que pagás" : "Cuenta de destino disponible";
  return <form className="grid gap-5 rounded-2xl border border-border bg-background/60 p-5" onSubmit={submit}>
    {editing ? <h3 className="text-lg font-bold">Editar movimiento</h3> : <h2 className="text-xl font-bold">Registrar operación</h2>}
    <label className="grid gap-2 text-sm font-semibold" htmlFor={`${formId}-type`}>Tipo de operación<select className="rounded-xl border border-border bg-surface px-4 py-3" id={`${formId}-type`} autoFocus={Boolean(editing)} value={operationType} onChange={(event) => { setOperationType(event.target.value as OperationType); setSource(""); setDestination(""); }}>{operationTypes.map((type) => <option key={type} value={type}>{labels[type]}</option>)}</select></label>
    {operationType === "income" && select(destinationLabel, destination, changeAmountAccount, available)}
    {(operationType === "expense" || operationType === "transfer" || operationType === "card_payment") && select(sourceLabel, source, changeAmountAccount, available)}
    {operationType === "transfer" && select(destinationLabel, destination, setDestination, available)}
    {operationType === "card_purchase" && select("Tarjeta de crédito", source, changeAmountAccount, cards)}
    {operationType === "card_payment" && select(destinationLabel, destination, setDestination, cards)}
    <label className="grid gap-2 text-sm font-semibold" htmlFor={`${formId}-amount`}>Importe<MoneyInput className="rounded-xl border border-border bg-surface px-4 py-3" decimals={amountDecimals} id={`${formId}-amount`} onChange={setAmount} value={amount} /></label>
    {categoryNeeded && <label className="grid gap-2 text-sm font-semibold" htmlFor={`${formId}-category`}>Categoría<input className="rounded-xl border border-border bg-surface px-4 py-3" id={`${formId}-category`} value={category} onChange={(event) => setCategory(event.target.value)} /></label>}
    <div className="grid gap-2 text-sm font-semibold"><label htmlFor={`${formId}-date`}>Fecha</label><DateInput className="rounded-xl border border-border bg-surface px-4 py-3" id={`${formId}-date`} onChange={setDate} required value={date} /></div>
    <label className="grid gap-2 text-sm font-semibold" htmlFor={`${formId}-note`}>Nota <span className="font-normal text-muted">(opcional)</span><textarea className="min-h-24 rounded-xl border border-border bg-surface px-4 py-3" id={`${formId}-note`} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    {purchase && <><label className="grid gap-2 text-sm font-semibold" htmlFor={`${formId}-merchant`}>Comercio <span className="font-normal text-muted">(opcional)</span><input className="rounded-xl border border-border bg-surface px-4 py-3" id={`${formId}-merchant`} value={merchant} onChange={(event) => setMerchant(event.target.value)} /></label>{benefitEvaluation ? benefitEvaluation.benefit && benefitEvaluation.preview ? <BenefitPreviewResult benefit={benefitEvaluation.benefit} preview={benefitEvaluation.preview} rulesAreCached={benefitEvaluation.rulesAreCached} /> : <BenefitNoMatch /> : benefitInput && personalBenefits ? <p role="status" className="text-sm text-muted">Estimación no disponible. No hay datos del mes de compra o de la aplicación original.</p> : null}<PurchaseItemEditor amount={amount} currency={currency} idPrefix={formId} items={items} onChange={setItems} productMode={supermarket} /></>}
    {message && <p aria-live="polite">{message}</p>}
    {benefitsStale ? <p className="text-sm text-muted" role="status">La operación se guardó, pero el resumen de beneficios puede estar desactualizado.</p> : null}
    {editing && !isOnline && <p role="status" className="text-sm text-muted">Conectate a internet para guardar los cambios.</p>}
    <div className="flex flex-wrap gap-2">
      <button className="min-h-11 rounded-xl bg-brand px-5 py-3 font-semibold text-brand-foreground disabled:cursor-not-allowed disabled:opacity-70" disabled={saving || Boolean(editing && !isOnline)} type="submit">
        {saving ? "Guardando…" : editing ? "Guardar cambios" : "Guardar operación"}
      </button>
      {editing && <button className="min-h-11 rounded-xl border border-border px-4 font-semibold" disabled={saving} onClick={editing.onCancel} type="button">Cancelar edición</button>}
    </div>
  </form>;
}
