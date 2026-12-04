import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountsContent } from "@/components/accounts/accounts-content";
import { PersonalFinanceProvider } from "@/components/finance/personal-finance-provider";
import { loadPersonalLedger } from "@/lib/finance/personal-ledger";
import { createReminder } from "@/lib/reminders/repository";
import { createClient } from "@/lib/supabase/client";

vi.mock("@/lib/finance/personal-ledger", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/finance/personal-ledger")>(),
  loadPersonalLedger: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/reminders/repository", () => ({ createReminder: vi.fn() }));
vi.mock("@/lib/finance/local-date", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/finance/local-date")>(),
  todayInParaguay: () => "2026-11-07",
}));

const mockedLoadPersonalLedger = vi.mocked(loadPersonalLedger);
const mockedCreateClient = vi.mocked(createClient);
const mockedCreateReminder = vi.mocked(createReminder);
const emptyLedger = { accounts: [], transactions: [] };
const populatedLedger = { accounts: [{ id: "cash-1", spaceId: "personal-1", accountType: "cash" as const, institution: "Ueno", name: "Efectivo", currency: "PYG", currentBalance: 0 }], transactions: [] };

beforeEach(() => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  mockedLoadPersonalLedger.mockReset();
  mockedCreateClient.mockReset();
  mockedCreateReminder.mockReset();
});

afterEach(() => cleanup());

describe("AccountsContent", () => {
  it("renders the server ledger and refreshes it after account creation", async () => {
    mockedLoadPersonalLedger.mockResolvedValueOnce(emptyLedger).mockResolvedValueOnce(populatedLedger);
    const insert = vi.fn().mockResolvedValue({ error: null });
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: "personal-1" }, error: null });
    const eq = vi.fn().mockReturnValue({ maybeSingle });
    const select = vi.fn().mockReturnValue({ eq });
    mockedCreateClient.mockReturnValue({ from: vi.fn(() => ({ select, insert })) } as never);

    render(
      <PersonalFinanceProvider initialLedger={emptyLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="accounts-test">
        <AccountsContent />
      </PersonalFinanceProvider>,
    );
    expect(screen.getByText("Todavía no creaste cuentas disponibles.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Efectivo" } });
    fireEvent.submit(screen.getByRole("button", { name: "Crear cuenta" }).closest("form")!);

    expect(await screen.findByText("Efectivo creado.")).toBeInTheDocument();
    expect(await screen.findByText("Efectivo", { selector: "h3" })).toBeInTheDocument();
    expect(mockedLoadPersonalLedger).toHaveBeenCalledTimes(2);
  });
  it("deletes an account after confirmation and explains accounts with movements", async () => {
    mockedLoadPersonalLedger.mockResolvedValue(populatedLedger);
    const eq = vi.fn().mockResolvedValue({ error: { code: "23503" } });
    mockedCreateClient.mockReturnValue({ from: vi.fn(() => ({ delete: vi.fn(() => ({ eq })) })) } as never);
    render(
      <PersonalFinanceProvider initialLedger={populatedLedger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId="accounts-delete">
        <AccountsContent />
      </PersonalFinanceProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(await screen.findByText(/no se puede deshacer.*movimientos pendientes.*otros dispositivos/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar eliminación" }));
    expect(await screen.findByText(/No se puede eliminar.*movimientos.*anulalos/i)).toBeInTheDocument();
    expect(eq).toHaveBeenCalledWith("id", "cash-1");
  });
});

const cardLedger = {
  accounts: [{
    id: "credit-1",
    spaceId: "personal-1",
    accountType: "credit_card" as const,
    name: "Visa",
    institution: "GNB",
    accountNumber: "1234567812345678",
    currency: "USD",
    currentBalance: 100,
    closingDay: 20,
    dueDay: 5,
  }],
  transactions: [],
};

function renderCard(userId: string) {
  mockedLoadPersonalLedger.mockResolvedValue(cardLedger);
  return render(
    <PersonalFinanceProvider initialLedger={cardLedger} initialLedgerUpdatedAt="2026-11-07T00:00:00.000Z" userId={userId}>
      <AccountsContent />
    </PersonalFinanceProvider>,
  );
}

function mockCardQueries({ statementFails = false, hasReminder = false }: {
  statementFails?: boolean;
  hasReminder?: boolean;
} = {}) {
  const abortSignal = vi.fn().mockResolvedValue(statementFails
    ? { data: null, error: { message: "unreachable" } }
    : { data: "30.00", error: null });
  const rpc = vi.fn().mockReturnValue({ abortSignal });
  const reminders = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: hasReminder ? [{ id: "reminder-1" }] : [], error: null }),
  };
  const from = vi.fn().mockReturnValue(reminders);
  mockedCreateClient.mockReturnValue({ rpc, from } as never);
  return { from, rpc, reminders };
}

describe("Card statements and reminders", () => {
  it("loads the estimate in one RPC and shows each pair with its own due date", async () => {
    const { from, rpc } = mockCardQueries();
    renderCard("statement-pages");

    expect(await screen.findByText(/USD\s+30,00/)).toBeInTheDocument();
    expect(screen.getByText(/5678/, { selector: "p" })).toHaveTextContent("•••• 5678");
    expect(rpc).toHaveBeenCalledWith("get_card_statement_amount", {
      p_account_id: "credit-1", p_closing_on: "2026-10-20", p_today: "2026-11-07",
    });
    expect(from).not.toHaveBeenCalled();
    expect(screen.getByText(/Extracto cerrado el 20\/10\/2026/)).toHaveTextContent(/importe estimado.*05\/11\/2026/);
    expect(screen.getByText("Próximo cierre 20/11/2026, vence 05/12/2026.")).toBeInTheDocument();
  });

  it("shows no statement amount after a query error", async () => {
    mockCardQueries({ statementFails: true });
    renderCard("statement-failure");

    expect(await screen.findByText(/no pudimos calcular el importe del extracto/i)).toBeInTheDocument();
    expect(screen.queryByText(/importe estimado/i)).not.toBeInTheDocument();
  });

  it("hides a loaded statement immediately when the browser goes offline", async () => {
    mockCardQueries();
    renderCard("statement-offline");
    expect(await screen.findByText(/USD\s+30,00/)).toBeInTheDocument();

    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByText(/no pudimos calcular el importe del extracto/i)).toBeInTheDocument();
    expect(screen.queryByText(/USD\s+30,00/)).not.toBeInTheDocument();
  });

  it("creates one reminder starting on the next Paraguay due day", async () => {
    mockCardQueries();
    mockedCreateReminder.mockResolvedValue("reminder-1");
    renderCard("reminder-new");

    const button = screen.getByRole("button", { name: "Recordarme el pago" });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(await screen.findByText(/recordatorio creado/i)).toBeInTheDocument();
    expect(mockedCreateReminder).toHaveBeenCalledTimes(1);
    expect(mockedCreateReminder).toHaveBeenCalledWith(expect.objectContaining({
      startDate: "2026-12-05", timezone: "America/Asuncion", recurrenceRule: { type: "monthly", day: 5 },
    }));
    expect(button).toBeDisabled();
  });

  it("does not create a reminder with an existing name", async () => {
    const { reminders } = mockCardQueries({ hasReminder: true });
    renderCard("reminder-existing");
    fireEvent.click(screen.getByRole("button", { name: "Recordarme el pago" }));

    expect(await screen.findByText(/ya existe un recordatorio/i)).toBeInTheDocument();
    expect(reminders.eq).toHaveBeenCalledWith("name", "Pago de tarjeta GNB · Visa (…5678)");
    expect(mockedCreateReminder).not.toHaveBeenCalled();
  });

  it("allows a retry after an error and makes no promise to send a notification", async () => {
    mockCardQueries();
    mockedCreateReminder.mockRejectedValueOnce(new Error("unavailable"));
    renderCard("reminder-failure");
    const button = screen.getByRole("button", { name: "Recordarme el pago" });
    fireEvent.click(button);

    expect(await screen.findByText(/no pudimos crear el recordatorio/i)).toBeInTheDocument();
    expect(screen.queryByText(/te avisamos/i)).not.toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
  });
});


describe("confirmed credit-card deletion", () => {
  it("shows singular and keeps the warning when the count changes to zero", async () => {
    const { rpc } = mockCardQueries();
    const deletion = vi.fn().mockResolvedValueOnce({ data: 1, error: null }).mockResolvedValueOnce({ data: 0, error: null });
    rpc.mockImplementation((name: string, args: unknown) => name === "delete_personal_credit_card"
      ? deletion(args) : { abortSignal: vi.fn().mockResolvedValue({ data: "0", error: null }) });
    renderCard("delete-singular");
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(await screen.findByText("Se eliminará 1 beneficio de esta tarjeta (aunque esté en borrador, vencido o desactivado).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar eliminación" }));
    expect(await screen.findByText("La cantidad cambió. Revisá y confirmá de nuevo.")).toBeInTheDocument();
    expect(screen.queryByText(/Se eliminará[n]? \d+ beneficio/)).not.toBeInTheDocument();
  });

  it("omits the benefit message when the initial count is zero", async () => {
    const { rpc } = mockCardQueries();
    rpc.mockImplementation((name: string) => name === "delete_personal_credit_card"
      ? Promise.resolve({ data: 0, error: null }) : { abortSignal: vi.fn().mockResolvedValue({ data: "0", error: null }) });
    renderCard("delete-zero");
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(await screen.findByRole("button", { name: "Confirmar eliminación" })).toBeInTheDocument();
    expect(screen.queryByText(/Se eliminará[n]? \d+ beneficio/)).not.toBeInTheDocument();
    expect(screen.queryByText(/La cantidad cambió/)).not.toBeInTheDocument();
  });

  it("counts promotions and asks again if the transactional count changes", async () => {
    const { rpc, from } = mockCardQueries();
    const deletion = vi.fn().mockResolvedValueOnce({ data: 2, error: null })
      .mockResolvedValueOnce({ data: 3, error: null }).mockResolvedValueOnce({ data: null, error: null });
    rpc.mockImplementation((name: string, args: unknown) => name === "delete_personal_credit_card"
      ? deletion(args) : { abortSignal: vi.fn().mockResolvedValue({ data: "0", error: null }) });
    renderCard("delete-confirmed");
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(await screen.findByText(/Se eliminarán 2 beneficios/)).toBeInTheDocument();
    expect(deletion).toHaveBeenNthCalledWith(1, { p_account_id: "credit-1", p_expected_benefits: null });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar eliminación" }));
    expect(await screen.findByText(/La cantidad cambió.*Se eliminarán 3 beneficios/)).toBeInTheDocument();
    expect(deletion).toHaveBeenNthCalledWith(2, { p_account_id: "credit-1", p_expected_benefits: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar eliminación" }));
    await waitFor(() => expect(deletion).toHaveBeenNthCalledWith(3, { p_account_id: "credit-1", p_expected_benefits: 3 }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Confirmar eliminación" })).not.toBeInTheDocument());
    expect(from).not.toHaveBeenCalled();
  });

  it("blocks deletion before confirmation while either account direction has movements", async () => {
    const { rpc } = mockCardQueries();
    rpc.mockImplementation((name: string) => name === "delete_personal_credit_card"
      ? Promise.resolve({ data: null, error: { code: "23503" } })
      : { abortSignal: vi.fn().mockResolvedValue({ data: "0", error: null }) });
    renderCard("delete-movements");
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(await screen.findByText(/tiene movimientos.*Primero anulalos/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar eliminación" })).not.toBeInTheDocument();
  });
});
