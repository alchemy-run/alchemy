import { Browser, BrowserError } from "@alchemy.run/cloudflare/Workers/Browser";
import { BrowserBinding } from "@alchemy.run/cloudflare/Workers/BrowserBinding";
import { describe, expect, it } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const client = (quickAction: (action: string) => Promise<Response>) =>
  Browser("BROWSER")
    .asEffect()
    .pipe(
      Effect.provide(BrowserBinding),
      Effect.provideService(WorkerEnvironment, { BROWSER: { quickAction } }),
    );

describe(
  "Browser Run binary actions",
  { tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:worker"] },
  () => {
    it.effect("fails bodyless successes with BrowserError without replaying the action", () =>
      Effect.gen(function* () {
        const calls: string[] = [];
        const browser = yield* client(async (action) => {
          calls.push(action);
          return new Response(null, { status: action === "pdf" ? 204 : 200 });
        });
        const options = { html: "<p>Hello</p>" };
        const pdf = yield* Effect.flip(Stream.runDrain(browser.pdf(options)));
        const screenshot = yield* Effect.flip(Stream.runDrain(browser.screenshot(options)));
        expect(pdf).toBeInstanceOf(BrowserError);
        expect(pdf.message).toContain("pdf");
        expect(screenshot).toBeInstanceOf(BrowserError);
        expect(screenshot.message).toContain("screenshot");
        expect(calls).toEqual(["pdf", "screenshot"]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("accepts a present stream that ends without emitting bytes", () =>
      Effect.gen(function* () {
        const browser = yield* client(
          async () =>
            new Response(new ReadableStream({ start: (controller) => controller.close() })),
        );
        const chunks = yield* Stream.runCollect(browser.pdf({ html: "<p>Hello</p>" }));
        expect(Array.from(chunks)).toEqual([]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("streams binary bytes and preserves non-success response errors", () =>
      Effect.gen(function* () {
        const bytes = Uint8Array.of(0, 255);
        const browser = yield* client(async (action) =>
          action === "pdf"
            ? new Response(bytes)
            : Response.json({ errors: [{ message: "unavailable" }] }, { status: 503 }),
        );
        const options = { html: "<p>Hello</p>" };
        const chunks = yield* Stream.runCollect(browser.quickAction("pdf", options));
        expect(Array.from(chunks)).toEqual([bytes]);
        const failed = yield* Effect.flip(
          Stream.runDrain(browser.quickAction("screenshot", options)),
        );
        expect(failed.message).toBe("unavailable");
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );
  },
);
