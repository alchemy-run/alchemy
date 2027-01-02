import { describe, expect, it } from "@alchemy.run/test";
import type * as cf from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import { createHostRuntimeContext } from "@/Runtime/Process.ts";
import { RuntimeContext } from "@/RuntimeContext.ts";
import { makeWorkerLoaderClient } from "@/Workers/Workerd/WorkerLoader.ts";

const code = { compatibilityDate: "2026-08-31", mainModule: "worker.js", modules: {} };

describe("WorkerLoader", { tags: ["unit", "local"] }, () => {
  for (const method of ["get", "load"]) {
    it.effect(`${method} forwards selection options and preserves the native class`, () =>
      Effect.gen(function* () {
        const entries: Parameters<cf.WorkerStub["getEntrypoint"]>[] = [];
        const classes: Parameters<cf.WorkerStub["getDurableObjectClass"]>[] = [];
        const handle = {};
        const fetcher: cf.Fetcher = {
          fetch() {
            throw new Error("unexpected fetch");
          },
          connect() {
            throw new Error("unexpected connect");
          },
        };
        const worker = {
          getEntrypoint(...args: Parameters<cf.WorkerStub["getEntrypoint"]>) {
            entries.push(args);
            return fetcher;
          },
          getDurableObjectClass(...args: Parameters<cf.WorkerStub["getDurableObjectClass"]>) {
            classes.push(args);
            return handle;
          },
        };
        const loader = makeWorkerLoaderClient(
          { get: () => worker, load: () => worker },
          () => ({}),
        );
        const stub = yield* method === "get" ? loader.get("cached", () => code) : loader.load(code);
        const options = { props: { n: 1 }, limits: { cpuMs: 5, subRequests: 2 } };

        expect(stub.raw).toBe(fetcher);
        expect(stub.getEntrypoint("Task", options).raw).toBe(fetcher);
        expect(stub.getEntrypoint(undefined, options).raw).toBe(fetcher);
        expect(stub.getEntrypoint().raw).toBe(fetcher);
        expect(entries).toEqual([[], ["Task", options], [undefined, options], []]);

        expect(stub.getDurableObjectClass("Counter", options)).toBe(handle);
        expect(stub.getDurableObjectClass(undefined, options)).toBe(handle);
        expect(stub.getDurableObjectClass()).toBe(handle);
        expect(classes).toEqual([["Counter", options], [undefined, options], []]);
      }).pipe(
        Effect.provideService(RuntimeContext, createHostRuntimeContext("Test.Host")("Loader")),
      ),
    );
  }
});
