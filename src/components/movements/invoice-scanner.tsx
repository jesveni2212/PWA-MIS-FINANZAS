"use client";

import { useRef, useState, type ChangeEvent } from "react";

import type { ScannedInvoice } from "@/lib/finance/invoice-scan";

type InvoiceScannerProps = { onScanned: (invoice: ScannedInvoice) => void };

const maxSide = 1600;

async function toCompressedDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.8);
}

export function InvoiceScanner({ onScanned }: InvoiceScannerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [message, setMessage] = useState("");

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setScanning(true);
    setMessage("");
    try {
      const response = await fetch("/api/scan-invoice", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ image: await toCompressedDataUrl(file) }),
      });
      const body = await response.json().catch(() => null) as (ScannedInvoice & { error?: string }) | null;
      if (!response.ok || !body) {
        setMessage(body?.error ?? "No pudimos leer la factura. Intentá de nuevo.");
        return;
      }
      if (!body.items.length) {
        setMessage("No encontramos productos en la foto. Probá con una más clara o cargalos a mano.");
        return;
      }
      onScanned(body);
      setMessage(`Cargamos ${body.items.length} productos. Revisalos antes de guardar.`);
    } catch {
      setMessage("No pudimos procesar la foto. Revisá tu conexión e intentá de nuevo.");
    } finally {
      setScanning(false);
    }
  }

  return <div className="grid gap-2">
    <input accept="image/jpeg,image/png,image/webp" aria-label="Foto de la factura" capture="environment" className="sr-only" onChange={(event) => void handleFile(event)} ref={inputRef} type="file" />
    <button className="w-fit rounded-xl border border-border px-5 py-3 font-semibold disabled:opacity-60" disabled={scanning} onClick={() => inputRef.current?.click()} type="button">{scanning ? "Leyendo factura…" : "Escanear factura"}</button>
    <p className="text-xs text-muted">La foto se envía a un servicio de IA solo para leer los productos y no se guarda.</p>
    {message ? <p aria-live="polite" className="text-sm">{message}</p> : null}
  </div>;
}
