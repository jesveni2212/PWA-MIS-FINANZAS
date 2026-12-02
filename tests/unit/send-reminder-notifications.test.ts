// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendWebPush } from "../../supabase/functions/_shared/web-push";

vi.mock("npm:@supabase/supabase-js@2", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return { createClient };
});
vi.mock("../../supabase/functions/_shared/web-push", () => ({ sendWebPush: vi.fn() }));

const today = new Date().toISOString().slice(0, 10);
const utc = "UTC";
const delivered = { ok: true, status: 201, permanent: false };

function occurrence(index: number, dueOn = today) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    due_on: dueOn,
    reminder: { created_by: "profile", name: "Test reminder", notify_days_before: 1, timezone: utc, active: true },
  };
}

function mockDatabase(rows = [occurrence(1)]) {
  const claims = new Set<string>();
  const subscriptions = ["device-a", "device-b"].map((id) => ({
    id,
    endpoint: `https://push.example/${id}`,
    p256dh: "test-p256dh",
    auth: "test-auth",
  }));
  const disabled = new Set<string>();
  const activeRows = [...rows];
  const state = {
    claims,
    disabled,
    pages: [] as URLSearchParams[],
    removeFirstAfterPage: false,
    brokenTable: "",
    failDisable: false,
    failRelease: false,
  };

  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const table = url.pathname.split("/").at(-1);
    if (init?.signal?.aborted) throw init.signal.reason;
    if (table === state.brokenTable) {
      return Response.json({ message: "private fixture" }, { status: 400 });
    }
    if (table === "financial_reminder_occurrences") {
      state.pages.push(url.searchParams);
      const cursor = url.searchParams.get("or")?.match(/^\(due_on\.gt\.([^,]+),and\(due_on\.eq\.\1,id\.gt\.([^)]+)\)\)$/);
      const candidates = cursor
        ? activeRows.filter((row) => row.due_on > cursor[1] || (row.due_on === cursor[1] && row.id > cursor[2]))
        : activeRows;
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit"));
      const page = candidates.slice(offset, offset + limit);
      if (state.removeFirstAfterPage && state.pages.length === 1) activeRows.shift();
      return Response.json(page);
    }
    if (table === "notification_preferences") return Response.json([{ push_enabled: true }]);
    if (table === "push_subscriptions") {
      if (init?.method === "PATCH") {
        if (state.failDisable) return Response.json({ message: "private fixture" }, { status: 400 });
        disabled.add(url.searchParams.get("id")!.slice(3));
        return new Response(null, { status: 204 });
      }
      return Response.json(subscriptions.filter(({ id }) => !disabled.has(id)));
    }
    if (table === "claim_notification_delivery") {
      const { p_occurrence_id, p_subscription_id } = JSON.parse(String(init?.body));
      const claim = `${p_occurrence_id}/${p_subscription_id}`;
      if (claims.has(claim)) return Response.json(false);
      claims.add(claim);
      return Response.json(true);
    }
    if (table === "notification_deliveries" && init?.method === "DELETE") {
      if (state.failRelease) return Response.json({ message: "private fixture" }, { status: 400 });
      claims.delete(`${url.searchParams.get("occurrence_id")!.slice(3)}/${url.searchParams.get("subscription_id")!.slice(3)}`);
      return new Response(null, { status: 204 });
    }
    throw new Error("Unexpected test database request");
  }));

  return state;
}

async function loadWorker() {
  const serve = vi.fn<(handler: (request: Request) => Promise<Response>) => void>();
  const env = new Map([
    ["REMINDER_SCHEDULER_SECRET", "test-secret"],
    ["SUPABASE_URL", "https://database.example"],
    ["SUPABASE_SERVICE_ROLE_KEY", "test-role"],
  ]);
  vi.stubGlobal("Deno", { serve, env: { get: (key: string) => env.get(key) } });
  await import("../../supabase/functions/send-reminder-notifications/index");
  return serve.mock.calls[0][0];
}

function cronRequest(headers: HeadersInit = { "x-reminder-scheduler-secret": "test-secret" }, method = "POST") {
  return new Request("https://worker.example", { method, headers });
}

beforeEach(() => {
  vi.resetModules();
  vi.mocked(sendWebPush).mockReset().mockResolvedValue(delivered);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("send-reminder-notifications worker", () => {
  it("releases a throwing send for the next cycle and keeps the successful claim", async () => {
    const row = occurrence(1);
    const db = mockDatabase([row]);
    const worker = await loadWorker();
    vi.mocked(sendWebPush).mockResolvedValueOnce(delivered).mockRejectedValueOnce(new Error("private fixture"));

    const first = await worker(cronRequest());
    expect(db.claims).toEqual(new Set([`${row.id}/device-a`]));
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({ sent: 1, failed: 1, errors: 1 });

    const second = await worker(cronRequest());
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ sent: 1, failed: 0, errors: 0 });
    expect(vi.mocked(sendWebPush).mock.calls.map(([subscription]) => subscription.endpoint))
      .toEqual(["https://push.example/device-a", "https://push.example/device-b", "https://push.example/device-b"]);
  });

  it.each(["notification_preferences", "push_subscriptions"])("reports an error reading %s to the cron", async (table) => {
    const db = mockDatabase();
    db.brokenTable = table;
    const worker = await loadWorker();
    const response = await worker(cronRequest());

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ eligible: 1, sent: 0, errors: 1 });
    expect(body).not.toContain("private fixture");
    expect(sendWebPush).not.toHaveBeenCalled();
  });

  it("advances past the last date and ID even when pending rows disappear", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => occurrence(index));
    const db = mockDatabase(rows);
    db.removeFirstAfterPage = true;
    const worker = await loadWorker();
    const response = await worker(cronRequest());

    expect(await response.json()).toMatchObject({ eligible: 101, sent: 202, truncated: false });
    expect(db.pages[1].get("or")).toContain(rows[99].id);
    expect(db.pages[1].has("offset")).toBe(false);
  });

  it.each([2_000, 2_001])("flags the 2,000-row limit with %i rows", async (total) => {
    const rows = Array.from({ length: total }, (_, index) => occurrence(index, "2099-01-01"));
    const db = mockDatabase(rows);
    const worker = await loadWorker();
    const response = await worker(cronRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ eligible: 0, errors: 0, truncated: true });
    expect(db.pages).toHaveLength(20);
  });

  it("waits for release after the work deadline and starts no more deliveries", async () => {
    const db = mockDatabase([occurrence(1), occurrence(2)]);
    const deadline = new AbortController();
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementationOnce(() => deadline.signal).mockImplementation(nativeTimeout);
    const worker = await loadWorker();
    vi.mocked(sendWebPush).mockImplementationOnce(async (_subscription, _payload, _key, _subject, signal) => {
      deadline.abort();
      signal.throwIfAborted();
      return delivered;
    });

    const response = await worker(cronRequest());
    expect(db.claims.size).toBe(0);
    expect(sendWebPush).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ eligible: 1, sent: 0, failed: 1, errors: 1, truncated: true });
  });

  it("reports an unsuccessful release instead of returning a clean result", async () => {
    const db = mockDatabase();
    db.failRelease = true;
    const worker = await loadWorker();
    vi.mocked(sendWebPush).mockResolvedValueOnce({ ok: false, status: 503, permanent: false });

    const response = await worker(cronRequest());
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ sent: 1, failed: 1, errors: 1 });
  });

  it("releases an expired endpoint's claim even if disabling it fails", async () => {
    const row = occurrence(1);
    const db = mockDatabase([row]);
    db.failDisable = true;
    const worker = await loadWorker();
    vi.mocked(sendWebPush).mockResolvedValueOnce({ ok: false, status: 410, permanent: true });

    const response = await worker(cronRequest());
    expect(db.claims).toEqual(new Set([`${row.id}/device-b`]));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ sent: 1, disabled: 0, failed: 1, errors: 1 });
  });

  it("preserves POST and both scheduler credentials, with the custom header taking precedence", async () => {
    mockDatabase([]);
    const worker = await loadWorker();
    expect((await worker(cronRequest({}, "GET"))).status).toBe(405);
    expect((await worker(cronRequest({}))).status).toBe(401);
    expect((await worker(cronRequest({ authorization: "Bearer test-secret" }))).status).toBe(200);
    expect((await worker(cronRequest({
      authorization: "Bearer test-secret",
      "x-reminder-scheduler-secret": "invalid",
    }))).status).toBe(401);
  });
});
