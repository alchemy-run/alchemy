import { Fetch, FetchBinding } from "@alchemy.run/cloudflare/Workers/Fetch";
import { Worker, WorkerEnvironment, WorkerTypeId } from "@alchemy.run/cloudflare/Workers/Worker";
import { Api, AuthorizationError } from "@alchemy.run/nanocode";
import {
  ReadSessions,
  ReadSessionsBinding,
  ReadSessionsHttp,
  ReadWriteSessions,
  ReadWriteSessionsBinding,
  ReadWriteSessionsHttp,
} from "@alchemy.run/nanocode/Cloudflare";
import { describe, expect, test } from "@alchemy.run/test";
import * as Binding from "alchemy/Binding";
import { dedupeBindings } from "alchemy/Diff";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { retryStart } from "../../../nanocode/src/internal/retry.ts";
import { memoryRunner } from "./fixtures/MemoryRunner.ts";

/** The bearer of the request a Worker is serving, as its handler would provide it. */
const CallerToken = Context.Reference<Redacted.Redacted<string> | undefined>("CallerToken", {
  defaultValue: () => undefined,
});
const asCaller = (token: string) => Effect.provideService(CallerToken, Redacted.make(token));

const live = { accept: "text/event-stream", live: "1" };
const owner = Redacted.make("owner");
const reader = Redacted.make("reader");
const turn = (prompt: string) => ({
  request_id: "first",
  prompt,
  provider: "claude",
  model: "claude-haiku-5-5",
});
const runnerAt = (url?: string, id = "Assistant") =>
  ({
    LogicalId: id,
    workerName: Output.literal("assistant-runner"),
    url: Output.literal(url),
  }) as unknown as Worker;

/** A Worker host that records what its bindings register and reaches the runner by name. */
function workerHost(runner: ReturnType<typeof memoryRunner>) {
  const bound: unknown[] = [];
  const host = {
    bind: () => (binding: unknown) => Effect.sync(() => bound.push(binding)),
  };
  const layer = Layer.mergeAll(
    Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
    Layer.succeed(WorkerEnvironment, { NanocodeRunner_Assistant_: { fetch: runner.fetch } }),
    RuntimeContext.phantom,
  );
  return { bound, layer };
}

/** A host on any platform: the runner's URL comes from its environment. */
const anyHost = (url: string | undefined) =>
  Layer.succeed(RuntimeContext, {
    Type: "Test.Host",
    id: "host",
    env: {},
    get: <T>() => Effect.succeed(url as T),
    set: (id: string) => Effect.succeed(id),
  });

describe("Nanocode session bindings", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("a Worker bound to the runner submits a turn and reads it back", () => {
    const runner = memoryRunner();
    const { bound, layer } = workerHost(runner);
    const target = runnerAt();
    return Effect.gen(function* () {
      const sessions = yield* ReadWriteSessions(target, owner);
      expect(bound).toEqual([
        {
          bindings: [
            { type: "service", name: "NanocodeRunner_Assistant_", service: target.workerName },
          ],
        },
      ]);
      const report = yield* sessions.createTurn({ session: "demo", ...turn("hello") });
      expect(report).toMatchObject({ request_id: "first", ok: { message: "echo: hello" } });
      expect(yield* sessions.getTurn({ session: "demo", request_id: "first" })).toEqual(report);
      const page = yield* sessions.listEvents({ session: "demo" });
      expect(page.events.map((event) => event.seq)).toEqual([1, 2]);
      expect(runner.requests).toEqual([
        "POST /sessions/demo/turns",
        "GET /sessions/demo/turns/first",
        "GET /sessions/demo/events",
      ]);
    }).pipe(Effect.provide(ReadWriteSessionsBinding), Effect.provide(layer));
  });

  test.effect("two looked-up runners never share what a host reads", () => {
    const bound: unknown[] = [];
    const env: Record<string, Output.Output<unknown>> = {};
    const target = {
      bind: () => (binding: unknown) => Effect.sync(() => bound.push(binding)),
    };
    // Its name is known only at deploy, so both have one logical ID.
    const runner = (region: string) =>
      Worker.lookup({ name: Output.named(Output.literal(region), region) }) as unknown as Worker;
    const computed = Worker.lookup({
      name: Output.fromEffect(Effect.succeed("east")),
    }) as unknown as Worker;
    const refused = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.map(Effect.flip(Effect.sandbox(effect)), String);
    return Effect.gen(function* () {
      for (const [layer, clash] of [
        [ReadSessionsBinding, "different logical IDs"],
        [ReadSessionsHttp, "Output.named"],
      ] as const)
        yield* Effect.gen(function* () {
          yield* ReadSessions(runner("east"), owner);
          yield* ReadSessions(runner("east"), reader);
          expect(yield* refused(ReadSessions(runner("west"), owner))).toContain(clash);
        }).pipe(Effect.provide(layer));
      expect(bound).toHaveLength(2);
      expect(Object.keys(env)).toHaveLength(1);
      expect(
        yield* refused(ReadSessions(computed, owner)).pipe(Effect.provide(ReadSessionsHttp)),
      ).toContain("computed Nanocode runner");
      const unnamed = "is bound to with Output.named";
      expect(
        yield* refused(ReadSessions(computed, owner)).pipe(Effect.provide(ReadSessionsBinding)),
      ).toContain(unnamed);
      expect(
        yield* refused(ReadWriteSessions(computed, owner)).pipe(
          Effect.provide(ReadWriteSessionsBinding),
        ),
      ).toContain(unnamed);
      expect(bound).toHaveLength(2);
    }).pipe(
      Effect.provide([
        Layer.succeed(Context.Service<Worker, typeof target>(Worker.Self.key), target),
        Layer.succeed(WorkerEnvironment, {}),
        Layer.succeed(RuntimeContext, {
          Type: "Test.Host",
          id: "host",
          env: {},
          get: () => Effect.succeed(undefined),
          set: (key, output) =>
            Effect.sync(() => {
              env[key] = output;
              return key;
            }),
        }),
      ]),
    );
  });

  test.effect("a host reaches one runner with Cloudflare's client and Nanocode's", () => {
    const recorded: { sid: string; data: { bindings: { name: string }[] } }[] = [];
    const host = {
      Type: WorkerTypeId,
      bind:
        (template: TemplateStringsArray, ...args: { LogicalId?: string }[]) =>
        (data: (typeof recorded)[number]["data"]) =>
          // How a resource names what is bound to it.
          Effect.sync(() =>
            recorded.push({
              sid: String.raw({ raw: template }, ...args.map((arg) => arg.LogicalId ?? arg)),
              data,
            }),
          ),
    };
    return Effect.gen(function* () {
      const target = runnerAt();
      yield* ReadSessions(target, owner).pipe(Effect.provide(ReadSessionsBinding));
      yield* Fetch(target).pipe(
        Effect.provide(FetchBinding),
        Binding.withHost(host as unknown as Worker),
      );
      for (const order of [recorded, recorded.toReversed()])
        expect(
          dedupeBindings(order)
            .flatMap(({ data }) => data.bindings.map(({ name }) => name))
            .sort(),
        ).toEqual(["Assistant", "NanocodeRunner_Assistant_"]);
    }).pipe(
      Effect.provide([
        Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
        Layer.succeed(WorkerEnvironment, {}),
        RuntimeContext.phantom,
      ]),
    );
  });

  test.effect("a token missing from the configuration is a ConfigError", () =>
    Effect.gen(function* () {
      const missing = Config.Redacted("RUNNER_TOKEN");
      const target = runnerAt("https://runner.example");
      expect(yield* Effect.flip(ReadSessions(target, missing))).toMatchObject({
        _tag: "ConfigError",
      });
      expect(yield* Effect.flip(ReadWriteSessions(target, missing))).toMatchObject({
        _tag: "ConfigError",
      });
    }).pipe(
      Effect.provide([ReadSessionsHttp, ReadWriteSessionsHttp, anyHost(undefined)]),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
    ),
  );

  test.effect("two clients on one host keep their own runner and token", () => {
    const sent: string[] = [];
    const runner = (name: string) => ({
      fetch: async (request: Request) => {
        sent.push(name + " " + request.headers.get("authorization"));
        return Response.json({ request_id: "first", status: "completed" });
      },
    });
    const bound: { bindings: { name: string }[] }[] = [];
    const host = {
      bind: () => (binding: (typeof bound)[number]) => Effect.sync(() => bound.push(binding)),
    };
    const env: Record<string, Output.Output<unknown>> = {};
    const token = (value: string) => Output.literal(Redacted.make(value));
    const read = { session: "demo", request_id: "first" };
    return Effect.gen(function* () {
      // Both render as `<redacted>`, so the second would replace the first.
      const unnamed = ReadSessions(runnerAt(undefined, "team-a"), token("a"));
      expect(String(yield* Effect.flip(Effect.sandbox(unnamed)))).toContain("Output.named");
      expect(env).toEqual({});

      const a = yield* ReadSessions(
        runnerAt(undefined, "team-a"),
        Output.named(token("a"), "Token-a"),
      );
      const b = yield* ReadSessions(
        runnerAt(undefined, "team_a"),
        Output.named(token("b"), "Token-b"),
      );
      // Another name, but the same environment variable as `Token-a`.
      const clash = ReadSessions(runnerAt(undefined, "c"), Output.named(token("c"), "Token_a"));
      expect(String(yield* Effect.flip(Effect.sandbox(clash)))).toContain("as Token_a");
      bound.pop();
      expect(new Set(bound.flatMap(({ bindings }) => bindings.map(({ name }) => name))).size).toBe(
        2,
      );
      yield* a.getTurn(read);
      yield* b.getTurn(read);
      expect(sent).toEqual(["a Bearer a", "b Bearer b"]);
    }).pipe(
      Effect.provide(ReadSessionsBinding),
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
          Layer.succeed(WorkerEnvironment, {
            NanocodeRunner_team_2d_a_: runner("a"),
            NanocodeRunner_team_5f_a_: runner("b"),
          }),
        ),
      ),
      Effect.provideService(RuntimeContext, {
        Type: "Test.Host",
        id: "host",
        env,
        get: <T>(key: string) => Effect.orDie(Output.evaluate(env[key]!, {})) as Effect.Effect<T>,
        set: (key, output) =>
          Effect.sync(() => {
            env[key] = output;
            return key;
          }),
      }),
    );
  });

  test.effect("runner failures arrive as Distilled's typed errors", () => {
    const { layer } = workerHost(memoryRunner());
    return Effect.gen(function* () {
      const sessions = yield* ReadWriteSessions(runnerAt(), owner);
      const moved = yield* sessions
        .createTurn({ session: "moved", ...turn("hello") })
        .pipe(Effect.flip);
      expect(moved._tag).toBe("RunnerLeaseMoved");
      const missing = yield* sessions
        .getTurn({ session: "demo", request_id: "never" })
        .pipe(Effect.catchTag("NotFound", () => Effect.succeed("missing")));
      expect(missing).toBe("missing");
    }).pipe(Effect.provide(ReadWriteSessionsBinding), Effect.provide(layer));
  });

  test.live("a read-only token reads over the runner's public URL and cannot write", () =>
    Effect.gen(function* () {
      const runner = memoryRunner();
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => Bun.serve({ port: 0, fetch: runner.fetch })),
        (server) => Effect.promise(() => server.stop(true)),
      );
      const url = server.url.href;
      const host = anyHost(url);
      const write = yield* ReadWriteSessions(runnerAt(url), owner).pipe(
        Effect.provide([ReadWriteSessionsHttp, host]),
      );
      yield* write.createTurn({ session: "demo", ...turn("hello") });

      const read = yield* ReadSessions(runnerAt(url), reader).pipe(
        Effect.provide([ReadSessionsHttp, host]),
      );
      // @ts-expect-error a read client has no write operations
      expect(read.createTurn).toBeUndefined();
      const report = yield* read.getTurn({ session: "demo", request_id: "first" });
      expect(report.ok).toEqual({ message: "echo: hello" });

      const denied = yield* ReadWriteSessions(runnerAt(url), reader).pipe(
        Effect.provide([ReadWriteSessionsHttp, host]),
        Effect.flatMap((sessions) => sessions.cancelTurn({ session: "demo", request_id: "first" })),
        Effect.flip,
      );
      expect(denied._tag).toBe("Unauthorized");
    }).pipe(Effect.scoped, Effect.provide(anyHost(undefined))),
  );

  test.effect("a runner without a public URL fails the call, not the bind", () =>
    Effect.gen(function* () {
      const sessions = yield* ReadSessions(runnerAt(), owner).pipe(
        Effect.provide(ReadSessionsHttp),
      );
      const error = yield* sessions.listEvents({ session: "demo" }).pipe(Effect.flip);
      expect(error._tag).toBe("ConfigError");
    }).pipe(Effect.provide(anyHost(undefined))),
  );

  test.effect("one client acts as whichever caller each request comes from", () => {
    const runner = memoryRunner();
    const { layer } = workerHost(runner);
    return Effect.gen(function* () {
      const sessions = yield* ReadWriteSessions(runnerAt(), {
        credential: Effect.flatMap(Effect.service(CallerToken), (token) =>
          token
            ? Effect.succeed(token)
            : Effect.fail(new AuthorizationError({ message: "Sign in", status: 401 })),
        ),
      });
      yield* sessions.createTurn({ session: "demo", ...turn("hello") }).pipe(asCaller("owner"));
      const report = yield* sessions
        .getTurn({ session: "demo", request_id: "first" })
        .pipe(asCaller("reader"));
      expect(report.ok).toEqual({ message: "echo: hello" });
      const denied = yield* sessions
        .cancelTurn({ session: "demo", request_id: "first" })
        .pipe(asCaller("reader"), Effect.flip);
      expect(denied._tag).toBe("Unauthorized");
      const anonymous = yield* sessions
        .listEvents({ session: "demo" })
        .pipe(Effect.catchTag("AuthorizationError", (error) => Effect.succeed(error.message)));
      expect(anonymous).toBe("Sign in");
      expect(runner.requests).toEqual([
        "POST /sessions/demo/turns",
        "GET /sessions/demo/turns/first",
        "POST /sessions/demo/turns/first/cancel",
      ]);
    }).pipe(Effect.provide(ReadWriteSessionsBinding), Effect.provide(layer));
  });

  test.live("a read the runner refuses as busy is sent again after its retry-after", () => {
    const runner = memoryRunner();
    const { layer } = workerHost(runner);
    return Effect.gen(function* () {
      const sessions = yield* ReadSessions(runnerAt(), owner);
      const page = yield* sessions.listEvents({ session: "busy" });
      expect(page.events).toEqual([]);
      expect(runner.requests).toEqual(["GET /sessions/busy/events", "GET /sessions/busy/events"]);
      // Without retry-after the SDK backoff waits at most 500 ms before the first retry.
      expect(runner.sentAt[1]! - runner.sentAt[0]!).toBeGreaterThanOrEqual(1000);
    }).pipe(Effect.provide(ReadSessionsBinding), Effect.provide(layer));
  });

  test.live("an event stream the runner refuses as busy is opened again, once", () => {
    const runner = memoryRunner();
    const { layer } = workerHost(runner);
    return Effect.gen(function* () {
      const sessions = yield* ReadWriteSessions(runnerAt(), owner);
      const opened = sessions.streamEvents({ session: "busy", ...live });
      const first = yield* Stream.runHead(opened);
      expect(first).toMatchObject({ value: { data: { seq: 1 } } });
      expect(runner.requests).toEqual(["GET /sessions/busy/events", "GET /sessions/busy/events"]);
      expect(runner.sentAt[1]! - runner.sentAt[0]!).toBeGreaterThanOrEqual(1000);
      const refused = yield* Stream.runDrain(
        sessions.streamEvents({ session: "overloaded", ...live }),
      ).pipe(Effect.flip);
      expect(refused._tag).toBe("ServiceUnavailable");
      const write = yield* Stream.runDrain(
        sessions.streamTurn({
          session: "overloaded",
          accept: live.accept,
          ...turn("hello"),
        }),
      ).pipe(Effect.flip);
      expect(write._tag).toBe("ServiceUnavailable");
      expect(runner.requests).toHaveLength(4);
    }).pipe(Effect.provide(ReadWriteSessionsBinding), Effect.provide(layer));
  });

  test.effect("a stream that delivered an element is not opened again", () =>
    Effect.gen(function* () {
      let opens = 0;
      const cut = Stream.suspend(() => {
        opens++;
        return Stream.concat(
          Stream.make(1),
          Stream.fail(new Api.ServiceUnavailable({ message: "busy" })),
        );
      });
      const seen: number[] = [];
      const error = yield* retryStart(cut).pipe(
        Stream.runForEach((n) => Effect.sync(() => void seen.push(n))),
        Effect.flip,
      );
      expect(error._tag).toBe("ServiceUnavailable");
      expect([opens, seen]).toEqual([1, [1]]);
    }),
  );

  test.effect("writes and waits longer than the SDK allows are not resent", () => {
    const runner = memoryRunner();
    const { layer } = workerHost(runner);
    return Effect.gen(function* () {
      const sessions = yield* ReadWriteSessions(runnerAt(), owner);
      const write = yield* sessions
        .createTurn({ session: "busy", ...turn("hello") })
        .pipe(Effect.flip);
      expect(write._tag).toBe("ServiceUnavailable");
      const read = yield* sessions.listEvents({ session: "overloaded" }).pipe(Effect.flip);
      expect(read._tag).toBe("ServiceUnavailable");
      expect(runner.requests).toEqual([
        "POST /sessions/busy/turns",
        "GET /sessions/overloaded/events",
      ]);
    }).pipe(Effect.provide(ReadWriteSessionsBinding), Effect.provide(layer));
  });

  test.effect("a read-only token may send every read, and nothing the runner calls a write", () => {
    const runner = memoryRunner();
    const { layer } = workerHost(runner);
    return Effect.gen(function* () {
      const sessions = yield* ReadSessions(runnerAt(), reader);
      const session = "demo";
      const child = { session, agent_id: 1 };
      const read: Record<string, Effect.Effect<unknown, { _tag: string }, RuntimeContext>> = {
        getSessionMetrics: sessions.getSessionMetrics({ session }),
        getTurn: sessions.getTurn({ session, request_id: "first" }),
        listEvents: sessions.listEvents({ session }),
        listFiles: sessions.listFiles({ session, path: "workspace", list: "1" }),
        getFile: sessions.getFile({ session, path: "workspace/a.txt" }),
        listHands: sessions.listHands({ session }),
        listSubagents: sessions.listSubagents({ session }),
        getSubagent: sessions.getSubagent(child),
        listSubagentEvents: sessions.listSubagentEvents(child),
      };
      for (const [name, sent] of Object.entries(read)) {
        const error = yield* Effect.flip(sent).pipe(Effect.catch(() => Effect.succeed(undefined)));
        expect(error?._tag, name).not.toBe("Unauthorized");
      }
      const writes = yield* ReadWriteSessions(runnerAt(), reader);
      expect(yield* Effect.flip(writes.interruptSubagent(child))).toMatchObject({
        _tag: "Unauthorized",
      });
    }).pipe(Effect.provide([ReadSessionsBinding, ReadWriteSessionsBinding]), Effect.provide(layer));
  });

  test.effect("a hand cannot attach over the public URL", () =>
    Effect.gen(function* () {
      const sessions = yield* ReadWriteSessions(runnerAt("https://runner.example"), owner);
      const error = yield* Effect.flip(sessions.attachHand({ session: "demo", token: owner }));
      expect(error.message).toContain("Hand.connect");
    }).pipe(
      Effect.provide(ReadWriteSessionsHttp),
      Effect.provide(anyHost("https://runner.example")),
    ),
  );

  // The memory runner cannot answer 101 with a socket, so this stops at the upgrade request.
  test.effect("a hand attaches with the token createHandToken minted, not the bearer", () => {
    const runner = memoryRunner();
    const { layer } = workerHost(runner);
    return Effect.gen(function* () {
      const sessions = yield* ReadWriteSessions(runnerAt(), owner);
      const { token } = yield* sessions.createHandToken({ session: "demo" });
      const upgrade = yield* sessions.attachHand({ session: "demo", name: "laptop", token });
      expect(yield* Effect.promise(() => upgrade.text())).toBe("attached");
      expect(runner.attached).toEqual([
        {
          path: "/sessions/demo/hands/laptop",
          headers: expect.objectContaining({
            authorization: "Bearer hand-demo",
            upgrade: "websocket",
            "nanocode-wire": "zstd-stream",
          }),
        },
      ]);
    }).pipe(Effect.provide(ReadWriteSessionsBinding), Effect.provide(layer));
  });
});
