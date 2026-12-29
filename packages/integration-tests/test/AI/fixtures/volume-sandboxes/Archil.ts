import * as AI from "@alchemy.run/ai";
import * as AIArchil from "@alchemy.run/ai/Archil";
import * as Archil from "@alchemy.run/archil";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { api, desk } from "../sandboxes/desk.ts";

const Base = Archil.Image("ArchilWorkspacesBase", { image: "debian:bookworm-slim" });

const Files = Archil.Disk("ArchilWorkspacesFiles", {});

/** Sandboxes that keep their files on a disk, mounted as each one is created. */
const SandboxLive = AIArchil.Sandboxes(Base).pipe(Layer.provide(AIArchil.DiskWorkspaces(Files)));

export class ArchilDesk extends Cloudflare.DurableObject<ArchilDesk>()(
  "ArchilDesk",
  desk(SandboxLive),
) {}

export default class ArchilApi extends Cloudflare.Worker<ArchilApi>()(
  "ArchilApi",
  { main: import.meta.url },
  api(ArchilDesk),
) {}

/**
 * A pairing Archil cannot serve here: it mounts a disk as it creates a
 * sandbox, and these sandboxes are the machine the program runs on.
 */
export class ArchilRefused extends Cloudflare.Worker<ArchilRefused>()(
  "ArchilRefused",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(Effect.provide(AI.LocalSandboxes().pipe(Layer.provide(AIArchil.DiskWorkspaces(Files))))),
) {}
