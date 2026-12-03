import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DateInput } from "@/components/ui/date-input";
import { formatCivilDate, formatParaguayTimestamp } from "@/lib/finance/local-date";

function setup({ min, max, required, initial = "" }: { min?: string; max?: string; required?: boolean; initial?: string } = {}) {
  const submit = vi.fn();
  function Form({ minimum = min }: { minimum?: string }) {
    const [date, setDate] = useState(initial);
    return <form aria-label="Prueba de fecha" onSubmit={(event) => { event.preventDefault(); submit(new FormData(event.currentTarget).get("fecha")); }}>
      <label htmlFor="test-date">Fecha</label>
      <DateInput id="test-date" max={max} min={minimum} name="fecha" onChange={setDate} required={required} value={date} />
      <button type="submit">Guardar</button>
    </form>;
  }
  const view = render(<Form />);
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Fecha" });
  const button = screen.getByRole("button", { name: "Guardar" });
  return { field, submit, button, setMin: (minimum: string) => view.rerender(<Form minimum={minimum} />) };
}

afterEach(cleanup);

describe("civil dates", () => {
  it("pads day and month and keeps civil dates independent of machine time", () => {
    expect(formatCivilDate("2026-01-01")).toBe("01/01/2026");
    expect(formatCivilDate("2026-02-29")).toBe("");
  });

  it("converts instants to Paraguay before formatting", () => {
    expect(formatParaguayTimestamp("2026-12-02T01:30:00.000Z")).toBe("01/12/2026");
    expect(formatParaguayTimestamp("2026-12-02T03:00:00.000Z")).toBe("02/12/2026");
  });
});

describe("DateInput", () => {
  it("types digit by digit, submits the ISO date, and clears it by deletion", () => {
    const { field, button, submit } = setup();
    field.focus();
    for (const digit of "29022028") {
      fireEvent.input(field, { target: { value: field.value + digit } });
    }
    expect(field).toHaveValue("29/02/2028");
    fireEvent.click(button);
    expect(submit).toHaveBeenLastCalledWith("2028-02-29");
    fireEvent.input(field, { target: { value: field.value.slice(0, -1) } });
    expect(field).toHaveValue("29/02/202");
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledTimes(1);
    fireEvent.input(field, { target: { value: "" } });
    fireEvent.click(button);
    expect(submit).toHaveBeenLastCalledWith("");
  });

  it("deletes a digit when a separator is next to the caret", () => {
    const { field } = setup({ initial: "2026-12-17" });
    field.focus();
    field.setSelectionRange(2, 2);
    fireEvent.keyDown(field, { key: "Delete" });
    expect(field).toHaveValue("17/22/026");
    expect(field.selectionStart).toBe(2);

    field.setSelectionRange(3, 3);
    fireEvent.keyDown(field, { key: "Backspace" });
    expect(field).toHaveValue("12/20/26");
    expect(field.selectionStart).toBe(1);
  });

  it("blocks empty required fields, 31 February and non-leap 29 February", () => {
    const { field, button, submit } = setup({ required: true });
    fireEvent.click(button);
    expect(field).toBeInvalid();
    for (const value of ["31/02/2028", "29/02/2027", "10/"]) {
      fireEvent.change(field, { target: { value } });
      fireEvent.click(button);
      expect(field).toBeInvalid();
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it("enforces both bounds and keeps the text when the range changes", () => {
    const { field, button, submit, setMin } = setup({ min: "2026-12-05", max: "2026-12-10" });
    fireEvent.change(field, { target: { value: "11/12/2026" } });
    fireEvent.click(button);
    fireEvent.change(field, { target: { value: "04/12/2026" } });
    fireEvent.click(button);
    expect(field).toHaveValue("04/12/2026");
    expect(submit).not.toHaveBeenCalled();
    setMin("2026-12-04");
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledWith("2026-12-04");
  });

  it("pastes dates and opens the native picker with the configured range", () => {
    const { field, button, submit } = setup({ min: "2026-12-01", max: "2026-12-31" });
    for (const paste of ["2026-12-17", "17/12/2026"]) {
      fireEvent.paste(field, { clipboardData: { getData: () => paste } });
      expect(field).toHaveValue("17/12/2026");
    }
    const picker = document.querySelector<HTMLInputElement>('input[type="date"]')!;
    const showPicker = vi.fn();
    Object.defineProperty(picker, "showPicker", { value: showPicker });
    fireEvent.click(screen.getByRole("button", { name: "Elegir fecha en el calendario" }));
    expect(showPicker).toHaveBeenCalledOnce();
    expect(picker.min).toBe("2026-12-01");
    expect(picker.max).toBe("2026-12-31");
    fireEvent.change(picker, { target: { value: "2026-12-18" } });
    expect(field).toHaveValue("18/12/2026");
    fireEvent.click(button);
    expect(submit).toHaveBeenLastCalledWith("2026-12-18");
  });
});
