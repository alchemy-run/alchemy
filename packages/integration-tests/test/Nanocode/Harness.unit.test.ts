import * as AI from "@alchemy.run/ai";
import { storedAs } from "@alchemy.run/ai/Process";
import {
  Harness,
  HarnessLive,
  Models,
  harness,
  type SessionMetric,
  open,
  Contracts,
  Storage,
} from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { test, expect, describe } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { make as RequestContext } from "alchemy/RequestContext";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { base64ToBytes } from "alchemy/Util/base64";
import { AiError, LanguageModel, type Prompt, Response } from "effect/ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as Stream from "effect/Stream";
import { Notes, Canned, cannedLive } from "./fixtures/Notes.ts";
import { report, reportBase64 } from "./fixtures/Pdf.ts";
import { intercepted } from "./fixtures/Storage.ts";
import { Vision, vision, draw, pixel, usage } from "./fixtures/Vision.ts";

const layer = (path: string, wait: Effect.Effect<void> = Effect.void) =>
  Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
    Layer.provideMerge(Layer.mergeAll(cannedLive(wait), SqliteStorage(path))),
  );
const png = { mediaType: "image/png", data: base64ToBytes(pixel) } as const;
const pdf = { mediaType: "application/pdf", data: report, fileName: "q3.pdf" } as const;
const large = new Uint8Array(20 * 1024 * 1024 + 1);
large.set(report);
const largePdf = { mediaType: "application/pdf", data: large } as const;

class Owner extends RequestContext<Owner>()("Test/Owner", Schema.String) {}
class Desk extends AI.Process<Desk>()("OwnedDesk", { as: [Owner] }) {}
/** Holds a write of `Visits` back before it reaches the store. */
let encoding: Effect.Effect<void> = Effect.void;
class Visits extends AI.ThreadState("visits", {
  schema: Schema.Number.pipe(
    Schema.decodeTo(Schema.Number, {
      decode: SchemaGetter.passthrough(),
      encode: SchemaGetter.transformEffect((seen: number) =>
        Effect.as(
          Effect.suspend(() => encoding),
          seen,
        ),
      ),
    }),
  ),
  initial: 0,
}) {}
/** Who a session of the desk acts as. */
const ownerOf = (key: string) =>
  Effect.gen(function* () {
    const { values } = yield* (yield* AI.Harness).open;
    return yield* storedAs(values, "OwnedDesk/" + key);
  });

describe("Nanocode", { tags: ["unit", "provider:nanocode"] }, () => {
  test.live("a session and who it acts as are stored, and removed, together", () =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
      let refused: string | undefined;
      /** Holds the next read or write of a state or a session's row back until `resume`. */
      let held:
        | { on: string; reached: Deferred.Deferred<void>; resume: Promise<unknown> }
        | undefined;
      let removable = true;
      const live = Desk.toLayer({ description: "Greet." })`Greet.`.pipe(
        Layer.provideMerge(
          Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom),
        ),
        Layer.provideMerge(
          Layer.mergeAll(
            cannedLive(Effect.void),
            Layer.succeed(AI.Sandboxes, {
              open: () => Effect.die("No sandbox tools"),
              suspend: () => Effect.void,
              remove: () =>
                removable ? Effect.void : Effect.fail(new Error("sandbox unavailable")),
            }),
            Layer.succeed(Storage, {
              ...storage,
              sql: {
                ...host,
                transaction: (kind, op, statements, ...rest) => {
                  if (
                    refused !== undefined &&
                    statements.some(([query, ...params]) =>
                      query.startsWith("SELECT") ? false : params.includes(refused!),
                    )
                  )
                    throw new Error("storage unavailable");
                  const write = () => host.transaction(kind, op, statements, ...rest);
                  if (
                    held === undefined ||
                    !statements.some(
                      ([query, key]) =>
                        query.startsWith(held!.on) && /^(state|session):/.test(String(key)),
                    )
                  )
                    return write();
                  const { reached, resume } = held;
                  held = undefined;
                  Deferred.doneUnsafe(reached, Effect.void);
                  return resume.then(write);
                },
              },
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const desk = yield* Desk;
        const owner = (name: string) => ({ as: Owner.context(name) });

        refused = "as:OwnedDesk/one";
        expect((yield* Effect.flip(desk.start("one", owner("ada")))).message).toContain(
          "storage unavailable",
        );
        refused = undefined;
        yield* desk.start("one", owner("ada"));
        expect(yield* ownerOf("one")).toEqual({ "Test/Owner": "ada" });

        yield* Effect.all([desk.start("two", owner("ada")), desk.start("two", owner("grace"))], {
          concurrency: "unbounded",
        });
        expect(yield* ownerOf("two")).toEqual({ "Test/Owner": "ada" });

        const visits = desk.get("one").state(Visits);
        yield* visits.set(3);
        removable = false;
        expect((yield* Effect.flip(desk.delete("one"))).message).toContain("sandbox unavailable");
        expect(yield* ownerOf("one")).toEqual({ "Test/Owner": "ada" });
        expect(yield* visits).toBe(3);
        removable = true;
        yield* desk.delete("one");
        expect(yield* ownerOf("one")).toBeUndefined();
        yield* desk.start("one", owner("grace"));
        expect(yield* ownerOf("one")).toEqual({ "Test/Owner": "grace" });
        expect(yield* visits).toBe(0);

        // A change that is still under way when its session is deleted doesn't reach the next one.
        for (const change of ["encode", "write", "update"] as const) {
          const reached = yield* Deferred.make<void>();
          let resume!: (value?: unknown) => void;
          const resumed = new Promise((resolve) => (resume = resolve));
          const hold = (on: string) => (held = { on, reached, resume: resumed });
          const late = yield* Effect.forkChild(
            change === "encode"
              ? // Held before it first reads or writes the store.
                Effect.suspend(() => {
                  encoding = Effect.andThen(
                    Deferred.succeed(reached, undefined),
                    Effect.promise(() => resumed),
                  );
                  return visits.set(7);
                })
              : change === "write"
                ? Effect.suspend(() => (hold("INSERT"), visits.set(7)))
                : // Held after it read the value, before it stores the next.
                  visits.update((seen) => (hold("SELECT"), seen + 7)),
          );
          yield* Deferred.await(reached);
          yield* desk.delete("one");
          yield* desk.start("one", owner(change));
          resume();
          yield* Fiber.join(late);
          encoding = Effect.void;
          expect(yield* visits).toBe(0);
        }
      }).pipe(Effect.provide(live));
    }).pipe(Effect.provide(SqliteStorage(":memory:"))),
  );

  for (const [name, options, attachment, detail] of [
    ["an image for a model without images", {}, png, "does not accept images"],
    ["a PDF for a model without pdfs", { images: true }, pdf, "does not accept PDFs"],
    [
      "a PDF too large for the model without a workspace",
      { pdfs: true },
      largePdf,
      "without a workspace",
    ],
  ] as const)
    test.live(`refuses ${name}`, () => {
      let rounds = 0;
      const live = Layer.mergeAll(
        HarnessLive,
        RuntimeContext.phantom,
        vision((request) => {
          rounds++;
          return draw(request);
        }, options),
      ).pipe(Layer.provide(SqliteStorage(":memory:")));
      return Effect.gen(function* () {
        const session = (yield* Harness({ models: [Vision] })).session("attachments");
        const failure = yield* Effect.flip(
          session.prompt("Describe it.", { attachments: [attachment] }),
        );
        expect(failure.cause).toMatchObject({
          _tag: "UnsupportedAttachment",
          mediaType: attachment.mediaType,
          model: Vision.modelName,
        });
        expect(failure.message).toContain(detail);
        expect(rounds).toBe(0);
      }).pipe(Effect.provide(live));
    });

  test.live("sends a PDF to a model with pdfs whole, without a workspace", () => {
    const prompts: Prompt.Prompt[] = [];
    const live = Layer.mergeAll(
      HarnessLive,
      RuntimeContext.phantom,
      vision(
        (request) => {
          prompts.push(request.prompt);
          return draw(request);
        },
        { pdfs: true },
      ),
    ).pipe(Layer.provide(SqliteStorage(":memory:")));
    return Effect.gen(function* () {
      const session = (yield* Harness({ models: [Vision] })).session("attachments");
      yield* session.prompt("Describe it.", { attachments: [pdf] });
      const files = prompts[0]!.content.flatMap((message) =>
        message.role === "user" ? message.content.filter((part) => part.type === "file") : [],
      );
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({
        mediaType: "application/pdf",
        fileName: "q3.pdf",
        data: reportBase64,
      });
    }).pipe(Effect.provide(live));
  });

  test.live(
    "a checkpoint failure stays paused across readers until an explicit retry",
    () =>
      Effect.gen(function* () {
        const storage = yield* Storage;
        const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
        let fail = true;
        let opens = 0;
        let dispatches = 0;
        const live = Layer.mergeAll(
          HarnessLive,
          AI.DefaultModel(Canned),
          RuntimeContext.phantom,
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              cannedLive(
                Effect.sync(() => {
                  dispatches++;
                }),
              ),
              Layer.succeed(Storage, {
                module: () => {
                  opens++;
                  return storage.module();
                },
                sql: {
                  ...host,
                  transaction: (kind, op, ...args) => {
                    if (op === "checkpoint" && fail) {
                      fail = false;
                      throw new Error("checkpoint unavailable");
                    }
                    return host.transaction(kind, op, ...args);
                  },
                },
              }),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("fault");
          const opened = yield* Deferred.make<void>();
          const seen = yield* session.events().pipe(
            Stream.tap(() => Deferred.succeed(opened, undefined)),
            Stream.takeUntil((event) => event.type === "status" && event.stopReason === "error"),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Deferred.await(opened);
          const error = yield* Effect.flip(session.prompt("first-marker", { requestId: "one" }));
          expect(error.message).toContain("checkpoint unavailable");
          // The draft a client was shown is withdrawn with the turn.
          const drafts = (yield* Fiber.join(seen)).filter((event) => event.type === "live");
          expect(drafts.some((draft) => draft.text !== "")).toBe(true);
          expect(drafts.at(-1)).toMatchObject({ text: "", tools: [] });
        }).pipe(Effect.provide(live));
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("fault");
          expect(yield* session.status).toMatchObject({ status: "idle", stopReason: "error" });
          expect(opens).toBe(1);
          const { items } = yield* session.history();
          expect(items).toMatchObject([
            { seq: 1, item: { type: "user", text: "first-marker" } },
            { seq: 2, item: { type: "assistant", text: "first-marker" } },
          ]);
          const replay = yield* session.events({ after: 1 }).pipe(
            Stream.filter((event) => event.type === "item"),
            Stream.runHead,
          );
          expect(replay).toMatchObject({ value: items[1] });
          expect(dispatches).toBe(1);
          expect(yield* session.status).toMatchObject({ status: "idle", stopReason: "error" });
          expect((yield* session.prompt("first-marker", { requestId: "one" })).text).toBe(
            "first-marker",
          );
          expect((yield* session.prompt("second-marker")).text).toBe("second-marker");
          expect(dispatches).toBe(2);
          expect((yield* session.history()).items).toHaveLength(4);
        }).pipe(Effect.provide(live));
      }).pipe(Effect.provide(SqliteStorage(":memory:"))),
    { timeout: 15000 },
  );
  for (const lookup of ["answers", "fails"] as const)
    test.live(`a stored checkpoint whose reply is lost counts, when its lookup ${lookup}`, () =>
      Effect.gen(function* () {
        const storage = yield* Storage;
        const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
        let dispatches = 0;
        let lose: "checkpoint" | "history" | undefined = "checkpoint";
        const live = Layer.mergeAll(
          HarnessLive,
          AI.DefaultModel(Canned),
          RuntimeContext.phantom,
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              cannedLive(
                Effect.sync(() => {
                  dispatches++;
                }),
              ),
              Layer.succeed(Storage, {
                ...storage,
                sql: {
                  ...host,
                  transaction: async (kind, op, ...args) => {
                    const rows = await host.transaction(kind, op, ...args);
                    if (op !== lose) return rows;
                    lose = op === "checkpoint" && lookup === "fails" ? "history" : undefined;
                    throw new Error(op + " reply lost");
                  },
                },
              }),
            ),
          ),
        );
        const again = Effect.gen(function* () {
          const session = (yield* Notes).get("lost");
          expect((yield* session.prompt("first-marker", { requestId: "one" })).text).toBe(
            "first-marker",
          );
          expect(yield* session.status).toMatchObject({ status: "idle", stopReason: "end_turn" });
        });
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("lost");
          const first = yield* Effect.result(session.prompt("first-marker", { requestId: "one" }));
          expect(first._tag).toBe(lookup === "answers" ? "Success" : "Failure");
          expect(lose).toBeUndefined();
          yield* again;
          expect((yield* session.prompt("second-marker")).text).toBe("second-marker");
        }).pipe(Effect.provide(live));
        yield* Effect.gen(function* () {
          yield* again;
          const session = (yield* Notes).get("lost");
          expect((yield* session.history()).items).toHaveLength(4);
          expect(dispatches).toBe(2);
        }).pipe(Effect.provide(live));
      }).pipe(Effect.provide(SqliteStorage(":memory:"))),
    );
  test.live("a stored message whose reply is lost runs before what is sent next", () => {
    let lose = false;
    return Effect.gen(function* () {
      const session = (yield* Notes).get("lost");
      yield* session.prompt("Warm up.");
      lose = true;
      const sent = session.send("first-marker", { requestId: "one" });
      expect((yield* Effect.flip(sent)).message).toContain("reply lost");
      yield* session.prompt("second-marker");
      const { items } = yield* session.history();
      expect(items.flatMap(({ item }) => (item.type === "user" ? [item.text] : []))).toEqual([
        "Warm up.",
        "first-marker",
        "second-marker",
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              cannedLive(Effect.void),
              intercepted(async (statements, run) => {
                const rows = await run();
                if (!lose || !statements.some(([query]) => /^INSERT INTO \w+_inbox/.test(query)))
                  return rows;
                lose = false;
                throw new Error("reply lost");
              }),
            ),
          ),
        ),
      ),
    );
  });
  for (const [outcome, stored, lookup] of [
    ["is final when its reply is lost", false, "answers"],
    ["ends its followers when its reply and lookup are lost", false, "fails"],
    ["that failed leaves the session and its followers", true, "answers"],
  ] as const)
    test.live(`a delete ${outcome}`, () =>
      Effect.gen(function* () {
        const storage = yield* Storage;
        const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
        let fail: "remove" | "lookup" | undefined = "remove";
        yield* Effect.gen(function* () {
          const notes: AI.ProcessClient & {
            "~exists"?: (key: string) => Effect.Effect<boolean, Error, RuntimeContext>;
          } = yield* Notes;
          yield* notes.get("gone").prompt("first-marker");
          const subscribed = yield* Deferred.make<void>();
          const reader = yield* notes
            .get("gone")
            .events()
            .pipe(
              Stream.runForEach(() => Deferred.succeed(subscribed, undefined)),
              Effect.flip,
              Effect.forkChild,
            );
          yield* Deferred.await(subscribed);
          const deleted = yield* Effect.result(notes.delete("gone"));
          expect(deleted._tag).toBe(stored || lookup === "fails" ? "Failure" : "Success");
          expect(fail).toBeUndefined();
          expect(yield* notes["~exists"]!("gone")).toBe(stored);
          if (!stored) {
            const ended = yield* Fiber.join(reader).pipe(Effect.timeout("5 seconds"));
            expect(ended.message).toContain("deleted");
          } else expect(reader.pollUnsafe()).toBeUndefined();
          yield* notes.get("gone").prompt("second-marker");
          expect((yield* notes.get("gone").history()).items).toHaveLength(stored ? 4 : 2);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  cannedLive(Effect.void),
                  Layer.succeed(Storage, {
                    ...storage,
                    sql: {
                      ...host,
                      transaction: async (kind, op, statements, ...rest) => {
                        const removes = statements.some(([query]) => query.startsWith("DROP"));
                        const hit = fail === (removes ? "remove" : "lookup");
                        if (hit) fail = removes && lookup === "fails" ? "lookup" : undefined;
                        if (hit && stored) throw new Error("storage unavailable");
                        const rows = await host.transaction(kind, op, statements, ...rest);
                        if (hit) throw new Error("reply lost");
                        return rows;
                      },
                    },
                  }),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.provide(SqliteStorage(":memory:"))),
    );
  test.live("a turn goes on in a new runtime when its store fails once", () =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
      let answering = false;
      let failures = 0;
      let opens = 0;
      yield* Effect.gen(function* () {
        const session = (yield* Notes).get("flaky");
        expect((yield* session.prompt("first-marker")).text).toBe("first-marker");
        expect({ failures, opens }).toEqual({ failures: 1, opens: 2 });
        expect((yield* session.history()).items).toHaveLength(2);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                cannedLive(
                  Effect.sync(() => {
                    answering = true;
                  }),
                ),
                Layer.succeed(Storage, {
                  module: () => {
                    opens++;
                    return storage.module();
                  },
                  sql: {
                    ...host,
                    transaction: (...args) => {
                      if (answering && failures === 0) {
                        failures++;
                        throw new Error("storage unavailable");
                      }
                      return host.transaction(...args);
                    },
                  },
                }),
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.provide(SqliteStorage(":memory:"))),
  );
  test.live(
    "a closing host opens no session again",
    () =>
      Effect.gen(function* () {
        const storage = yield* Storage;
        let opens = 0;
        yield* Effect.gen(function* () {
          yield* (yield* Notes).get("closing").prompt("first-marker");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  cannedLive(Effect.void),
                  Layer.succeed(Storage, {
                    ...storage,
                    module: () => {
                      opens++;
                      return storage.module();
                    },
                  }),
                ),
              ),
            ),
          ),
        );
        // Its drain looks for the next turn once more after the answer.
        yield* Effect.sleep("100 millis");
        expect(opens).toBe(1);
      }).pipe(Effect.provide(SqliteStorage(":memory:"))),
    { timeout: 10_000 },
  );
  test.live(
    "idle pages need no WASM, and only the active model call is metered",
    () =>
      Effect.gen(function* () {
        const storage = yield* Storage;
        const metrics: SessionMetric[] = [];
        let opens = 0;
        const live = Layer.mergeAll(
          harness({
            pricing: { canned: { input: 2, output: 8 } },
            onMetric: (event) => {
              metrics.push(event);
              throw new Error("offline sink");
            },
          }),
          AI.DefaultModel(Canned),
          RuntimeContext.phantom,
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              cannedLive(Effect.void),
              Layer.succeed(Storage, {
                ...storage,
                module: () => {
                  opens++;
                  return storage.module();
                },
              }),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("metered");
          for (const id of ["one", "two", "two"])
            yield* session.prompt("private text", { requestId: id });
          expect((yield* session.status).status).toBe("idle");
          expect(opens).toBe(1);
          const calls = metrics.filter((m) => m.type === "model");
          expect(calls.map((m) => m.requestId)).toEqual(["one", "two"]);
          expect(calls[0]).toMatchObject({
            inputTokens: 1,
            outputTokens: 1,
            estimatedCost: 0.00001,
          });
          expect(JSON.stringify(metrics)).not.toContain("private text");
        }).pipe(Effect.provide(live));
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("metered");
          expect((yield* session.status).status).toBe("idle");
          expect(
            (yield* session.history({ after: 4, take: 2, order: "desc" })).items.map(
              (item) => item.seq,
            ),
          ).toEqual([3, 2]);
          expect((yield* session.history({ after: 2, take: 1 })).next).toBe(3);
          expect(opens).toBe(1);
        }).pipe(Effect.provide(live));
      }).pipe(Effect.provide(SqliteStorage(":memory:"))),
    { timeout: 10000 },
  );
  test.live("an Effect model's cached input is metered and priced apart from the rest", () =>
    Effect.gen(function* () {
      const cases = [
        // As Effect's Anthropic provider reports it, and as its OpenAI provider does.
        { total: 1000, uncached: 100, cacheRead: 700, cacheWrite: 200 },
        { total: 1000, uncached: 300, cacheRead: 700, cacheWrite: 200 },
        { total: undefined, uncached: 300, cacheRead: 700, cacheWrite: undefined },
      ];
      for (const inputTokens of cases) {
        const metrics: SessionMetric[] = [];
        const used = Response.Usage.make({
          inputTokens,
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        });
        yield* Effect.gen(function* () {
          yield* (yield* Notes).get("cached").prompt("first-marker");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              harness({
                pricing: { canned: { input: 10, cached: 1, output: 20 } },
                onMetric: (event) => void metrics.push(event),
              }),
              AI.DefaultModel(Canned),
              RuntimeContext.phantom,
            ).pipe(
              Layer.provideMerge(
                Layer.mergeAll(cannedLive(Effect.void, used), SqliteStorage(":memory:")),
              ),
            ),
          ),
        );
        expect(metrics.filter((metric) => metric.type === "model")).toMatchObject([
          { inputTokens: 1000, cachedTokens: 700, outputTokens: 10, estimatedCost: 0.0039 },
        ]);
      }
    }),
  );
  test.live(
    "native sessions accept and cancel work on every backend",
    () =>
      Effect.gen(function* () {
        for (const provider of ["pi", "codex", "claude", "antigravity"] as const) {
          const session = yield* open(
            {
              scope: provider,
              session_id: Contracts.sessionUuid(),
              provider,
              subscription: false,
              endpoint: "https://example.com",
            },
            {
              dispatch: async () => {
                throw new Error("unexpected dispatch");
              },
            },
          );
          yield* Effect.tryPromise(async () => {
            if (provider === "claude") {
              const { harnesses } = await session.modelCatalog();
              expect(Models).toEqual(
                Object.fromEntries(
                  harnesses.map(({ id, models }) => [
                    id,
                    Object.fromEntries(
                      models.map((m) => [
                        m.id,
                        { provider: id, model: m.id, contextWindow: m.context_window_tokens },
                      ]),
                    ),
                  ]),
                ),
              );
            }
            const result = await session.submit(provider, {
              prompt: "test",
              request_id: "one",
              metadata: {},
            });
            expect(result.submitted).toBe("accepted");
            expect(await session.pending(provider)).toHaveLength(1);
            expect((await session.cancel(provider, "one", {})).turn?.report.status).toBe(
              "cancelled",
            );
          });
        }
      }).pipe(Effect.scoped, Effect.provide(SqliteStorage(":memory:"))),
    { timeout: 10000 },
  );
  test.live(
    "a session compacts at the window of the model that answers it, across a switch and back",
    () => {
      class Small extends AI.Model<Small>()("small") {}
      class Large extends AI.Model<Large>()("large") {}
      class Switcher extends AI.Process<Switcher>()("Switcher", {}) {}
      const rounds: string[] = [];
      let refuse = false;
      const used = Response.Usage.make({
        inputTokens: {
          total: 31_900,
          uncached: 31_900,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      });
      const answers = (name: string) =>
        Layer.effect(
          LanguageModel.LanguageModel,
          LanguageModel.make({
            generateText: () => Effect.die("Expected a streamed turn"),
            streamText: () => {
              rounds.push(name);
              return Stream.make<Array<Response.StreamPartEncoded>>(
                { type: "text-start", id: "answer" },
                { type: "text-delta", id: "answer", delta: "Noted." },
                { type: "text-end", id: "answer" },
                { type: "finish", reason: "stop", usage: used },
              );
            },
          }),
        );
      const live = Switcher.toLayer({ description: "Take notes." })`
        Take notes on ${Large} or ${Small}.
      `.pipe(
        Layer.provideMerge(
          Layer.mergeAll(HarnessLive, AI.DefaultModel(Large), RuntimeContext.phantom),
        ),
        Layer.provideMerge(
          Layer.mergeAll(
            Small.layer(answers("small"), { contextWindow: 32_000, maxTokens: 1000 }),
            Large.layer(answers("large")),
            intercepted(async (statements, run) => {
              if (refuse && statements.some((params) => String(params[2]).includes('"small"'))) {
                refuse = false;
                throw new Error("storage unavailable");
              }
              return run();
            }),
          ),
        ),
      );
      return Effect.gen(function* () {
        const session = (yield* Switcher).get("switch");
        const ask = (model: typeof Small | typeof Large) =>
          Effect.gen(function* () {
            rounds.length = 0;
            yield* session.prompt("Take a note.", { model });
            return { rounds: [...rounds], usage: (yield* session.status).usage };
          });
        const large = { rounds: ["large"], usage: { used: 31_910, size: 128_000 } };
        expect(yield* ask(Large)).toEqual(large);
        // The transcript nearly fills the small model's window, so it is summarized first.
        const small = yield* ask(Small);
        expect(small.usage).toEqual({ used: 31_910, size: 32_000 });
        expect(small.rounds.length).toBeGreaterThan(1);
        expect(new Set(small.rounds)).toEqual(new Set(["small"]));
        expect(yield* ask(Large)).toEqual(large);
        // A switch that failed first still gets the small model's window.
        refuse = true;
        const again = { model: Small, requestId: "again" };
        expect((yield* Effect.flip(session.prompt("Take a note.", again))).message).toContain(
          "storage unavailable",
        );
        rounds.length = 0;
        yield* session.prompt("Take a note.", again);
        expect(refuse).toBe(false);
        expect(rounds.length).toBeGreaterThan(1);
        expect(new Set(rounds)).toEqual(new Set(["small"]));
      }).pipe(Effect.provide(live));
    },
    { timeout: 20000 },
  );
  test.live(
    "a prompt returns the turn's last message, and a reopened session the state it was left in",
    () =>
      Effect.gen(function* () {
        const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
        class Clerk extends AI.Process<Clerk>()("Clerk", {}) {}
        const lookup = AI.Tool(
          "lookup",
          {
            description: "Look up an order.",
            parameters: Schema.Struct({}),
            success: Schema.String,
          },
          () => Effect.succeed("DELTA-6732"),
        );
        const says = (text: string): Response.StreamPartEncoded[] => [
          { type: "text-start", id: "text" },
          { type: "text-delta", id: "text", delta: text },
          { type: "text-end", id: "text" },
        ];
        let rounds = 0;
        const model = vision(() => {
          rounds++;
          if (rounds === 1)
            return Stream.fromIterable<Response.StreamPartEncoded>([
              ...says("I'll look that up."),
              { type: "tool-call", name: "lookup", id: "toolu_lookup", params: {} },
              { type: "finish", reason: "tool-calls", usage },
            ]);
          if (rounds === 2)
            return Stream.fromIterable<Response.StreamPartEncoded>([
              ...says("DELTA-6732"),
              { type: "finish", reason: "stop", usage },
            ]);
          return Stream.fail(
            AiError.make({
              module: "Test",
              method: "streamText",
              reason: new AiError.InvalidRequestError({ description: "refused" }),
            }),
          );
        });
        const live = Clerk.toLayer({ description: "Clerk" })`Look up with ${lookup}.`.pipe(
          Layer.provideMerge(
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Vision), RuntimeContext.phantom),
          ),
          Layer.provideMerge(Layer.mergeAll(model, SqliteStorage(path))),
        );
        const ask = Effect.gen(function* () {
          const session = (yield* Clerk).get("one");
          return yield* session.prompt("Which order?", { requestId: "order" });
        });
        const left = yield* Effect.gen(function* () {
          expect(yield* ask).toEqual({ text: "DELTA-6732" });
          expect(yield* ask).toEqual({ text: "DELTA-6732" });
          const session = (yield* Clerk).get("one");
          const { items } = yield* session.history();
          expect(
            items.flatMap(({ item }) =>
              item.type === "assistant" && item.text ? [item.text] : [],
            ),
          ).toEqual(["I'll look that up.", "DELTA-6732"]);
          yield* Effect.flip(session.prompt("And now?"));
          return yield* session.status;
        }).pipe(Effect.provide(live));
        expect(left).toMatchObject({
          stopReason: "error",
          error: expect.stringContaining("refused"),
          usage: { used: 2 },
        });
        yield* Effect.gen(function* () {
          expect(yield* (yield* Clerk).get("one").status).toEqual(left);
          expect(yield* ask).toEqual({ text: "DELTA-6732" });
        }).pipe(Effect.provide(live));
        expect(rounds).toBe(3);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 20000 },
  );
  test.live(
    "a stored session cannot keep a model its process no longer mentions",
    () =>
      Effect.gen(function* () {
        const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
        class Desk extends AI.Process<Desk>()("Desk", {}) {}
        class Studio extends AI.Process<Studio>()("Studio", {}) {}
        let rounds = 0;
        const counted = vision(() => {
          rounds++;
          return Stream.make<Array<Response.StreamPartEncoded>>(
            { type: "text-start", id: "answer" },
            { type: "text-delta", id: "answer", delta: "Drawn." },
            { type: "text-end", id: "answer" },
            { type: "finish", reason: "stop", usage },
          );
        });
        const drawing = Desk.toLayer({ description: "Desk" })`Draw with ${Vision}.`;
        const writing = Desk.toLayer({ description: "Desk" })`Take notes.`;
        const studio = Studio.toLayer({ description: "Studio" })`Draw with ${Vision}.`;
        const live = (desk: typeof drawing | typeof writing) =>
          Layer.merge(desk, studio).pipe(
            Layer.provideMerge(layer(path)),
            Layer.provideMerge(counted),
          );
        yield* Effect.gen(function* () {
          const session = (yield* Desk).get("one");
          yield* session.prompt("Draw.", { requestId: "drawn", model: Vision });
          expect(rounds).toBe(1);
        }).pipe(Effect.provide(live(drawing)));
        yield* Effect.gen(function* () {
          const session = (yield* Desk).get("one");
          const refused = yield* Effect.flip(session.prompt("Draw again."));
          expect(refused.cause).toMatchObject({ _tag: "ModelUnavailable", model: "vision" });
          expect(rounds).toBe(1);
          yield* (yield* Studio).get("one").prompt("Draw.", { model: Vision });
          expect(rounds).toBe(2);
        }).pipe(Effect.provide(live(writing)));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 20000 },
  );
  test.live(
    "a session started before its model needed an identity never reaches that model",
    () =>
      Effect.gen(function* () {
        const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
        class Identity extends RpcMiddleware.Service<Identity, { provides: Owner }>()("Id") {}
        class Open extends AI.Model<Open>()("smart") {}
        class Guarded extends AI.Model<Guarded>()("smart", { middleware: [Identity] }) {}
        class Before extends AI.Process<Before>()("Clerk", {}) {}
        class Clerk extends AI.Process<Clerk>()("Clerk", { as: [Owner] }) {}
        const entered = yield* Deferred.make<void>();
        let rounds = 0;
        const answering = (reply: Effect.Effect<void>) =>
          Layer.effect(
            LanguageModel.LanguageModel,
            LanguageModel.make({
              generateText: () => Effect.die("not used"),
              streamText: () =>
                Stream.unwrap(
                  Effect.as(
                    Effect.andThen(
                      Effect.sync(() => rounds++),
                      reply,
                    ),
                    Stream.make<Array<Response.StreamPartEncoded>>(
                      { type: "text-start", id: "answer" },
                      { type: "text-delta", id: "answer", delta: "Noted." },
                      { type: "text-end", id: "answer" },
                      { type: "finish", reason: "stop", usage },
                    ),
                  ),
                ),
            }),
          );
        const live = (model: AI.AnyModel, models: Layer.Layer<never>) =>
          Layer.mergeAll(HarnessLive, AI.DefaultModel(model), RuntimeContext.phantom).pipe(
            Layer.provideMerge(Layer.mergeAll(models, SqliteStorage(path))),
          );
        // The first instance stops while its turn waits for the model.
        yield* Effect.gen(function* () {
          yield* (yield* Before).get("one").send("Hello.", { requestId: "left" });
          yield* Deferred.await(entered);
        }).pipe(
          Effect.provide(
            Before.toLayer({ description: "Clerk" })`Take notes.`.pipe(
              Layer.provideMerge(
                live(
                  Open,
                  Open.layer(
                    answering(Effect.andThen(Deferred.succeed(entered, undefined), Effect.never)),
                  ) as unknown as Layer.Layer<never>,
                ),
              ),
            ),
          ),
        );
        expect(rounds).toBe(1);
        yield* Effect.gen(function* () {
          const session = (yield* Clerk).get("one");
          const refused = yield* Effect.flip(session.prompt("Again."));
          expect(refused.message).toContain("acts as someone");
          expect(rounds).toBe(1);
        }).pipe(
          Effect.provide(
            Clerk.toLayer({ description: "Clerk" })`Take notes on ${Guarded}.`.pipe(
              Layer.provideMerge(
                live(
                  Guarded,
                  Guarded.layer(answering(Effect.void)) as unknown as Layer.Layer<never>,
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 20000 },
  );
  test.live("keeps no session in memory that nothing uses", () =>
    Effect.gen(function* () {
      const read: Array<string> = [];
      const Reading = Canned.layer(
        Layer.effect(
          LanguageModel.LanguageModel,
          LanguageModel.make({
            generateText: () => Effect.die("not used"),
            streamText: ({ prompt }) => {
              read.push(JSON.stringify(prompt.content));
              return Stream.make<Array<Response.StreamPartEncoded>>(
                { type: "text-start", id: "answer" },
                { type: "text-delta", id: "answer", delta: "Noted." },
                { type: "text-end", id: "answer" },
                { type: "finish", reason: "stop", usage },
              );
            },
          }),
        ),
      );
      yield* Effect.gen(function* () {
        yield* Notes;
        const engine = yield* (yield* AI.Harness).open;
        const session = (instructions: string) =>
          engine.session("Loose/one", { instructions, tools: [], model: Canned });
        // Had this read kept the session, the next would run on what it was read with.
        expect(yield* session("Say first.").exists).toBe(false);
        const used = session("Say second.");
        expect((yield* used.prompt("Hello.")).text).toBe("Noted.");
        expect(read[0]).toContain("Say second.");
        // One that was deleted is not made again through who held it.
        yield* session("").delete;
        expect((yield* Effect.flip(used.send("Hello."))).message).toContain("deleted");
        expect(yield* session("").exists).toBe(false);
        // Nor does who held it delete the one started since.
        yield* session("").open();
        expect((yield* Effect.flip(used.delete)).message).toContain("deleted");
        expect(yield* session("").exists).toBe(true);
        // Deleting is enough to have held it.
        const deleting = session("");
        yield* deleting.delete;
        yield* used.delete;
        yield* deleting.delete;
        yield* session("").open();
        expect((yield* Effect.flip(deleting.delete)).message).toContain("deleted");
        expect(yield* session("").exists).toBe(true);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
            Layer.provideMerge(Layer.mergeAll(Reading, SqliteStorage(":memory:"))),
          ),
        ),
      );
    }),
  );
  for (const held of ["open", "delete"])
    test.live(
      `a delete that finds no session leaves one started beside it, held at its ${held}`,
      () => {
        const reached = Deferred.makeUnsafe<void>();
        const release = Deferred.makeUnsafe<void>();
        let hold = false;
        return Effect.gen(function* () {
          yield* Notes;
          const engine = yield* (yield* AI.Harness).open;
          const session = () =>
            engine.session("one", { instructions: "", tools: [], model: Canned });
          const stale = session();
          yield* stale.open();
          yield* session().delete;
          hold = true;
          const started = session();
          const events: string[] = [];
          const follow = started.events().pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event.type === "item" && event.item.type === "assistant")
                  events.push(event.item.text);
              }),
            ),
          );
          // What waits for storage, and what waits for that.
          const [first, second] =
            held === "open" ? [started.open(), stale.delete] : [stale.delete, follow];
          const one = yield* Effect.forkChild(first);
          yield* Deferred.await(reached);
          const two = yield* Effect.forkChild(second);
          yield* Effect.sleep("20 millis");
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(one);
          if (held === "open") {
            yield* Fiber.join(two);
            yield* Effect.forkChild(follow);
          }
          yield* session().prompt("Hello.");
          yield* session().prompt("Again.");
          expect(yield* session().exists).toBe(true);
          expect((yield* session().history()).items).toHaveLength(4);
          expect(events).toHaveLength(2);
        }).pipe(
          Effect.timeout("10 seconds"),
          Effect.provide(
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  cannedLive(Effect.void),
                  intercepted(async (statements, run) => {
                    const at = held === "open" ? "SELECT" : "DELETE FROM alchemy_nanocode";
                    if (hold && statements.some(([query]) => query.startsWith(at))) {
                      hold = false;
                      Deferred.doneUnsafe(reached, Effect.void);
                      await Effect.runPromise(Deferred.await(release));
                    }
                    return run();
                  }),
                ),
              ),
            ),
          ),
        );
      },
    );
  for (const written of ["named", "inline"])
    test.live(
      `a session started before its tool needed an identity never runs that tool, in a process written ${written}`,
      () =>
        Effect.gen(function* () {
          const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
          class Tenant extends RequestContext<Tenant>()("Test/Tenant", Schema.String) {}
          class Identity extends RpcMiddleware.Service<Identity, { provides: Owner | Tenant }>()(
            "ToolId",
          ) {}
          const spec = {
            description: "File the note.",
            parameters: Schema.Struct({}),
            success: Schema.String,
          };
          class Open extends AI.Tool<Open>()("file_note", spec) {}
          class Guarded extends AI.Tool<Guarded>()("file_note", {
            ...spec,
            middleware: [Identity],
          }) {}
          class Before extends AI.Process<Before>()("Filer", { as: [Owner] }) {}
          class After extends AI.Process<After>()("Filer", { as: [Owner, Tenant] }) {}
          // The same two, with their prose on the class.
          class InlineBefore extends (AI.Process<InlineBefore>()("Filer", {
            description: "Filer",
            as: [Owner],
          })`File notes with ${Open}.`) {}
          class InlineAfter extends (AI.Process<InlineAfter>()("Filer", {
            description: "Filer",
            as: [Owner, Tenant],
          })`File notes with ${Guarded}.`) {}
          const entered = yield* Deferred.make<void>();
          let rounds = 0;
          let filed = 0;
          const filing = Effect.sync(() => {
            filed++;
            return "filed";
          });
          const answering = (hold: Effect.Effect<void>) =>
            Canned.layer(
              Layer.effect(
                LanguageModel.LanguageModel,
                LanguageModel.make({
                  generateText: () => Effect.die("not used"),
                  streamText: () =>
                    Stream.unwrap(
                      Effect.sync(() => ++rounds).pipe(
                        Effect.tap(hold),
                        Effect.map((round) =>
                          Stream.make<Array<Response.StreamPartEncoded>>(
                            {
                              type: "tool-call",
                              id: "call-" + round,
                              name: "file_note",
                              params: {},
                            },
                            { type: "finish", reason: "tool-calls", usage },
                          ),
                        ),
                      ),
                    ),
                }),
              ),
            );
          // One harness takes one process of a name.
          const declared = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
            written === "inline" ? (Layer.empty as unknown as typeof layer) : layer;
          const base = (hold: Effect.Effect<void>) =>
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
              Layer.provideMerge(Layer.mergeAll(answering(hold), SqliteStorage(path))),
            );
          // "queued" stops while its turn waits for the model; the others only started.
          yield* Effect.gen(function* () {
            const filer = yield* written === "inline" ? InlineBefore : Before;
            yield* filer.start("partial", { as: Owner.context("ada") });
            yield* filer.start("queued", { as: Owner.context("ada") });
            yield* filer.get("queued").send("File it.", { requestId: "left" });
            yield* Deferred.await(entered);
          }).pipe(
            Effect.provide(
              declared(Before.toLayer({ description: "Filer" })`File notes with ${Open}.`).pipe(
                Layer.provideMerge(Open.make(() => filing)),
                Layer.provideMerge(
                  base(Effect.andThen(Deferred.succeed(entered, undefined), Effect.never)),
                ),
              ),
            ),
          );
          rounds = 0;
          yield* Effect.gen(function* () {
            const filer = yield* written === "inline" ? InlineAfter : After;
            for (const key of ["partial", "queued"])
              yield* Effect.flip(filer.get(key).prompt("Again."));
            const refused = yield* Effect.flip(filer.get("partial").prompt("Again."));
            expect(refused).toMatchObject({ _tag: "HarnessError" });
            expect(refused.message).toContain("started without all of it");
            expect({ rounds, filed }).toEqual({ rounds: 0, filed: 0 });
          }).pipe(
            Effect.provide(
              declared(After.toLayer({ description: "Filer" })`File notes with ${Guarded}.`).pipe(
                Layer.provideMerge(Guarded.make(() => filing)),
                Layer.provideMerge(base(Effect.void)),
              ),
            ),
          );
        }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
      { timeout: 20000 },
    );
  test.live(
    "sessions survive a restart, deduplicate ids and delete independently",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "nanocode-" });
        const path = (yield* Path.Path).join(dir, "agents.db");
        const ask = Effect.gen(function* () {
          const notes = yield* Notes;
          const session = notes.get("one");
          const reply = yield* session.prompt("hello", { requestId: "initial" });
          expect(reply.text).toBe("Noted.");
          expect((yield* session.history()).items.map((e) => e.item.type)).toEqual([
            "user",
            "assistant",
          ]);
        });
        yield* ask.pipe(Effect.provide(layer(path)));
        yield* ask.pipe(Effect.provide(layer(path)));
        yield* Effect.gen(function* () {
          const notes = yield* Notes;
          const one = notes.get("one");
          const first = yield* one.history({ take: 1 });
          expect(first.next).toBe(1);
          expect((yield* one.history({ after: first.next })).items).toMatchObject([
            { seq: 2, item: { text: "Noted." } },
          ]);
          const two = notes.get("two");
          yield* two.prompt("another");
          const { sql } = yield* Storage;
          const db = Effect.isEffect(sql) ? yield* sql : sql;
          const tables = Effect.promise(async () => {
            const [rows] = await db.transaction("store", "inspect", [
              ["SELECT name FROM sqlite_master WHERE type='table' AND name <> 'alchemy_nanocode'"],
            ]);
            return rows!.map(([name]) => name as string);
          });
          const before = yield* tables;
          expect(before.every((name) => /^nc_[a-f0-9]{32}_/.test(name))).toBe(true);
          yield* notes.delete("one");
          const remaining = yield* tables;
          expect(remaining.length).toBeGreaterThan(0);
          expect(remaining.length * 2).toBe(before.length);
          expect(new Set(remaining.map((name) => name.slice(0, 35))).size).toBe(1);
          expect((yield* notes.get("one").history()).items).toHaveLength(0);
          expect((yield* two.history()).items).toHaveLength(2);
        }).pipe(Effect.provide(layer(path)));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 20000 },
  );
  test.live(
    "deleting a session ends its event streams, and its key can be used again",
    () =>
      Effect.gen(function* () {
        const notes = yield* Notes;
        yield* notes.get("gone").prompt("first-marker");
        const subscribed = yield* Deferred.make<void>();
        const reader = yield* notes
          .get("gone")
          .events()
          .pipe(
            Stream.runForEach(() => Deferred.succeed(subscribed, undefined)),
            Effect.flip,
            Effect.forkChild,
          );
        yield* Deferred.await(subscribed);
        yield* notes.delete("gone");
        const ended = yield* Fiber.join(reader).pipe(Effect.timeout("5 seconds"));
        expect(ended.message).toContain("deleted");
        yield* notes.get("gone").prompt("second-marker");
        expect((yield* notes.get("gone").history()).items).toMatchObject([
          { seq: 1, item: { text: "second-marker" } },
          { seq: 2, item: { text: "second-marker" } },
        ]);
      }).pipe(Effect.provide(layer(":memory:"))),
    { timeout: 10000 },
  );
  test.live(
    "withdraw a queued turn and interrupt the active one",
    () =>
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const notes = yield* Notes;
          const session = notes.get("busy");
          yield* session.send("SLOW", { requestId: "active" });
          yield* session.send("withdraw me", { requestId: "queued" });
          expect((yield* session.status).queued.map((q) => q.id)).toEqual(["queued"]);
          yield* session.withdraw("queued");
          yield* session.interrupt;
          const ended = yield* session.events().pipe(
            Stream.filter((e) => e.type === "status" && e.status === "idle"),
            Stream.runHead,
            Effect.timeout("5 seconds"),
          );
          expect(ended).toMatchObject({ value: { stopReason: "cancelled", queued: [] } });
          yield* notes.delete("busy");
        }).pipe(Effect.provide(layer(":memory:", Effect.never)));
      }),
    { timeout: 10000 },
  );
  test.live(
    "a request ID that Nanocode can't use is refused before it is stored",
    () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const wait = Effect.andThen(Deferred.succeed(reading, undefined), Deferred.await(resume));
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("reserved");
          const reserved = { requestId: "subagent-completion:1" };
          const refused = <E extends Error>(sent: Effect.Effect<unknown, E, RuntimeContext>) =>
            Effect.map(Effect.flip(sent), ({ message }) =>
              expect(message).toContain("as a request ID"),
            );
          yield* refused(session.prompt("second-marker", reserved));
          const notes: AI.ProcessClient & {
            "~exists"?: (key: string) => Effect.Effect<boolean, Error, RuntimeContext>;
          } = yield* Notes;
          const blank = notes.get("blank");
          yield* refused(blank.prompt("second-marker", { requestId: "" }));
          yield* refused(blank.steer("second-marker", { requestId: " " }));
          expect(yield* notes["~exists"]!("blank")).toBe(false);
          yield* session.send("first-marker");
          yield* Deferred.await(reading);
          yield* refused(session.send("second-marker", reserved));
          yield* refused(session.steer("second-marker", reserved));
          yield* refused(session.send("second-marker", { requestId: " " }));
          yield* Deferred.succeed(resume, undefined);
          yield* session.prompt("Last.");
          expect(JSON.stringify((yield* session.history()).items)).not.toContain("second-marker");
        }).pipe(Effect.provide(layer(":memory:", wait)));
      }),
    { timeout: 10000 },
  );
  test.live(
    "a steer is stored once when the active turn consumes it",
    () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const wait = Effect.andThen(Deferred.succeed(reading, undefined), Deferred.await(resume));
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("steer");
          yield* session.send("first-marker");
          yield* Deferred.await(reading);
          yield* session.steer("second-marker", { requestId: "correction" });
          yield* Deferred.succeed(resume, undefined);
          yield* session.events().pipe(
            Stream.filter((e) => e.type === "status" && e.status === "idle"),
            Stream.runHead,
          );
          const page = yield* session.history();
          expect(
            page.items.flatMap(({ item }) => (item.type === "user" ? [item.text] : [])),
          ).toEqual(["first-marker", "second-marker"]);
          expect(page.items.at(-1)?.item).toMatchObject({
            type: "assistant",
            text: "second-marker",
          });
        }).pipe(Effect.provide(layer(":memory:", wait)));
      }),
    { timeout: 10000 },
  );
  test.live(
    "a steer accepted before a restart is read once by the turn it was sent to",
    () =>
      Effect.gen(function* () {
        const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
        const reading = yield* Deferred.make<void>();
        const cut = Effect.andThen(Deferred.succeed(reading, undefined), Effect.never);
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("steer");
          yield* session.send("first-marker", { requestId: "turn" });
          yield* Deferred.await(reading);
          yield* session.steer("second-marker", { requestId: "correction" });
          yield* session.steer("second-marker", { requestId: "correction" });
        }).pipe(Effect.provide(layer(path, cut)));
        // Retried first thing after a restart, it resumes the turn it was sent to.
        const resumed = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          yield* (yield* Notes).get("steer").steer("second-marker", { requestId: "correction" });
          yield* Deferred.await(resumed);
        }).pipe(
          Effect.provide(
            layer(path, Effect.andThen(Deferred.succeed(resumed, undefined), Effect.never)),
          ),
        );
        const said = Effect.gen(function* () {
          const session = (yield* Notes).get("steer");
          yield* session.events().pipe(
            Stream.filter((e) => e.type === "status" && e.status === "idle"),
            Stream.runHead,
          );
          const { items } = yield* session.history();
          return items.flatMap(({ item }) =>
            item.type === "user" || item.type === "assistant" ? [item.type + " " + item.text] : [],
          );
        });
        const steered = yield* said.pipe(Effect.provide(layer(path)));
        expect(steered.filter((line) => line.startsWith("user"))).toEqual([
          "user first-marker",
          "user second-marker",
        ]);
        expect(steered.at(-1)).toBe("assistant second-marker");
        yield* Effect.gen(function* () {
          yield* (yield* Notes).get("steer").steer("second-marker", { requestId: "correction" });
          expect(yield* said).toEqual(steered);
        }).pipe(Effect.provide(layer(path)));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 10000 },
  );
  test.live(
    "a retried steer stays read after Nanocode's log has forgotten it",
    () =>
      Effect.gen(function* () {
        const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
        const resume = yield* Deferred.make<void>();
        const reading = yield* Deferred.make<void>();
        const wait = Effect.andThen(Deferred.succeed(reading, undefined), Deferred.await(resume));
        const correct = { requestId: "correction" };
        const said = yield* Effect.gen(function* () {
          const session = (yield* Notes).get("steer");
          yield* session.send("first-marker", { requestId: "turn" });
          yield* Deferred.await(reading);
          yield* session.steer("second-marker", correct);
          const answer = yield* Effect.forkChild(session.prompt("second-marker", correct), {
            startImmediately: true,
          });
          yield* Deferred.succeed(resume, undefined);
          expect((yield* Fiber.join(answer)).text).toContain("second-marker");
          // More turns than its log keeps.
          yield* Effect.forEach(Array.from({ length: 20 }), () => session.prompt("Next."), {
            discard: true,
          });
          return (yield* session.history({ take: 100 })).items;
        }).pipe(Effect.provide(layer(path, wait)));
        expect(
          said.filter(({ item }) => item.type === "user" && item.text === "second-marker"),
        ).toHaveLength(1);
        yield* Effect.gen(function* () {
          const session = (yield* Notes).get("steer");
          expect((yield* session.prompt("second-marker", correct)).text).toContain("second-marker");
          yield* session.steer("second-marker", correct);
          yield* session.send("second-marker", correct);
          yield* session.prompt("Last.");
          const { items } = yield* session.history({ take: 100 });
          expect(items.slice(0, said.length)).toEqual(said);
          expect(items).toHaveLength(said.length + 2);
        }).pipe(Effect.provide(layer(path)));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 20_000 },
  );
  test.live(
    "concurrent prompts receive their own answers in order",
    () =>
      Effect.gen(function* () {
        const session = (yield* Notes).get("sequence");
        const replies = yield* Effect.all(
          [session.prompt("first-marker"), session.prompt("second-marker")],
          { concurrency: "unbounded" },
        );
        expect(replies.map((r) => r.text)).toEqual(["first-marker", "second-marker"]);
        const page = yield* session.history({ order: "desc", take: 2 });
        expect(page.items.map((entry) => entry.seq)).toEqual([4, 3]);
        expect(page.items[0]?.item).toMatchObject({
          text: page.items[1]?.item.type === "user" ? page.items[1].item.text : "missing",
        });
      }).pipe(Effect.provide(layer(":memory:"))),
    { timeout: 10000 },
  );
});
