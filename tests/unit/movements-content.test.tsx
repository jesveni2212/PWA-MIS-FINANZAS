import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MovementsContent } from "@/components/movements/movements-content";
import { PersonalFinanceProvider } from "@/components/finance/personal-finance-provider";
import { editPersonalTransaction, loadPersonalLedger, voidPersonalTransaction } from "@/lib/finance/personal-ledger";
import type { PersonalAccount, PersonalLedger, PersonalTransaction } from "@/lib/finance/types";

vi.mock("@/lib/finance/personal-ledger", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/finance/personal-ledger")>(),
  loadPersonalLedger: vi.fn(),
  editPersonalTransaction: vi.fn(),
  voidPersonalTransaction: vi.fn(),
}));

const mockedLoadPersonalLedger = vi.mocked(loadPersonalLedger);
const accounts: PersonalAccount[] = [
  { id: "ueno", spaceId: "personal", accountType: "bank", institution: "Ueno", name: "Cuenta", currency: "PYG", currentBalance: 100000 },
  { id: "gnb", spaceId: "personal", accountType: "credit_card", institution: "GNB", name: "Visa", currency: "PYG", currentBalance: 0 },
];
const payment: PersonalTransaction = { id: "payment-1", operationType: "card_payment", sourceAccountId: "ueno", destinationAccountId: "gnb", amount: 25000, currency: "PYG", occurredOn: "2026-09-03", category: null, merchant: null, note: null, items: [] };

function renderMovements(ledger: PersonalLedger, initialOperationType?: "income" | "expense" | "card_purchase" | "transfer" | "card_payment") {
  return render(
    <PersonalFinanceProvider initialLedger={ledger} initialLedgerUpdatedAt="2026-09-09T00:00:00.000Z" userId={ledger.transactions[0]?.id ?? "movements-empty"}>
      <MovementsContent initialOperationType={initialOperationType} />
    </PersonalFinanceProvider>,
  );
}

beforeEach(() => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  mockedLoadPersonalLedger.mockReset();
});

afterEach(() => cleanup());

describe("MovementsContent", () => {
  it("renders the provider ledger without a second browser ledger load", () => {
    renderMovements({ accounts, transactions: [{ ...payment, items: [] }] });
    expect(screen.getByText(/Pago de GNB desde Ueno/i)).toBeInTheDocument();
    expect(screen.queryByText("Casa compartida")).not.toBeInTheDocument();
    expect(mockedLoadPersonalLedger).not.toHaveBeenCalled();
  });

  it("renders the initial empty state immediately", () => {
    renderMovements({ accounts, transactions: [] });
    expect(screen.getByText(/Todavía no registraste/)).toBeInTheDocument();
    expect(screen.queryByText(/Cargando movimientos personales/)).not.toBeInTheDocument();
  });

  it("renders transaction detail items and a valid initial operation type", () => {
    renderMovements({ accounts, transactions: [{ ...payment, operationType: "card_purchase", sourceAccountId: "gnb", merchant: "Mercado", note: "Detalle", category: "Comida", items: [{ id: "item-1", description: "Pan", quantity: 2, unitPrice: 3000 }] }] }, "transfer");
    expect(screen.getByText("Compra con GNB")).toBeInTheDocument();
    expect(screen.getByLabelText("Tipo de operación")).toHaveValue("transfer");
    fireEvent.click(screen.getByText("Compra con GNB"));
    expect(screen.getByText("Pan × 2")).toBeInTheDocument();
    expect(screen.getByText("Mercado")).toBeInTheDocument();
  });

  it("only offers edit and void when connected and asks before voiding", async () => {
    const movement = { ...payment, id: "void-test" };
    const ledger = { accounts, transactions: [movement] };
    mockedLoadPersonalLedger.mockResolvedValue(ledger);
    vi.mocked(voidPersonalTransaction).mockImplementationOnce(async () => {
      mockedLoadPersonalLedger.mockResolvedValue({ accounts, transactions: [] });
    });
    renderMovements(ledger);
    fireEvent.click(screen.getByText("Pago de GNB desde Ueno"));
    expect(screen.queryByRole("button", { name: "Anular" })).not.toBeInTheDocument();

    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    fireEvent(window, new Event("online"));
    fireEvent.click(await screen.findByRole("button", { name: "Anular" }));
    expect(voidPersonalTransaction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar anulación" }));

    await screen.findByText("Movimiento anulado.");
    expect(voidPersonalTransaction).toHaveBeenCalledWith(movement.id);
    expect(screen.queryByText("Pago de GNB desde Ueno")).not.toBeInTheDocument();
  });

  it("prefills the edit and reuses the request UUID on an uncertain retry", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    const movement = { ...payment, id: "edit-test", note: "Nota original" };
    const ledger = { accounts, transactions: [movement] };
    mockedLoadPersonalLedger.mockResolvedValue(ledger);
    vi.mocked(editPersonalTransaction)
      .mockRejectedValueOnce(new TypeError("Sin respuesta"))
      .mockImplementationOnce(async () => {
        mockedLoadPersonalLedger.mockResolvedValue({ accounts, transactions: [{ ...movement, id: "replacement", note: "Nueva nota" }] });
      });
    renderMovements(ledger);
    fireEvent.click(screen.getByText("Pago de GNB desde Ueno"));
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));

    const details = screen.getByRole("list", { name: "Lista de movimientos personales" });
    const note = within(details).getByLabelText(/Nota/);
    expect(note).toHaveValue("Nota original");
    fireEvent.change(note, { target: { value: "Nueva nota" } });
    fireEvent.click(within(details).getByRole("button", { name: "Guardar cambios" }));
    await within(details).findByText("Sin respuesta");
    fireEvent.click(within(details).getByRole("button", { name: "Guardar cambios" }));

    await waitFor(() => expect(screen.getByText("Movimiento actualizado.")).toBeInTheDocument());
    const calls = vi.mocked(editPersonalTransaction).mock.calls;
    expect(calls[0]).toEqual([movement.id, expect.any(String), expect.objectContaining({ note: "Nueva nota", amount: 25000 })]);
    expect(calls[1]).toEqual(calls[0]);
  });

  it("marks a pending local transaction", () => {
    renderMovements({ accounts, transactions: [{ ...payment, id: "pending:op-1", syncStatus: "pending" }] });
    expect(screen.getByText("Pendiente")).toBeInTheDocument();
  });
});
