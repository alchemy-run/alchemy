import { describe, expect, it } from "@alchemy.run/test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { buildEventTelemetry, buildInstanceTelemetry } from "@/TelemetryRuntime.ts";
import { makeDurableObjectInstance } from "@/Workers/DurableObjectBridge.ts";
import { handleRpcExit } from "@/Workers/Worker.ts";
import { withEventContext } from "@/Workers/WorkerBridge.ts";
import { getLoopbackEntrypoint } from "@/Workers/Workerd/Entrypoints.ts";
import { makeWorkerRuntimeContext } from "@/Workers/Workerd/WorkerRuntimeContext.ts";

const withGlobalFlag = <A, E>(
  key:
    | "__ALCHEMY_WORKER_TELEMETRY__"
    | "__ALCHEMY_WORKER_HTTP_SERVER__"
    | "__ALCHEMY_WORKER_RPC_STREAM__",
  value: boolean | undefined,
  effect: Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = globalThis[key];
      globalThis[key] = value;
      return previous;
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        globalThis[key] = previous;
      }),
  );

describe("worker runtimeServices disabled guards", { tags: ["unit"] }, () => {
  it.effect("rpcStream: false keeps non-streaming RPC working and rejects Stream results", () =>
    withGlobalFlag(
      "__ALCHEMY_WORKER_RPC_STREAM__",
      false,
      Effect.gen(function* () {
        const value = yield* Effect.promise(() => handleRpcExit(Exit.succeed({ ok: true })));
        expect(value).toEqual({ ok: true });

        const passthrough = yield* withEventContext(Effect.succeed("plain"));
        expect(passthrough).toBe("plain");

        const error = yield* Effect.tryPromise(() =>
          handleRpcExit(Exit.succeed(Stream.make(1, 2, 3))),
        ).pipe(Effect.flip);
        expect(String(error.cause)).toContain("build.runtimeServices.rpcStream: false");
      }),
    ),
  );

  it.effect("httpServer: false rejects ctx.exports, Worker fetch/connect, and DO fetch", () =>
    withGlobalFlag(
      "__ALCHEMY_WORKER_HTTP_SERVER__",
      false,
      Effect.gen(function* () {
        const exportsError = yield* getLoopbackEntrypoint(
          { default: () => ({}) as any } as any,
          "default",
        ).pipe(Effect.flip);
        expect(exportsError._tag).toBe("EntrypointUnavailableError");
        expect(exportsError.message).toContain("build.runtimeServices.httpServer: false");

        const rc = makeWorkerRuntimeContext("TestWorker", { type: "Cloudflare.Worker" });
        yield* rc.serve(Effect.die("unused") as any, {
          shape: { connect: () => Effect.void },
        });
        const exported = yield* rc.exports;

        const [fetchEff] = exported.default.fetch({} as any, {}, {} as any) as [
          Effect.Effect<unknown>,
          unknown,
        ];
        const fetchExit = yield* Effect.exit(fetchEff);
        expect(Exit.isFailure(fetchExit)).toBe(true);
        expect(String(fetchExit)).toContain("build.runtimeServices.httpServer: false");

        const [connectEff] = exported.default.connect({} as any, {}, {} as any) as [
          Effect.Effect<unknown>,
          unknown,
        ];
        const connectExit = yield* Effect.exit(connectEff);
        expect(Exit.isFailure(connectExit)).toBe(true);
        expect(String(connectExit)).toContain("build.runtimeServices.httpServer: false");

        const doInstance = makeDurableObjectInstance({
          build: () =>
            Promise.resolve({
              context: Context.empty() as Context.Context<any>,
              runtimeContext: rc,
              export: {
                kind: "durableObject",
                constructor: Effect.succeed(Effect.succeed({})),
                services: Context.empty(),
              },
              shape: () => ({}),
              telemetry: () => undefined,
            }),
          services: Context.empty(),
          waitUntil: () => {},
          dispatch: "proxy",
        });
        const doFetchExit = yield* Effect.exit(
          doInstance.fetch({}, { url: "https://do.internal/" }) as Effect.Effect<unknown>,
        );
        expect(Exit.isFailure(doFetchExit)).toBe(true);
        expect(String(doFetchExit)).toContain("build.runtimeServices.httpServer: false");
      }),
    ),
  );

  it.effect("telemetry: false skips bound OTLP while still running custom Telemetry.layer", () =>
    withGlobalFlag(
      "__ALCHEMY_WORKER_TELEMETRY__",
      false,
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const Custom = Context.Service<{ readonly tag: string }>("test/CustomTelemetry");

        const emptyCtx = yield* buildEventTelemetry(Context.empty(), scope);
        expect(Context.getOption(emptyCtx, Custom)._tag).toBe("None");

        const customCtx = yield* buildEventTelemetry(
          Context.empty(),
          scope,
          Layer.succeed(Custom, { tag: "active" }) as any,
        );
        expect(Option.getOrUndefined(Context.getOption(customCtx, Custom))).toEqual({
          tag: "active",
        });

        const instanceTel = yield* buildInstanceTelemetry(Context.empty(), scope);
        yield* instanceTel.flush;
        yield* Scope.close(scope, Exit.void);
      }),
    ),
  );
});
