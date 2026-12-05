import { describe, expect, it } from "vitest";
import { alarmDelayMinutes, checkRateLimit, randomSendDelayMs } from "../lib/rate-limiter.js";
import { incrementDailyCount, setLastSendTs } from "../lib/storage.js";

describe("rate-limiter (smoke)", () => {
  it("allows when under the cap and blocks at the cap", async () => {
    expect((await checkRateLimit(1)).allowed).toBe(true);
    await incrementDailyCount();
    expect(await checkRateLimit(1)).toMatchObject({ allowed: false, reason: "daily_limit_reached" });
  });

  it("enforces the minimum gap", async () => {
    await setLastSendTs(Date.now());
    expect(await checkRateLimit(10)).toMatchObject({ allowed: false, reason: "too_soon" });
  });

  it("produces 5–30 minute delays", () => {
    for (let i = 0; i < 50; i++) {
      const ms = randomSendDelayMs();
      expect(ms).toBeGreaterThanOrEqual(5 * 60_000);
      expect(ms).toBeLessThanOrEqual(30 * 60_000);
    }
    expect(alarmDelayMinutes(0)).toBeGreaterThanOrEqual(5);
  });
});
