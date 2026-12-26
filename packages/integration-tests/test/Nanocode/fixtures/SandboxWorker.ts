import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { editorSessions, serveEditor } from "./SandboxEditor.ts";

class Workspace extends Cloudflare.Container<Workspace>()("NanocodeWorkspace", {
  schedulingPolicy: "durable_object",
  image: "node:24-bookworm",
}) {}
const Sessions = editorSessions(
  AICloudflare.Sandboxes(Workspace, { enableInternet: false }).pipe(
    Layer.provide(AI.EphemeralWorkspaces),
  ),
);
export default class SandboxWorker extends Cloudflare.Worker<SandboxWorker>()(
  "SandboxWorker",
  { main: import.meta.url },
  serveEditor.pipe(Effect.provide(Sessions)),
) {}
