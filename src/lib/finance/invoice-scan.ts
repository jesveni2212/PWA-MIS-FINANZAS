export type ScannedInvoice = {
  merchant: string | null;
  occurredOn: string | null;
  total: number | null;
  items: { description: string; quantity: number; unitPrice: number }[];
};

export const invoiceScanPrompt = [
  "Leé esta factura o ticket de compra de Paraguay y devolvé SOLO un objeto JSON, sin texto adicional ni markdown, con esta forma:",
  '{"merchant": string|null, "occurred_on": "AAAA-MM-DD"|null, "total": number|null, "items": [{"description": string, "quantity": number, "unit_price": number}]}',
  "Los montos son números enteros en guaraníes sin separadores de miles (por ejemplo 15.000 pasa a 15000).",
  "unit_price es el precio de una unidad. Si no podés leer un dato, usá null; no inventes productos.",
  "Si la imagen no es una factura, devolvé items vacío y los demás campos en null.",
].join("\n");

const maxItems = 200;

function finiteNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : null;
}

function isoDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value ? value : null;
}

/** Validates the model output; anything unreadable is dropped rather than guessed. */
export function parseInvoiceScan(text: string): ScannedInvoice {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("No pudimos leer la factura.");
  let data: unknown;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("No pudimos leer la factura.");
  }
  if (typeof data !== "object" || data === null) throw new Error("No pudimos leer la factura.");
  const record = data as Record<string, unknown>;

  const rawItems = Array.isArray(record.items) ? record.items.slice(0, maxItems) : [];
  const items = rawItems.flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return [];
    const item = raw as Record<string, unknown>;
    const description = typeof item.description === "string" ? item.description.trim().slice(0, 200) : "";
    const quantity = finiteNumber(item.quantity);
    const unitPrice = finiteNumber(item.unit_price);
    if (!description || quantity === null || quantity <= 0 || unitPrice === null || unitPrice < 0) return [];
    return [{ description, quantity, unitPrice }];
  });
  const total = finiteNumber(record.total);
  return {
    merchant: typeof record.merchant === "string" && record.merchant.trim() ? record.merchant.trim().slice(0, 120) : null,
    occurredOn: isoDate(record.occurred_on),
    total: total !== null && total > 0 ? total : null,
    items,
  };
}
