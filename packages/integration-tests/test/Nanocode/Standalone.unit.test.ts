import * as AI from "@alchemy.run/ai";
import { Harness, HarnessLive } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { test, expect, describe } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { make as RequestContext } from "alchemy/RequestContext";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { Scripted, scripted } from "./fixtures/Editor.ts";
import { Canned, cannedLive } from "./fixtures/Notes.ts";

describe("Standalone Nanocode", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("runs grouped tools as the session owner and shares state with the caller", () => {
    class Owner extends RequestContext<Owner>()("Nanocode/Owner", Schema.String) {}
    class Identity extends RpcMiddleware.Service<Identity, { provides: Owner }>()("NanoIdentity") {}
    class Permit extends RpcMiddleware.Service<Permit>()("NanoPermit") {}
    class Calls extends AI.ThreadState("calls", { schema: Schema.Number, initial: 0 }) {}
    let checks = 0;
    class Guarded extends AI.Tool<Guarded>()("whoami", {
      description: "Report the caller",
      parameters: Schema.Struct({ code: Schema.String }),
      success: Schema.String,
      middleware: [Identity, Permit],
    }) {}
    const live = Layer.mergeAll(
      HarnessLive,
      RuntimeContext.phantom,
      scripted("owner", "whoami"),
      Layer.succeed(Permit, (effect) =>
        Effect.andThen(
          Effect.sync(() => checks++),
          effect,
        ),
      ),
      Guarded.make(
        Effect.fn(function* () {
          yield* Calls.update((n) => n + 1);
          return yield* Owner;
        }),
      ),
    ).pipe(Layer.provide(SqliteStorage(":memory:")));
    return Effect.gen(function* () {
      const harness = yield* Harness({ models: [Scripted], tools: [AI.ToolGroup(Guarded)] });
      const session = harness.session("issue");
      expect((yield* Effect.flip(session.open())).message).toContain("identity");
      yield* harness.session("issue", { as: Owner.context("alice") }).open();
      expect((yield* session.prompt("who")).text).toContain("alice");
      expect(checks).toBe(1);
      expect(yield* session.state(Calls)).toBe(1);
      expect(
        yield* Effect.flip(harness.session("issue", { as: Owner.context("bob") }).open()),
      ).toMatchObject({ _tag: "HarnessError" });
      yield* session.delete;
      const next = harness.session("issue", { as: Owner.context("bob") });
      expect(yield* next.state(Calls)).toBe(0);
    }).pipe(Effect.provide(live));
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

  test.effect("deleting a sandbox blocks only another open of that session", () =>
    Effect.gen(function* () {
      const removing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const sandboxes = Layer.succeed(AI.Sandboxes, {
        open: () => Effect.die("No sandbox tools"),
        suspend: () => Effect.void,
        remove: () =>
          Effect.andThen(Deferred.succeed(removing, undefined), Deferred.await(release)),
      });
      const live = Layer.mergeAll(
        HarnessLive,
        RuntimeContext.phantom,
        cannedLive(Effect.void),
      ).pipe(Layer.provideMerge(Layer.merge(SqliteStorage(":memory:"), sandboxes)));
      yield* Effect.gen(function* () {
        const harness = yield* Harness({ models: [Canned] });
        const previous = harness.session("old");
        yield* previous.open();
        const deleting = yield* previous.delete.pipe(Effect.forkChild);
        yield* Deferred.await(removing);
        const waiting = yield* previous.open().pipe(Effect.forkChild);
        yield* harness
          .session("new")
          .open()
          .pipe(Effect.timeout("2 seconds"), Effect.ensuring(Deferred.succeed(release, undefined)));
        yield* Fiber.join(deleting);
        yield* Fiber.join(waiting);
      }).pipe(Effect.provide(live));
    }).pipe(Effect.timeout("7 seconds")),
  );
});
