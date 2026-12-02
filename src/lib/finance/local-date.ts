export const PARAGUAY_TIME_ZONE = "America/Asuncion";

const formatter = new Intl.DateTimeFormat("en-US", { timeZone: PARAGUAY_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Today's civil date in Paraguay as `YYYY-MM-DD` (never the UTC date, which flips at 21:00 local time). */
export function todayInParaguay(now: Date = new Date()): string {
  const parts = Object.fromEntries(formatter.formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
