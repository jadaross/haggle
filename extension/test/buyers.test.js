import { beforeEach, describe, expect, it } from "vitest";
import * as guard from "../lib/guard.js";
import * as buyers from "../lib/buyers.js";
import { getBuyer, normaliseBuyer } from "../lib/buyers.js";
import { fixture } from "./fake-vinted.js";
import { check, loadSchema } from "./schema-check.js";

const buyerSchema = loadSchema("buyer");

beforeEach(() => {
  guard.setNotifier(async () => {});
  buyers._resetInflight();
});

describe("getBuyer", () => {
  it("combines user + feedback summary into a schema-valid Buyer", async () => {
    chrome._.addTab();
    const b = await getBuyer("7000001");
    expect(b).toEqual({
      id: "7000001",
      login: "buyer_7000001",
      feedbackCount: 17,
      feedbackRating: 4.8,
      itemCount: 8,
      city: "Sampleton",
      lastLoggedInAt: "2026-12-01T09:30:00+00:00",
      isPastBuyer: false,
    });
    expect(check(buyerSchema, b)).toEqual([]);
    expect(fakeVinted.requests.map((r) => r.path).sort()).toEqual(["/api/v2/user_feedbacks/summary", "/api/v2/users/7000001"]);
  });

  it("a buyer with no feedback gets a null rating, not a made-up one", () => {
    const u = fixture("user.json");
    const b = normaliseBuyer("7", { user: { ...u.user, feedback_count: 0 } }, fixture("feedback-summary-empty.json"));
    expect(b).toMatchObject({ feedbackCount: 0, feedbackRating: null });
    expect(check(buyerSchema, b)).toEqual([]);
    expect(normaliseBuyer("8", null, null)).toMatchObject({ login: null, feedbackCount: null, itemCount: null, city: null, lastLoggedInAt: null });
  });

  it("caches each buyer for 24 h (two reads per buyer)", async () => {
    chrome._.addTab();
    await getBuyer("7000001");
    await getBuyer("7000001");
    await Promise.all([getBuyer("7000002"), getBuyer("7000002")]);
    expect(fakeVinted.requests).toHaveLength(4);
  });
});
