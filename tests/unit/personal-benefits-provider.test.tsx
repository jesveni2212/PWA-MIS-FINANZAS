import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PersonalBenefitsProvider } from "@/components/benefits/personal-benefits-provider";
import { loadPersonalBenefits } from "@/lib/benefits/repository";
import { writeBenefitsCache } from "@/lib/offline/storage";

vi.mock("@/components/finance/personal-finance-provider", () => ({ useOptionalPersonalFinance: () => null }));
vi.mock("@/lib/benefits/repository", { spy: true });
vi.mock("@/lib/offline/storage", () => ({ readBenefitsCache: vi.fn(), writeBenefitsCache: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("uses Paraguay's month for the default load and cache, including a refresh across midnight", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T02:59:59Z"));
  vi.stubGlobal("navigator", { onLine: true });
  vi.mocked(loadPersonalBenefits).mockResolvedValue([]);
  const previousTz = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    render(<PersonalBenefitsProvider initialBenefits={[]} userId="owner"><span>Beneficios</span></PersonalBenefitsProvider>);
    await waitFor(() => expect(loadPersonalBenefits).toHaveBeenLastCalledWith("2026-11-01"));
    expect(writeBenefitsCache).toHaveBeenCalledWith("owner", [], "2026-11-01", expect.any(String));

    vi.setSystemTime(new Date("2026-12-01T03:00:00Z"));
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(loadPersonalBenefits).toHaveBeenLastCalledWith("2026-12-01"));
    await waitFor(() => expect(writeBenefitsCache).toHaveBeenLastCalledWith("owner", [], "2026-12-01", expect.any(String)));
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});
