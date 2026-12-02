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
    expect(screen.getByText(/no se puede deshacer.*movimientos pendientes.*otros dispositivos/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar eliminación" }));
    expect(await screen.findByText(/No se puede eliminar.*movimientos.*beneficios/i)).toBeInTheDocument();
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

function mockCardQueries({ purchasesFail = false, hasReminder = false }: {
  purchasesFail?: boolean;
  hasReminder?: boolean;
} = {}) {
  const query = { eq: vi.fn(), gt: vi.fn() };
  function purchaseQuery() {
    let cursor: string | undefined;
    return {
      select: vi.fn().mockReturnThis(),
      eq(column: string, value: string) {
        query.eq(column, value);
        return this;
      },
      gt(column: string, value: string) {
        query.gt(column, value);
        if (column === "id") cursor = value;
        return this;
      },
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      abortSignal: vi.fn(async () => {
        if (!cursor) return { data: [{ id: "p1", amount: "30.01" }], error: null };
        if (purchasesFail) return { data: null, error: { message: "unreachable" } };
        return { data: cursor === "p1" ? [{ id: "p2", amount: "39.99" }] : [], error: null };
      }),
    };
  }
  const balances = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: { current_balance: "100.00", statement_closing_day: 20 },
      error: null,
    }),
  };
  const reminders = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: hasReminder ? [{ id: "reminder-1" }] : [], error: null }),
  };
  const from = vi.fn((table: string) => table === "personal_transactions" ? purchaseQuery() : table === "personal_account_balances" ? balances : reminders);
  mockedCreateClient.mockReturnValue({ from } as never);
  return { from, query, reminders };
}

describe("Card statements and reminders", () => {
  it("requests all matching purchases even when the ledger list has none and masks the number", async () => {
    const { query } = mockCardQueries();
    renderCard("statement-pages");

    expect(await screen.findByText(/USD\s+30,00/)).toBeInTheDocument();
    expect(screen.getByText(/5678/, { selector: "p" })).toHaveTextContent("•••• 5678");
    expect(query.eq).toHaveBeenCalledWith("operation_type", "card_purchase");
    expect(query.eq).toHaveBeenCalledWith("source_account_id", "credit-1");
    expect(query.gt).toHaveBeenCalledWith("occurred_on", "2026-10-20");
    expect(query.gt).toHaveBeenCalledWith("id", "p1");
  });

  it("shows no statement amount after a query error", async () => {
    mockCardQueries({ purchasesFail: true });
    renderCard("statement-failure");

    expect(await screen.findByText(/no pudimos calcular el importe del extracto/i)).toBeInTheDocument();
    expect(screen.queryByText(/para evitar intereses/i)).not.toBeInTheDocument();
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
