import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { api, desk } from "./desk.ts";

/** A small image with only busybox: the sandbox needs nothing installed. */
export class SnapshotBase extends Cloudflare.Container<SnapshotBase>()("SnapshotBase", {
  schedulingPolicy: "durable_object",
  image: "alpine:3.21",
}) {}

/** Sandboxes that keep everything in a snapshot, which is the default. */
const SandboxLive = AICloudflare.Sandboxes(SnapshotBase, { snapshot: { after: "2 seconds" } }).pipe(
  Layer.provide(AI.EphemeralWorkspaces),
);

/** Builds the Layer for itself, as each session of a hosted process does. */
export class SnapshotDesk extends Cloudflare.DurableObject<SnapshotDesk>()(
  "SnapshotDesk",
  desk(SandboxLive),
) {}

/** The Worker is given the Layer too: that declares the sandboxes' Durable Object class on it. */
export default class SnapshotApi extends Cloudflare.Worker<SnapshotApi>()(
  "SnapshotApi",
  { main: import.meta.url },
  api(SnapshotDesk).pipe(Effect.provide(SandboxLive)),
) {}
