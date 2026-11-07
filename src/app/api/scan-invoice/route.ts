import { getServerSessionData } from "@/lib/auth/server-session";
import { invoiceScanPrompt, parseInvoiceScan } from "@/lib/finance/invoice-scan";

const maxImageBytes = 4 * 1024 * 1024;
const imagePattern = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const model = "claude-haiku-5-5";

export async function POST(request: Request) {
  const session = await getServerSessionData();
  if (!session) return Response.json({ error: "Iniciá sesión para escanear facturas." }, { status: 401 });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return Response.json({ error: "El escaneo de facturas todavía no está configurado." }, { status: 503 });

  let image: unknown;
  try {
    ({ image } = await request.json());
  } catch {
    return Response.json({ error: "Solicitud inválida." }, { status: 400 });
  }
  const match = typeof image === "string" ? imagePattern.exec(image) : null;
  if (!match) return Response.json({ error: "Subí una foto en formato JPG, PNG o WebP." }, { status: 400 });
  if (match[2].length * 0.75 > maxImageBytes) return Response.json({ error: "La foto es demasiado grande." }, { status: 413 });

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } },
            { type: "text", text: invoiceScanPrompt },
          ],
        }],
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) return Response.json({ error: "No pudimos leer la factura. Intentá de nuevo." }, { status: 502 });
    const body = await response.json() as { content?: { type: string; text?: string }[] };
    const text = body.content?.find((block) => block.type === "text")?.text ?? "";
    // The photo is only forwarded for reading; it is never stored.
    return Response.json(parseInvoiceScan(text));
  } catch {
    return Response.json({ error: "No pudimos leer la factura. Intentá con una foto más clara." }, { status: 502 });
  }
}
