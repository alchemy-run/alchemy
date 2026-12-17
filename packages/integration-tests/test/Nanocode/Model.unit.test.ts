import * as AI from "@alchemy.run/ai";
import { HarnessLive } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { test, expect, describe } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { type Prompt, Response } from "effect/ai";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  Art,
  Viewer,
  ViewerLive,
  Vision,
  artClient,
  artServer,
  draw,
  vision,
  pixel,
} from "./fixtures/Vision.ts";

const layer = (streamText: typeof draw, called: (key: string) => void, code = false) => {
  const http = Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const { handler, dispose } = HttpRouter.toWebHandler(artServer, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      return HttpClient.make((request) =>
        Effect.gen(function* () {
          const web = yield* HttpClientRequest.toWeb(request).pipe(Effect.orDie);
          if (web.headers.get("mcp-method") === "tools/call") {
            const body = yield* Effect.promise(() => web.clone().json());
            called(body.params._meta["alchemy.run/idempotencyKey"]);
          }
          const response = yield* Effect.promise(() => handler(web));
          return HttpClientResponse.fromWeb(request, response);
        }),
      );
    }),
  );
  const viewer = code
    ? Viewer.toLayer({ description: "Draw in code." })`Use ${AI.CodeMode(Art)}.`
    : ViewerLive;
  return viewer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        HarnessLive,
        AI.DefaultModel(Vision),
        RuntimeContext.phantom,
        artClient(http),
        AI.CodeModeAsync.pipe(Layer.provide(AI.EvalQuickJS())),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(vision(streamText), SqliteStorage(":memory:"))),
  );
};

describe("Nanocode model", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect(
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
  test.effect(
    "Code Mode attaches a selected MCP image and isolates identical call IDs by session",
    () => {
      const keys: string[] = [];
      const live = layer(
        (options) => draw(options, true),
        (key) => keys.push(key),
        true,
      );
      return Effect.gen(function* () {
        const viewer = yield* Viewer;
        for (const key of ["a", "b"]) {
          const answer = yield* viewer.get(key).prompt("Which color?");
          expect(answer.text).toContain("Viewer/" + key);
        }
        expect(new Set(keys).size).toBe(2);
        for (const key of keys) expect(key).toMatch(/^[a-f0-9-]{36}\/toolu_draw-0$/);
      }).pipe(Effect.provide(live));
    },
    { timeout: 10000 },
  );
  test.effect(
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
