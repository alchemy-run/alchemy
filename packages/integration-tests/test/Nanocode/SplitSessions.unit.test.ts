import * as AI from "@alchemy.run/ai";
import { RemoteDurableObjectSessions } from "@alchemy.run/ai/Cloudflare";
import { processBinding } from "@alchemy.run/ai/Host";
import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Domain from "@alchemy.run/domain";
import { ReadSessions, ReadSessionsBinding } from "@alchemy.run/nanocode/Cloudflare";
import { Agent } from "@alchemy.run/nanocode/Cloudflare/Agent";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import { Models } from "@alchemy.run/nanocode/Models";
import { subagents } from "@alchemy.run/nanocode/Subagents";
import { describe, expect, test } from "@alchemy.run/test";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import type { ResourceLike } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { hostTools } from "../../../nanocode/src/internal/hostTools.ts";
import Tools from "./fixtures/AgentTools.ts";

/** The server half of a WebSocket pair, which the test drives itself. */
const fakeSocket = (on: { send: (text: string) => void; close?: (code: number) => void }) =>
  Object.assign(new EventTarget(), { readyState: 1, accept() {}, close: () => {}, ...on });

/** Workers' `WebSocketPair` with `server` as its server half, for the test's scope. */
const accepting = (server: EventTarget) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Object.assign(globalThis, {
        WebSocketPair: function () {
          return [new EventTarget(), server];
        },
      }),
    ),
    (scope) => Effect.sync(() => Reflect.deleteProperty(scope, "WebSocketPair")),
  );

class Notes extends AI.Process<Notes>()("team-notes.v1", {}) {}

describe("SplitSessions", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("only the runner binding normalizes punctuation in a process name", () => {
    let bound: unknown;
    let path: string | undefined;
    const host = {
      workerName: Output.literal("runner"),
      bind: () => (binding: unknown) =>
        Effect.sync(() => {
          bound = binding;
        }),
    };
    const worker = Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host);
    return Effect.gen(function* () {
      expect(bound).toMatchObject({
        bindings: [{ type: "service", name: "NanocodeProcess_team_2d_notes_2e_v1_" }],
      });
      yield* (yield* Notes).get("first").send("hello");
      expect(path).toBe("/sessions/team-notes.v1%2Ffirst/turns");
    }).pipe(
      Effect.provide(
        SplitSessions(Notes, {
          runner: Worker,
          provider: "claude",
          model: "claude-sonnet-5-5",
          credential: Effect.succeed(Redacted.make("bound-token")),
        }),
      ),
      Effect.provideService(WorkerEnvironment, {
        NanocodeProcess_team_2d_notes_2e_v1_: {
          async fetch(request: Request) {
            expect(request.headers.get("authorization")).toBe("Bearer bound-token");
            path = new URL(request.url).pathname;
            return Response.json({ request_id: "queued", status: "queued" }, { status: 202 });
          },
        },
      }),
      Effect.provideService(
        FetchHttpClient.Fetch,
        Object.assign(async () => new Response(null, { status: 403 }), {
          preconnect: fetch.preconnect,
        }),
      ),
      Effect.provide([worker, RuntimeContext.phantom]),
    );
  });
});

test.effect(
  "clients of different runners and hosts never share a binding of one Worker",
  () => {
    class Dashed extends AI.Process<Dashed>()("team-a", {}) {}
    class Scored extends AI.Process<Scored>()("team_a", {}) {}
    class Nanocode extends AI.Process<Nanocode>()("Nanocode", {}) {}
    class Orders extends AI.Process<Orders>()("OrdersProcess", {}) {}
    const bound: { name: string; className?: string }[] = [];
    const host = {
      bind: () => (binding: { bindings: typeof bound }) =>
        Effect.sync(() => bound.push(...binding.bindings)),
    };
    const other = (LogicalId: string) =>
      ({ LogicalId, workerName: Output.literal(LogicalId) }) as unknown as Worker;
    return Effect.gen(function* () {
      yield* Layer.build(
        Layer.mergeAll(
          RemoteDurableObjectSessions(Dashed, Effect.succeed(other("a"))),
          RemoteDurableObjectSessions(Scored, Effect.succeed(other("b"))),
          RemoteDurableObjectSessions(Orders, Effect.succeed(other("d"))),
          SplitSessions(Nanocode, {
            runner: Effect.succeed(other("c")),
            provider: "claude",
            model: "claude-sonnet-5-5",
            credential: Effect.succeed(Redacted.make("token")),
          }),
        ),
      );
      yield* ReadSessions(other("OrdersProcess"), Redacted.make("token")).pipe(
        Effect.provide(ReadSessionsBinding),
      );
      yield* Layer.build(
        SplitSessions(Orders, {
          runner: Effect.succeed(other("c")),
          provider: "claude",
          model: "claude-sonnet-5-5",
          credential: Effect.succeed(Redacted.make("token")),
        }),
      );
      expect(bound).toHaveLength(6);
      // A process hosted on this Worker takes a binding of this form.
      const hosted = ["RemoteProcess_Orders", "NanocodeProcess_Orders", "NanocodeRunner_Orders"];
      const names = [...hosted.map(processBinding), ...bound.map(({ name }) => name)];
      expect(new Set(names).size).toBe(9);
      // The class keeps the name its host declares it under.
      expect(bound.map(({ className }) => className).filter(Boolean)).toEqual([
        "team_aProcess",
        "team_aProcess",
        "OrdersProcessProcess",
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide([
        Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
        Layer.succeed(WorkerEnvironment, {}),
        RuntimeContext.phantom,
      ]),
    );
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "an Agent and its sessions stay in the namespace they are declared in",
  () => {
    const resources: Record<string, ResourceLike> = {};
    const bindings: Record<string, unknown[]> = {};
    const stack = { name: "test", stage: "test", resources, bindings, actions: {} };
    const bound: unknown[] = [];
    const host = {
      bind: () => (binding: unknown) => Effect.sync(() => bound.push(binding)),
    };
    const refs = (value: unknown) => Output.collectRefs(value).map(({ resourceId }) => resourceId);
    return Effect.gen(function* () {
      const model = yield* Worker("Model", { main: "./model.ts" });
      const agent = Agent("Assistant", {
        token: Redacted.make("token"),
        model: Models.claude["claude-haiku-5-5"],
        workspace: true,
        tools: Tools,
        egress: { type: "service", worker: model },
      });
      // Another Agent of that name at the root of the stack.
      yield* agent;
      yield* agent.pipe(Namespace.push("Team"));
      const inside = Object.keys(resources).filter((fqn) => fqn.startsWith("Team/"));
      expect(inside.toSorted()).toEqual([
        "Team/Assistant",
        "Team/AssistantObjects",
        "Team/AssistantSandbox",
        "Team/ConfirmTools",
      ]);
      const used = (fqn: string) => refs([resources[fqn]!.Props, bindings[fqn] ?? []]);
      expect(new Set(inside.flatMap(used))).toEqual(
        new Set(["Team/Assistant", "Team/AssistantObjects"]),
      );
      expect(
        new Set(
          ["Assistant", "AssistantObjects", "AssistantSandbox", "ConfirmTools"].flatMap(used),
        ),
      ).toEqual(new Set(["Assistant", "AssistantObjects"]));
      const reached = <E>(client: Layer.Layer<Notes, E, Worker | WorkerEnvironment>) =>
        Layer.build(client).pipe(
          Effect.scoped,
          Effect.andThen(Effect.sync(() => new Set(refs(bound.splice(0))))),
          Effect.provide([
            Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), { ...host }),
            Layer.succeed(WorkerEnvironment, {}),
          ]),
        );
      expect(yield* reached(agent.sessions(Notes)).pipe(Namespace.push("Team"))).toEqual(
        new Set(["Team/Assistant"]),
      );
      expect(yield* reached(agent.sessions(Notes))).toEqual(new Set(["Assistant"]));
      // On one runner, "Desk/Night" on key "42" would be "Desk" on key "Night/42".
      class Night extends AI.Process<Night>()("Desk/Night", {}) {}
      const night = Layer.build(agent.sessions(Night)).pipe(Effect.scoped, Effect.sandbox);
      expect(String(yield* Effect.flip(night))).toContain("can't have a slash in its name");
      const named = agent.sessions(Notes, { runner: Worker.ref("Team/Assistant") });
      expect(yield* reached(named)).toEqual(new Set(["Team/Assistant"]));
    }).pipe(
      Effect.provideService(Stack, stack as never),
      Effect.provide(RuntimeContext.phantom),
    ) as Effect.Effect<void>;
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "one Worker reaches the sessions of a process on one host",
  () => {
    const bound: { name: string }[] = [];
    const host = {
      bind: () => (binding: { bindings: typeof bound }) =>
        Effect.sync(() => bound.push(...binding.bindings)),
    };
    const at = (workerName: Output.Output<string>) =>
      Effect.succeed({ LogicalId: "Runner", workerName } as unknown as Worker);
    const unnamed = () => at(Output.fromEffect(Effect.succeed("east")));
    const remote = (runner: Effect.Effect<Worker>) => RemoteDurableObjectSessions(Notes, runner);
    const split = (runner: Effect.Effect<Worker>, token = "one") =>
      SplitSessions(Notes, {
        runner,
        provider: "claude",
        model: "claude-sonnet-5-5",
        bindToken: Redacted.make(token),
      });
    const refused = (layer: ReturnType<typeof split> | ReturnType<typeof remote>) =>
      Effect.map(Effect.flip(Effect.sandbox(Layer.build(layer))), String);
    const env = Layer.mergeAll(
      Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
      Layer.succeed(WorkerEnvironment, {}),
      RuntimeContext.phantom,
    );
    return Effect.gen(function* () {
      const east = at(Output.literal("east"));
      const west = at(Output.literal("west"));
      for (const layer of [split, remote]) {
        yield* Layer.build(layer(east));
        yield* Layer.build(layer(east));
        const kept = bound.length;
        expect(yield* refused(layer(west))).toContain("Two different Outputs are bound");
        expect(yield* refused(layer(unnamed()))).toContain("Output.named");
        expect(bound).toHaveLength(kept);
      }
      expect(yield* refused(split(east, "two"))).toContain("Use one token");
      expect(new Set(bound.map(({ name }) => name))).toEqual(
        new Set([
          "NanocodeProcess_team_2d_notes_2e_v1_",
          "NanocodeProcess_team_2d_notes_2e_v1_Token",
          "RemoteProcess_team_2d_notes_2e_v1_",
        ]),
      );
    }).pipe(Effect.scoped, Effect.provide(env));
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "instructions a backend would not read are refused",
  () =>
    Effect.gen(function* () {
      const host = { workerName: Output.literal("runner"), bind: () => () => Effect.void };
      for (const [provider, model] of [
        ["pi", "claude-sonnet-5-5"],
        ["antigravity", "gemini-4-neon"],
      ] as const) {
        const error = yield* Layer.build(
          SplitSessions(Notes, { runner: Worker, provider, model, instructions: "Be brief." }),
        ).pipe(
          Effect.provide([
            Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
            Layer.succeed(WorkerEnvironment, {}),
          ]),
          Effect.catchDefect(Effect.succeed),
        );
        expect(error).toMatchObject({
          _tag: "ConfigurationError",
          message: expect.stringContaining(provider),
        });
      }
    }).pipe(Effect.scoped),
  { tags: ["unit", "provider:nanocode"] },
);

function client(
  answer: (request: Request) => Promise<Response>,
  models?: readonly string[],
  /** What the session object still holds of the runner's events. */
  live: () => object = () => ({ position: { id: "one", seq: 0 }, rows: [] }),
) {
  const fetch = async (request: Request) =>
    new URL(request.url).pathname.endsWith("/metrics") ? Response.json(live()) : answer(request);
  const host = { workerName: Output.literal("runner"), bind: () => () => Effect.void };
  return SplitSessions(Notes, {
    runner: Worker,
    provider: "claude",
    model: "claude-haiku-5-5",
    models,
    deleteSessions: true,
  }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host),
        Layer.succeed(WorkerEnvironment, { NanocodeProcess_team_2d_notes_2e_v1_: { fetch } }),
        RuntimeContext.phantom,
      ),
    ),
  );
}
const logged = (seq: number, type: string, payload: unknown = {}) => ({
  seq,
  request_id: "turn/a",
  created_at: 0,
  event: { source: "agent", event: { type, payload } },
});
const running = [
  logged(100, "input.accepted", { kind: "prompt", input: "test" }),
  logged(140, "run.started"),
];
const sse = (body: string) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });

/** Lets answers arrive that a test clock does not wait for. */
const wait = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 200)));

describe("Split runner protocol", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("queued image prompts show the text without embedded data", () => {
    const input = [
      { type: "text", text: "Describe" },
      { type: "image", image_url: "data:image/png;base64,AAAA" },
    ];
    const page = {
      events: [logged(100, "input.accepted", { kind: "prompt", input })],
      next_cursor: 100,
      has_more: false,
    };
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      expect((yield* session.status).queued).toEqual([
        { id: "turn/a", text: "Describe", delivery: "queue" },
      ]);
      expect((yield* session.history()).items[0]?.item).toEqual({ type: "user", text: "Describe" });
    }).pipe(Effect.provide(client(async () => Response.json(page))));
  });
  test.effect("status reports the last call's usage, failures and cancellation", () => {
    let terminal = logged(190, "run.failed", { error: "model offline" });
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      expect(yield* session.status).toMatchObject({
        status: "idle",
        stopReason: "error",
        error: "model offline",
        usage: { size: 1000000, used: 13 },
      });
      terminal = logged(190, "run.completed", { status: "cancelled", error: "stopped" });
      const state = yield* session.status;
      expect(state.stopReason).toBe("cancelled");
      expect(state.error).toBeUndefined();
    }).pipe(
      Effect.provide(
        client(async () =>
          Response.json({
            events: [
              ...running,
              logged(160, "model.call.completed", {
                usage: { input_tokens: 10, output_tokens: 3 },
              }),
              terminal,
            ],
            next_cursor: terminal.seq,
            has_more: false,
          }),
        ),
      ),
    );
  });
  test.effect("an agent's client knows its sessions and their model's own context window", () => {
    const queries: string[] = [];
    let found: object = { model: "big", contextWindow: 32_000 };
    return Effect.gen(function* () {
      const notes = yield* Notes;
      const exists = notes["~exists"]!;
      expect(yield* exists("one")).toBe(true);
      expect(yield* exists("two")).toBe(false);
      const session = notes.get("one");
      expect((yield* session.status).usage).toEqual({ used: 13, size: 32_000 });
      found = { model: "claude-sonnet-4-6" };
      expect((yield* session.status).usage).toEqual({ used: 13, size: 200_000 });
      expect(queries.every((query) => query !== "")).toBe(true);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const { pathname, search, searchParams } = new URL(request.url);
            queries.push(search);
            if (searchParams.has("exists"))
              return Response.json({ exists: pathname.includes("one") });
            return Response.json({
              checkpoint: {
                ordinal: 2,
                live: { text: "", tools: [] },
                outcome: { stopReason: "end_turn" },
                used: 13,
                pending: [],
              },
              entries: [],
              ...found,
            });
          },
          ["claude-haiku-5-5", "claude-sonnet-4-6"],
        ),
      ),
    );
  });
  test.effect("following a custom runner reads a long log once before it goes live", () => {
    const reads: string[] = [];
    const messages = Array.from({ length: 1200 }, (_, index) =>
      logged(200 + index, "assistant.message", { text: "message " + index }),
    );
    return Effect.gen(function* () {
      const events = yield* (yield* Notes)
        .get("one")
        .events()
        .pipe(
          Stream.filter((event) => event.type === "item"),
          Stream.take(1201),
          Stream.runCollect,
        );
      expect(events.at(-1)).toMatchObject({ seq: 1201, item: { text: "message 1199" } });
      expect(reads).toEqual(["0"]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          const { pathname, searchParams: params } = new URL(request.url);
          if (pathname.includes("/turns/")) return Response.json({ status: "running" });
          if (params.has("live")) return sse("");
          reads.push(params.get("after") ?? "0");
          return Response.json({
            events: [...running, ...messages],
            next_cursor: messages.at(-1)!.seq,
            has_more: false,
          });
        }),
      ),
    );
  });
  test.live(
    "a custom runner's log and feed number a turn their own way, and each item is sent once",
    () => {
      const cursors: string[] = [];
      const frame = (event: unknown) => "data: " + JSON.stringify(event) + "\n\n";
      return Effect.gen(function* () {
        const session = (yield* Notes).get("one");
        expect(yield* session.status).toMatchObject({ status: "working", queued: [] });
        const events = yield* session
          .events({ after: 1 })
          .pipe(Stream.take(12), Stream.runCollect, Effect.timeout("30 seconds"));
        expect(cursors).toEqual(["4", "4"]);
        expect(events.filter((event) => event.type === "item")).toMatchObject([
          { seq: 2, item: { text: "first" } },
          { seq: 3, item: { text: "ok" } },
        ]);
        expect(events.filter((event) => event.type !== "item")).toMatchObject([
          { type: "status", status: "working" },
          { type: "live", text: "" },
          { type: "live", text: "o" },
          { type: "live", text: "ok" },
          { type: "live", tools: [{ input: "ab" }] },
          { type: "live", tools: [{ input: "abc" }] },
          { type: "live", reasoning: "th" },
          { type: "live", reasoning: "think" },
          { type: "live", text: "" },
          { type: "status", status: "idle" },
        ]);
      }).pipe(
        Effect.provide(
          client(
            async (request) => {
              const params = new URL(request.url).searchParams;
              // The log holds the running turn as far as it was committed.
              if (!params.has("live"))
                return Response.json({ events: running, has_more: false, next_cursor: 140 });
              cursors.push(params.get("after")!);
              if (cursors.length === 1)
                return sse(
                  [
                    logged(0, "assistant.delta", { item_id: "a", text: "o", offset: 0 }),
                    logged(0, "assistant.delta", { item_id: "a", text: "ok", offset: 0 }),
                    logged(0, "assistant.delta", { item_id: "a", text: "ok", offset: 0 }),
                    logged(0, "tool.input.delta", { call_id: "t", text: "ab", offset: 10 }),
                    logged(0, "tool.input.delta", { call_id: "t", text: "bc", offset: 11 }),
                    logged(0, "reasoning.summary.delta", { item_id: "r", text: "th", offset: 0 }),
                    logged(0, "reasoning.summary.delta", {
                      item_id: "r",
                      text: "think",
                      offset: 0,
                    }),
                  ]
                    .map(({ seq: _, ...event }) => "event: live\n" + frame(event))
                    .join(""),
                );
              return sse(
                frame(logged(4, "assistant.message", { text: "first" })) +
                  frame(logged(5, "assistant.message", { text: "ok" })) +
                  frame(logged(6, "run.completed")),
              );
            },
            undefined,
            () => ({
              position: { id: "one", seq: 4 },
              rows: [
                logged(1, "input.accepted", { kind: "prompt", input: "test" }),
                logged(2, "run.started"),
                logged(4, "assistant.message", { text: "first" }),
              ],
            }),
          ),
        ),
      );
    },
  );
  test.effect("a follower reads what a custom runner's feed left out, and what comes after", () => {
    const cursors: string[] = [];
    let log = running;
    return Effect.gen(function* () {
      const read = yield* (yield* Notes)
        .get("one")
        .events({ after: 1 })
        .pipe(
          Stream.takeUntil((event) => event.type === "status" && event.status === "idle"),
          Stream.runCollect,
          Effect.forkChild,
        );
      yield* wait;
      log = [...running, logged(180, "assistant.message", { text: "missed" })];
      yield* TestClock.adjust("30 seconds");
      const events = yield* Fiber.join(read);
      expect(events.filter((event) => event.type === "item")).toMatchObject([
        { seq: 2, item: { text: "missed" } },
        { seq: 3, item: { text: "later" } },
      ]);
      expect(events.at(-1)).toMatchObject({ status: "idle", stopReason: "end_turn" });
      expect(cursors).toEqual(["0", "0"]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          const { pathname, searchParams: params } = new URL(request.url);
          // A slow answer leaves time for the feed to overtake what the check found.
          if (pathname.includes("/turns/")) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            return Response.json({ request_id: "turn/a", status: "running" });
          }
          if (!params.has("live"))
            return Response.json({
              events: log,
              has_more: false,
              next_cursor: log.at(-1)!.seq,
            });
          cursors.push(params.get("after")!);
          // It stays open, as the runner's own streams do. The one that fell behind says no more.
          const rest = [
            logged(200, "assistant.message", { text: "later" }),
            logged(210, "run.completed"),
          ];
          const start = (stream: ReadableStreamDefaultController<Uint8Array>) => {
            if (cursors.length > 1)
              for (const event of rest)
                stream.enqueue(new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\n"));
          };
          return new Response(new ReadableStream({ start }), {
            headers: { "content-type": "text/event-stream" },
          });
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.effect(
    "a message that ends while a check gives up the turn before it leaves no stale status",
    () => {
      const next = (seq: number, type: string, payload?: object) => ({
        ...logged(seq, type, payload),
        request_id: "turn/b",
      });
      const rows = [
        logged(1, "input.accepted", { kind: "prompt", input: "test" }),
        logged(2, "run.started"),
        next(3, "input.accepted", { kind: "prompt", input: "again" }),
      ];
      let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
      let crashed = false;
      const statuses: unknown[] = [];
      return Effect.gen(function* () {
        yield* (yield* Notes)
          .get("one")
          .events({ after: 2 })
          .pipe(
            Stream.filter((event) => event.type === "status"),
            Stream.runForEach((event) => Effect.sync(() => statuses.push(event))),
            Effect.forkChild,
          );
        yield* wait;
        crashed = true;
        yield* TestClock.adjust("30 seconds");
        yield* wait;
        expect(statuses.at(-1)).toMatchObject({
          status: "idle",
          stopReason: "end_turn",
          queued: [],
        });
      }).pipe(
        Effect.provide(
          client(
            async (request) => {
              const { pathname, searchParams } = new URL(request.url);
              if (searchParams.has("live"))
                return new Response(
                  new ReadableStream({ start: (stream) => void (feed = stream) }),
                  {
                    headers: { "content-type": "text/event-stream" },
                  },
                );
              if (!pathname.includes("/turns/"))
                return Response.json({ events: rows, has_more: false, next_cursor: 3 });
              if (!crashed) return Response.json({ request_id: "turn/a", status: "running" });
              if (pathname.endsWith("a"))
                return Response.json({ request_id: "turn/a", status: "failed", ok: false });
              // The message runs and ends while its report is on the way.
              for (const event of [next(4, "run.started"), next(5, "run.completed")])
                feed!.enqueue(new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\n"));
              await new Promise((resolve) => setTimeout(resolve, 50));
              return Response.json({ request_id: "turn/b", status: "completed", ok: {} });
            },
            undefined,
            () => ({ position: { id: "one", seq: 3 }, rows }),
          ),
        ),
        Effect.provide(TestClock.layer()),
      );
    },
  );
  test.effect("a draft keeps its start when a check opens the live feed again", () => {
    const encoder = new TextEncoder();
    const text = "a long answer";
    const draft = (offset: number) => {
      const { seq: _, ...event } = logged(0, "assistant.delta", {
        item_id: "m",
        text: text.slice(offset),
        offset,
      });
      return encoder.encode("event: live\ndata: " + JSON.stringify(event) + "\n\n");
    };
    const feeds: ReadableStreamDefaultController<Uint8Array>[] = [];
    let cancelled = false;
    let log = running;
    return Effect.gen(function* () {
      let shown = "";
      yield* (yield* Notes)
        .get("one")
        .events()
        .pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (event.type === "live") shown = event.text;
            }),
          ),
          Effect.forkChild,
        );
      yield* wait;
      log = [...running, logged(180, "assistant.message", { text: "missed" })];
      yield* TestClock.adjust("30 seconds");
      yield* wait;
      expect(shown).toBe(text);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          const url = new URL(request.url);
          if (url.pathname.includes("/turns/")) {
            // The first stream delivers until the check's answer opens the next.
            const deliver = () => {
              if (cancelled) return;
              for (let frame = 0; frame < 20; frame++) feeds[0]!.enqueue(draft(7));
              setImmediate(deliver);
            };
            if (log !== running) deliver();
            return Response.json({ request_id: "turn/a", status: "running" });
          }
          if (!url.searchParams.has("live"))
            return Response.json({ events: log, has_more: false, next_cursor: 180 });
          const start = (stream: ReadableStreamDefaultController<Uint8Array>) => {
            feeds.push(stream);
            if (feeds.length > 1) stream.enqueue(draft(0));
          };
          return new Response(
            new ReadableStream({ start, cancel: () => void (cancelled = true) }),
            {
              headers: { "content-type": "text/event-stream" },
            },
          );
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.effect("a check that overlaps the live feed sends no item twice", () => {
    const encoder = new TextEncoder();
    let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
    let held: Array<object> = [
      logged(1, "input.accepted", { kind: "prompt", input: "test" }),
      logged(2, "run.started"),
    ];
    return Effect.gen(function* () {
      const read = yield* (yield* Notes)
        .get("one")
        .events({ after: 1 })
        .pipe(
          Stream.filter((event) => event.type === "item"),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
      yield* wait;
      // The first check reads both messages, and the feed delivers one of them meanwhile.
      yield* TestClock.adjust("30 seconds");
      yield* wait;
      yield* TestClock.adjust("30 seconds");
      yield* wait;
      expect(yield* Fiber.join(read)).toMatchObject([
        { seq: 2, item: { text: "live" } },
        { seq: 3, item: { text: "missed" } },
      ]);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const params = new URL(request.url).searchParams;
            if (params.has("live"))
              return new Response(new ReadableStream({ start: (stream) => void (feed = stream) }), {
                headers: { "content-type": "text/event-stream" },
              });
            if (feed && held.length === 2) {
              const live = logged(3, "assistant.message", { text: "live" });
              held = [...held, live, logged(4, "assistant.message", { text: "missed" })];
              feed.enqueue(encoder.encode("data: " + JSON.stringify(live) + "\n\n"));
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            return Response.json({ events: running, has_more: false, next_cursor: 140 });
          },
          undefined,
          () => ({ position: { id: "one", seq: held.length }, rows: held }),
        ),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.live("a follower goes on in a session object that restarted during a turn", () => {
    const cursors: string[] = [];
    const checkpoint = (ordinal: number) => ({
      ordinal,
      active: "turn/a",
      live: { text: "", tools: [] },
      outcome: {},
      pending: [],
    });
    return Effect.gen(function* () {
      const items = yield* (yield* Notes)
        .get("one")
        .events()
        .pipe(
          Stream.filter((event) => event.type === "item"),
          Stream.take(3),
          Stream.runCollect,
          Effect.timeout("30 seconds"),
        );
      // The log did not hold "first" yet when the object lost it.
      expect(items).toMatchObject([
        { seq: 1, item: { text: "test" } },
        { seq: 2, item: { text: "first" } },
        { seq: 3, item: { text: "second" } },
      ]);
      expect(cursors).toEqual(["40", "0"]);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const params = new URL(request.url).searchParams;
            if (params.has("history"))
              return Response.json({
                checkpoint: checkpoint(1),
                entries: params.has("after", "0")
                  ? [{ seq: 1, item: { type: "user", text: "test" } }]
                  : [],
                completed: [],
                steers: [],
                feed: cursors.length ? { id: "new", seq: 7 } : { id: "old", seq: 40 },
              });
            if (!params.has("live"))
              return Response.json({ request_id: "turn/a", status: "running" });
            cursors.push(params.get("after")!);
            const [seq, text] = cursors.length === 1 ? [41, "first"] : [7, "second"];
            return sse(
              "data: " + JSON.stringify(logged(seq, "assistant.message", { text })) + "\n\n",
            );
          },
          ["claude-haiku-5-5"],
        ),
      ),
    );
  });
  test.effect("a follower that opened its stream on a restarted object gets no item twice", () => {
    const encoder = new TextEncoder();
    const cursors: string[] = [];
    const first = logged(41, "assistant.message", { text: "first" });
    const second = logged(42, "assistant.message", { text: "second" });
    return Effect.gen(function* () {
      const read = yield* (yield* Notes)
        .get("one")
        .events()
        .pipe(
          Stream.filter((event) => event.type === "item"),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkChild,
        );
      yield* wait;
      // The check finds another object than the one the first snapshot came from.
      yield* TestClock.adjust("30 seconds");
      expect(yield* Fiber.join(read)).toMatchObject([
        { seq: 1, item: { text: "test" } },
        { seq: 2, item: { text: "first" } },
        { seq: 3, item: { text: "second" } },
      ]);
      expect(cursors).toEqual(["40", "41"]);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const url = new URL(request.url);
            if (url.pathname.includes("/turns/"))
              return Response.json({ request_id: "turn/a", status: "running" });
            if (!url.searchParams.has("live"))
              return Response.json({ events: [], has_more: false, next_cursor: 0 });
            cursors.push(url.searchParams.get("after")!);
            const events = (cursors.length === 1 ? [first] : [first, second]).filter(
              ({ seq }) => seq > Number(cursors.at(-1)),
            );
            const start = (stream: ReadableStreamDefaultController<Uint8Array>) => {
              for (const event of events)
                stream.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"));
            };
            return new Response(new ReadableStream({ start }), {
              headers: { "content-type": "text/event-stream" },
            });
          },
          undefined,
          () =>
            cursors.length === 0
              ? {
                  position: { id: "one", seq: 40 },
                  rows: [
                    logged(1, "input.accepted", { kind: "prompt", input: "test" }),
                    logged(2, "run.started"),
                  ],
                }
              : { position: { id: "two", seq: 41 }, rows: [first] },
        ),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.live("a follower misses no item when the session object lost the start of a turn", () => {
    let streams = 0;
    const read = logged(50, "assistant.message", { text: "first" });
    const answer = logged(51, "assistant.message", { text: "second" });
    return Effect.gen(function* () {
      const items = yield* (yield* Notes)
        .get("one")
        .events()
        .pipe(
          Stream.filter((event) => event.type === "item"),
          Stream.take(3),
          Stream.runCollect,
          Effect.timeout("30 seconds"),
        );
      expect(items).toMatchObject([
        { seq: 1, item: { text: "test" } },
        { seq: 2, item: { text: "first" } },
        { seq: 3, item: { text: "second" } },
      ]);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const url = new URL(request.url);
            if (url.pathname.includes("/turns/"))
              return Response.json({ request_id: "turn/a", status: "running" });
            if (!url.searchParams.has("live"))
              return Response.json({ events: [], has_more: false, next_cursor: 0 });
            if (++streams === 1) return sse("");
            const after = Number(url.searchParams.get("after"));
            return sse(
              [read, answer]
                .filter(({ seq }) => seq > after)
                .map((event) => "data: " + JSON.stringify(event) + "\n\n")
                .join(""),
            );
          },
          undefined,
          // The object restarts after the first stream, and knows only what came since.
          () =>
            streams === 0
              ? {
                  position: { id: "one", seq: 40 },
                  rows: [
                    logged(1, "input.accepted", { kind: "prompt", input: "test" }),
                    logged(2, "run.started"),
                  ],
                }
              : { position: { id: "two", seq: 51 }, rows: [read, answer] },
        ),
      ),
    );
  });
  test.live("a finished turn the log republishes changes neither items nor their order", () => {
    const next = (seq: number, type: string, payload: unknown = {}) => ({
      ...logged(seq, type, payload),
      request_id: "turn/b",
    });
    let streams = 0;
    return Effect.gen(function* () {
      const events = yield* (yield* Notes)
        .get("one")
        .events({ after: 2 })
        .pipe(
          Stream.filter((event) => event.type === "item"),
          Stream.take(2),
          Stream.runCollect,
          Effect.timeout("30 seconds"),
        );
      expect(events).toMatchObject([
        { seq: 3, item: { type: "user", text: "again" } },
        { seq: 4, item: { type: "assistant", text: "second" } },
      ]);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const url = new URL(request.url);
            if (url.pathname.endsWith("/alchemy")) {
              expect(url.searchParams.get("completed")).toBe("1");
              return Response.json({
                feed: { id: "one", seq: 190 },
                checkpoint: {
                  ordinal: 2,
                  live: { text: "", tools: [] },
                  outcome: { stopReason: "end_turn" },
                  pending: [],
                },
                entries: [],
                completed: ["turn/a"],
              });
            }
            const republished = [
              logged(200, "input.accepted", { kind: "prompt", input: "test" }),
              logged(210, "run.started"),
              logged(220, "assistant.message", { text: "ok" }),
              logged(230, "run.completed"),
            ];
            const turn = [
              next(240, "input.accepted", { kind: "prompt", input: "again" }),
              next(250, "run.started"),
              next(260, "assistant.message", { text: "second" }),
              next(270, "run.completed"),
              // Finished while it was followed, then republished as well.
              next(280, "assistant.message", { text: "second" }),
            ];
            const after = Number(url.searchParams.get("after"));
            const rest = [...republished, ...turn].filter((event) => event.seq > after);
            if (!url.searchParams.has("live"))
              return Response.json({
                events: rest,
                next_cursor: rest.at(-1)?.seq ?? after,
                has_more: false,
              });
            streams++;
            return sse(
              (streams === 1 ? republished : rest)
                .map((event) => "data: " + JSON.stringify(event) + "\n\n")
                .join(""),
            );
          },
          ["claude-haiku-5-5"],
        ),
      ),
    );
  });
  test.live(
    "late input cannot revert a running tool and offsets reset across model calls and turns",
    () => {
      const delta = logged(0, "assistant.delta", { item_id: "0", text: "hi", offset: 0 });
      const frames = [
        delta,
        logged(150, "tool.call", { tool: "read", call_id: "t", arguments: { path: "file" } }),
        logged(0, "tool.input.delta", { call_id: "t", text: "late", offset: 0 }),
        logged(155, "model.call.started"),
        delta,
        logged(160, "run.completed"),
        { ...logged(170, "run.started"), request_id: "turn/b" },
        { ...delta, request_id: "turn/b" },
      ];
      return Effect.gen(function* () {
        const session = (yield* Notes).get("one");
        const events = yield* session.events({ after: 1 }).pipe(
          Stream.filter((event) => event.type === "live"),
          Stream.take(7),
          Stream.runCollect,
          Effect.timeout("30 seconds"),
        );
        expect(events).toMatchObject([
          { text: "" },
          { text: "hi" },
          { tools: [{ status: "in_progress", input: { path: "file" } }] },
          { text: "", tools: [] },
          { text: "hi", tools: [] },
          { text: "", tools: [] },
          { text: "hi", tools: [] },
        ]);
      }).pipe(
        Effect.provide(
          client(async (request) =>
            new URL(request.url).searchParams.has("live")
              ? sse(
                  frames
                    .map(
                      (event) =>
                        (event.seq === 0 ? "event: live\n" : "") +
                        "data: " +
                        JSON.stringify(event) +
                        "\n\n",
                    )
                    .join(""),
                )
              : Response.json({ events: running, next_cursor: 140, has_more: false }),
          ),
        ),
      );
    },
  );
  test.live(
    "a fresh client interrupts only the running ID, waits for it to stop and refuses unsafe withdrawal",
    () => {
      const calls: string[] = [];
      // A turn that waited behind another is still reported as queued while it runs.
      let status = "queued";
      let stopping = 3;
      return Effect.gen(function* () {
        const session = (yield* Notes).get("one");
        yield* session.interrupt;
        expect(status).toBe("cancelled");
        yield* session.interrupt;
        yield* Effect.flip(session.withdraw("queued"));
        expect(calls).toEqual(["turns/turn%2Fa/cancel"]);
      }).pipe(
        Effect.provide(
          client(async (request) => {
            const path = new URL(request.url).pathname.split("/").slice(3).join("/");
            if (path === "events")
              return Response.json({ events: running, next_cursor: 140, has_more: false });
            if (request.method === "POST") calls.push(path);
            // The runner goes on reporting a turn it cancelled until it has let go of it.
            else if (calls.length && !--stopping) status = "cancelled";
            return Response.json({ request_id: "turn/a", status });
          }),
        ),
      );
    },
  );
  test.effect(
    "steering falls back only on explicit rejection and deletion propagates refusal",
    () => {
      const bodies: unknown[] = [];
      let allow = false;
      return Effect.gen(function* () {
        const process = yield* Notes;
        const session = process.get("one");
        yield* session.steer("hi", { requestId: "s" });
        yield* Effect.flip(session.steer("stop", { requestId: "other" }));
        expect(bodies).toMatchObject([
          { steer: true, request_id: "s" },
          { steer: false, request_id: "s" },
          { steer: true, request_id: "other" },
        ]);
        yield* Effect.flip(process.delete("one"));
        allow = true;
        yield* process.delete("one");
      }).pipe(
        Effect.provide(
          client(async (request) => {
            if (request.method === "DELETE")
              return new Response(null, { status: allow ? 204 : 403 });
            if (request.method === "GET")
              return Response.json({ events: running, next_cursor: 140, has_more: false });
            bodies.push(await request.json());
            if (bodies.length === 2)
              return Response.json({ request_id: "queued", status: "queued" }, { status: 202 });
            return Response.json(
              {
                error:
                  bodies.length === 1
                    ? "no running turn takes steering; submit the message as a turn"
                    : "session provider is immutable",
              },
              { status: 409 },
            );
          }),
        ),
      );
    },
  );
  test.effect("controls children through the runner's subagent routes", () => {
    const summary = (agent_id: number) => ({
      agent_id,
      role: "worker",
      task: "Return the child marker.",
      parent_agent_id: null,
      status: { state: "completed", output: "child-ok" },
      reasoning_mode: "standard",
    });
    const child = (agent_id: number) => ({
      ...summary(agent_id),
      can_manage: true,
      can_message: true,
    });
    const directory = [child(1), child(2)];
    const childEvents = {
      events: [{ seq: 7, request_id: "c", created_at: 0, event: { source: "subagent" } }],
      has_more: true,
      next_cursor: 7,
    };
    const requests: string[] = [];
    let busy = 1;
    return Effect.gen(function* () {
      const kids = subagents((yield* Notes).get("one"));
      const paging = yield* kids.agentsPage({ limit: 1 }).pipe(Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(paging)).toEqual({ agents: [child(1)], next_after_agent_id: 1 });
      expect(yield* kids.agents).toEqual(directory);
      expect(yield* kids.events(1, { after: 5, limit: 1, subtree: true })).toEqual(childEvents);
      expect(yield* kids.setBudget(2, 0.25)).toEqual({ ...summary(2), budget_usd: 0.25 });

      busy = 1;
      const message = yield* kids
        .sendUserMessage(2, "work-more")
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("60 seconds");
      expect((yield* Fiber.join(message))._tag).toBe("HarnessError");
      expect(requests).toEqual([
        "GET /subagents?limit=1",
        "GET /subagents?limit=1",
        "GET /subagents?limit=100",
        "GET /subagents/1/events?after=5&limit=1&subtree=1",
        'POST /subagents/2/budget {"budget_usd":0.25}',
        'POST /subagents/2/messages {"message":"work-more"}',
      ]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          const url = new URL(request.url);
          const path = url.pathname.replace("/sessions/team-notes.v1%2Fone", "");
          const body = request.method === "POST" ? " " + (await request.text()) : "";
          requests.push(`${request.method} ${path}${url.search}${body}`);
          if (busy-- > 0) return new Response("busy", { status: 503 });
          if (path === "/subagents") {
            const after = Number(url.searchParams.get("after") ?? 0);
            const limit = Number(url.searchParams.get("limit"));
            const rest = directory.filter((agent) => agent.agent_id > after);
            const agents = rest.slice(0, limit);
            return Response.json({
              agents,
              next_after_agent_id: rest.length > limit ? (agents.at(-1)?.agent_id ?? null) : null,
            });
          }
          if (path === "/subagents/1/events") return Response.json(childEvents);
          if (path === "/subagents/2/budget")
            return Response.json({ agent: { ...summary(2), budget_usd: 0.25 } });
          return new Response("unexpected", { status: 500 });
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.effect("a runner that keeps asking for long waits is given up within a minute", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const sent = yield* (yield* Notes)
        .get("one")
        .send("hi", { requestId: "s" })
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("1 minute");
      expect((yield* Fiber.join(sent))._tag).toBe("HarnessError");
      expect(calls).toBe(3);
    }).pipe(
      Effect.provide(
        client(async () => {
          calls++;
          return new Response("busy", { status: 503, headers: { "retry-after": "30" } });
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.effect("reading a turn waits as long as a busy runner asks, and then gives up", () => {
    let reads = 0;
    return Effect.gen(function* () {
      const answer = yield* (yield* Notes)
        .get("one")
        .prompt("hi", { requestId: "s" })
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("29 seconds");
      expect(reads).toBe(1);
      yield* TestClock.adjust("1 minute");
      expect((yield* Fiber.join(answer))._tag).toBe("HarnessError");
      expect(reads).toBeLessThanOrEqual(6);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          if (request.method === "POST") return sse("");
          reads++;
          return new Response("busy", { status: 503, headers: { "retry-after": "30" } });
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.effect("starting a session of a process with one model is recorded by the runner", () => {
    const bodies: unknown[] = [];
    return Effect.gen(function* () {
      yield* (yield* Notes).start("one");
      expect(bodies).toEqual([{ op: "select", model: "claude-haiku-5-5" }]);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            bodies.push(await request.json());
            return Response.json({ result: { model: "claude-haiku-5-5", bound: false } });
          },
          ["claude-haiku-5-5"],
        ),
      ),
    );
  });
  test.effect("an update writes to the session it read, and fails once that is replaced", () => {
    class Count extends AI.ThreadState("count", { schema: Schema.Number, initial: 0 }) {}
    const bodies: Array<{ op: string }> = [];
    let live = "first";
    return Effect.gen(function* () {
      const count = (yield* Notes).get("one").state(Count);
      const failed = yield* Effect.flip(
        count.update((n) => {
          live = "second";
          return n + 1;
        }),
      );
      expect(failed._tag).toBe("HarnessError");
      expect(bodies).toEqual([
        { op: "get", name: "count" },
        { op: "swap", name: "count", value: "1" },
      ]);
      // The next operation starts over, on the session that has the key now.
      expect(yield* count.update((n) => n + 1)).toBe(1);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const body = (await request.json()) as { op: string };
            bodies.push(body);
            const meant = request.headers.get("alchemy-session-generation");
            if (meant !== null && meant !== live)
              return Response.json({ error: "session deleted" }, { status: 410 });
            return Response.json({
              generation: live,
              ...(body.op === "swap" ? { result: true } : {}),
            });
          },
          ["claude-haiku-5-5"],
        ),
      ),
    );
  });
  test.live("a follower ends when another session takes its key, and reads nothing of it", () => {
    let live = "first";
    let refusals = 0;
    return Effect.gen(function* () {
      const seen: string[] = [];
      const error = yield* (yield* Notes)
        .get("one")
        .events()
        .pipe(
          Stream.runForEach((event) => Effect.sync(() => seen.push(event.type))),
          Effect.flip,
          Effect.timeout("10 seconds"),
        );
      expect(error.cause).toMatchObject({ _tag: "SessionDeleted" });
      expect(seen).toEqual(["status", "live"]);
      expect(refusals).toBeGreaterThan(0);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const meant = request.headers.get("alchemy-session-generation");
            if (meant !== null && meant !== live) {
              refusals++;
              return Response.json({ error: "session deleted" }, { status: 410 });
            }
            const { searchParams } = new URL(request.url);
            if (searchParams.has("history"))
              return Response.json({ entries: [], feed: { id: "one", seq: 0 }, generation: live });
            if (searchParams.has("live")) {
              live = "second";
              return sse("");
            }
            // What the session that took the key says.
            return Response.json({ events: running, next_cursor: 140, has_more: false });
          },
          ["claude-haiku-5-5"],
        ),
      ),
    );
  });
  test.effect("a request ID the runner would change or not find again is sent nowhere", () => {
    let requests = 0;
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      for (const requestId of ["job ", "\njob", " ", "", ".", ".."])
        for (const deliver of [session.send, session.steer, session.prompt])
          expect((yield* Effect.flip(deliver("hi", { requestId }))).message).toContain(
            "as a request ID",
          );
      expect(requests).toBe(0);
    }).pipe(
      Effect.provide(
        client(async () => {
          requests++;
          return Response.json({ request_id: "job", status: "completed", ok: { message: "ok" } });
        }),
      ),
    );
  });
  test.effect("a socket is refused when its session is replaced while it finds its place", () => {
    let live = "first";
    const pages: Array<string | null> = [];
    return Effect.gen(function* () {
      const refused = yield* (yield* Notes)
        .get("one")
        .serve(
          HttpServerRequest.fromWeb(
            new Request("https://notes/one?tail=3", { headers: { upgrade: "websocket" } }),
          ),
          { allow: ["send"] },
        )
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ cause: { _tag: "SessionDeleted" } });
      expect(pages).toEqual(["first", "first"]);
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const meant = request.headers.get("alchemy-session-generation");
            const tail = new URL(request.url).searchParams.get("order") === "desc";
            if (tail) pages.push(meant);
            if (meant !== null && meant !== live)
              return Response.json({ error: "session deleted" }, { status: 410 });
            const page = { entries: [], generation: live };
            if (!tail) return Response.json(page);
            live = "second";
            const item = { type: "user", text: "hi" };
            return Response.json({ ...page, entries: [{ seq: 9, item }], next: 9 });
          },
          ["claude-haiku-5-5"],
        ),
      ),
    );
  });
  test.effect(
    "a socket whose follower is reconnecting sends nothing to the session that took its key",
    () => {
      let live = "first";
      const turns: unknown[] = [];
      const replies: Array<{ id: string; error?: string }> = [];
      const reconnecting = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      const server = fakeSocket({
        send(text) {
          const frame = JSON.parse(text);
          if (frame.type === "reply" && replies.push(frame) === 2) answered.resolve();
        },
      });
      return Effect.gen(function* () {
        yield* accepting(server);
        yield* (yield* Notes)
          .get("one")
          .serve(
            HttpServerRequest.fromWeb(
              new Request("https://notes/one", { headers: { upgrade: "websocket" } }),
            ),
            { allow: ["send", "interrupt"] },
          );
        yield* Effect.promise(() => reconnecting.promise);
        // The clock stands still, so the follower stays between its attempts.
        for (const command of [
          { type: "send", id: "1", text: "late" },
          { type: "interrupt", id: "2" },
        ])
          server.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(command) }));
        yield* Effect.promise(() => answered.promise);
        expect(replies).toMatchObject([
          { id: "1", error: "Session was deleted" },
          { id: "2", error: "Session was deleted" },
        ]);
        expect(turns).toEqual([]);
        server.dispatchEvent(new Event("close"));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          client(
            async (request) => {
              const meant = request.headers.get("alchemy-session-generation");
              if (meant !== null && meant !== live)
                return Response.json({ error: "session deleted" }, { status: 410 });
              const url = new URL(request.url);
              if (url.searchParams.has("history"))
                return Response.json({
                  entries: [],
                  feed: { id: "one", seq: 0 },
                  generation: live,
                });
              if (url.searchParams.has("live")) {
                live = "second";
                reconnecting.resolve();
                return sse("");
              }
              if (url.pathname.endsWith("/alchemy"))
                return Response.json({
                  generation: live,
                  result: { model: "claude-haiku-5-5", bound: false },
                });
              turns.push(await request.json());
              return Response.json({ request_id: "s", status: "queued" }, { status: 202 });
            },
            ["claude-haiku-5-5"],
          ),
        ),
        Effect.provide(TestClock.layer()),
      );
    },
    { exclusive: true, timeout: 10_000 },
  );
  test.effect(
    "a socket opened before its session was started sends nothing to one started later",
    () => {
      let reads = 0;
      const turns: unknown[] = [];
      const closed: number[] = [];
      const ended = Promise.withResolvers<void>();
      const server = fakeSocket({
        // A command that is answered was run.
        send: (text) => void (JSON.parse(text).type === "reply" && ended.resolve()),
        close(code) {
          closed.push(code);
          ended.resolve();
        },
      });
      return Effect.gen(function* () {
        yield* accepting(server);
        yield* (yield* Notes)
          .get("one")
          .serve(
            HttpServerRequest.fromWeb(
              new Request("https://notes/one", { headers: { upgrade: "websocket" } }),
            ),
            { allow: ["send"] },
          );
        const command = { type: "send", id: "1", text: "late" };
        server.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(command) }));
        yield* Effect.promise(() => ended.promise);
        expect(turns).toEqual([]);
        expect(closed[0]).toBe(1011);
        server.dispatchEvent(new Event("close"));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          client(
            async (request) => {
              const url = new URL(request.url);
              if (url.searchParams.has("history"))
                return reads++ === 0
                  ? Response.json({ error: "never started" }, { status: 412 })
                  : Response.json({ entries: [], generation: "first" });
              if (url.searchParams.has("live")) return sse("");
              if (url.pathname.endsWith("/alchemy"))
                return Response.json({
                  generation: "first",
                  result: { model: "claude-haiku-5-5", bound: false },
                });
              turns.push(await request.json());
              return Response.json({ request_id: "s", status: "queued" }, { status: 202 });
            },
            ["claude-haiku-5-5"],
          ),
        ),
        Effect.provide(TestClock.layer()),
      );
    },
    { exclusive: true, timeout: 10_000 },
  );
  test.effect("a turn names no model on a session whose first turn named none", () => {
    const turns: Array<{ model?: string }> = [];
    return Effect.gen(function* () {
      yield* (yield* Notes).get("one").send("hi", { requestId: "s" });
      expect(turns).toHaveLength(1);
      expect(turns[0]).not.toHaveProperty("model");
    }).pipe(
      Effect.provide(
        client(
          async (request) => {
            const body = (await request.json()) as { op?: string; model?: string };
            if (body.op === "select")
              return Response.json({ result: { model: body.model, bound: true, implicit: true } });
            turns.push(body);
            return Response.json({ request_id: "s", status: "queued" }, { status: 202 });
          },
          ["claude-haiku-5-5"],
        ),
      ),
    );
  });
  test.effect("a steer the session was already given is not sent again", () => {
    const bodies: Array<{ steer?: boolean; request_id: string }> = [];
    const read = logged(150, "input.accepted", { kind: "steer", request_id: "s", input: "hi" });
    const page = (events: unknown[]) =>
      Response.json({ events, next_cursor: 200, has_more: false });
    const ended = [...running, read, logged(160, "run.completed", { status: "completed" })];
    let pages: Response[] = [];
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      // Its turn has ended, or it was that turn.
      for (const requestId of ["s", "turn/a"]) {
        pages = [page(ended)];
        yield* session.steer("hi", { requestId });
      }
      expect(bodies).toEqual([]);
      // Its turn read it and ended after this attempt looked.
      pages = [page(running), page(ended)];
      yield* session.steer("hi", { requestId: "s" });
      expect(bodies).toMatchObject([{ steer: true, request_id: "s" }]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          if (request.url.includes("/turns/")) return Response.json({ status: "running" });
          if (request.method === "GET")
            return pages.shift() ?? new Response("unexpected", { status: 500 });
          bodies.push((await request.json()) as (typeof bodies)[number]);
          return Response.json(
            { error: "no running turn takes steering; submit the message as a turn" },
            { status: 409 },
          );
        }),
      ),
    );
  });
  test.effect("a steer sent again as a turn retries a busy runner and stops on a refusal", () => {
    const bodies: Array<{ steer?: boolean }> = [];
    let fallback: Response[] = [];
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      fallback = [
        new Response("busy", { status: 503 }),
        Response.json({ request_id: "s", status: "queued" }, { status: 202 }),
      ];
      const steered = yield* session.steer("hi", { requestId: "s" }).pipe(Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(steered);
      expect(bodies.map((body) => body.steer)).toEqual([true, false, false]);

      bodies.length = 0;
      fallback = [Response.json({ error: "session provider is immutable" }, { status: 409 })];
      const refused = yield* session
        .steer("hi", { requestId: "t" })
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("60 seconds");
      expect((yield* Fiber.join(refused))._tag).toBe("HarnessError");
      expect(bodies.map((body) => body.steer)).toEqual([true, false]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          if (request.method === "GET")
            return Response.json({ events: running, next_cursor: 140, has_more: false });
          const body = (await request.json()) as { steer?: boolean };
          bodies.push(body);
          if (body.steer)
            return Response.json(
              { error: "no running turn takes steering; submit the message as a turn" },
              { status: 409 },
            );
          return fallback.shift() ?? new Response("unexpected", { status: 500 });
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  // The second is what the runner stores when a session keeps crashing.
  for (const [ended, stored, reason] of [
    ["cancelled", { status: "cancelled" }, "cancelled"],
    [
      "crashed",
      { status: "failed", ok: false, error: { code: "crash_loop", message: "gave up" } },
      'Turn turn/a failed: {"code":"crash_loop","message":"gave up"}',
    ],
  ] as const)
    test.effect(`a ${ended} turn ends the prompt while its response stream is still open`, () => {
      const methods: string[] = [];
      return Effect.gen(function* () {
        const session = (yield* Notes).get("one");
        const reply = yield* session
          .prompt("hold", { requestId: "turn/a" })
          .pipe(Effect.flip, Effect.timeout("12 seconds"), Effect.forkChild);
        yield* TestClock.adjust("13 seconds");
        const failure = yield* Fiber.join(reply);
        expect(failure.message).toContain(reason);
        expect(methods).toEqual(["POST", "GET"]);
      }).pipe(
        Effect.provide(
          client(async (request) => {
            methods.push(request.method);
            if (request.method === "POST")
              return new Response(new ReadableStream(), {
                headers: { "content-type": "text/event-stream" },
              });
            expect(new URL(request.url).pathname).toBe(
              "/sessions/team-notes.v1%2Fone/turns/turn%2Fa",
            );
            return Response.json({ request_id: "turn/a", ...stored });
          }),
        ),
        Effect.provide(TestClock.layer()),
      );
    });
  test.effect("a session whose turn the runner gave up is not working, read or followed", () => {
    const report = {
      status: "failed",
      ok: false,
      error: { code: "crash_loop", message: "gave up" },
    };
    const error = JSON.stringify(report.error);
    const waiting = {
      ...logged(150, "input.accepted", { kind: "prompt", input: "next" }),
      request_id: "turn/b",
    };
    const later = [
      logged(160, "input.accepted", { kind: "prompt", input: "later" }),
      logged(170, "run.started"),
      logged(180, "run.completed"),
    ].map((event) => ({ ...event, request_id: "turn/c" }));
    let events: unknown[] = [];
    let lost: string[] = [];
    let streams = 0;
    let asked: string[] = [];
    const statuses = (count: number) =>
      Effect.flatMap(Notes, (notes) =>
        notes
          .get("one")
          .events({ after: 9 })
          .pipe(
            Stream.filter((event) => event.type === "status"),
            Stream.take(count),
            Stream.runCollect,
            Effect.timeout("60 seconds"),
          ),
      );
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      const ended = { status: "idle", stopReason: "error", error, queued: [] };
      events = [...running, waiting];
      expect(yield* session.status).toMatchObject({
        status: "working",
        queued: [{ id: "turn/b" }],
      });
      // The turn that ran, and the message behind it.
      lost = ["turn/a", "turn/b"];
      expect(yield* session.status).toEqual(ended);
      expect(yield* statuses(1)).toMatchObject([ended]);
      // Only a message was waiting.
      events = [waiting];
      expect(yield* session.status).toEqual(ended);
      // A turn that ran afterwards decides how the session ended.
      events = [waiting, ...later];
      expect(yield* session.status).toEqual({ status: "idle", stopReason: "end_turn", queued: [] });
      // One given up while it is followed. The stream stays open, or closes with the runner.
      events = running;
      for (const closes of [false, true]) {
        lost = [];
        streams = closes ? 1 : 2;
        const seen = yield* Effect.forkChild(statuses(2));
        yield* TestClock.adjust("5 seconds");
        lost = ["turn/a"];
        yield* TestClock.adjust("31 seconds");
        expect(yield* Fiber.join(seen)).toMatchObject([{ status: "working" }, ended]);
      }
      // A finished session has nothing to ask for.
      events = later;
      asked = [];
      expect((yield* session.status).status).toBe("idle");
      expect(asked).toEqual([]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          const url = new URL(request.url);
          const turn = /\/turns\/(.+)$/.exec(url.pathname)?.[1];
          if (turn) {
            const request_id = decodeURIComponent(turn);
            asked.push(request_id);
            return Response.json(
              lost.includes(request_id)
                ? { request_id, ...report }
                : { request_id, status: "running" },
            );
          }
          if (url.searchParams.has("live"))
            return streams++ === 1
              ? sse(": closing\n\n")
              : new Response(new ReadableStream(), {
                  headers: { "content-type": "text/event-stream" },
                });
          const after = Number(url.searchParams.get("after") ?? 0);
          return Response.json({
            events: (events as { seq: number }[]).filter(({ seq }) => seq > after),
            next_cursor: 200,
            has_more: false,
          });
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.effect("a streamed prompt takes its answer from the stream without reading it again", () => {
    const methods: string[] = [];
    const frame = (event: { request_id: string }, name?: string) =>
      (name ? `event: ${name}\n` : "") + `data: ${JSON.stringify(event)}\n\n`;
    const result = (request_id: string, event: object) => ({
      seq: 200,
      request_id,
      created_at: 0,
      event: { type: "result", ...event },
    });
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      expect(yield* session.prompt("test", { requestId: "a" })).toEqual({ text: "done" });
      const failed = yield* Effect.flip(session.prompt("test", { requestId: "b" }));
      expect(failed.message).toBe('Turn b failed: {"code":"refused"}');
      expect(methods).toEqual(["POST", "POST"]);
      // The runner failed to store the turn after it sent the result.
      const unstored = yield* Effect.flip(session.prompt("test", { requestId: "c" }));
      expect(unstored.message).toContain("the stream failed");
      expect(methods).toEqual(["POST", "POST", "POST"]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          methods.push(request.method);
          const { request_id } = (await request.json()) as { request_id: string };
          const { seq: _, ...live } = { ...running[1]!, request_id };
          return sse(
            frame(live, "live") +
              frame({ ...running[1]!, request_id }) +
              frame(result("other", { status: "completed", ok: { message: "not mine" } })) +
              frame(
                result(
                  request_id,
                  request_id === "b"
                    ? { status: "failed", error: { code: "refused" } }
                    : { status: "completed", ok: { message: "done" } },
                ),
              ) +
              (request_id === "c" ? `event: error\ndata: {"status":500}\n\n` : ""),
          );
        }),
      ),
    );
  });
  test.effect("a prompt whose session moves to another runner is resumed by its request ID", () => {
    const ids: string[] = [];
    return Effect.gen(function* () {
      const session = (yield* Notes).get("one");
      const answer = yield* session.prompt("test", { requestId: "a" }).pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(answer)).toEqual({ text: "done" });
      expect(ids).toEqual(["a", "a"]);
    }).pipe(
      Effect.provide(
        client(async (request) => {
          const { request_id } = (await request.json()) as { request_id: string };
          ids.push(request_id);
          // As the deployed runner sends it: the 409 is inside the frame.
          const moved = {
            body: JSON.stringify({ code: "lease_moved", request_id }),
            code: "lease_moved",
            status: 409,
          };
          const result = { type: "result", status: "completed", ok: { message: "done" } };
          return sse(
            ids.length === 1
              ? `event: error\ndata: ${JSON.stringify(moved)}\n\n`
              : `data: ${JSON.stringify({ seq: 200, request_id, created_at: 0, event: result })}\n\n`,
          );
        }),
      ),
      Effect.provide(TestClock.layer()),
    );
  });
  test.effect(
    "a streamed prompt reads the persisted answer even when replay emits no frames",
    () => {
      const methods: string[] = [];
      return Effect.gen(function* () {
        expect(yield* (yield* Notes).get("one").prompt("test", { requestId: "a" })).toEqual({
          text: "done",
        });
        expect(methods).toEqual(["POST text/event-stream", "GET application/json"]);
      }).pipe(
        Effect.provide(
          client(async (request) => {
            methods.push(request.method + " " + (request.headers.get("accept") ?? "any"));
            return request.method === "POST"
              ? sse("")
              : Response.json({ request_id: "a", status: "completed", ok: { message: "done" } });
          }),
        ),
      );
    },
  );
});

describe("AgentSessions", { tags: ["unit", "provider:nanocode"] }, () => {
  class Fast extends AI.Model<Fast>()("claude-haiku-5-5") {}
  const options = {
    main: import.meta.url,
    provider: "claude" as const,
    model: Fast,
    token: Redacted.make("test"),
  };
  const notes = Notes.toLayer({ description: "Notes" });
  test.effect("keeps a partial workspace private and requires one policy per model ID", () =>
    Effect.sync(() => {
      class Other extends AI.Model<Other>()("claude-haiku-5-5") {}
      const reader = AgentSessions("Notes", notes`Use ${AI.Read}.`, options, Layer.empty);
      expect(reader.declaration?.nativeWorkspace).toBe(false);
      expect(() =>
        AgentSessions(
          "Notes",
          notes`Use ${AI.Read} and ${AI.CodeMode(AI.Grep)}.`,
          options,
          Layer.empty,
        ),
      ).toThrow("whole session");
      expect(() =>
        AgentSessions(
          "Notes",
          notes`Read.`,
          { ...options, mcp: { hidden: Worker.ref("Hidden") } },
          Layer.empty,
        ),
      ).toThrow("Undeclared MCP server: hidden");
      expect(() => AgentSessions("Notes", notes`Use ${Other}.`, options, Layer.empty)).toThrow(
        "Conflicting Nanocode model",
      );
      expect(() =>
        AgentSessions(
          "Notes",
          notes`Use ${AI.CodingTools}.`,
          { ...options, workspace: false },
          Layer.empty,
        ),
      ).toThrow("AI.CodingTools");
      const declared = AgentSessions(
        "Notes",
        notes`Use ${AI.CodeMode(AI.CodingTools)} on ${Fast}.`,
        options,
        Layer.empty,
      );
      expect(declared.definitions).toEqual([]);
    }),
  );

  test.effect("a Domain command counts as a tool when choosing Code Mode", () =>
    Effect.sync(() => {
      class Noted extends Domain.Event("Noted", { text: Schema.String }) {}
      class Note extends Domain.Command("Note", {
        input: { id: Schema.String, text: Schema.String },
        events: [Noted],
        rejects: [],
      }) {}
      class Pad extends Domain.Aggregate("Pad", {
        id: Schema.String,
        state: Schema.Struct({ notes: Schema.Number }),
        initial: { notes: 0 },
        commands: [Note],
        keyOf: (command) => command.id,
        decide: { Note: (_, command) => [new Noted({ text: command.text })] },
        evolve: { Noted: (pad) => ({ notes: pad.notes + 1 }) },
      }) {}
      class Pads extends Domain.Model("Pads", { aggregates: [Pad] }) {}
      expect(hostTools([Pads.Note])).toMatchObject({ codeMode: false, mixed: false });
      expect(hostTools([AI.CodeMode(Pads.Note)])).toMatchObject({ codeMode: true, mixed: false });
      expect(hostTools([AI.CodeMode(Pads.Note), AI.Read]).mixed).toBe(true);
      expect(hostTools([AI.CodeMode(AI.Read), AI.ToolGroup(Pads.Note)]).mixed).toBe(true);
    }),
  );

  test.effect(
    "prompt waits for the configured deadline when a queued turn needs more polls",
    () => {
      let polls = 0;
      return Effect.gen(function* () {
        const notes = yield* Notes;
        const pending = yield* notes
          .get("slow")
          .prompt("hello", { requestId: "queued" })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("45 seconds");
        expect(yield* Fiber.join(pending)).toEqual({ text: "finished" });
      }).pipe(
        Effect.provide(
          client(async (request) =>
            request.method === "POST"
              ? Response.json({ request_id: "queued", status: "queued" }, { status: 202 })
              : Response.json(
                  ++polls < 11
                    ? { request_id: "queued", status: "running" }
                    : { request_id: "queued", status: "completed", ok: { message: "finished" } },
                ),
          ),
        ),
        Effect.provide(TestClock.layer()),
      );
    },
  );

  test.effect("an outdated session is not reported as one never started", () =>
    Effect.gen(function* () {
      const failure = (status: number, text: string) =>
        Effect.gen(function* () {
          return yield* Effect.flip((yield* Notes).get("old").history());
        }).pipe(Effect.provide(client(async () => new Response(text, { status }))));
      const outdated = yield* failure(409, "Delete it and start it again.");
      expect(outdated).toMatchObject({ _tag: "HarnessError" });
      expect(outdated.message).toContain("Delete it and start it again.");
    }),
  );
});
