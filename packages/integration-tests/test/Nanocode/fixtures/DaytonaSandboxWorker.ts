import * as AI from "@alchemy.run/ai";
import * as AIDaytona from "@alchemy.run/ai/Daytona";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { editorSessions, serveEditor } from "./SandboxEditor.ts";

const Base = Daytona.Image("NanocodeDaytonaBase", { image: "node:24-bookworm" });
const Sessions = editorSessions(
  AIDaytona.Sandboxes(Base).pipe(Layer.provide(AI.EphemeralWorkspaces)),
);
export default class DaytonaSandboxWorker extends Cloudflare.Worker<DaytonaSandboxWorker>()(
  "DaytonaSandboxWorker",
  { main: import.meta.url },
  serveEditor.pipe(Effect.provide(Sessions)),
) {}
