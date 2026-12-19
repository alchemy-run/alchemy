import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { api, desk } from "./desk.ts";

export class WorkspaceBase extends Cloudflare.Container<WorkspaceBase>()("WorkspaceBase", {
  schedulingPolicy: "durable_object",
  image: "alpine:3.21",
}) {}

/** Sandboxes that keep only `/workspace`, in their Durable Object's storage. */
const SandboxLive = AICloudflare.Sandboxes(WorkspaceBase, {
  snapshot: false,
  workspace: "/workspace",
}).pipe(Layer.provide(AI.EphemeralWorkspaces));

export class WorkspaceDesk extends Cloudflare.DurableObject<WorkspaceDesk>()(
  "WorkspaceDesk",
  desk(SandboxLive),
) {}

export default class WorkspaceApi extends Cloudflare.Worker<WorkspaceApi>()(
  "WorkspaceApi",
  { main: import.meta.url },
  api(WorkspaceDesk).pipe(Effect.provide(SandboxLive)),
) {}
