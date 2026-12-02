/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-ignore The app TypeScript compiler does not resolve Deno's npm: specifier.
import { createClient } from "npm:@supabase/supabase-js@2";
// @ts-ignore Deno requires the .ts extension for relative imports.
import { sendWebPush, type DeliveryResult } from "../_shared/web-push.ts";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const batchSize = 100;
const maxRows = 2_000;
// Keep time to settle the current claim before the Edge request limit.
const workTimeoutMs = 120_000;
const pushTimeoutMs = 10_000;
const cleanupTimeoutMs = 5_000;

type Reminder = {
  created_by: string;
  name: string;
  notify_days_before: number | null;
  timezone: string | null;
};

type Occurrence = {
  id: string;
  due_on: string;
  reminder: Reminder | Reminder[] | null;
};

type Subscription = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

type Summary = {
  eligible: number;
  sent: number;
  disabled: number;
  failed: number;
  errors: number;
  truncated: boolean;
};

function json(body: object, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function localDate(timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

// A reminder with an invalid time zone must not abort the whole batch.
function safeLocalDate(timezone: string | null) {
  try {
    return localDate(timezone || "America/Asuncion");
  } catch {
    return localDate("America/Asuncion");
  }
}

function addDays(date: string, days: number) {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

function databaseClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("database_configuration_failed");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

type DatabaseClient = ReturnType<typeof databaseClient>;

function queryData<T>({ data, error }: { data: T; error: unknown }): T {
  if (error) throw new Error("query_failed");
  return data;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const expectedSecret = Deno.env.get("REMINDER_SCHEDULER_SECRET");
  const receivedSecret = request.headers.get("x-reminder-scheduler-secret") ?? request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!expectedSecret || receivedSecret !== expectedSecret) return json({ error: "unauthorized" }, 401);

  const summary: Summary = { eligible: 0, sent: 0, disabled: 0, failed: 0, errors: 0, truncated: false };
  const signal = AbortSignal.timeout(workTimeoutMs);
  try {
    await processBatch(databaseClient(), summary, signal);
  } catch {
    summary.errors += 1;
  }
  if (signal.aborted) summary.truncated = true;
  return json(summary, summary.errors > 0 || summary.failed > 0 ? 500 : 200);
});

async function processBatch(supabase: DatabaseClient, summary: Summary, signal: AbortSignal) {
  // Overdue occurrences can never be notified, and old pending rows would fill the batch.
  const oldestDueOn = addDays(localDate("UTC"), -2);
  let cursor: Pick<Occurrence, "due_on" | "id"> | undefined;
  let remaining = maxRows;

  while (remaining > 0 && !signal.aborted) {
    const limit = Math.min(batchSize, remaining);
    let query = supabase.from("financial_reminder_occurrences")
      .select("id,due_on,reminder:financial_reminders!inner(created_by,name,notify_days_before,timezone)")
      .eq("status", "pending")
      .eq("reminder.active", true)
      .gte("due_on", oldestDueOn)
      .order("due_on", { ascending: true })
      .order("id", { ascending: true })
      .limit(limit);
    if (cursor) {
      query = query.or(`due_on.gt.${cursor.due_on},and(due_on.eq.${cursor.due_on},id.gt.${cursor.id})`);
    }
    const occurrences = queryData(await query.abortSignal(signal)) as Occurrence[] | null;
    if (!occurrences?.length) return;

    for (const occurrence of occurrences) {
      if (signal.aborted) return;
      try {
        await processOccurrence(supabase, occurrence, summary, signal);
      } catch {
        summary.errors += 1;
      }
      remaining -= 1;
    }
    if (occurrences.length < limit) return;
    cursor = occurrences[occurrences.length - 1];
  }
  summary.truncated = remaining === 0;
}

async function processOccurrence(supabase: DatabaseClient, occurrence: Occurrence, summary: Summary, signal: AbortSignal) {
  const reminder = Array.isArray(occurrence.reminder) ? occurrence.reminder[0] : occurrence.reminder;
  if (!reminder) return;
  const today = safeLocalDate(reminder.timezone);
  const firstNotifyDate = addDays(occurrence.due_on, -(reminder.notify_days_before ?? 1));
  if (today < firstNotifyDate || today > occurrence.due_on) return;
  summary.eligible += 1;

  const preferences = queryData(await supabase.from("notification_preferences").select("push_enabled")
    .eq("profile_id", reminder.created_by).abortSignal(signal).maybeSingle()) as { push_enabled: boolean } | null;
  if (!preferences?.push_enabled) return;

  const subscriptions = queryData(await supabase.from("push_subscriptions").select("id,endpoint,p256dh,auth")
    .eq("profile_id", reminder.created_by).eq("enabled", true).limit(10).abortSignal(signal)) as Subscription[] | null;
  for (const subscription of subscriptions ?? []) {
    if (signal.aborted) return;
    try {
      await deliver(supabase, occurrence.id, reminder, subscription, summary, signal);
    } catch {
      summary.errors += 1;
    }
  }
}

async function deliver(
  supabase: DatabaseClient,
  occurrenceId: string,
  reminder: Reminder,
  subscription: Subscription,
  summary: Summary,
  signal: AbortSignal,
) {
  const claimed = queryData(await supabase.rpc("claim_notification_delivery", {
    p_occurrence_id: occurrenceId,
    p_subscription_id: subscription.id,
  }).abortSignal(signal));
  if (claimed !== true) return;

  let result: DeliveryResult | undefined;
  try {
    if (!signal.aborted) {
      result = await sendWebPush(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        { title: "Recordatorio pendiente", body: `Tenés pendiente el pago de ${reminder.name}.`, url: "/recordatorios", tag: `reminder:${occurrenceId}` },
        Deno.env.get("VAPID_PRIVATE_KEY"),
        Deno.env.get("VAPID_SUBJECT"),
        AbortSignal.any([signal, AbortSignal.timeout(pushTimeoutMs)]),
      );
    }
  } catch {
    summary.errors += 1;
  }
  if (result?.ok) {
    summary.sent += 1;
    return;
  }

  if (result?.permanent) {
    try {
      queryData(await supabase.from("push_subscriptions").update({ enabled: false })
        .eq("id", subscription.id).abortSignal(AbortSignal.timeout(cleanupTimeoutMs)));
      summary.disabled += 1;
    } catch {
      summary.errors += 1;
      summary.failed += 1;
    }
  } else {
    summary.failed += 1;
  }

  // A failed send must release its claim even after the work signal has expired.
  queryData(await supabase.from("notification_deliveries").delete()
    .eq("occurrence_id", occurrenceId).eq("subscription_id", subscription.id)
    .abortSignal(AbortSignal.timeout(cleanupTimeoutMs)));
}
