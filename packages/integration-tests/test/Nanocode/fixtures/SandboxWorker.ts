import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CodingTools, HarnessLive } from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Editor, EditorLive, model, Scripted } from "./Editor.ts";

class Workspace extends Cloudflare.Container<Workspace>()("NanocodeWorkspace", {
  schedulingPolicy: "durable_object",
  image: "node:24-bookworm",
}) {}
const sandboxes = AICloudflare.Sandboxes(Workspace, { enableInternet: false }).pipe(
  Layer.provide(AI.EphemeralWorkspaces),
);
const Sessions = AICloudflare.DurableObjectSessions(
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
export default class SandboxWorker extends Cloudflare.Worker<SandboxWorker>()(
  "SandboxWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const editor = yield* Editor;
    return {
      fetch: Effect.gen(function* () {
        const session = editor.get("workspace");
        const reply = yield* session.prompt("Write and verify the status.", { requestId: "one" });
        yield* editor.delete("workspace");
        return HttpServerResponse.text(reply.text);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Sessions)),
) {}
