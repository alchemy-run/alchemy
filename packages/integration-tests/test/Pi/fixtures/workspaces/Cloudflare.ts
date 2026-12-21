import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { api, workspace } from "./workspace.ts";

export class PiContainerBase extends Cloudflare.Container<PiContainerBase>()("PiContainerBase", {
  schedulingPolicy: "durable_object",
  image: "node:22-bookworm",
}) {}

const SandboxLive = AICloudflare.Sandboxes(PiContainerBase).pipe(
  Layer.provide(AICloudflare.SnapshotWorkspaces()),
);

export class PiContainerWorkspace extends Cloudflare.DurableObject<PiContainerWorkspace>()(
  "PiContainerWorkspace",
  workspace(SandboxLive),
) {}

/** The Worker is given the Layer too: that declares the sandboxes' Durable Object class on it. */
export default class PiContainerApi extends Cloudflare.Worker<PiContainerApi>()(
  "PiContainerApi",
  { main: import.meta.url },
  api(PiContainerWorkspace).pipe(Effect.provide(SandboxLive)),
) {}
