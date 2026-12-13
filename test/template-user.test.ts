/**
 * The template user: the main screen's one-click "no profile yet" escape hatch.
 *
 * The module is written for the browser, so the tests install the same minimal
 * `window`/`document` fake as client-profiles.test.ts — including a real cookie
 * jar, because "activate then import" depends on the cookie being readable by
 * the import request — and a fake `fetch` that records every call.
 */
import { test, describe, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import {
  loadProfiles,
  activeProfile,
} from "@/lib/client-profiles";
import { PROFILE_COOKIE } from "@/lib/profile-cookie";
import { addTemplateUser, TEMPLATE_USER, TEMPLATE_IMPORT_MAX } from "@/lib/template-user";

const STORAGE_KEY = "chessdad.profiles";

function installBrowser(): void {
  const store = new Map<string, string>();
  const jar: Record<string, string> = {};

  const writeCookie = (raw: string) => {
    const parts = raw.split(";").map((s) => s.trim());
    const eq = parts[0].indexOf("=");
    const name = parts[0].slice(0, eq);
    const value = parts[0].slice(eq + 1);
    const attrs = new Map<string, string>();
    for (const p of parts.slice(1)) {
      const i = p.indexOf("=");
      attrs.set((i < 0 ? p : p.slice(0, i)).toLowerCase(), i < 0 ? "" : p.slice(i + 1));
    }
    const maxAge = attrs.has("max-age") ? Number(attrs.get("max-age")) : undefined;
    if (maxAge === 0) delete jar[name];
    else jar[name] = value;
  };

  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };

  (globalThis as Record<string, unknown>).window = { localStorage };
  (globalThis as Record<string, unknown>).document = {
    get cookie() {
      return Object.entries(jar)
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    },
    set cookie(raw: string) {
      writeCookie(raw);
    },
  };
}

const realFetch = globalThis.fetch;
let calls: { url: string; init: RequestInit }[] = [];
let responders: ((url: string, init: RequestInit) => Response)[] = [];

function installFetch(): void {
  calls = [];
  responders = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const record = { url, init: init ?? {} };
    calls.push(record);
    const responder = responders.shift();
    if (!responder) return new Response("no responder", { status: 500 });
    return responder(url, record.init);
  }) as unknown as typeof fetch;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function bodyOf(call: { init: RequestInit }): Record<string, unknown> {
  return JSON.parse(String(call.init.body ?? "{}")) as Record<string, unknown>;
}

beforeEach(() => {
  installBrowser();
  installFetch();
});

after(() => {
  globalThis.fetch = realFetch;
});

describe("addTemplateUser", () => {
  test("creates the profile, activates it, links, and imports", async () => {
    responders.push(() => json({ ok: true })); // /api/settings (link)
    responders.push(() =>
      json({ imported: 7, analysisQueued: 7, accounts: [{ alreadyKnown: 0 }] })
    ); // /api/import

    const result = await addTemplateUser();

    assert.equal(result.created, true);
    assert.equal(result.imported, 7);
    assert.equal(result.analysisQueued, 7);

    // The profile is stored and active: the import request itself must have
    // been able to read it from the cookie.
    const stored = loadProfiles();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].name, TEMPLATE_USER.name);
    assert.equal(stored[0].chesscom, TEMPLATE_USER.chesscom);
    assert.equal(stored[0].lichess, "");
    assert.equal(activeProfile()?.chesscom, TEMPLATE_USER.chesscom);

    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "/api/settings");
    assert.equal(bodyOf(calls[0]).sync, true);
    assert.equal(calls[1].url, "/api/import");
    assert.equal(bodyOf(calls[1]).lichessToken, "", "the template needs no token");
    assert.equal(bodyOf(calls[1]).max, TEMPLATE_IMPORT_MAX);
  });

  test("reuses an existing MagnusCarlsen profile instead of duplicating it", async () => {
    // Set up a browser that already has the template profile.
    responders.push(() => json({ ok: true }));
    responders.push(() => json({ imported: 0, analysisQueued: 0, accounts: [{ alreadyKnown: 5 }] }));
    await addTemplateUser();

    const first = loadProfiles()[0];
    installFetch();
    responders.push(() => json({ ok: true }));
    responders.push(() => json({ imported: 0, analysisQueued: 0, accounts: [{ alreadyKnown: 5 }] }));

    const result = await addTemplateUser();

    assert.equal(result.created, false);
    assert.equal(result.profileId, first.id);
    assert.equal(loadProfiles().length, 1, "no duplicate profile row");
  });

  test("the cookie the flow writes is decodable as the template profile", async () => {
    responders.push(() => json({ ok: true }));
    responders.push(() => json({ imported: 1, analysisQueued: 1, accounts: [{}] }));

    await addTemplateUser();

    // Every later request in this browser carries the cookie; its profile must
    // name the same account the import was for.
    assert.ok(document.cookie.includes(`${PROFILE_COOKIE}=`));
    const active = activeProfile();
    assert.ok(active);
    assert.equal(active.chesscom.toLowerCase(), TEMPLATE_USER.chesscom.toLowerCase());
  });

  test("a failed link aborts before importing", async () => {
    responders.push(() => json({ error: "nope" }, 500));

    await assert.rejects(() => addTemplateUser(), /Could not link/);
    assert.equal(calls.length, 1, "import never ran");
    // The profile was still created and is active — retrying resumes cleanly.
    assert.equal(loadProfiles().length, 1);
  });

  test("a failed import surfaces the server's error", async () => {
    responders.push(() => json({ ok: true }));
    responders.push(() => json({ error: "Import refused" }, 409));

    await assert.rejects(() => addTemplateUser(), /Import refused/);
  });
});
