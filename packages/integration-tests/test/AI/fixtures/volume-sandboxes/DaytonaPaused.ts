import * as AI from "@alchemy.run/ai";
import * as AIDaytona from "@alchemy.run/ai/Daytona";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import * as Layer from "effect/Layer";
import { api, desk } from "../sandboxes/desk.ts";
import { Base } from "./DaytonaSnapshot.ts";

/** Pre-baked Daytona.Snapshot base paired with suspend: "pause" to keep live processes warm. */
const WarmSource = Daytona.Sandbox("DaytonaWarmSource", { image: Base, persistent: true });
const WarmSnapshot = Daytona.Snapshot("DaytonaWarmSnapshot", { sandbox: WarmSource });

const PausedSnapshotBaseLive = AIDaytona.Sandboxes(WarmSnapshot, { suspend: "pause" }).pipe(
  Layer.provide(AI.EphemeralWorkspaces),
);

export class DaytonaPausedDesk extends Cloudflare.DurableObject<DaytonaPausedDesk>()(
  "DaytonaPausedDesk",
  desk(PausedSnapshotBaseLive),
) {}

export default class DaytonaPausedApi extends Cloudflare.Worker<DaytonaPausedApi>()(
  "DaytonaPausedApi",
  { main: import.meta.url },
  api(DaytonaPausedDesk),
) {}
