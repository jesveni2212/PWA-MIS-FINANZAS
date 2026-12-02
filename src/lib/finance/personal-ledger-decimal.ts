/** Reads a canonical decimal and rounds ties away from zero to the requested scale. */
export function roundToMinorUnits(value: string, decimals: number): bigint | null {
  const match = /^(-?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(value);
  if (!match) return null;

  const [, sign, integer = "0", trailingFraction, leadingFraction] = match;
  const fraction = trailingFraction ?? leadingFraction ?? "";
  const digits = integer + fraction.slice(0, decimals).padEnd(decimals, "0");
  const rounded = BigInt(digits) + (fraction.charAt(decimals) >= "5" ? 1n : 0n);
  return sign === "-" ? -rounded : rounded;
}

export function minorUnitsToDecimal(value: bigint, decimals: number): string {
  const sign = value < 0n ? "-" : "";
  const digits = (value < 0n ? -value : value).toString();
  if (decimals === 0) return sign + digits;

  const padded = digits.padStart(decimals + 1, "0");
  return `${sign}${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
}

export function roundMoneyDraft(value: string, decimals: number): string {
  const units = roundToMinorUnits(value, decimals);
  return units === null ? "" : minorUnitsToDecimal(units, decimals);
}

export const quantityError = "Ingresá cantidades mayores a cero, con hasta 9 cifras enteras y 3 decimales.";

export function purchaseQuantityInThousandths(value: string): bigint | null {
  if (!/^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(value)) return null;
  const quantity = roundToMinorUnits(value, 3);
  return quantity !== null && quantity > 0n && quantity <= 999_999_999_999n ? quantity : null;
}
