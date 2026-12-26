import * as AI from "@alchemy.run/ai";
import * as AIDaytona from "@alchemy.run/ai/Daytona";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { api, desk } from "../sandboxes/desk.ts";

export const Base = Daytona.Image("DaytonaSnapshotBase", { image: "node:22-bookworm" });

/** Sandboxes whose memory, disk, and processes are captured as full snapshots on suspend. */
const SnapshotSandboxLive = AIDaytona.Sandboxes(Base).pipe(
  Layer.provide(AIDaytona.SnapshotWorkspaces()),
);

export class DaytonaSnapshotDesk extends Cloudflare.DurableObject<DaytonaSnapshotDesk>()(
  "DaytonaSnapshotDesk",
  desk(SnapshotSandboxLive),
) {}

export default class DaytonaSnapshotApi extends Cloudflare.Worker<DaytonaSnapshotApi>()(
  "DaytonaSnapshotApi",
  { main: import.meta.url },
  api(DaytonaSnapshotDesk),
) {}

/** A pairing Daytona cannot serve: only its own sandboxes have memory+disk snapshots. */
export class DaytonaSnapshotRefused extends Cloudflare.Worker<DaytonaSnapshotRefused>()(
  "DaytonaSnapshotRefused",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(Effect.provide(AI.LocalSandboxes().pipe(Layer.provide(AIDaytona.SnapshotWorkspaces())))),
) {}
