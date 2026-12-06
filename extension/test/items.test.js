import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as guard from "../lib/guard.js";
import * as items from "../lib/items.js";
import { getItem, getWardrobe, normaliseItem, parseProductJsonLd, toLegacyItem } from "../lib/items.js";
import { fixture } from "./fake-vinted.js";
import { check, loadSchema } from "./schema-check.js";

const itemSchema = loadSchema("item");
const wardrobeReqs = () => fakeVinted.requests.filter((r) => r.path.includes("/wardrobe/"));
const htmlReqs = () => fakeVinted.requests.filter((r) => r.host === "www.vinted.co.uk" && r.path.startsWith("/items/"));

beforeEach(() => {
  guard.setNotifier(async () => {});
  items._resetInflight();
});
afterEach(() => vi.useRealTimers());

describe("parseProductJsonLd", () => {
  it("picks the Product block (not the BreadcrumbList) and reads its fields", () => {
    const html = fixture("item-page.html").replaceAll("{{ITEM_ID}}", "9000001");
    expect(parseProductJsonLd(html)).toEqual({
      name: "Linen Shirt",
      description: "Relaxed fit linen shirt. Pit to pit 52cm, length 74cm. Tiny mark on the cuff, see photo 2.",
      category: "Shirts",
      color: "Blue",
      brand: "Acme Basics",
      images: ["https://images.example.test/1-full.jpg"],
      price: 12,
      currency: "GBP",
      url: "https://www.vinted.co.uk/items/9000001",
    });
  });

  it("handles @graph, image arrays and missing blocks", () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"Product","name":"X","image":["a","b"],"offers":[{"price":"3.5"}]}]}</script>`;
    expect(parseProductJsonLd(html)).toMatchObject({ name: "X", images: ["a", "b"], price: 3.5, description: null });
    expect(parseProductJsonLd("<html></html>")).toBeNull();
    expect(parseProductJsonLd(`<script type="application/ld+json">{bad json</script>`)).toBeNull();
  });
});

describe("getItem", () => {
  it("returns the normalised item from wardrobe + JSON-LD, valid against docs/schemas/item.json", async () => {
    chrome._.addTab();
    const res = await getItem("9000001");
    expect(res).toEqual({
      ok: true,
      item: {
        id: "9000001",
        title: "Linen Shirt",
        price: 12,
        currency: "GBP",
        brand: "Acme Basics",
        size: "M",
        condition: "Very good",
        description: "Relaxed fit linen shirt. Pit to pit 52cm, length 74cm. Tiny mark on the cuff, see photo 2.",
        category: "Shirts",
        color: "Blue",
        photos: ["https://images.example.test/1.jpg", "https://images.example.test/2.jpg"],
        url: "https://www.vinted.co.uk/items/9000001-linen-shirt",
        favouriteCount: 6,
        viewCount: 140,
        isReserved: false,
        isHidden: false,
        isClosed: false,
        listedAt: null,
      },
    });
    expect(check(itemSchema, res.item)).toEqual([]);
  });

  it("every wardrobe fixture item normalises to a schema-valid Item", async () => {
    chrome._.addTab();
    for (const w of fixture("wardrobe.json").items) {
      const res = await getItem(String(w.id));
      expect(res.ok).toBe(true);
      expect(check(itemSchema, res.item)).toEqual([]);
    }
    // No wardrobe brand/photos: JSON-LD fills them (the fixture page is the same for every id).
    expect((await getItem("9000003")).item).toMatchObject({ brand: "Acme Basics", isReserved: true, photos: ["https://images.example.test/1-full.jpg"] });
    expect((await getItem("9000002")).item.price).toBe(25.5);
  });

  it("never calls an item JSON endpoint", async () => {
    chrome._.addTab();
    await getItem("9000001");
    expect(fakeVinted.requests.some((r) => /\/api\/v2\/items/.test(r.path))).toBe(false);
  });

  it("caches: one wardrobe call per 15 min, one HTML fetch per item per 7 days", async () => {
    chrome._.addTab();
    await getItem("9000001");
    await getItem("9000001");
    await getItem("9000002");
    expect(wardrobeReqs()).toHaveLength(1);
    expect(htmlReqs().map((r) => r.path)).toEqual(["/items/9000001", "/items/9000002"]);
    const { wardrobeCache, itemDetailCache } = await chrome.storage.local.get(["wardrobeCache", "itemDetailCache"]);
    expect(wardrobeCache.items).toHaveLength(3);
    expect(Object.keys(itemDetailCache)).toEqual(["9000001", "9000002"]);
  });

  it("refreshes the wardrobe once for an unknown item if the cache is older than 2 min", async () => {
    chrome._.addTab();
    vi.useFakeTimers({ toFake: ["Date"] });
    await getWardrobe();
    vi.advanceTimersByTime(3 * 60_000);
    await getItem("9000001"); // found: no refresh
    expect(wardrobeReqs()).toHaveLength(1);
    await getItem("8123456"); // not found, cache 3 min old: one refresh, then JSON-LD only
    expect(wardrobeReqs()).toHaveLength(2);
    await getItem("8123457"); // cache is fresh now: no refresh
    expect(wardrobeReqs()).toHaveLength(2);
  });

  it("falls back to JSON-LD for an item that isn't in the wardrobe", async () => {
    chrome._.addTab();
    const res = await getItem("8123456");
    expect(res.ok).toBe(true);
    expect(res.item).toMatchObject({
      id: "8123456", title: "Linen Shirt", price: 12, brand: "Acme Basics", size: null, condition: null,
      photos: ["https://images.example.test/1-full.jpg"], url: "https://www.vinted.co.uk/items/8123456", favouriteCount: null,
    });
    expect(check(itemSchema, res.item)).toEqual([]);
  });

  it("returns item_unavailable instead of a £0 stub when no price is known", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "www.vinted.co.uk/items/*", fakeVinted.status(404));
    expect(await getItem("8123456")).toEqual({ ok: false, reason: "item_unavailable" });
  });

  it("keeps the wardrobe item without a description when the HTML 404s", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "www.vinted.co.uk/items/*", fakeVinted.status(404));
    const res = await getItem("9000001");
    expect(res.item).toMatchObject({ price: 12, description: null, category: null });
  });

  it("rethrows a DataDome challenge instead of carrying on", async () => {
    chrome._.addTab();
    fakeVinted.on("GET", "www.vinted.co.uk/items/*", fakeVinted.datadome());
    await expect(getItem("9000001")).rejects.toMatchObject({ kind: "challenge" });
  });

  it("pages the wardrobe until total_pages", async () => {
    chrome._.addTab();
    const all = fixture("wardrobe.json");
    fakeVinted.on("GET", "core.vinted.co.uk/api/v2/wardrobe/*/items", (req) => {
      const page = Number(req.query.page);
      return { json: { ...all, items: [all.items[page - 1]], pagination: { total_pages: 3 } } };
    });
    expect(await getWardrobe()).toHaveLength(3);
    expect(wardrobeReqs().map((r) => r.query.page)).toEqual(["1", "2", "3"]);
    expect(wardrobeReqs().every((r) => r.query.per_page === "96")).toBe(true);
  });
});

describe("normaliseItem", () => {
  it("returns null without a positive price or a title", () => {
    expect(normaliseItem("1", { title: "x", price: { amount: "0.0" } }, null)).toBeNull();
    expect(normaliseItem("1", { price: { amount: "5.0" } }, null)).toBeNull();
    expect(normaliseItem("1", null, null)).toBeNull();
  });

  it("caps photos at 5 and maps the legacy shim fields", () => {
    const w = { title: "t", price: { amount: "9.5" }, photos: Array.from({ length: 8 }, (_, i) => ({ url: `u${i}` })), brand: "B", size: "S", status: "Good" };
    const item = normaliseItem("1", w, null);
    expect(item.photos).toHaveLength(5);
    expect(toLegacyItem(item)).toMatchObject({ price_numeric: 9.5, brand_title: "B", size_title: "S", status: "Good" });
  });
});
