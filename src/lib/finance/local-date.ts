export const PARAGUAY_TIME_ZONE = "America/Asuncion";

const formatter = new Intl.DateTimeFormat("en-US", { timeZone: PARAGUAY_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

export function isCivilDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Formats a civil date without interpreting it as an instant. */
export function formatCivilDate(value: string): string {
  if (!isCivilDate(value)) return "";
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

/** Returns the Paraguayan civil date of an instant as YYYY-MM-DD. */
export function todayInParaguay(now: Date = new Date()): string {
  if (!Number.isFinite(now.getTime())) return "";
  const parts = Object.fromEntries(formatter.formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
}

export function formatParaguayTimestamp(value: string): string {
  return formatCivilDate(todayInParaguay(new Date(value)));
}
