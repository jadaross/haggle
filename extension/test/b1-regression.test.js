import { beforeEach, describe, expect, it } from "vitest";
import * as guard from "../lib/guard.js";
import { _resetInflight, getItem, toLegacyItem } from "../lib/items.js";

beforeEach(() => {
  guard.setNotifier(async () => {});
  _resetInflight();
});

describe("B1: item data through the serialising executeScript mock", () => {
  // The legacy fetchItem called a helper outside its injected function and
  // always returned a £0 stub. H0-03 replaced it with lib/items.js.
  it("returns the real price (fixed by H0-03)", async () => {
    chrome._.addTab();
    const res = await getItem("9000001");
    expect(res.ok).toBe(true);
    expect(res.item.price).toBe(12);
    expect(toLegacyItem(res.item)).toMatchObject({ price_numeric: 12, brand_title: "Acme Basics", size_title: "M" });
  });
});
