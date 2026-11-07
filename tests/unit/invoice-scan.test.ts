import { describe, expect, it } from "vitest";
import { parseInvoiceScan } from "@/lib/finance/invoice-scan";

describe("parseInvoiceScan", () => {
  it("extracts merchant, date, total and valid items from surrounding text", () => {
    const text = 'Resultado:\n{"merchant":" Stock ","occurred_on":"2026-11-02","total":"35000","items":[{"description":"Leche","quantity":2,"unit_price":8500},{"description":"Pan","quantity":1,"unit_price":"18000"}]}';
    expect(parseInvoiceScan(text)).toEqual({
      merchant: "Stock", occurredOn: "2026-11-02", total: 35000,
      items: [{ description: "Leche", quantity: 2, unitPrice: 8500 }, { description: "Pan", quantity: 1, unitPrice: 18000 }],
    });
  });

  it("drops invalid items, impossible dates and non-positive totals", () => {
    const parsed = parseInvoiceScan('{"merchant":null,"occurred_on":"2026-02-31","total":0,"items":[{"description":"","quantity":1,"unit_price":5},{"description":"X","quantity":0,"unit_price":5},{"description":"Ok","quantity":1,"unit_price":-1},{"description":"Bien","quantity":3,"unit_price":100}]}');
    expect(parsed).toEqual({ merchant: null, occurredOn: null, total: null, items: [{ description: "Bien", quantity: 3, unitPrice: 100 }] });
  });

  it("rejects text without a JSON object", () => {
    expect(() => parseInvoiceScan("no pude leerla")).toThrow("No pudimos leer la factura.");
  });
});
