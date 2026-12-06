/**
 * H0-03 §4: a poll with 5 favourites across 2 items and 4 buyers needs at most
 * 1 wardrobe call, 2 item HTML fetches and 8 user/feedback reads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as guard from "../lib/guard.js";
import * as items from "../lib/items.js";
import * as buyers from "../lib/buyers.js";
import { parseFavourite } from "../lib/vinted-client.js";
import { fixture } from "./fake-vinted.js";

beforeEach(() => {
  guard.setNotifier(async () => {});
  items._resetInflight();
  buyers._resetInflight();
});
afterEach(() => vi.useRealTimers());

/** Run `fn` while fast-forwarding fake timers (the read burst limiter sleeps). */
async function withFastTimers(fn) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  let done = false;
  const p = fn().finally(() => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return p;
}

describe("request economy", () => {
  it("5 favourites, 2 items, 4 buyers → ≤1 wardrobe, ≤2 item HTML, ≤8 user/feedback", async () => {
    chrome._.addTab();
    const favs = fixture("notifications.json").notifications.filter((n) => n.entry_type === 20).map(parseFavourite);
    expect(favs).toHaveLength(5);
    expect(new Set(favs.map((f) => f.itemId)).size).toBe(2);
    expect(new Set(favs.map((f) => f.buyerId)).size).toBe(4);

    await withFastTimers(async () => {
      // Leads are processed concurrently here (worst case for caching).
      const results = await Promise.all(favs.map((f) => Promise.all([items.getItem(f.itemId), buyers.getBuyer(f.buyerId)])));
      for (const [it] of results) expect(it.ok).toBe(true);
      // A second poll inside the cache windows costs nothing.
      for (const f of favs) await Promise.all([items.getItem(f.itemId), buyers.getBuyer(f.buyerId)]);
    });

    const reqs = fakeVinted.requests;
    const n = (pred) => reqs.filter(pred).length;
    expect(n((r) => r.path.includes("/wardrobe/"))).toBeLessThanOrEqual(1);
    expect(n((r) => r.host === "www.vinted.co.uk" && r.path.startsWith("/items/"))).toBeLessThanOrEqual(2);
    expect(n((r) => (/^\/api\/v2\/users\/\d+$/.test(r.path)) || r.path.endsWith("/user_feedbacks/summary"))).toBeLessThanOrEqual(8);
    expect(n((r) => r.path.endsWith("/users/current"))).toBe(1);
    expect(reqs).toHaveLength(12);
  });
});

describe("no item JSON API", () => {
  it("no extension source references /api/v2/items", () => {
    const root = new URL("..", import.meta.url).pathname;
    const offenders = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "test") continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith(".js") && /api\/v2\/items/.test(readFileSync(p, "utf8"))) offenders.push(p.slice(root.length));
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
