import { describe, expect, it } from "@alchemy.run/test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { BridgeObserver } from "@/Workers/WorkerBridge.ts";
import {
  makeEntrypointBridge,
  makeWorkerBridge,
  workerdBuildOptions,
} from "@/Workers/Workerd/WorkerBridge.ts";

const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
};

const options = (entrypoint: object, observe?: BridgeObserver) => ({
  entrypoint,
  observe,
  stack: { name: "test", stage: "test" },
  buildOptions: workerdBuildOptions,
  handlers: ["fetch"],
  services: () => Layer.empty,
});

const call = (Bridge: new (ctx: unknown, env: unknown) => object) => {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise) };
  // Handlers live on the generated prototype and RPC methods on its Proxy.
  const worker = new Bridge(ctx, {}) as { fetch(): Promise<string>; read(): Promise<string> };
  return { worker, pending };
};

const cleanup = ["cleanupWait begin", "cleanup begin", "cleanup end", "cleanupWait end"];

describe("Worker bridge phase observer", { tags: ["unit", "local"] }, () => {
  it("separates the two build pins and returns before the scope finishes closing", async () => {
    const init = gate();
    const exported = gate();
    const closing = gate();
    const finish = gate();
    const edges: string[] = [];
    const handler = Effect.addFinalizer(() =>
      Effect.promise(() => {
        closing.open();
        return finish.promise;
      }),
    ).pipe(Effect.as("response"));
    const entrypoint = Effect.promise(() => init.promise).pipe(
      Effect.as({
        RuntimeContext: {
          exports: Effect.promise(() => exported.promise).pipe(
            Effect.as({ default: { fetch: () => [handler, Context.empty()] } }),
          ),
          shape: () => ({}),
        },
      }),
    );
    const Bridge = makeWorkerBridge(
      class {},
      options(entrypoint, (phase, edge, event) => {
        edges.push(`${event.method} ${phase} ${edge}`);
      }),
    );
    const { worker, pending } = call(Bridge);
    const response = worker.fetch();
    expect(edges).toEqual([
      "fetch runtimeWait begin",
      "fetch initialize begin",
      "fetch export begin",
    ]);
    expect(pending).toHaveLength(2);
    init.open();
    await pending[0];
    expect(edges.slice(3)).toEqual(["fetch initialize end"]);
    exported.open();
    expect(await response).toBe("response");
    expect(pending).toHaveLength(3);
    expect(edges.slice(4, 6).sort()).toEqual(["fetch export end", "fetch runtimeWait end"]);
    expect(edges.slice(6)).toEqual(["fetch cleanupWait begin"]);
    await closing.promise;
    expect(edges.slice(6)).toEqual(["fetch cleanupWait begin", "fetch cleanup begin"]);
    finish.open();
    await Promise.all(pending);
    expect(edges.slice(6)).toEqual(cleanup.map((edge) => `fetch ${edge}`));
  });

  it("keeps concurrent and warm RPC pins local to each call and entrypoint", async () => {
    const events = new Map<Parameters<BridgeObserver>[2], string[]>();
    const shape = () => ({ read: () => "read" });
    const config = options(
      {
        RuntimeContext: {
          shape,
          exports: Effect.succeed({
            default: {},
            Api: { kind: "entrypoint", shape: shape(), services: Context.empty() },
          }),
        },
      },
      (phase, edge, event) => {
        const edges = events.get(event) ?? [];
        edges.push(`${phase} ${edge}`);
        events.set(event, edges);
      },
    );
    const Bridge = makeWorkerBridge(class {}, config);
    const first = call(Bridge);
    const second = call(Bridge);
    expect(await Promise.all([first.worker.read(), second.worker.read()])).toEqual([
      "read",
      "read",
    ]);
    const warm = call(Bridge);
    expect(await warm.worker.read()).toBe("read");
    const named = call(makeEntrypointBridge(class {}, config)("Api"));
    expect(await named.worker.read()).toBe("read");
    await Promise.all([...first.pending, ...second.pending, ...warm.pending, ...named.pending]);
    expect([...events.keys()].map(({ entrypoint, method }) => `${entrypoint}.${method}`)).toEqual([
      "default.read",
      "default.read",
      "default.read",
      "Api.read",
    ]);
    for (const [index, edges] of [...events.values()].entries()) {
      expect(edges.filter((edge) => edge.startsWith("initialize"))).toEqual(
        index === 0 || index === 3 ? ["initialize begin", "initialize end"] : [],
      );
      expect(edges.filter((edge) => edge.startsWith("export"))).toEqual([
        "export begin",
        "export end",
      ]);
      expect(edges.slice(-4)).toEqual(cleanup);
    }
  });

  it("preserves a failed build and retry even when the observer throws", async () => {
    let attempts = 0;
    const failure = new Error("init failed");
    const edges: string[] = [];
    const entrypoint = Effect.sync(() => {
      if (++attempts === 1) throw failure;
      return {
        RuntimeContext: {
          shape: () => ({ read: () => "recovered" }),
          exports: Effect.succeed({ default: {} }),
        },
      };
    });
    const Bridge = makeWorkerBridge(
      class {},
      options(entrypoint, (phase, edge) => {
        edges.push(`${phase} ${edge}`);
        throw new Error("observer failed");
      }),
    );
    const first = call(Bridge);
    await expect(first.worker.read()).rejects.toBe(failure);
    await Promise.all(first.pending);
    expect(edges.slice(0, 3)).toEqual(["runtimeWait begin", "initialize begin", "export begin"]);
    expect(edges.slice(3, 6).sort()).toEqual(["export end", "initialize end", "runtimeWait end"]);
    expect(edges.slice(6)).toEqual(cleanup);
    const retry = call(Bridge);
    expect(await retry.worker.read()).toBe("recovered");
    await Promise.all(retry.pending);
    expect(attempts).toBe(2);
    expect(edges.slice(-4)).toEqual(cleanup);
  });

  it("keeps the original pins and cleanup on handler failure without an observer", async () => {
    const failure = new Error("handler failed");
    let finalized = false;
    const read = () =>
      Effect.addFinalizer(() =>
        Effect.sync(() => {
          finalized = true;
        }),
      ).pipe(Effect.andThen(Effect.die(failure)));
    const Bridge = makeWorkerBridge(
      class {},
      options({
        RuntimeContext: {
          shape: () => ({ read }),
          exports: Effect.succeed({ default: {} }),
        },
      }),
    );
    const { worker, pending } = call(Bridge);
    await expect(worker.read()).rejects.toBe(failure);
    expect(pending).toHaveLength(3);
    expect(finalized).toBe(false);
    await Promise.all(pending);
    expect(finalized).toBe(true);
  });
});
