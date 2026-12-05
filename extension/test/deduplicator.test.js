import { describe, expect, it } from "vitest";
import { filterNewFavouriteEvents, markSent } from "../lib/deduplicator.js";
import { fixture } from "./fake-vinted.js";

describe("deduplicator (smoke)", () => {
  it("keeps unseen favourites (entry_type 20) and drops seen ones", async () => {
    const notifs = fixture("notifications.json").notifications;
    const first = await filterNewFavouriteEvents(notifs);
    expect(first.every((n) => n.entry_type === 20 || (n.link || "").includes("/items/"))).toBe(true);
    expect(first.map((n) => n.id)).toContain("n-1001");
    await markSent("n-1001", "e1");
    const second = await filterNewFavouriteEvents(notifs);
    expect(second.map((n) => n.id)).not.toContain("n-1001");
  });
});
