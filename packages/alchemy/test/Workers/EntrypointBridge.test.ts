import { expect, it } from "@alchemy.run/test";
import * as Layer from "effect/Layer";
import { makeEntrypointBridge, workerdBuildOptions } from "@/Workers/Workerd/WorkerBridge.ts";

it("named entrypoints expose no RPC helper for reminting a scoped stub", () => {
  const Bridge = makeEntrypointBridge(class {}, {
    entrypoint: {},
    stack: { name: "test", stage: "test" },
    buildOptions: workerdBuildOptions,
    services: () => Layer.empty,
  })("Api");
  expect(Object.getOwnPropertyNames(Bridge.prototype).sort()).toEqual([
    "connect",
    "constructor",
    "event",
    "fetch",
  ]);
});
