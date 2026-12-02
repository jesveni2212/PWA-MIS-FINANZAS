// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest";
import { sendWebPush } from "../../supabase/functions/_shared/web-push";

const { generateRequestDetails } = vi.hoisted(() => ({
  generateRequestDetails: vi.fn(() => ({
    method: "POST",
    headers: { TTL: 60, "Content-Encoding": "aes128gcm" },
    body: new Uint8Array([1, 2, 3]),
  })),
}));
vi.mock("web-push", () => ({ default: { generateRequestDetails } }));

const subscription = { endpoint: "https://push.example/test", keys: { p256dh: "fixture", auth: "fixture" } };
const payload = { title: "Reminder", body: "Fixture", url: "/recordatorios", tag: "reminder:test" };
const vapid = { publicKey: "test-public", privateKey: "test-private", subject: "mailto:push@example.test" };

afterEach(() => vi.unstubAllGlobals());

it("passes the deadline to the actual push request", async () => {
  const deadline = new AbortController();
  const transport = vi.fn(async (_input: URL, init: RequestInit) => {
    const signal = init.signal!;
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  vi.stubGlobal("fetch", transport);
  vi.stubGlobal("Deno", { env: { get: () => vapid.publicKey } });

  const send = sendWebPush(subscription, payload, vapid.privateKey, vapid.subject, deadline.signal);
  const rejected = expect(send).rejects.toMatchObject({ name: "AbortError" });
  deadline.abort();

  await rejected;
  expect(transport).toHaveBeenCalledWith(new URL(subscription.endpoint), expect.objectContaining({
    method: "POST",
    body: new Uint8Array([1, 2, 3]),
    signal: deadline.signal,
    redirect: "manual",
  }));
  expect(generateRequestDetails).toHaveBeenCalledWith(subscription, JSON.stringify(payload), {
    vapidDetails: vapid,
  });
});

it.each([[201, true, false], [404, false, true], [410, false, true], [503, false, false]] as const)(
  "classifies the provider response %i from its status",
  async (status, ok, permanent) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })));
    vi.stubGlobal("Deno", { env: { get: () => vapid.publicKey } });
    await expect(sendWebPush(subscription, payload, vapid.privateKey, vapid.subject, new AbortController().signal))
      .resolves.toEqual({ status, ok, permanent });
  },
);
