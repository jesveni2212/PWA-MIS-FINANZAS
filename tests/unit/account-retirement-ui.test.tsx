import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountsContent } from "@/components/accounts/accounts-content";
import { OperationForm } from "@/components/movements/operation-form";
import { TransactionDetail } from "@/components/movements/transaction-detail";
import { usePersonalFinance } from "@/components/finance/personal-finance-provider";
import { createClient } from "@/lib/supabase/client";
import type { PersonalAccount, PersonalTransaction } from "@/lib/finance/types";

vi.mock("@/components/finance/personal-finance-provider", () => ({ usePersonalFinance: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
const active: PersonalAccount = { id: "active", spaceId: "space", accountType: "bank", institution: "Bank", name: "Active", currency: "USD", currentBalance: 0 };
const retired: PersonalAccount = { ...active, id: "retired", name: "Retired", retiredAt: new Date().toISOString() };
const refresh = vi.fn();
beforeEach(() => {
  refresh.mockReset();
  vi.mocked(usePersonalFinance).mockReturnValue({ ledger: { accounts: [active, retired], transactions: [] }, isOnline: true, refresh, lastUpdatedAt: null } as never);
});
afterEach(cleanup);

it("separates retired accounts, recovers one and refreshes the ledger", async () => {
  const rpc = vi.fn().mockResolvedValue({ error: null });
  vi.mocked(createClient).mockReturnValue({ rpc } as never);
  render(<AccountsContent />);
  const heading = screen.getByRole("heading", { name: "Dadas de baja" });
  const section = heading.closest("section")!;
  expect(within(section).getByText(/Quedan 30 días/)).toBeInTheDocument();
  fireEvent.click(within(section).getByRole("button", { name: "Recuperar" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("restore_personal_account", { p_account_id: "retired" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(screen.getByText("1 cuentas")).toBeInTheDocument();
});
it("disables expired recovery before contacting the server", () => {
  vi.mocked(usePersonalFinance).mockReturnValue({ ledger: { accounts: [{ ...retired, retiredAt: "2020-01-01T00:00:00Z" }], transactions: [] }, isOnline: true, refresh } as never);
  render(<AccountsContent />);
  expect(screen.getByRole("button", { name: "Recuperar" })).toBeDisabled();
  expect(screen.getByText(/Plazo vencido/)).toBeInTheDocument();
});
it("hides retired accounts from operation selectors and names them in history", () => {
  render(<OperationForm accounts={[active, retired]} />);
  expect(screen.getAllByRole("option").some((option) => option.textContent?.includes("Retired"))).toBe(false);
  cleanup();
  const transaction: PersonalTransaction = { id: "tx", operationType: "transfer", sourceAccountId: "active", destinationAccountId: "retired", amount: 0.1, currency: "USD", occurredOn: "2026-12-01", note: null, category: null, merchant: null, items: [] };
  render(<TransactionDetail accounts={[active, retired]} onNotice={vi.fn()} transaction={transaction} />);
  expect(screen.getByText(/Retired.*dada de baja/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Anular" })).not.toBeInTheDocument();
});
it("renders a purged counterpart and suppresses edit and void", () => {
  const transaction: PersonalTransaction = { id: "tx", operationType: "card_payment", sourceAccountId: "active", destinationAccountId: null, purgedDestinationLabel: "Tarjeta dada de baja", amount: 0.1, currency: "USD", occurredOn: "2026-12-01", note: null, category: null, merchant: null, items: [] };
  render(<TransactionDetail accounts={[active]} onNotice={vi.fn()} transaction={transaction} />);
  expect(screen.getByText("Tarjeta dada de baja")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Editar" })).not.toBeInTheDocument();
});
