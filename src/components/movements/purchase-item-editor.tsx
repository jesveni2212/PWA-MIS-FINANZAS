"use client";

import { ChangeEvent, useMemo } from "react";
import { MoneyInput } from "@/components/ui/money-input";
import { formatMoneyInput } from "@/lib/finance/money";
import { minorUnitsToDecimal, purchaseQuantityInThousandths, roundToMinorUnits } from "@/lib/finance/personal-ledger-decimal";
import { PurchaseItemDraft } from "@/lib/finance/types";

type PurchaseItemEditorProps = {
  items: PurchaseItemDraft[];
  onChange: (items: PurchaseItemDraft[]) => void;
  amount: string;
  idPrefix?: string;
  /** Currency of the movement; decides decimals and how totals are shown. Defaults to PYG. */
  currency?: "PYG" | "USD";
  /** Supermarket mode: products are added one by one, starting at quantity 1. */
  productMode?: boolean;
};

const decimalsByCurrency = { PYG: 0, USD: 2 } as const;

function formatCurrency(minorUnits: bigint, currency: "PYG" | "USD") {
  const value = formatMoneyInput(minorUnitsToDecimal(minorUnits, decimalsByCurrency[currency]));
  return `${currency === "PYG" ? "₲" : "USD"} ${value}`;
}

function purchaseTotal(items: PurchaseItemDraft[], decimals: number): bigint | null {
  let total = 0n;
  for (const item of items) {
    const quantity = purchaseQuantityInThousandths(item.quantity);
    const unitPrice = roundToMinorUnits(item.unitPrice || "0", decimals);
    if (quantity === null || unitPrice === null || unitPrice < 0n) return null;

    // Round each line to the nearest minor unit, rounding exact halves up.
    total += (quantity * unitPrice + 500n) / 1000n;
  }
  return total;
}

export function PurchaseItemEditor({ items, onChange, amount, currency = "PYG", idPrefix = "purchase", productMode = false }: PurchaseItemEditorProps) {
  const decimals = decimalsByCurrency[currency];
  const total = useMemo(() => purchaseTotal(items, decimals), [decimals, items]);
  const amountMinorUnits = roundToMinorUnits(amount, decimals);

  function updateItems(nextItems: PurchaseItemDraft[]) {
    onChange(nextItems);
  }

  function updateItem(index: number, field: keyof PurchaseItemDraft, event: ChangeEvent<HTMLInputElement>) {
    updateItems(items.map((item, itemIndex) => (
      itemIndex === index ? { ...item, [field]: event.target.value } : item
    )));
  }

  return (
    <section className="grid gap-4" aria-label="Ítems de compra">
      <div className="grid gap-3">
        {items.map((item, index) => {
          const itemNumber = index + 1;
          return (
            <fieldset className="grid gap-3 rounded-2xl border border-border bg-surface p-4" key={itemNumber}>
              <legend className="font-semibold">{productMode ? "Producto" : "Ítem"} {itemNumber}</legend>
              <label className="grid gap-2 text-sm font-semibold" htmlFor={`${idPrefix}-item-description-${itemNumber}`}>
                Descripción del ítem {itemNumber}
                <input
                  className="rounded-xl border border-border bg-background px-4 py-3"
                  id={`${idPrefix}-item-description-${itemNumber}`}
                  onChange={(event) => updateItem(index, "description", event)}
                  value={item.description}
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-2 text-sm font-semibold" htmlFor={`${idPrefix}-item-quantity-${itemNumber}`}>
                  Cantidad del ítem {itemNumber}
                  <input
                    className="rounded-xl border border-border bg-background px-4 py-3"
                    id={`${idPrefix}-item-quantity-${itemNumber}`}
                    inputMode="decimal"
                    max="999999999.999"
                    min="0.001"
                    onChange={(event) => updateItem(index, "quantity", event)}
                    step="0.001"
                    type="number"
                    value={item.quantity}
                  />
                </label>
                <label className="grid gap-2 text-sm font-semibold" htmlFor={`${idPrefix}-item-unit-price-${itemNumber}`}>
                  Precio unitario del ítem {itemNumber}
                  <MoneyInput
                    className="rounded-xl border border-border bg-background px-4 py-3"
                    id={`${idPrefix}-item-unit-price-${itemNumber}`}
                    decimals={decimals}
                    min="0"
                    onChange={(value) => updateItems(items.map((currentItem, itemIndex) => (
                      itemIndex === index ? { ...currentItem, unitPrice: value } : currentItem
                    )))}
                    step="any"
                    value={item.unitPrice}
                  />
                </label>
              </div>
              <button
                className="w-fit rounded-xl border border-border px-4 py-2 text-sm font-semibold"
                onClick={() => updateItems(items.filter((_, itemIndex) => itemIndex !== index))}
                type="button"
              >
                Quitar ítem {itemNumber}
              </button>
            </fieldset>
          );
        })}
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <button
          className="w-fit rounded-xl bg-brand px-5 py-3 font-semibold text-brand-foreground"
          onClick={() => updateItems([...items, { description: "", quantity: productMode ? "1" : "", unitPrice: "" }])}
          type="button"
        >
          {productMode ? "Añadir producto" : "Añadir ítem"}
        </button>
      </div>
      <p className="font-semibold">Total de ítems: {total === null ? "—" : formatCurrency(total, currency)}</p>
      {total !== null && amountMinorUnits !== null && amountMinorUnits > 0n && total !== amountMinorUnits ? (
        <p aria-live="polite" className="text-amber-300">El total de ítems no coincide con el importe del movimiento.</p>
      ) : null}
    </section>
  );
}
