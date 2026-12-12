import { describe, expect, it, vi } from "vitest";

const purge = vi.fn();
const refresh = vi.fn();
vi.mock("../src/lib/db.ts", () => ({ openDb: () => ({}) }));
vi.mock("../src/lib/ratelimit.ts", () => ({ purgeRateLimits: (...a: unknown[]) => purge(...a) }));
vi.mock("../src/lib/landing.ts", () => ({ refreshLandingIfDue: (...a: unknown[]) => refresh(...a) }));

const job = (await import("../netlify/functions/landing-refresh.mts")).default;

describe("the hourly job runs its two tasks apart", () => {
  it("still refreshes the card when the rate-limit clean-up fails", async () => {
    purge.mockReset().mockRejectedValue(new Error("db down"));
    refresh.mockReset().mockResolvedValue(null);
    await expect(job()).resolves.toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("still cleans up rate limits when the refresh fails", async () => {
    purge.mockReset().mockResolvedValue(3);
    refresh.mockReset().mockRejectedValue(new Error("fetch failed"));
    await expect(job()).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledTimes(1);
  });
});
