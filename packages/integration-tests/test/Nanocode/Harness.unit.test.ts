import * as AI from "@alchemy.run/ai";
import { HarnessLive, open, Contracts, Storage } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { test, expect, describe } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

class Canned extends AI.Model<Canned>()("canned") {}

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

const cannedLive = (wait: Effect.Effect<void>) =>
  Canned.layer(
    Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () =>
          Effect.succeed([
            { type: "text", text: "Noted." },
            { type: "finish", reason: "stop", usage },
          ]),
        streamText: (options) =>
          Stream.unwrap(
            Effect.as(
              wait,
              Stream.make<Array<Response.StreamPartEncoded>>(
                { type: "text-start", id: "answer" },
                {
                  type: "text-delta",
                  id: "answer",
                  delta:
                    JSON.stringify(options.prompt)
                      .match(/\b(first-marker|second-marker)\b/g)
                      ?.at(-1) ?? "Noted.",
                },
                { type: "text-end", id: "answer" },
                { type: "finish", reason: "stop", usage },
              ),
            ),
          ),
      }),
    ),
  );

class Notes extends (AI.Process<Notes>()("Notes", { description: "Keep what you are told." })`
  Reply with the single word Noted.
`) {}

const layer = (path: string, wait: Effect.Effect<void> = Effect.void) =>
  Layer.mergeAll(HarnessLive, AI.DefaultModel(Canned), RuntimeContext.phantom).pipe(
    Layer.provideMerge(Layer.mergeAll(cannedLive(wait), SqliteStorage(path))),
  );
describe("Nanocode", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect(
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
          expect((yield* session.submit("test", "one")).submitted).toBe("accepted");
          expect(yield* session.pending).toHaveLength(1);
          expect((yield* session.cancel("one")).turn?.report.status).toBe("cancelled");
        }
      }).pipe(Effect.scoped, Effect.provide(SqliteStorage(":memory:"))),
    { timeout: 10000 },
  );
  test.effect(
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
  test.effect(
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
  test.effect(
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
  test.effect(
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
