import { describe, expect, it } from "vitest";

import { todayInParaguay } from "@/lib/finance/local-date";

describe("todayInParaguay", () => {
  it("uses the Paraguay civil date when UTC is already the next day", () => {
    expect(todayInParaguay(new Date("2026-11-18T01:30:00Z"))).toBe("2026-11-17");
  });

  it("keeps the same date once Paraguay reaches midnight", () => {
    expect(todayInParaguay(new Date("2026-11-18T03:30:00Z"))).toBe("2026-11-18");
  });

  it("handles year boundaries", () => {
    expect(todayInParaguay(new Date("2027-01-01T02:00:00Z"))).toBe("2026-12-31");
  });
});
