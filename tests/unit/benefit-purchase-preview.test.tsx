import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PersonalBenefitsProvider } from "@/components/benefits/personal-benefits-provider";
import { OperationForm } from "@/components/movements/operation-form";
import { loadPersonalBenefits } from "@/lib/benefits/repository";
import type { PersonalBenefit } from "@/lib/benefits/types";
import type { PersonalAccount, PersonalTransaction } from "@/lib/finance/types";

const finance = vi.hoisted(() => ({
  ledger: { accounts: [] as PersonalAccount[], transactions: [] as PersonalTransaction[] },
  recordTransaction: vi.fn(), editTransaction: vi.fn(), isOnline: true, syncRevision: 0,
}));
vi.mock("@/components/finance/personal-finance-provider", () => ({
  usePersonalFinance: () => finance, useOptionalPersonalFinance: () => finance,
}));
vi.mock("@/lib/benefits/repository", { spy: true });
vi.mock("@/lib/offline/storage", () => ({ readBenefitsCache: vi.fn().mockResolvedValue(null), writeBenefitsCache: vi.fn() }));

const card: PersonalAccount = { id: "card", spaceId: "space", accountType: "credit_card", institution: "Continental", name: "Crédito", currency: "USD", currentBalance: 0 };
const rule: PersonalBenefit = {
  id: "benefit", accountId: card.id, accountLabel: "Continental · Crédito", merchantName: "Salemma", merchantAliases: [],
  benefitType: "rebate", rateBps: 3000, purchaseCap: 100.10, rebateCap: 30.03, usedPurchase: 0, usedRebate: 0,
  currency: "USD", recurrence: "monthly", capPeriod: "monthly", weekdays: [3], validFrom: "2027-02-01", validUntil: "2027-12-31",
  channel: "all", conditions: null, sourceUrl: null, sourceCheckedAt: null, status: "active",
};
const original: PersonalTransaction = {
  id: "original", operationType: "card_purchase", sourceAccountId: card.id, destinationAccountId: null,
  amount: 200, currency: "USD", occurredOn: "2027-02-03", category: null, note: null, merchant: "Salemma", items: [],
  benefitApplication: { benefitId: rule.id, originalBenefitId: rule.id, eligiblePurchase: 100.10, estimatedRebate: 30.03 },
};

beforeEach(() => {
  vi.mocked(loadPersonalBenefits).mockReset();
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  finance.ledger.transactions = [];
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function form(editing?: PersonalTransaction, initialRule: PersonalBenefit = rule) {
  render(<PersonalBenefitsProvider userId="owner" initialBenefits={[initialRule]} periodStart="2027-03-01">
    <OperationForm accounts={[card]} initialOperationType="card_purchase" initialAccountId={card.id}
      editing={editing ? { original: editing, onCancel: vi.fn(), onSaved: vi.fn() } : undefined} />
  </PersonalBenefitsProvider>);
  if (!editing) {
    fireEvent.change(screen.getByLabelText("Importe"), { target: { value: "200" } });
    fireEvent.change(screen.getByLabelText(/Comercio/), { target: { value: "Salemma" } });
  }
}
function rebate() { return screen.getByText("Reintegro estimado").nextElementSibling; }

it("switches the preview to the month of the purchase date", async () => {
  vi.mocked(loadPersonalBenefits).mockImplementation(async (month) => [{ ...rule,
    usedPurchase: month === "2027-02-01" ? 100.10 : 0, usedRebate: month === "2027-02-01" ? 30.03 : 0 }]);
  form();
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "03/02/2027" } });
  await waitFor(() => expect(rebate()).toHaveTextContent(/0,00/));
  expect(loadPersonalBenefits).toHaveBeenCalledWith("2027-02-01");
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "03/03/2027" } });
  await waitFor(() => expect(rebate()).toHaveTextContent(/30,03/));
});

it("previews an edit after reclaiming its original application, then changes month", async () => {
  vi.mocked(loadPersonalBenefits).mockResolvedValue([{ ...rule, usedPurchase: 100.10, usedRebate: 30.03 }]);
  form(original);
  await waitFor(() => expect(rebate()).toHaveTextContent(/30,03/));
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "03/03/2027" } });
  await waitFor(() => expect(rebate()).toHaveTextContent(/0,00/));
});

it("does not spend March's monthly cap on a pending February purchase", async () => {
  finance.ledger.transactions = [{ ...original, benefitApplication: undefined, syncStatus: "pending" }];
  vi.mocked(loadPersonalBenefits).mockResolvedValue([rule]);
  form();
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "03/03/2027" } });
  await waitFor(() => expect(rebate()).toHaveTextContent(/30,03/));
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "03/02/2027" } });
  await waitFor(() => expect(rebate()).toHaveTextContent(/0,00/));
});

it("shows an unavailable estimate offline when the purchase month has no cache", async () => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  vi.mocked(loadPersonalBenefits).mockResolvedValue(null);
  form();
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "03/02/2027" } });
  expect(await screen.findByText(/Estimación no disponible/)).toBeInTheDocument();
  expect(screen.queryByText("Reintegro estimado")).not.toBeInTheDocument();
});


it("uses February's own rules when projecting a pending purchase into a whole-validity cap", async () => {
  const whole: PersonalBenefit = { ...rule, capPeriod: "validity" };
  finance.ledger.transactions = [{ ...original, benefitApplication: undefined, syncStatus: "pending" }];
  vi.mocked(loadPersonalBenefits).mockImplementation(async (month) => month === "2027-02-01"
    ? [whole, { ...whole, id: "overlap", validUntil: "2027-02-28" }] : [whole]);
  form(undefined, whole);
  fireEvent.change(screen.getByLabelText("Fecha"), { target: { value: "03/03/2027" } });
  await waitFor(() => expect(rebate()).toHaveTextContent(/30,03/));
  expect(loadPersonalBenefits).toHaveBeenCalledWith("2027-02-01");
});
