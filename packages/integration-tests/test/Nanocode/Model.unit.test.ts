import * as AI from "@alchemy.run/ai";
import type { ModelOptions } from "@alchemy.run/ai/Model";
import { HarnessLive, Storage } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { test, expect, describe } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { type Prompt, Response } from "effect/ai";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { localArt } from "./fixtures/LocalArt.ts";
import { reportBase64 } from "./fixtures/Pdf.ts";
import {
  CodeViewerLive,
  Viewer,
  ViewerLive,
  Vision,
  artClient,
  draw,
  usage,
  vision,
  pixel,
} from "./fixtures/Vision.ts";

const layer = (
  streamText: typeof draw,
  called: (key: string) => void,
  code = false,
  connected?: () => void,
  storage = SqliteStorage(":memory:"),
  options?: ModelOptions,
) => {
  const http = localArt(called, connected);
  const viewer = code ? CodeViewerLive : ViewerLive;
  return viewer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(HarnessLive, AI.DefaultModel(Vision), RuntimeContext.phantom, artClient(http)),
    ),
    Layer.provideMerge(Layer.mergeAll(vision(streamText, options), storage)),
  );
};

describe("Nanocode model", { tags: ["unit", "provider:nanocode"] }, () => {
  test.live(
    "replays an MCP image as a file without repeating the tool call",
    () => {
      const rounds: Prompt.Prompt[] = [];
      const calls: string[] = [];
      const live = layer(
        (options) => {
          rounds.push(options.prompt);
          return draw(options);
        },
        (key) => calls.push(key),
      );
      return Effect.gen(function* () {
        const session = (yield* Viewer).get("pixel");
        const reply = yield* session.prompt("Which color?", { requestId: "color" });
        expect(reply.text).toBe("Viewer/pixel");
        yield* session.prompt("Which color?", { requestId: "color" });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatch(/^[a-f0-9-]{36}\/toolu_draw$/);
        expect(rounds).toHaveLength(2);
        expect(rounds[1]!.content.slice(-3)).toMatchObject([
          {
            role: "assistant",
            content: [
              { type: "reasoning", text: "Inspect it." },
              { type: "tool-call", id: "toolu_draw", name: "art_draw" },
            ],
          },
          {
            role: "tool",
            content: [{ type: "tool-result", id: "toolu_draw", result: "Viewer/pixel" }],
          },
          { role: "user", content: [{ type: "file", data: pixel, mediaType: "image/png" }] },
        ]);
      }).pipe(Effect.provide(live));
    },
    { timeout: 10000 },
  );
  for (const pdfs of [true, false])
    test.live(
      pdfs
        ? "an MCP tool's PDF reaches a model with pdfs as a file"
        : "a model without pdfs reads a notice in place of an MCP tool's PDF",
      () => {
        const rounds: Prompt.Prompt[] = [];
        const live = layer(
          (options) => {
            rounds.push(options.prompt);
            return rounds.length === 1
              ? Stream.make<Array<Response.StreamPartEncoded>>(
                  { type: "tool-call", name: "art_report", id: "toolu_report", params: {} },
                  { type: "finish", reason: "tool-calls", usage },
                )
              : Stream.make<Array<Response.StreamPartEncoded>>(
                  { type: "text-start", id: "reply" },
                  { type: "text-delta", id: "reply", delta: "Read it." },
                  { type: "text-end", id: "reply" },
                  { type: "finish", reason: "stop", usage },
                );
          },
          () => {},
          false,
          undefined,
          SqliteStorage(":memory:"),
          { images: true, pdfs },
        );
        return Effect.gen(function* () {
          const session = (yield* Viewer).get("report");
          yield* session.prompt("Read the report.");
          const { items } = yield* session.history();
          const outputs = items.flatMap(({ item }) => (item.type === "tool" ? [item.output] : []));
          expect(outputs).toEqual([expect.stringContaining("[document]")]);
          expect(outputs[0]).not.toContain("[image]");
          expect(rounds).toHaveLength(2);
          const sent = rounds[1]!.content.flatMap((message) =>
            message.role === "user" ? message.content : [],
          );
          if (pdfs)
            expect(sent).toContainEqual(
              expect.objectContaining({
                type: "file",
                mediaType: "application/pdf",
                data: reportBase64,
              }),
            );
          else {
            expect(sent).toContainEqual(
              expect.objectContaining({
                text: "[PDF omitted. This model does not accept PDFs: no PDF converter is bound to this agent.]",
              }),
            );
            expect(sent.some((part) => part.type === "file")).toBe(false);
          }
        }).pipe(Effect.provide(live));
      },
      { timeout: 10000 },
    );
  test.live(
    "Code Mode attaches a selected MCP image and isolates identical call IDs by session",
    () => {
      const keys: string[] = [];
      let connections = 0;
      const live = layer(
        draw,
        (key) => keys.push(key),
        true,
        () => connections++,
      );
      return Effect.gen(function* () {
        const viewer = yield* Viewer;
        for (const key of ["a", "b"]) {
          const answer = yield* viewer.get(key).prompt("Which color?");
          expect(answer.text).toContain("Viewer/" + key);
        }
        expect(connections).toBe(2);
        expect(keys).toHaveLength(4);
        expect(new Set(keys).size).toBe(4);
        for (const key of keys) expect(key).toMatch(/^[a-f0-9-]{36}\/toolu_draw\/code-[12]$/);
      }).pipe(Effect.provide(live));
    },
    { timeout: 10000 },
  );
  test.live(
    "interrupt survives eviction before a paused turn starts draining",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { join } = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const path = join(dir, "session.db");
        const snapshot = join(dir, "evicted.db");
        const storage = yield* Layer.build(SqliteStorage(path)).pipe(
          Effect.map(Context.get(Storage)),
        );
        const host = Effect.isEffect(storage.sql) ? yield* storage.sql : storage.sql;
        let fault: "write" | "reopen" | undefined = "write";
        let work = Promise.resolve();
        let interrupting = false;
        // The database is copied before the interrupted turn writes anything more.
        let copied = Promise.resolve();
        const live = Layer.succeed(Storage, {
          module() {
            if (fault === "reopen") {
              fault = undefined;
              throw new Error("reopen failed");
            }
            return storage.module();
          },
          sql: {
            ...host,
            async transaction(kind, op, ...args) {
              // The turn starts just before waitUntil hears of it, so look after that.
              await Promise.resolve();
              await copied;
              if (fault === "write" && op === "mws_gate") {
                fault = "reopen";
                throw new Error("gate unavailable");
              }
              return host.transaction(kind, op, ...args);
            },
          },
          waitUntil(pending) {
            work = pending;
            if (interrupting) copied = Effect.runPromise(fs.copyFile(path, snapshot));
          },
        });
        const calls: string[] = [];
        const viewer = (db: ReturnType<typeof SqliteStorage>) =>
          layer(draw, (key) => calls.push(key), false, undefined, db);
        yield* Effect.gen(function* () {
          const session = (yield* Viewer).get("paused");
          const failure = yield* Effect.flip(session.prompt("Which color?"));
          expect(failure.message).toContain("reopen failed");
          yield* Effect.promise(() => work);
          interrupting = true;
          yield* session.interrupt;
          yield* Effect.promise(() => work);
        }).pipe(Effect.provide(viewer(live)));
        yield* Effect.gen(function* () {
          const session = (yield* Viewer).get("paused");
          expect((yield* session.status).status).toBe("working");
          const ended = yield* session.events().pipe(
            Stream.filter((event) => event.type === "status" && event.status === "idle"),
            Stream.runHead,
          );
          expect(ended).toMatchObject({ value: { stopReason: "cancelled" } });
          expect(calls).toHaveLength(1);
        }).pipe(Effect.provide(viewer(SqliteStorage(snapshot))));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 10000 },
  );
  test.live(
    "interrupt finalizes the model while it is still streaming",
    () =>
      Effect.gen(function* () {
        const closed = yield* Deferred.make<void>();
        const live = layer(
          () =>
            Stream.make<Array<Response.StreamPartEncoded>>(
              { type: "reasoning-start", id: "thought" },
              { type: "reasoning-delta", id: "thought", delta: "Inspect it." },
              { type: "reasoning-end", id: "thought" },
              { type: "text-start", id: "reply" },
              { type: "text-delta", id: "reply", delta: "Working" },
            ).pipe(
              Stream.concat(Stream.never),
              Stream.ensuring(Deferred.succeed(closed, undefined)),
            ),
          () => {
            throw new Error("Unexpected tool call");
          },
        );
        yield* Effect.gen(function* () {
          const session = (yield* Viewer).get("interrupt");
          yield* session.send("Which color?");
          const partial = yield* session.events().pipe(
            Stream.filter((event) => event.type === "live" && event.text.length > 0),
            Stream.runHead,
          );
          expect(partial).toMatchObject({ value: { text: "Working" } });
          yield* session.interrupt;
          yield* Deferred.await(closed);
          const ended = yield* session.events().pipe(
            Stream.filter((event) => event.type === "status" && event.status === "idle"),
            Stream.runHead,
          );
          expect(ended).toMatchObject({ value: { stopReason: "cancelled" } });
        }).pipe(Effect.provide(live));
      }),
    { timeout: 10000 },
  );
});
