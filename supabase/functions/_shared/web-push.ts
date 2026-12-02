/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-ignore Deno resolves web-push through the function's import map.
import webpush from "web-push";

declare const Deno: { env: { get(key: string): string | undefined } };

export type DeliveryResult = { ok: boolean; status: number; permanent: boolean };

type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type PushPayload = { title: string; body: string; url: string; tag: string };
type PushRequest = { method: string; headers: Record<string, string | number>; body: BodyInit };

export async function sendWebPush(
  subscription: PushSubscription,
  payload: PushPayload,
  vapidPrivateKey: string | undefined,
  vapidSubject: string | undefined,
  signal: AbortSignal,
): Promise<DeliveryResult> {
  const endpoint = new URL(subscription.endpoint);
  if (endpoint.protocol !== "https:") throw new Error("invalid_push_endpoint");

  const request: PushRequest = webpush.generateRequestDetails(subscription, JSON.stringify(payload), {
    vapidDetails: {
      subject: vapidSubject ?? "",
      publicKey: Deno.env.get("NEXT_PUBLIC_VAPID_PUBLIC_KEY") ?? "",
      privateKey: vapidPrivateKey ?? "",
    },
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) headers.set(name, String(value));

  const response = await fetch(endpoint, {
    method: request.method,
    headers,
    body: request.body,
    redirect: "manual",
    signal,
  });
  // The status confirms acceptance even if the provider's response body stalls.
  void response.body?.cancel().catch(() => undefined);
  return { ok: response.ok, status: response.status, permanent: response.status === 404 || response.status === 410 };
}
