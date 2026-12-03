"use client";

import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

import { formatCivilDate, isCivilDate } from "@/lib/finance/local-date";

type DateInputProps = {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
};

function maskDate(digits: string): string {
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join("/");
}

function canonicalDate(text: string): string {
  const [day, month, year] = text.split("/");
  const iso = `${year}-${month}-${day}`;
  return isCivilDate(iso) ? iso : "";
}

function dateError(text: string, iso: string, min?: string, max?: string): string {
  if (!text) return "";
  if (!iso) return "Ingresá una fecha válida en formato DD/MM/AAAA.";
  if (min && iso < min) return `Ingresá una fecha desde el ${formatCivilDate(min)}.`;
  if (max && iso > max) return `Ingresá una fecha hasta el ${formatCivilDate(max)}.`;
  return "";
}

export function DateInput({ id, name, value, onChange, min, max, required, disabled, className }: DateInputProps) {
  const errorId = useId();
  const [draft, setDraft] = useState(() => ({ value, text: formatCivilDate(value) }));
  const [touched, setTouched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);

  if (draft.value !== value) {
    setDraft({ value, text: formatCivilDate(value) });
    setTouched(false);
  }

  const iso = canonicalDate(draft.text);
  const error = dateError(draft.text, iso, min, max);
  const message = touched && (error || (required && !draft.text ? "Ingresá una fecha." : ""));
  const validValue = error ? "" : iso;

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.setCustomValidity(error);
    if (validValue && !value) onChange(validValue);
    if (caret.current !== null && document.activeElement === field) {
      field.setSelectionRange(caret.current, caret.current);
    }
    caret.current = null;
  });

  function update(text: string) {
    const date = canonicalDate(text);
    const next = dateError(text, date, min, max) ? "" : date;
    setDraft({ text, value: next });
    onChange(next);
  }

  function handleTyping(event: ChangeEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    const raw = field.value;
    const prefix = raw.slice(0, field.selectionStart ?? raw.length);
    const text = maskDate(raw.replace(/\D/g, ""));
    const digitsBeforeCaret = prefix.replace(/\D/g, "").length;
    caret.current = maskDate("0".repeat(digitsBeforeCaret)).length;
    update(text);
  }

  function handleDeletion(event: KeyboardEvent<HTMLInputElement>) {
    const { selectionStart: position, selectionEnd, value: text } = event.currentTarget;
    if (position === null || position !== selectionEnd) return;
    const backspace = event.key === "Backspace" && text[position - 1] === "/";
    const deleteKey = event.key === "Delete" && text[position] === "/";
    if (!backspace && !deleteKey) return;

    event.preventDefault();
    const start = backspace ? position - 2 : position;
    const end = backspace ? position : position + 2;
    caret.current = start;
    update(maskDate((text.slice(0, start) + text.slice(end)).replace(/\D/g, "")));
  }

  function openCalendar() {
    const native = picker.current;
    if (!native) return;
    // On iOS, focusing the date control opens its native picker.
    native.focus({ preventScroll: true });
    try {
      if (typeof native.showPicker === "function") native.showPicker();
      else native.click();
    } catch {
      native.click();
    }
  }

  return <div className="grid min-w-0 gap-1">
    <div className="relative flex min-w-0">
      <input
        aria-describedby={message ? errorId : undefined}
        aria-invalid={message ? true : undefined}
        autoComplete="off"
        className={`min-h-11 min-w-0 w-full pr-14 ${className ?? ""}`}
        disabled={disabled}
        id={id}
        inputMode="numeric"
        onBlur={() => setTouched(true)}
        onChange={handleTyping}
        onInvalid={() => setTouched(true)}
        onKeyDown={handleDeletion}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData("text").trim();
          const civil = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(pasted);
          const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(pasted);
          if (civil || iso) {
            event.preventDefault();
            const day = civil?.[1].padStart(2, "0") ?? iso?.[3];
            const month = civil?.[2].padStart(2, "0") ?? iso?.[2];
            const year = civil?.[3] ?? iso?.[1];
            update(`${day}/${month}/${year}`);
          }
        }}
        placeholder="DD/MM/AAAA"
        ref={input}
        required={required}
        type="text"
        value={draft.text}
      />
      <button
        aria-label="Elegir fecha en el calendario"
        className="absolute inset-y-0 right-0 z-10 grid min-h-11 w-11 place-items-center rounded-r-xl border-l border-border text-signal focus-visible:outline-2 focus-visible:outline-signal disabled:opacity-60"
        disabled={disabled}
        onClick={openCalendar}
        type="button"
      >
        <svg aria-hidden="true" className="size-5" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" viewBox="0 0 24 24">
          <rect height="16" rx="2" width="18" x="3" y="5" />
          <path d="M7 3v4m10-4v4M3 10h18" />
        </svg>
      </button>
      <input
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 h-full w-11 opacity-0"
        disabled={disabled}
        max={max}
        min={min}
        onChange={(event) => {
          const date = event.currentTarget.value;
          if (!date || isCivilDate(date)) update(formatCivilDate(date));
        }}
        ref={picker}
        tabIndex={-1}
        type="date"
        value={validValue}
      />
      {name ? <input disabled={disabled} name={name} type="hidden" value={validValue} /> : null}
    </div>
    {message ? <p className="text-xs font-normal text-danger" id={errorId}>{message}</p> : null}
  </div>;
}
