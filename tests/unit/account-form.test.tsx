import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountForm } from "@/components/accounts/account-form";
import { createClient } from "@/lib/supabase/client";

vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));

const mockedCreateClient = vi.mocked(createClient);

beforeEach(() => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
});

afterEach(() => {
  cleanup();
  mockedCreateClient.mockReset();
});

describe("AccountForm", () => {
  it("keeps account creation online-only", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    render(<AccountForm />);

    expect(screen.getByRole("button", { name: "Crear cuenta" })).toBeDisabled();
    expect(await screen.findByText("Necesitás conexión para crear una cuenta")).toBeInTheDocument();
    expect(mockedCreateClient).not.toHaveBeenCalled();
  });

  it("reveals the credit-card debt and custom institution fields", () => {
    render(<AccountForm />);

    fireEvent.click(screen.getByRole("radio", { name: "Tarjeta de crédito" }));
    fireEvent.change(screen.getByLabelText("Entidad"), { target: { value: "Otro" } });

    expect(screen.getByLabelText("Nombre de otra entidad")).toBeVisible();
    expect(screen.getByLabelText("Deuda inicial")).toBeVisible();
  });

  it("inserts into the authenticated personal space only", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: "personal-1" }, error: null });
    const eq = vi.fn().mockReturnValue({ maybeSingle });
    const select = vi.fn().mockReturnValue({ eq });
    mockedCreateClient.mockReturnValue({
      from: vi.fn((table: string) => table === "financial_spaces" ? { select } : { insert }),
    } as never);

    render(<AccountForm />);
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: " Efectivo " } });
    fireEvent.change(screen.getByLabelText("Saldo inicial"), { target: { value: "500000" } });
    expect(screen.getByLabelText("Saldo inicial")).toHaveValue("500.000");
    fireEvent.submit(screen.getByRole("button", { name: "Crear cuenta" }).closest("form")!);

    expect(await screen.findByText("Efectivo creado.")).toBeInTheDocument();
    expect(eq).toHaveBeenCalledWith("kind", "personal");
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      space_id: "personal-1", name: "Efectivo", account_type: "cash", institution: "Efectivo", initial_balance: 500000, opening_debt: 0,
    }));
  });
  function mockClient(result: { error: unknown }) {
    const insert = vi.fn().mockResolvedValue(result);
    const eqUpdate = vi.fn().mockResolvedValue(result);
    const update = vi.fn().mockReturnValue({ eq: eqUpdate });
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: "personal-1" }, error: null });
    const select = vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ maybeSingle }) });
    mockedCreateClient.mockReturnValue({ from: vi.fn((table: string) => table === "financial_spaces" ? { select } : { insert, update }) } as never);
    return { insert, update, eqUpdate };
  }

  it("explains duplicates instead of the generic error", async () => {
    mockClient({ error: { code: "23505" } });
    render(<AccountForm />);
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Caja" } });
    fireEvent.submit(screen.getByRole("button", { name: "Crear cuenta" }).closest("form")!);
    expect(await screen.findByText(/Ya existe una cuenta con esos datos/)).toBeInTheDocument();
  });

  it("creates a card with number, full cycle dates and a card-specific message", async () => {
    const { insert } = mockClient({ error: null });
    render(<AccountForm />);
    fireEvent.click(screen.getByRole("radio", { name: "Tarjeta de crédito" }));
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Visa" } });
    fireEvent.change(screen.getByLabelText(/Últimos 4 dígitos/), { target: { value: "4321" } });
    fireEvent.change(screen.getByLabelText(/Fecha de cierre/), { target: { value: "20/12/2026" } });
    fireEvent.change(screen.getByLabelText(/Fecha de vencimiento/), { target: { value: "05/01/2027" } });
    fireEvent.submit(screen.getByRole("button", { name: "Crear tarjeta" }).closest("form")!);
    expect(await screen.findByText("Tarjeta creada.")).toBeInTheDocument();
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ account_type: "credit_card", account_number: "4321", statement_closing_date: "2026-12-20", payment_due_date: "2027-01-05" }));
  });

  it("requires closing and due dates together", async () => {
    mockClient({ error: null });
    render(<AccountForm />);
    fireEvent.click(screen.getByRole("radio", { name: "Tarjeta de crédito" }));
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Visa" } });
    fireEvent.change(screen.getByLabelText(/Fecha de cierre/), { target: { value: "20/12/2026" } });
    fireEvent.submit(screen.getByRole("button", { name: "Crear tarjeta" }).closest("form")!);
    expect(await screen.findByText(/fecha de cierre y la de vencimiento/)).toBeInTheDocument();
  });

  it("keeps the opening balance when the edit field is cleared", async () => {
    const { update } = mockClient({ error: null });
    const account = { id: "a1", spaceId: "s", accountType: "bank" as const, institution: "Ueno", name: "Caja", currency: "PYG", currentBalance: 900 };
    render(<AccountForm account={account} />);
    const openingValue = screen.getByLabelText("Nuevo saldo inicial");
    fireEvent.change(openingValue, { target: { value: "14" } });
    fireEvent.change(openingValue, { target: { value: "" } });
    fireEvent.submit(screen.getByRole("button", { name: "Guardar cambios" }).closest("form")!);

    expect(await screen.findByText("Cambios guardados.")).toBeInTheDocument();
    expect(update.mock.calls[0][0]).not.toHaveProperty("initial_balance");
  });

  it("saves an explicit zero and preserves the institution of a cash account", async () => {
    const { update } = mockClient({ error: null });
    const account = { id: "a1", spaceId: "s", accountType: "cash" as const, institution: "Caja familiar", name: "Caja", currency: "PYG", currentBalance: 900 };
    render(<AccountForm account={account} />);
    fireEvent.change(screen.getByLabelText("Nuevo saldo inicial"), { target: { value: "0" } });
    fireEvent.submit(screen.getByRole("button", { name: "Guardar cambios" }).closest("form")!);

    expect(await screen.findByText("Cambios guardados.")).toBeInTheDocument();
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ initial_balance: 0 }));
    expect(update.mock.calls[0][0].institution ?? account.institution).toBe(account.institution);
  });

  it("rejects a card reference shorter than four digits and only accepts digits", () => {
    const { insert } = mockClient({ error: null });
    render(<AccountForm />);
    fireEvent.click(screen.getByRole("radio", { name: "Tarjeta de crédito" }));
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Visa" } });
    const number = screen.getByLabelText(/Últimos 4 dígitos/);
    expect(number).toHaveAttribute("maxlength", "4");
    expect(number).toHaveAttribute("inputmode", "numeric");
    fireEvent.change(number, { target: { value: "a12" } });
    expect(number).toHaveValue("12");
    fireEvent.submit(screen.getByRole("button", { name: "Crear tarjeta" }).closest("form")!);

    expect(screen.getByText(/Ingresá los últimos 4 dígitos/)).toBeInTheDocument();
    expect(insert).not.toHaveBeenCalled();
  });

  it("edits an existing account without touching its balance", async () => {
    const { update, eqUpdate } = mockClient({ error: null });
    const account = { id: "a1", spaceId: "s", accountType: "bank" as const, institution: "Ueno", name: "Caja", currency: "PYG", currentBalance: 10 };
    render(<AccountForm account={account} />);
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Caja chica" } });
    fireEvent.submit(screen.getByRole("button", { name: "Guardar cambios" }).closest("form")!);
    expect(await screen.findByText("Cambios guardados.")).toBeInTheDocument();
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ name: "Caja chica", institution: "Ueno" }));
    expect(update.mock.calls[0][0]).not.toHaveProperty("initial_balance");
    expect(eqUpdate).toHaveBeenCalledWith("id", "a1");
  });
});
