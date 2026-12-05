/**
 * Static enforcement of ground rule 1: every Vinted write goes through guard.run().
 *
 * - Only lib/vinted-client.js (the generic request) and lib/guard.js may contain
 *   write-method literals. Backend clients may too, as long as they never name
 *   a Vinted host.
 * - Any module that imports vinted-client write wrappers (`vintedWrites`) or the
 *   legacy write functions must also import the guard.
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("..", import.meta.url).pathname;
const EXEMPT = new Set(["lib/vinted-client.js", "lib/guard.js"]);
const BACKEND_CLIENTS = new Set(["lib/render-client.js", "lib/backend-client.js"]);
// Legacy module, removed by H0-03/H0-04. Delete it from this list when the file goes.
const LEGACY_ALLOW = new Set(["lib/vinted-api.js"]);

const WRITE_METHOD = /["']?method["']?\s*:\s*["'](POST|PUT|DELETE|PATCH)["']/i;
const WRITE_CALL = /\.(post|put|patch)\s*\(/;
const VINTED_HOST = /vinted\.(co\.uk|com|lt)|core\.vinted|api\.vinted/;
const LEGACY_WRITE_FNS = /\b(startConversation|sendMessage)\b/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "test") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".js") && !name.endsWith(".config.js")) out.push(relative(ROOT, p));
  }
  return out;
}

const files = walk(ROOT);
const src = (f) => readFileSync(join(ROOT, f), "utf8");

describe("no unguarded Vinted writes", () => {
  it("finds the extension sources", () => {
    expect(files).toContain("lib/guard.js");
    expect(files).toContain("background/service-worker.js");
  });

  it("no write-method literals outside the client and guard", () => {
    const offenders = [];
    for (const f of files) {
      if (EXEMPT.has(f) || LEGACY_ALLOW.has(f)) continue;
      const s = src(f);
      const writes = WRITE_METHOD.test(s) || WRITE_CALL.test(s);
      if (!writes) continue;
      if (BACKEND_CLIENTS.has(f) && !VINTED_HOST.test(s)) continue;
      offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it("modules that import write wrappers also import the guard", () => {
    const offenders = [];
    for (const f of files) {
      if (EXEMPT.has(f)) continue;
      const s = src(f);
      const imports = [...s.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)];
      const importsWrites = imports.some(
        ([, names, from]) =>
          (/vinted-client\.js$/.test(from) && /\bvintedWrites\b/.test(names)) ||
          (/vinted-api\.js$/.test(from) && LEGACY_WRITE_FNS.test(names)),
      );
      const importsGuard = imports.some(([, , from]) => /guard\.js$/.test(from)) || /import\s+\w+.*from\s*["'][^"']*guard\.js["']/.test(s);
      if (importsWrites && !importsGuard) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it("the legacy allow-list is not stale", () => {
    for (const f of LEGACY_ALLOW) expect(existsSync(join(ROOT, f)), `${f} is gone: remove it from LEGACY_ALLOW`).toBe(true);
  });
});
