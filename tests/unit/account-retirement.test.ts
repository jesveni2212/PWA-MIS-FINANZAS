import { beforeEach, describe, expect, it, vi } from "vitest";
import { recoveryDaysRemaining, movementHasRetiredAccount } from "@/lib/finance/account-retirement";
import { parsePersonalLedgerPayload } from "@/lib/finance/ledger-payload";
import { applyPendingTransaction } from "@/lib/finance/local-ledger";
import { sendPersonalTransaction, validateOperationAccounts } from "@/lib/finance/personal-ledger";
import { transactionTitle } from "@/components/movements/transaction-detail";
import { createClient } from "@/lib/supabase/client";
import type { PersonalAccount, PersonalTransaction, PersonalTransactionDraft } from "@/lib/finance/types";

vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
const bank: PersonalAccount = { id: "bank", spaceId: "space", name: "Bank", institution: "Bank", accountType: "bank", currency: "USD", currentBalance: 0.30 };
const card: PersonalAccount = { ...bank, id: "card", name: "Visa", accountType: "credit_card", currentBalance: 0, retiredAt: "2026-12-01T03:00:00Z" };
const payment: PersonalTransaction = { id: "payment", operationType: "card_payment", sourceAccountId: "bank", destinationAccountId: "card", amount: 0.10, occurredOn: "2026-12-01", currency: "USD", note: null, category: null, merchant: null, items: [] };
const draft: PersonalTransactionDraft = { ...payment, items: [], clientOperationId: "operation" };
beforeEach(() => vi.mocked(createClient).mockReset());

describe("account retirement", () => {
  it("uses an exact 720-hour recovery window independently of the local time zone", () => {
    const start = "2026-12-01T03:00:00Z";
    expect(recoveryDaysRemaining(start, Date.parse(start))).toBe(30);
    expect(recoveryDaysRemaining(start, Date.parse("2026-12-31T02:59:59.999Z"))).toBe(1);
    expect(recoveryDaysRemaining(start, Date.parse("2026-12-31T03:00:00Z"))).toBe(0);
    expect(recoveryDaysRemaining(start, Date.parse("2027-01-01T00:00:00Z"))).toBe(0);
  });
  it.each(["source", "destination"])("blocks a retired %s account locally", (side) => {
    const accounts = side === "destination" ? [bank, card] : [{ ...bank, retiredAt: card.retiredAt }, { ...card, retiredAt: null }];
    expect(validateOperationAccounts("card_payment", "bank", "card", accounts)).toMatch(/dada de baja/);
    expect(movementHasRetiredAccount(payment, accounts)).toBe(true);
  });
  it("keeps rejected and retired pending rows without changing either account balance", () => {
    const active = { accounts: [bank, { ...card, retiredAt: null }], transactions: [] };
    const rejected = applyPendingTransaction(active, draft, "pending", false);
    expect(rejected.accounts).toEqual(active.accounts);
    expect(rejected.transactions).toHaveLength(1);
    const retired = { accounts: [bank, card], transactions: [] };
    expect(applyPendingTransaction(retired, draft, "pending").accounts).toEqual(retired.accounts);
    const purged = { accounts: [bank], transactions: [] };
    expect(applyPendingTransaction(purged, draft, "pending").accounts).toEqual([bank]);
  });
  it.each(["purgedSourceLabel", "purgedDestinationLabel"] as const)("locks and names a retained %s", (field) => {
    const retained = { ...payment, [field]: "Cuenta dada de baja" };
    expect(movementHasRetiredAccount(retained, [bank])).toBe(true);
    expect(transactionTitle(retained, [bank])).toContain("Cuenta dada de baja");
  });
  it("parses retirement and purge metadata while accepting older snapshots", () => {
    const parsed = parsePersonalLedgerPayload({ accounts: [{ id: "bank", space_id: "space", name: "Bank", institution: "Bank", account_type: "bank", currency: "USD", current_balance: "0.30", retired_at: card.retiredAt }], transactions: [{ id: "payment", operation_type: "card_payment", source_account_id: "bank", destination_account_id: null, amount: "0.10", occurred_on: "2026-12-01", note: null, category: null, merchant: null, purged_destination_label: "Tarjeta dada de baja" }] });
    expect(parsed.accounts[0].retiredAt).toBe(card.retiredAt);
    expect(parsed.transactions[0]).toMatchObject({ currency: "USD", purgedDestinationLabel: "Tarjeta dada de baja" });
    expect(parsePersonalLedgerPayload({ accounts: [], transactions: [] })).toEqual({ accounts: [], transactions: [] });
  });
  it("classifies the retirement error as definitive, allowing subsequent offline sends", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: "22023", message: "Account is retired" }, status: 400 });
    vi.mocked(createClient).mockReturnValue({ rpc } as never);
    await expect(sendPersonalTransaction(draft)).rejects.toMatchObject({ rejected: true, message: expect.stringContaining("dada de baja") });
  });
});
