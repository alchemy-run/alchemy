import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import { CodingTools, HarnessLive } from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Editor, EditorLive, model, Scripted } from "./Editor.ts";

/** The editor's sessions, with their files and commands in `sandboxes`. */
export const editorSessions = <E, R>(sandboxes: Layer.Layer<AI.Sandboxes, E, R>) =>
  AICloudflare.DurableObjectSessions(
    EditorLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          CodingTools,
          HarnessLive.pipe(Layer.provide(DurableObjectStorage())),
          AI.DefaultModel(Scripted).pipe(Layer.provideMerge(model)),
        ),
      ),
      Layer.provideMerge(sandboxes),
    ),
  );

/** Edits a file in one turn, reads it back in the next, then deletes the session. */
export const serveEditor = Effect.gen(function* () {
  const editor = yield* Editor;
  return {
    fetch: Effect.gen(function* () {
      const session = editor.get("workspace");
      yield* session.prompt("Write and verify the status.", { requestId: "one" });
      const reply = yield* session.prompt("Now verify isolation.", { requestId: "two" });
      yield* editor.delete("workspace");
      return HttpServerResponse.text(reply.text);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
      ),
    ),
  };
});
