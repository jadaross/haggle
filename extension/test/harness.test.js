import { describe, expect, it } from "vitest";

const outerHelper = () => 42;

describe("executeScript mock", () => {
  it("throws ReferenceError for an injected function that uses an outer helper", async () => {
    const tab = chrome._.addTab();
    await expect(
      chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => outerHelper() }),
    ).rejects.toThrow(ReferenceError);
  });

  it("runs self-contained functions with args, page DOM and fake fetch", async () => {
    const tab = chrome._.addTab({}, { csrf: "trap-csrf", anonId: "anon-xyz" });
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async (path) => {
        const res = await fetch("https://core.vinted.co.uk/api/v2" + path, { headers: { "X-Test": "1" } });
        return {
          status: res.status,
          csrf: document.documentElement.dataset.haggleCsrf,
          anon: document.cookie,
          lang: document.documentElement.lang,
          id: (await res.json()).user.id,
        };
      },
      args: ["/users/current"],
    });
    expect(result).toEqual({ status: 200, csrf: "trap-csrf", anon: "anon_id=anon-xyz", lang: "en-GB", id: 5000001 });
    expect(fakeVinted.requests[0].headers["x-test"]).toBe("1");
  });

  it("returns structured clones (no live references)", async () => {
    const tab = chrome._.addTab();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({ when: 1, fn: undefined }),
    });
    expect(result).toEqual({ when: 1, fn: undefined });
  });
});

describe("fake Vinted", () => {
  it("returns 404 for unknown routes and records them", async () => {
    const res = await fakeVinted.fetch("https://www.vinted.co.uk/api/v2/notifications?page=1");
    expect(res.status).toBe(404);
    expect(fakeVinted.requests).toHaveLength(1);
    expect(fakeVinted.requests[0].query).toEqual({ page: "1" });
  });

  it("simulates 401/403/429, DataDome and envelope errors", async () => {
    const url = "https://core.vinted.co.uk/api/v2/users/current";
    fakeVinted.once("GET", "core.vinted.co.uk/api/v2/users/current", fakeVinted.status(401));
    expect((await fakeVinted.fetch(url)).status).toBe(401);
    fakeVinted.once("GET", "core.vinted.co.uk/api/v2/users/current", fakeVinted.status(429));
    expect((await fakeVinted.fetch(url)).status).toBe(429);
    fakeVinted.once("GET", "core.vinted.co.uk/api/v2/users/current", fakeVinted.datadome());
    const dd = await fakeVinted.fetch(url);
    expect(dd.status).toBe(403);
    expect(dd.headers.get("x-dd-b")).toBe("1");
    expect(await dd.text()).toContain("captcha-delivery.com");
    fakeVinted.once("GET", "core.vinted.co.uk/api/v2/users/current", fakeVinted.envelope(102, "IpBlocked"));
    expect((await (await fakeVinted.fetch(url)).json()).code).toBe(102);
    // routes fall back to the standard fixture after `once`
    expect((await (await fakeVinted.fetch(url)).json()).user.id).toBe(5000001);
  });
});

describe("alarms mock", () => {
  it("fires one-shot alarms and removes them", async () => {
    const fired = [];
    chrome.alarms.onAlarm.addListener((a) => fired.push(a.name));
    await chrome.alarms.create("x", { delayInMinutes: 1 });
    await chrome._.fireAlarm("x");
    expect(fired).toEqual(["x"]);
    expect(await chrome.alarms.get("x")).toBeUndefined();
  });
});
