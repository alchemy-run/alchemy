import { describe, expect, it } from "@alchemy.run/test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { Telemetry } from "@/TelemetryRuntime.ts";
import { EventLifetime, makeEventLifetime } from "@/Workers/EventLifetime.ts";
import type { WorkerBuild } from "@/Workers/Worker.ts";
import { processEvent } from "@/Workers/WorkerBridge.ts";
import { makeRequestEffect } from "@/Workers/Workerd/HttpServer.ts";

const webStreamSymbol = Symbol.for("effect/http/HttpServerResponse/webStream");

class Tag extends Context.Service<Tag, string>()("test/Workers/HttpServerTag") {}

describe("Workerd HttpServer & WorkerBridge fast path", { tags: ["unit", "local"] }, () => {
  it.effect("reads cf-connecting-ip when present and leaves remoteAddress none when absent", () =>
    Effect.gen(function* () {
      const handler = Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest;
        return HttpServerResponse.text(Option.getOrElse(req.remoteAddress, () => "none"));
      });

      const withIp: Response = yield* makeRequestEffect(
        new Request("https://example.test/", {
          headers: { "cf-connecting-ip": "203.0.113.1" },
        }) as any,
        handler,
      );
      expect(yield* Effect.promise(() => withIp.text())).toBe("203.0.113.1");

      const withoutIp: Response = yield* makeRequestEffect(
        new Request("https://example.test/") as any,
        handler,
      );
      expect(yield* Effect.promise(() => withoutIp.text())).toBe("none");
    }),
  );

  it.effect(
    "skips extendWithBody for webStreamSymbol bodies only when no handler finalizer was added",
    () =>
      Effect.gen(function* () {
        const makeMarkedResponse = () => {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("ok"));
              controller.close();
            },
          });
          const body = HttpBody.stream(
            Stream.fromReadableStream({ evaluate: () => stream, onError: (e) => e }),
          );
          Object.defineProperty(body, webStreamSymbol, { value: stream });
          return HttpServerResponse.empty({ status: 200 }).pipe(HttpServerResponse.setBody(body));
        };

        // Without handler finalizers, EventLifetime is not extended.
        let extended = 0;
        const scope1 = Scope.makeUnsafe();
        const lifetime1 = { extend: () => void extended++ };
        const res1: Response = yield* makeRequestEffect(
          new Request("https://example.test/") as any,
          Effect.sync(makeMarkedResponse),
        ).pipe(
          Effect.provideService(Scope.Scope, scope1),
          Effect.provideService(EventLifetime, lifetime1),
        );
        expect(extended).toBe(0);
        expect(yield* Effect.promise(() => res1.text())).toBe("ok");
        yield* Scope.close(scope1, Exit.void);

        // With a handler finalizer on the event scope, EventLifetime is extended until the stream closes.
        const scope2 = Scope.makeUnsafe();
        const event2 = makeEventLifetime(scope2);
        yield* event2.holdExporters;
        let finalized = false;
        const res2: Response = yield* makeRequestEffect(
          new Request("https://example.test/") as any,
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                finalized = true;
              }),
            );
            return makeMarkedResponse();
          }),
        ).pipe(
          Effect.provideService(Scope.Scope, scope2),
          Effect.provideService(EventLifetime, event2.lifetime),
        );
        event2.holdScope();
        const closing = Effect.runPromise(Scope.close(scope2, Exit.void));
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 10)));
        expect(finalized).toBe(false);
        expect(yield* Effect.promise(() => res2.text())).toBe("ok");
        yield* Effect.promise(() => closing);
        expect(finalized).toBe(true);
      }),
  );

  it.effect("processEvent merges Context services with proper precedence", () =>
    Effect.gen(function* () {
      const built: WorkerBuild<unknown> = {
        context: Context.make(Telemetry, Layer.empty).pipe(Context.add(Tag, "global")),
        runtimeContext: undefined as any,
        export: {},
        shape: () => ({}),
        telemetry: () => undefined,
      };
      const pending: Promise<unknown>[] = [];
      const value = yield* Effect.promise(() =>
        processEvent(() => Promise.resolve(built), {
          makeEffect: () => [
            Effect.gen(function* () {
              return yield* Tag;
            }),
            Context.make(Tag, "captured"),
          ],
          services: () => Context.make(Tag, "per-event"),
          waitUntil: (promise) => void pending.push(promise),
          onExit: (exit) =>
            exit._tag === "Success" ? Promise.resolve(exit.value) : Promise.reject(exit.cause),
        }),
      );
      expect(value).toBe("per-event");
      yield* Effect.promise(() => Promise.allSettled(pending));
    }),
  );
});
