/**
 * bus.js — a tiny internal event queue in chrome.storage.local (H1-01).
 * Producers `emit`; consumers (e.g. the H1-04 reply co-pilot) `drain` by type.
 * Survives service-worker restarts. Capped at 200 events (oldest dropped).
 */
export const BUS_KEY = "busEvents";
const MAX = 200;

let chain = Promise.resolve();
const locked = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};

async function read() {
  return (await chrome.storage.local.get(BUS_KEY))[BUS_KEY] || [];
}

export function emit(type, data = {}) {
  return locked(async () => {
    const q = await read();
    const ev = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, type, data, ts: Date.now() };
    q.push(ev);
    if (q.length > MAX) q.splice(0, q.length - MAX);
    await chrome.storage.local.set({ [BUS_KEY]: q });
    return ev;
  });
}

/** Events of `type` (or all), oldest first, without removing them. */
export async function peek(type = null) {
  const q = await read();
  return type ? q.filter((e) => e.type === type) : q;
}

/** Remove and return events of `type` (or all), oldest first. */
export function drain(type = null) {
  return locked(async () => {
    const q = await read();
    const out = type ? q.filter((e) => e.type === type) : q;
    await chrome.storage.local.set({ [BUS_KEY]: type ? q.filter((e) => e.type !== type) : [] });
    return out;
  });
}
