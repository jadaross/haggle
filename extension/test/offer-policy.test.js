/** H1-05: offer clamping (property test) and auto-eligibility; negotiator module loads. */
import { describe, expect, it } from "vitest";
import { clampOffer, offerAutoEligible, offerTypeFor, EPS } from "../lib/offer-policy.js";

describe("clampOffer", () => {
  it("never below floor or min_price, never above max_price or list (random inputs)", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 5000; i++) {
      const listPrice = Math.round((0.5 + rnd() * 500) * 100) / 100;
      const floorPct = 50 + Math.floor(rnd() * 51);
      const bounds = rnd() < 0.5 ? null : { min_price: Math.round(rnd() * listPrice * 100) / 100, max_price: Math.round(rnd() * listPrice * 1.2 * 100) / 100 + 0.01 };
      const want = Math.round(rnd() * listPrice * 1.5 * 100) / 100;
      const p = clampOffer(want, { listPrice, floorPct, bounds, roundTo: [0, 0.5, 1, 5][Math.floor(rnd() * 4)] });
      if (p == null) continue;
      expect(p).toBeGreaterThanOrEqual((listPrice * floorPct) / 100 - EPS);
      expect(p).toBeLessThanOrEqual(listPrice + EPS);
      if (bounds) {
        expect(p).toBeGreaterThanOrEqual(bounds.min_price - EPS);
        expect(p).toBeLessThanOrEqual(bounds.max_price + EPS);
      }
    }
  });

  it("null when the floor is above Vinted's max", () => {
    expect(clampOffer(10, { listPrice: 12, floorPct: 90, bounds: { min_price: 5, max_price: 10 } })).toBeNull();
  });
});

describe("offer rules", () => {
  it("auto-eligibility thresholds", () => {
    const base = { listPrice: 20, floorPct: 80, autoAcceptPct: 95, confidence: 0.9 };
    expect(offerAutoEligible({ ...base, action: "accept_offer", price: 19 })).toBe(true);
    expect(offerAutoEligible({ ...base, action: "accept_offer", price: 18.5 })).toBe(false);
    expect(offerAutoEligible({ ...base, action: "counter_offer", price: 17 })).toBe(true); // ≥ 85%
    expect(offerAutoEligible({ ...base, action: "counter_offer", price: 16.5 })).toBe(false);
    expect(offerAutoEligible({ ...base, action: "decline_offer", price: 0 })).toBe(false);
    expect(offerAutoEligible({ ...base, action: "accept_offer", price: 20, confidence: 0.7 })).toBe(false);
  });

  it("guard types", () => {
    const req = { direction: "buyer", price: 10, offerRequestId: "1" };
    expect(offerTypeFor("counter_offer", req)).toBe("offer.respond");
    expect(offerTypeFor("counter_offer", null)).toBe("offer.send");
    expect(offerTypeFor("decline_offer", null)).toBeNull();
    expect(offerTypeFor("reserve", null)).toBe("reservation.set");
  });

  it("the negotiator loads and plugs into the co-pilot", async () => {
    const n = await import("../lib/negotiator.js");
    expect(n.isPurchased({ order: { id: 1 } })).toBe(true);
    expect(n.isPurchased({ status_title: "Offer accepted" })).toBe(false);
  });
});
