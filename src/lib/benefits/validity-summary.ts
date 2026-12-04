import { formatCivilDate } from "@/lib/finance/local-date";

const weekdays = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];

export function benefitValiditySummary(days: number[], from: string, until: string): string {
  const selected = [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const names = selected.map((day) => weekdays[day]).filter(Boolean);
  const schedule = names.length === 7 ? "Todos los días" : names.length
    ? `Todos los ${names.length > 1 ? `${names.slice(0, -1).join(", ")} y ${names.at(-1)}` : names[0]}`
    : "Elegí los días de la promoción";
  return `${schedule}, del ${formatCivilDate(from)} al ${formatCivilDate(until)}`;
}
