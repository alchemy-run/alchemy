import { Browser } from "@alchemy.run/cloudflare/Workers/Browser";
import { BrowserBinding } from "@alchemy.run/cloudflare/Workers/BrowserBinding";
import { makeHttpBrowserClient } from "@alchemy.run/cloudflare/Workers/BrowserHttpClient";
import { describe, expect, it } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";

const client = (binding: object) =>
  Browser("BROWSER")
    .asEffect()
    .pipe(
      Effect.provide(BrowserBinding),
      Effect.provideService(WorkerEnvironment, { BROWSER: binding }),
    );

describe(
  "Browser Run sessions",
  { tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:worker"] },
  () => {
    it.effect("forwards launch, resume and close without consuming the responses", () =>
      Effect.gen(function* () {
        const calls: unknown[] = [];
        const first = new Response(Uint8Array.of(0, 255), {
          headers: { "cf-browser-session-id": "s", "cf-browser-target-id": "t" },
        });
        const gone = new Response("closed", { status: 410 });
        const browser = yield* client({
          script(code: string, options: unknown) {
            calls.push([code, options]);
            return Promise.resolve(calls.length === 1 ? first : gone);
          },
          closeSession(id: string) {
            calls.push(id);
            return Promise.resolve({ status: "closed" });
          },
        });
        const launch = browser.script("start", { library: "playwright", keepAlive: 30_000 });
        expect(calls).toEqual([]);
        const response = yield* launch;
        expect(response).toBe(first);
        expect(response.bodyUsed).toBe(false);
        const sessionId = response.headers.get("cf-browser-session-id");
        const targetId = response.headers.get("cf-browser-target-id");
        if (!sessionId || !targetId) throw new Error("Missing session headers");
        expect(yield* browser.script("resume", { sessionId, targetId })).toBe(gone);
        expect(gone.bodyUsed).toBe(false);
        expect(yield* browser.closeSession(sessionId)).toEqual({ status: "closed" });
        expect(calls).toEqual([
          ["start", { library: "playwright", keepAlive: 30_000 }],
          ["resume", { sessionId: "s", targetId: "t" }],
          "s",
        ]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("reports synchronous throws and rejected promises as BrowserError", () =>
      Effect.gen(function* () {
        const invalid = new Error("invalid options");
        const unavailable = new Error("unavailable");
        const browser = yield* client({
          script() {
            throw invalid;
          },
          closeSession: () => Promise.reject(unavailable),
        });
        const script = yield* Effect.flip(browser.script("code"));
        const close = yield* Effect.flip(browser.closeSession("s"));
        expect(script._tag).toBe("BrowserError");
        expect(script.cause).toBe(invalid);
        expect(close._tag).toBe("BrowserError");
        expect(close.cause).toBe(unavailable);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("fails session calls on the HTTP client without making a request", () =>
      Effect.gen(function* () {
        const browser = makeHttpBrowserClient({
          accountId: "test",
          authorize: () => Effect.die("unexpected HTTP request"),
        });
        expect((yield* Effect.flip(browser.script("code")))._tag).toBe("BrowserError");
        expect((yield* Effect.flip(browser.closeSession("s")))._tag).toBe("BrowserError");
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );
  },
);
