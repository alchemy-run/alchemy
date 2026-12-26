import * as AI from "@alchemy.run/ai";
import type { HarnessError } from "@alchemy.run/ai/Harness";
import { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import {
  type Contracts,
  Harness,
  HarnessLive,
  nativeModel,
  Storage,
  subagents,
} from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { EntityStorage } from "@alchemy.run/nanocode/EffectCluster";
import { test, expect, describe } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { CallbackError, Callbacks } from "alchemy/Callback";
import { make as RequestContext } from "alchemy/RequestContext";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { base64ToBytes } from "alchemy/Util/base64";
import { InstanceSetup } from "alchemy/Workers/InstanceSetup";
import type { Response } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { children } from "./fixtures/Children.ts";
import { Scripted, scripted } from "./fixtures/Editor.ts";
import modelWorker from "./fixtures/ModelWorker.ts";
import { Canned, cannedLive } from "./fixtures/Notes.ts";
import { intercepted } from "./fixtures/Storage.ts";
import { Vision, vision, pixel, usage } from "./fixtures/Vision.ts";

describe("Standalone Nanocode", { tags: ["unit", "provider:nanocode"] }, () => {
  test.live("sends images and existing workspace file references once", () => {
    let calls = 0;
    const live = Layer.mergeAll(
      HarnessLive,
      RuntimeContext.phantom,
      vision((options) => {
        calls++;
        const content = options.prompt.content.flatMap((m) => (m.role === "user" ? m.content : []));
        expect(content).toContainEqual(
          expect.objectContaining({ type: "file", mediaType: "image/png", data: pixel }),
        );
        expect(content).toContainEqual(
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining("Attached: /workspace/report"),
          }),
        );
        return Stream.make<Array<Response.StreamPartEncoded>>(
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: "received" },
          { type: "text-end", id: "answer" },
          { type: "finish", reason: "stop", usage },
        );
      }),
    ).pipe(Layer.provide(SqliteStorage(":memory:")));
    return Effect.gen(function* () {
      const harness = yield* Harness({ models: [Vision] });
      const session = harness.session("images");
      const blank = { requestId: " " };
      for (const sent of [session.send("Hi", blank), session.prompt("Hi", blank)])
        expect((yield* Effect.flip(sent)).message).toContain("as a request ID");
      // Nothing was configured, so the session can still be opened in another way.
      yield* harness.session("images", { instructions: "Describe images." }).open();
      yield* session.delete;
      const opts = {
        requestId: "once",
        attachments: [
          { mediaType: "image/png", data: base64ToBytes(pixel) },
          { name: "report", path: "/workspace/report", type: "text/plain", size: 10 },
        ],
      } as const;
      yield* session.send("Describe", opts);
      expect((yield* session.prompt("Describe", opts)).text).toBe("received");
      expect(calls).toBe(1);
      expect((yield* session.history()).items[0]?.item).toEqual({
        type: "user",
        text: "Describe\n\nAttached: /workspace/report (text/plain, 10 B)",
      });
    }).pipe(Effect.provide(live));
  });
  test.live(
    "retains native settings before the first turn and keeps side questions out of history",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* fs.makeTempFileScoped();
        const efforts: string[] = [];
        const model = nativeModel(Canned, {
          provider: "claude",
          model: "claude-haiku-5-5",
          code_mode: false,
          claude_orchestration: "direct",
          dispatch: async (request) => {
            const body = (await new globalThis.Response(
              request.body instanceof Uint8Array ? request.body.slice() : request.body,
            ).json()) as { output_config: { effort: string }; messages: unknown };
            if (JSON.stringify(body.messages).includes("reject-turn")) {
              return globalThis.Response.json(
                { error: { type: "invalid_request_error", message: "Invalid input" } },
                { status: 400 },
              );
            }
            efforts.push(body.output_config.effort);
            return modelWorker.fetch();
          },
        });
        const live = () =>
          Layer.mergeAll(HarnessLive, RuntimeContext.phantom, model).pipe(
            Layer.provide(SqliteStorage(path)),
          );
        yield* Effect.gen(function* () {
          const harness = yield* Harness({ models: [Canned] });
          const failed = harness.session("failed");
          expect(yield* Effect.flip(failed.prompt("reject-turn"))).toMatchObject({
            _tag: "HarnessError",
          });
          const session = harness.session("settings");
          yield* session.open();
          yield* session.settings({ thinking: "medium" });
          yield* session.settings({ thinking: "low" });
          expect(yield* Effect.flip(session.settings({ service_tier: "priority" }))).toMatchObject({
            _tag: "HarnessError",
          });
        }).pipe(Effect.provide(live()));
        yield* Effect.gen(function* () {
          const harness = yield* Harness({ models: [Canned] });
          expect(
            (yield* Effect.flip(harness.session("failed").settings({ thinking: "low" }))).message,
          ).toContain("before the first turn");
          const session = harness.session("settings");
          yield* session.preconnect;
          expect((yield* session.prompt("first")).text).toBe("split-ok");
          expect(efforts).toEqual(["low"]);
          expect((yield* Effect.flip(session.settings({ thinking: "high" }))).message).toContain(
            "before the first turn",
          );
          const history = yield* session.history();
          expect((yield* session.sideQuestion("What did you say?")).text).toBe("split-ok");
          expect(yield* session.history()).toEqual(history);
          expect(yield* session.compact).toEqual({ compacted: true });
          expect((yield* session.prompt("after compaction")).text).toBe("split-ok");
        }).pipe(Effect.provide(live()));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  );
  test.live("settings whose reply is lost are the ones the session runs with", () => {
    const efforts: string[] = [];
    let lose = false;
    const model = nativeModel(Canned, {
      provider: "claude",
      model: "claude-haiku-5-5",
      code_mode: false,
      claude_orchestration: "direct",
      dispatch: async (request) => {
        const body = (await new globalThis.Response(
          request.body instanceof Uint8Array ? request.body.slice() : request.body,
        ).json()) as { output_config: { effort: string } };
        efforts.push(body.output_config.effort);
        return modelWorker.fetch();
      },
    });
    return Effect.gen(function* () {
      const session = (yield* Harness({ models: [Canned] })).session("settings");
      yield* session.open();
      yield* session.settings({ thinking: "low" });
      // A follower keeps the session in memory.
      const following = yield* Deferred.make<void>();
      yield* session.events().pipe(
        Stream.runForEach(() => Deferred.succeed(following, undefined)),
        Effect.forkChild,
      );
      yield* Deferred.await(following);
      lose = true;
      expect((yield* Effect.flip(session.settings({ thinking: "medium" }))).message).toContain(
        "reply lost",
      );
      yield* session.prompt("first");
      expect(efforts).toEqual(["medium"]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(HarnessLive, RuntimeContext.phantom, model).pipe(
          Layer.provide(
            intercepted(async (statements, run) => {
              const rows = await run();
              if (!lose || !statements.some((params) => String(params[2]).includes('"medium"')))
                return rows;
              lose = false;
              throw new Error("reply lost");
            }),
          ),
        ),
      ),
    );
  });
  test.live("deleting a session while it is being opened leaves nothing of it", () => {
    const reached = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    let hold = true;
    return Effect.gen(function* () {
      const harness = yield* Harness({ models: [Canned] });
      const opening = yield* Effect.forkChild(harness.session("raced").open());
      yield* Deferred.await(reached);
      const deleting = yield* Effect.forkChild(harness.session("raced").delete);
      yield* Effect.sleep("20 millis");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(opening);
      yield* Fiber.join(deleting);
      const { sql } = yield* Storage;
      const host = Effect.isEffect(sql) ? yield* sql : sql;
      const [rows] = yield* Effect.promise(async () =>
        host.transaction("log", "keys", [["SELECT key FROM alchemy_nanocode"]], "read"),
      );
      expect(rows!.filter(([key]) => String(key).includes("raced"))).toEqual([]);
    }).pipe(
      Effect.timeout("10 seconds"),
      Effect.provide(
        Layer.mergeAll(HarnessLive, RuntimeContext.phantom, cannedLive(Effect.void)).pipe(
          Layer.provideMerge(
            intercepted(async (statements, run) => {
              if (hold && statements.some(([, key]) => String(key).startsWith("session:"))) {
                hold = false;
                Deferred.doneUnsafe(reached, Effect.void);
                await Effect.runPromise(Deferred.await(release));
              }
              return run();
            }),
          ),
        ),
      ),
    );
  });
  test.live("an entity's PostgreSQL storage refuses Bun", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Effect.scoped(Layer.build(EntityStorage)));
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("requires Node.js");
    }).pipe(
      Effect.provideService(InstanceDatabase, {
        kind: "postgres",
        object: "one",
        // Refused before it is used.
        sql: undefined as never,
      }),
    ),
  );
  test.live("answers a retried request after its turn was compacted away", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
      const model = nativeModel(Canned, {
        provider: "claude",
        model: "claude-haiku-5-5",
        code_mode: false,
        claude_orchestration: "direct",
        dispatch: async (request) => {
          const body = await new globalThis.Response(
            request.body instanceof Uint8Array ? request.body.slice() : request.body,
          ).text();
          calls++;
          if (body.includes("reject-turn"))
            return globalThis.Response.json(
              { error: { type: "invalid_request_error", message: "Invalid input" } },
              { status: 400 },
            );
          return modelWorker.fetch(new Request("https://model", { method: "POST", body }));
        },
      });
      const live = (storage: Layer.Layer<Storage, HarnessError>) =>
        Layer.mergeAll(HarnessLive, RuntimeContext.phantom, model).pipe(Layer.provide(storage));
      // Without a build, any attempt to open the session's runtime fails.
      const closed = Layer.effect(
        Storage,
        Effect.map(Storage, (storage) => ({
          ...storage,
          module: () => {
            throw new Error("The runtime was opened");
          },
        })),
      );
      const open = Effect.map(Harness({ models: [Canned] }), (harness) => ({
        session: harness.session("retried"),
        failing: harness.session("failing"),
      }));
      yield* Effect.gen(function* () {
        const { session, failing } = yield* open;
        const first = yield* session.prompt("revision-one", { requestId: "first" });
        expect(first.text).toBe("one");
        expect(yield* session.compact).toEqual({ compacted: true });
        for (const requestId of ["b", "c", "d", "e"]) yield* session.prompt("next", { requestId });
        yield* session.compact;
        yield* Effect.flip(failing.prompt("reject-turn", { requestId: "bad" }));
      }).pipe(Effect.provide(live(SqliteStorage(path))));
      yield* Effect.gen(function* () {
        const { session, failing } = yield* open;
        const before = calls;
        const history = yield* session.history();
        const retried = yield* session
          .prompt("revision-one", { requestId: "first" })
          .pipe(Effect.timeout("5 seconds"));
        expect(retried.text).toBe("one");
        yield* session.send("revision-one", { requestId: "first" });
        const failed = yield* Effect.flip(failing.prompt("reject-turn", { requestId: "bad" }));
        expect(failed.message).toContain("Invalid input");
        expect(calls).toBe(before);
        expect(yield* session.history()).toEqual(history);
      }).pipe(Effect.provide(live(closed.pipe(Layer.provide(SqliteStorage(path))))));
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer));
  });
  test.live("keeps its sessions apart from a process named like them", () => {
    class Same extends (AI.Process<Same>()("standalone", { description: "Notes" })`Note it.`) {}
    return Effect.gen(function* () {
      const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
      const live = () =>
        Layer.mergeAll(HarnessLive, RuntimeContext.phantom, AI.DefaultModel(Canned)).pipe(
          Layer.provideMerge(Layer.mergeAll(cannedLive(Effect.void), SqliteStorage(path))),
        );
      yield* Effect.gen(function* () {
        const session = (yield* Harness({ models: [Canned] })).session("demo");
        const process = (yield* Same).get("default/demo");
        yield* session.prompt("first-marker");
        expect((yield* process.history()).items).toHaveLength(0);
        yield* process.prompt("second-marker");
      }).pipe(Effect.provide(live()));
      yield* Effect.gen(function* () {
        const process = (yield* Same).get("default/demo");
        const session = (yield* Harness({ models: [Canned] })).session("demo");
        expect((yield* process.history()).items[0]?.item).toMatchObject({ text: "second-marker" });
        expect((yield* session.history()).items[0]?.item).toMatchObject({ text: "first-marker" });
      }).pipe(Effect.provide(live()));
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer));
  });
  test.live("reports busy controls while the model owns the runtime", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const wait = Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release));
      const live = Layer.mergeAll(HarnessLive, RuntimeContext.phantom, cannedLive(wait)).pipe(
        Layer.provide(SqliteStorage(":memory:")),
      );
      yield* Effect.gen(function* () {
        const session = (yield* Harness({ models: [Canned] })).session("busy");
        const reply = yield* session.prompt("first-marker").pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        expect(yield* session.compact).toEqual({ busy: true });
        expect((yield* Effect.flip(session.sideQuestion("busy"))).message).toContain("busy");
        expect((yield* Effect.flip(session.preconnect)).message).toContain("busy");
        expect((yield* Effect.flip(session.settings({ thinking: "low" }))).message).toContain(
          "busy",
        );
        expect(
          yield* session.snapshot.pipe(Effect.ensuring(Deferred.succeed(release, undefined))),
        ).toEqual({ busy: true });
        expect((yield* Fiber.join(reply)).text).toBe("first-marker");
      }).pipe(Effect.provide(live));
    }).pipe(Effect.timeout("7 seconds")),
  );
  test.live("runs grouped tools as the session owner and shares state with the caller", () => {
    class Owner extends RequestContext<Owner>()("Nanocode/Owner", Schema.String) {}
    /** A context of the caller's own request, which the session was not given. */
    class Trace extends RequestContext<Trace>()("Nanocode/Trace", Schema.String) {}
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
      const alice = harness.session("issue", { as: Owner.context("alice") }).open();
      yield* alice.pipe(Effect.provide(Trace.context("first request")));
      yield* alice.pipe(Effect.provide(Trace.context("second request")));
      yield* alice;
      expect((yield* session.prompt("who")).text).toContain("alice");
      expect(checks).toBe(1);
      expect(yield* session.state(Calls)).toBe(1);
      expect(
        yield* Effect.flip(harness.session("issue", { as: Owner.context("bob") }).open()),
      ).toMatchObject({ _tag: "HarnessError" });
      expect((yield* Effect.flip(session.preconnect)).message).toContain("cannot retain");
      const other = harness.session("issue", { as: Owner.context("bob") });
      for (const control of [
        Effect.asVoid(other.snapshot),
        Effect.asVoid(other.compact),
        other.preconnect,
        Effect.asVoid(other.sideQuestion("who")),
        other.settings({ thinking: "low" }),
      ]) {
        expect((yield* Effect.flip(control)).message).toContain("identity");
      }
      yield* session.delete;
      const next = harness.session("issue", { as: Owner.context("bob") });
      expect(yield* next.state(Calls)).toBe(0);
    }).pipe(Effect.provide(live));
  });
  test.live(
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
          const unopened = harness.session("issue");
          expect(yield* unopened.snapshot).toEqual({ snapshot: false });
          expect(yield* unopened.status).toEqual({ status: "idle", queued: [] });
          expect(yield* unopened.history()).toEqual({ items: [] });
          yield* unopened.interrupt;
          yield* unopened.withdraw("missing");
          for (const control of [
            Effect.asVoid(unopened.compact),
            Effect.asVoid(unopened.sideQuestion(" ")),
            Effect.asVoid(unopened.sideQuestion("Anything?")),
            unopened.preconnect,
            unopened.settings({ thinking: "low" }),
          ]) {
            expect((yield* Effect.flip(control)).message).toContain("Open the session first");
          }
          expect(yield* unopened.exists).toBe(false);
          const session = harness.session("issue", {
            model: Canned,
            instructions: "Remember this.",
          });
          expect(yield* session.exists).toBe(false);
          yield* session.open();
          expect((yield* Effect.flip(session.settings({ thinking: "low" }))).message).toContain(
            "native model",
          );
          expect((yield* session.prompt("first-marker", { requestId: "one" })).text).toBe(
            "first-marker",
          );
          expect((yield* session.sideQuestion("Repeat second-marker")).text).toBe("second-marker");
          expect(yield* session.snapshot).toEqual({ snapshot: true });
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

  test.live(
    "pages, caps and messages a session's children through the session",
    () => {
      const sent: Array<Contracts.Subagent | null> = [];
      const model = nativeModel(Canned, {
        provider: "claude",
        model: "claude-haiku-5-5",
        code_mode: true,
        claude_orchestration: "code_mode",
        subagents: true,
        subagent_budgets: true,
        dispatch: (request, signal, timing) => {
          sent.push(request.subagent);
          return children(request, signal, timing);
        },
      });
      const live = Layer.mergeAll(HarnessLive, RuntimeContext.phantom, model).pipe(
        Layer.provide(SqliteStorage(":memory:")),
      );
      return Effect.gen(function* () {
        const session = (yield* Harness({ models: [Canned] })).session("children");
        const kids = subagents(session);
        expect((yield* Effect.flip(kids.agentsPage())).message).toContain("Open the session first");

        yield* session.prompt("spawn-child");
        yield* session.prompt("spawn-child");
        const first = yield* kids.agentsPage({ limit: 1 });
        expect(first.agents.map((agent) => agent.agent_id)).toEqual([1]);
        expect(first.next_after_agent_id).toBe(1);
        const second = yield* kids.agentsPage({ after: 1, limit: 1 });
        expect(second.agents.map((agent) => agent.agent_id)).toEqual([2]);
        expect(second.next_after_agent_id).toBeNull();
        expect(yield* kids.agents).toEqual([...first.agents, ...second.agents]);
        expect(first.agents[0]?.status).toEqual({ state: "completed", output: "child-ok" });

        expect((yield* kids.setBudget(1, 0.25)).budget_usd).toBe(0.25);
        sent.length = 0;
        expect((yield* kids.sendUserMessage(1, "work-more")).to_agent_id).toBe(1);
        expect(sent.length).toBeGreaterThan(0);
        for (const subagent of sent)
          expect(subagent).toMatchObject({ id: 1, budgets: [{ id: 1, usd: 0.25 }] });
        expect((yield* kids.agents)[0]).toMatchObject({
          budget_usd: 0.25,
          status: { state: "completed", output: "more" },
        });
        expect((yield* Effect.flip(kids.events(1))).message).toContain("no subagent events");
        expect((yield* Effect.flip(kids.setBudget(9, 1))).message).toContain("unknown agent_id");
      }).pipe(Effect.provide(live));
    },
    { timeout: 30000 },
  );

  test.live("a session keeps its tools when deleting it after a restart fails", () =>
    Effect.gen(function* () {
      const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
      const lookup = AI.Tool(
        "lookup",
        {
          description: "Look up a record.",
          parameters: Schema.Struct({ code: Schema.String }),
          success: Schema.String,
        },
        ({ code }) => Effect.succeed("record-" + code),
      );
      let removable = false;
      const sandboxes = Layer.succeed(AI.Sandboxes, {
        open: () => Effect.die("No sandbox tools"),
        suspend: () => Effect.void,
        remove: () => (removable ? Effect.void : Effect.fail(new Error("sandbox unavailable"))),
      });
      const live = () =>
        Layer.mergeAll(HarnessLive, RuntimeContext.phantom, scripted("seven", "lookup")).pipe(
          Layer.provideMerge(Layer.merge(SqliteStorage(path), sandboxes)),
        );
      const session = Effect.map(Harness({ models: [Scripted], tools: [lookup] }), (harness) =>
        harness.session("kept"),
      );
      yield* Effect.flatMap(session, (kept) => kept.open()).pipe(Effect.provide(live()));
      yield* Effect.gen(function* () {
        const kept = yield* session;
        expect((yield* Effect.flip(kept.delete)).message).toContain("sandbox unavailable");
        expect((yield* kept.prompt("Look it up.")).text).toContain("record-seven");
        removable = true;
        yield* kept.delete;
        expect(yield* kept.exists).toBe(false);
      }).pipe(Effect.provide(live()));
      yield* Effect.flatMap(session, (kept) => kept.open()).pipe(Effect.provide(live()));
      yield* Effect.gen(function* () {
        // The configuration no longer lists the stored tool, so only deleting still works.
        const kept = (yield* Harness({ models: [Scripted] })).session("kept");
        expect((yield* Effect.flip(kept.open())).message).toContain("configuration changed");
        yield* kept.delete;
        yield* kept.open();
        yield* kept.delete;
      }).pipe(Effect.provide(live()));

      class Owner extends RequestContext<Owner>()("Nanocode/Owner", Schema.String) {}
      const as = (name: string) => ({ as: Owner.context(name) });
      yield* Effect.gen(function* () {
        const harness = yield* Harness({ models: [Scripted], tools: [lookup] });
        yield* harness.session("kept", as("ada")).open();
        yield* harness.session("nobody's").open();
      }).pipe(Effect.provide(live()));
      yield* Effect.gen(function* () {
        // Only its owner can delete it by name, also when it no longer opens.
        const harness = yield* Harness({ models: [Scripted] });
        for (const name of ["kept", "nobody's"])
          expect((yield* Effect.flip(harness.session(name, as("grace")).delete)).message).toContain(
            "identity changed",
          );
        const owned = harness.session("kept", as("ada"));
        expect((yield* Effect.flip(owned.open())).message).toContain("configuration changed");
        yield* owned.delete;
        yield* harness.session("kept", as("grace")).open();
      }).pipe(Effect.provide(live()));
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  );
  test.live(
    "a configuration goes with its session, and one that was not stored binds nobody",
    () => {
      class Owner extends RequestContext<Owner>()("Nanocode/Owner", Schema.String) {}
      return Effect.gen(function* () {
        const storage = yield* Storage;
        const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
        let refused: string | undefined;
        const live = Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
          Layer.provideMerge(
            Layer.succeed(Storage, {
              ...storage,
              sql: {
                ...host,
                transaction: (kind, op, statements, ...rest) => {
                  const written = statements.flatMap(([query, ...params]) =>
                    query.startsWith("SELECT") ? [] : params,
                  );
                  if (refused && written.some((key) => String(key).startsWith(refused!)))
                    throw new Error("storage unavailable");
                  return host.transaction(kind, op, statements, ...rest);
                },
              },
            }),
          ),
          Layer.provideMerge(cannedLive(Effect.void)),
        );
        yield* Effect.gen(function* () {
          const harness = yield* Harness({ models: [Canned] });
          const as = (name: string) => harness.session("kept", { as: Owner.context(name) });
          const fails = <A>(
            prefix: string,
            effect: Effect.Effect<A, HarnessError, RuntimeContext>,
          ) =>
            Effect.gen(function* () {
              refused = prefix;
              expect((yield* Effect.flip(effect)).message).toContain("storage unavailable");
              refused = undefined;
            });
          yield* fails("config:", as("ada").open());
          yield* as("grace").open();
          yield* fails("config:", as("grace").delete);
          expect(yield* as("grace").exists).toBe(true);
          yield* as("grace").delete;

          // The configuration is stored, and the session is not.
          yield* fails("session:", as("ada").open());
          yield* as("ada").delete;
          yield* as("grace").open();
        }).pipe(Effect.provide(live));
      }).pipe(Effect.provide(SqliteStorage(":memory:")));
    },
  );
  test.live("a deleted session stays deleted when its alarm is late or cannot be cancelled", () => {
    class Owner extends RequestContext<Owner>()("Nanocode/Owner", Schema.String) {}
    return Effect.gen(function* () {
      const storage = yield* Storage;
      const started: Array<Effect.Effect<void, never, RuntimeContext>> = [];
      const cancelled: string[] = [];
      let broken = false;
      let fire: (name: string) => Effect.Effect<unknown> = () => Effect.die("No alarm");
      const callbacks = Layer.succeed(Callbacks, {
        make: (name, handler) =>
          Effect.map(Effect.context<never>(), (context) => {
            fire = (payload) =>
              Effect.provideContext(handler(payload as never), context as never) as never;
            return {
              schedule: () => Effect.void,
              cancel: (id) =>
                broken
                  ? Effect.fail(new CallbackError({ callback: name, message: "alarm stuck" }))
                  : Effect.sync(() => void cancelled.push(id)),
              getStatus: () => Effect.succeed(undefined),
            };
          }),
      });
      const live = Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(Storage, { ...storage, callbacks }),
            Layer.succeed(InstanceSetup, { add: (effect) => void started.push(effect) }),
            cannedLive(Effect.void),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const harness = yield* Harness({ models: [Canned] });
        const as = (name: string) => harness.session("kept", { as: Owner.context(name) });
        yield* Effect.forEach(started, (effect) => effect);
        yield* as("ada").open();
        broken = true;
        expect((yield* Effect.flip(as("ada").delete)).message).toContain("alarm stuck");
        broken = false;
        expect(yield* as("ada").exists).toBe(false);

        const name = "nanocode:standalone/default/kept";
        yield* fire(name);
        expect(cancelled).toContain(name);
        yield* as("grace").open();
        expect((yield* as("grace").prompt("first-marker")).text).toBe("first-marker");
      }).pipe(Effect.provide(live));
    }).pipe(Effect.provide(SqliteStorage(":memory:")));
  });
  test.live("steering takes no model, and following a session opens it as it was asked for", () =>
    Effect.gen(function* () {
      const live = Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            cannedLive(Effect.void),
            vision(() => Stream.die("Another harness's model")),
            SqliteStorage(":memory:"),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const harness = yield* Harness({ models: [Canned] });
        yield* Harness({ name: "drawing", models: [Vision] });
        const session = harness.session("steered");
        const options: AI.SendOptions = { requestId: "one", model: Vision };
        yield* session.steer("first-marker", options);
        expect((yield* session.prompt("first-marker", { requestId: "one" })).text).toBe(
          "first-marker",
        );
        const followed = harness.session("followed", { instructions: "Remember this." });
        const first = yield* Stream.runHead(followed.events());
        expect(first).toMatchObject({ value: { type: "status", status: "idle" } });
        expect(yield* followed.exists).toBe(true);
      }).pipe(Effect.provide(live));
    }),
  );
  test.live("deleting a sandbox blocks only another open of that session", () =>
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
