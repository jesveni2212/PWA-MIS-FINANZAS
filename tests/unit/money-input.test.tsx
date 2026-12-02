import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MoneyInput } from "@/components/ui/money-input";

afterEach(cleanup);

function ControlledMoneyInput({ decimals, initialValue = "", onChange }: {
  decimals?: number;
  initialValue?: string;
  onChange: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  return <MoneyInput aria-label="Importe" decimals={decimals} onChange={(nextValue) => { setValue(nextValue); onChange(nextValue); }} value={value} />;
}

function edit(input: HTMLInputElement, start: number, end: number, inserted: string, reportData = true) {
  const value = input.value.slice(0, start) + inserted + input.value.slice(end);
  const caret = start + inserted.length;
  fireEvent.input(input, { data: reportData && inserted ? inserted : null, target: { value, selectionStart: caret, selectionEnd: caret } });
}

function focusInput() {
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Importe" });
  input.focus();
  return input;
}

describe("MoneyInput", () => {
  it("shows grouping and emits the canonical decimal value", () => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput onChange={onChange} />);

    const input = screen.getByRole("textbox", { name: "Importe" });
    fireEvent.change(input, { target: { value: "500000" } });
    expect(input).toHaveValue("500.000");
    expect(onChange).toHaveBeenLastCalledWith("500000");

    fireEvent.change(input, { target: { value: "50.000,25" } });
    expect(input).toHaveValue("50.000,25");
    expect(onChange).toHaveBeenLastCalledWith("50000.25");
  });

  it.each([0, 2, undefined])("types and deletes grouped integers with decimals=%s", (decimals) => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={decimals} onChange={onChange} />);
    const input = focusInput();

    let typed = "";
    for (const digit of "1500000") {
      typed += digit;
      edit(input, input.value.length, input.value.length, digit);
      expect(onChange).toHaveBeenLastCalledWith(typed);
    }
    expect(input).toHaveValue("1.500.000");

    for (const expected of ["150000", "15000", "1500", "150"]) {
      edit(input, input.value.length - 1, input.value.length, "");
      expect(onChange).toHaveBeenLastCalledWith(expected);
    }
  });

  it.each([",", "."])("starts a fractional amount by typing %s", (separator) => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} onChange={onChange} />);
    const input = focusInput();

    edit(input, 0, 0, separator);
    expect(input).toHaveValue("0,");
    expect(onChange).toHaveBeenLastCalledWith("0.");
    expect(input.selectionStart).toBe(2);

    edit(input, 2, 2, "0");
    edit(input, 3, 3, "5");
    edit(input, 4, 4, "9");
    expect(input).toHaveValue("0,05");
    expect(onChange).toHaveBeenLastCalledWith("0.05");
    expect(input.selectionStart).toBe(4);
  });

  it("uses a newly typed point as the decimal separator after a grouped amount", () => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} initialValue="1234" onChange={onChange} />);
    const input = focusInput();

    edit(input, 5, 5, ".");
    expect(input).toHaveValue("1.234,");
    edit(input, 6, 6, "2");
    edit(input, 7, 7, "5");
    expect(input).toHaveValue("1.234,25");
    expect(onChange).toHaveBeenLastCalledWith("1234.25");
  });

  it.each([
    ["9", "12.349", "12349"],
    ["5.67", "12.345,67", "12345.67"],
  ])("pastes %s after a grouped amount", (inserted, display, canonical) => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} initialValue="1234" onChange={onChange} />);
    const input = focusInput();

    edit(input, 5, 5, inserted);
    expect(input).toHaveValue(display);
    expect(onChange).toHaveBeenLastCalledWith(canonical);
    expect(input.selectionStart).toBe(display.length);
  });

  it("pastes zero-padded cents without losing the leading zero", () => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} initialValue="1234." onChange={onChange} />);
    const input = focusInput();

    edit(input, 6, 6, "05");
    expect(input).toHaveValue("1.234,05");
    expect(onChange).toHaveBeenLastCalledWith("1234.05");
  });

  it("parses a full replacement with the same initial digits as a new amount", () => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} initialValue="1234" onChange={onChange} />);
    const input = focusInput();

    edit(input, 0, 5, "1.25");
    expect(input).toHaveValue("1,25");
    expect(onChange).toHaveBeenLastCalledWith("1.25");
  });

  it("replaces a selected comma by a dot and keeps the caret at the separator", () => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} initialValue="1234.25" onChange={onChange} />);
    const input = focusInput();

    edit(input, 5, 6, ".");
    expect(input).toHaveValue("1.234,25");
    expect(input.selectionStart).toBe(6);
  });

  it.each([0, 5, 7])("ignores a second comma at position %s and retains the caret", (position) => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} initialValue="1234.25" onChange={onChange} />);
    const input = focusInput();

    edit(input, position, position, ",", false);
    expect(input).toHaveValue("1.234,25");
    expect(input.selectionStart).toBe(position);
  });

  it("keeps a changed value's caret at the start after deleting the first digit", () => {
    const onChange = vi.fn();
    render(<ControlledMoneyInput decimals={2} initialValue="98765" onChange={onChange} />);
    const input = focusInput();

    edit(input, 0, 1, "");
    expect(input).toHaveValue("8.765");
    expect(onChange).toHaveBeenLastCalledWith("8765");
    expect(input.selectionStart).toBe(0);
  });

  it("keeps a previously entered amount when blurring after a decimals change", () => {
    const onChange = vi.fn();
    const onBlur = vi.fn();
    const { rerender } = render(<MoneyInput aria-label="Importe" decimals={2} onBlur={onBlur} onChange={onChange} value="50.25" />);
    const input = focusInput();

    rerender(<MoneyInput aria-label="Importe" decimals={0} onBlur={onBlur} onChange={onChange} value="50.25" />);
    fireEvent.blur(input);
    expect(input).toHaveValue("50,25");
    expect(onChange).not.toHaveBeenCalled();
    expect(onBlur).toHaveBeenCalledOnce();
  });
});
