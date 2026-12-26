import * as AI from "@alchemy.run/ai";
import * as AIDaytona from "@alchemy.run/ai/Daytona";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { api, desk } from "../sandboxes/desk.ts";

// A bucket volume mounts only in an image with CA certificates, so not a slim one.
const Base = Daytona.Image("DaytonaWorkspacesBase", { image: "node:22-bookworm" });

// Disk volumes need the organization's `disk_volumes` feature.
const Files = Daytona.Volume("DaytonaWorkspacesFiles", { type: "bucket" });

/** Sandboxes that keep their files on a volume, mounted as each one is created. */
const SandboxLive = AIDaytona.Sandboxes(Base).pipe(
  Layer.provide(AIDaytona.VolumeWorkspaces(Files)),
);

export class DaytonaDesk extends Cloudflare.DurableObject<DaytonaDesk>()(
  "DaytonaDesk",
  desk(SandboxLive),
) {}

export default class DaytonaApi extends Cloudflare.Worker<DaytonaApi>()(
  "DaytonaApi",
  { main: import.meta.url },
  api(DaytonaDesk),
) {}

/**
 * A pairing Daytona cannot serve: it mounts a volume as it creates a
 * sandbox, and these sandboxes are the machine the program runs on.
 */
export class DaytonaRefused extends Cloudflare.Worker<DaytonaRefused>()(
  "DaytonaRefused",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(
    Effect.provide(AI.LocalSandboxes().pipe(Layer.provide(AIDaytona.VolumeWorkspaces(Files)))),
  ),
) {}
