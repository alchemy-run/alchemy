import * as AI from "@alchemy.run/ai";
import { Harness, HarnessLive } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { test, expect, describe } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { Canned, cannedLive } from "./fixtures/Notes.ts";

describe("Standalone Nanocode", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("rejects nested tools that require process authorization", () => {
    class Permit extends RpcMiddleware.Service<Permit>()("Permit") {}
    class Guarded extends AI.Tool<Guarded>()("guarded", {
      description: "guard",
      parameters: Schema.Struct({}),
      success: Schema.String,
      middleware: [Permit],
    }) {}
    const live = Layer.mergeAll(
      HarnessLive,
      cannedLive(Effect.void),
      Layer.succeed(Permit, (effect) => effect),
      Guarded.make(() => "ok"),
    ).pipe(Layer.provide(SqliteStorage(":memory:")));
    return Harness({ models: [Canned], tools: [AI.ToolGroup(Guarded)] }).pipe(
      Effect.provide(live),
      Effect.exit,
      Effect.map((exit) => expect(String(exit)).toContain("Use AI.Process")),
    );
  });
  test.effect(
    "reopens a session with its transcript and configuration and forgets both on delete",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* fs.makeTempFileScoped();
        const live = () =>
          Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
            Layer.provideMerge(Layer.mergeAll(cannedLive(Effect.void), SqliteStorage(path))),
          );
        yield* Effect.gen(function* () {
          const harness = yield* Harness({ models: [Canned] });
          const session = harness.session("issue", {
            model: Canned,
            instructions: "Remember this.",
          });
          expect(yield* session.exists).toBe(false);
          expect((yield* session.prompt("first-marker", { requestId: "one" })).text).toBe(
            "first-marker",
          );
        }).pipe(Effect.provide(live()));
        yield* Effect.gen(function* () {
          const harness = yield* Harness({ models: [Canned] });
          const session = harness.session("issue");
          expect(yield* session.exists).toBe(true);
          expect((yield* session.status).usage?.used).toBeGreaterThan(0);
          expect((yield* session.history()).items).toHaveLength(2);
          const changed = harness.session("issue", { instructions: "Changed" });
          expect(yield* Effect.flip(changed.open())).toMatchObject({ _tag: "HarnessError" });
          yield* session.delete;
          expect(yield* session.exists).toBe(false);
          yield* changed.open();
          expect((yield* changed.history()).items).toHaveLength(0);
        }).pipe(Effect.provide(live()));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 20000 },
  );
});
