"use client";

import { useLayoutEffect, useRef, type ChangeEvent, type FocusEvent, type InputHTMLAttributes } from "react";
import { formatMoneyInput, parseMoneyInput } from "@/lib/finance/money";

type MoneyInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "onBlur"> & {
  /** Max fraction digits for new input; 0 is for currencies without minor units. */
  decimals?: number;
  value: string;
  onChange: (value: string) => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
};

function normalizeInsertion(text: string, allowDecimal: boolean): string {
  if (text === "." || text === ",") return allowDecimal ? "," : "";
  if (text.length <= 1) return text.replace(/[^\d+-]/g, "");

  const [integer, fraction] = parseMoneyInput(text).split(".");
  const digits = text.replace(/\D/g, "");
  const sign = integer.startsWith("-") ? "-" : "";
  if (!allowDecimal || fraction === undefined) return sign + digits;

  // Keep leading zeros in a fragment, for example when pasting "05" into the cents.
  return sign + digits.slice(0, digits.length - fraction.length) + "," + fraction;
}

function restoreCaretPosition(display: string, prefix: string): number {
  const separator = display.indexOf(",");
  const prefixSeparator = prefix.indexOf(",");
  if (separator !== -1 && prefixSeparator !== -1) {
    const fractionDigits = prefix.slice(prefixSeparator + 1).replace(/\D/g, "").length;
    return Math.min(display.length, separator + 1 + fractionDigits);
  }

  const digits = prefix.replace(/\D/g, "").length;
  if (digits === 0) return prefix.startsWith("-") && display.startsWith("-") ? 1 : 0;
  const integerEnd = separator === -1 ? display.length : separator;
  let seenDigits = 0;
  for (let index = 0; index < integerEnd; index += 1) {
    if (/\d/.test(display[index]) && ++seenDigits === digits) return index + 1;
  }

  return integerEnd;
}

export function MoneyInput({ value, onChange, onBlur, inputMode, decimals, ...props }: MoneyInputProps) {
  const displayValue = formatMoneyInput(value);
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<string | null>(null);

  useLayoutEffect(() => {
    const prefix = pendingCaret.current;
    pendingCaret.current = null;
    const input = inputRef.current;
    if (prefix === null || !input || document.activeElement !== input) return;

    const position = restoreCaretPosition(displayValue, prefix);
    input.setSelectionRange(position, position);
  }, [displayValue]);

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const rawValue = input.value;
    const caret = input.selectionStart ?? rawValue.length;
    const data = event.nativeEvent instanceof InputEvent ? event.nativeEvent.data : null;
    const insertionStart = data && rawValue.endsWith(data, caret) ? caret - data.length : caret;

    let end = rawValue.length;
    let previousEnd = displayValue.length;
    while (end > caret && previousEnd > 0 && rawValue[end - 1] === displayValue[previousEnd - 1]) {
      end -= 1;
      previousEnd -= 1;
    }

    let start = 0;
    const prefixLimit = Math.min(insertionStart, previousEnd);
    while (start < prefixLimit && rawValue[start] === displayValue[start]) start += 1;

    // Grouping dots outside the edited range were generated for display.
    const prefix = rawValue.slice(0, start).replace(/\./g, "");
    const suffix = rawValue.slice(end).replace(/\./g, "");
    const hasDecimal = prefix.includes(",") || suffix.includes(",");
    const inserted = normalizeInsertion(rawValue.slice(start, end), decimals !== 0 && !hasDecimal);
    const text = prefix + inserted + suffix;
    const caretPrefix = prefix + (caret === end ? inserted : inserted.slice(0, caret - start));

    // A comma that survives an edit can belong to a value loaded with a different precision.
    const fractionLimit = decimals === 0 && hasDecimal ? displayValue.length - displayValue.indexOf(",") - 1 : decimals;
    const canonicalText = fractionLimit === 0 && hasDecimal ? text.split(",")[0] : text;
    const canonicalValue = parseMoneyInput(canonicalText.replace(/^(-?),$/, (_, sign: string) => `${sign}0,`), fractionLimit);

    if (formatMoneyInput(canonicalValue) === displayValue) {
      pendingCaret.current = null;
      const position = restoreCaretPosition(displayValue, caretPrefix);
      input.value = displayValue;
      input.setSelectionRange(position, position);
    } else {
      pendingCaret.current = caretPrefix;
    }
    if (canonicalValue !== value) onChange(canonicalValue);
  }

  function handleBlur(event: FocusEvent<HTMLInputElement>) {
    pendingCaret.current = null;
    const rawValue = event.currentTarget.value;
    if (rawValue !== displayValue) {
      const canonicalValue = parseMoneyInput(rawValue, decimals);
      if (canonicalValue !== value) onChange(canonicalValue);
    }
    onBlur?.(event);
  }

  return (
    <input
      {...props}
      ref={inputRef}
      inputMode={inputMode ?? "decimal"}
      onBlur={handleBlur}
      onChange={handleChange}
      type="text"
      value={displayValue}
    />
  );
}
