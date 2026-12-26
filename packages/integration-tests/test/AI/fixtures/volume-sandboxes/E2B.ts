import * as AI from "@alchemy.run/ai";
import * as AIE2B from "@alchemy.run/ai/E2B";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as E2B from "@alchemy.run/e2b";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { api, desk } from "../sandboxes/desk.ts";

const Base = E2B.Template("E2BWorkspacesBase", { image: "debian:bookworm-slim" });

const Files = E2B.Volume("E2BWorkspacesFiles", {});

/** Sandboxes that keep their files on a volume, mounted as each one is created. */
const SandboxLive = AIE2B.Sandboxes(Base).pipe(Layer.provide(AIE2B.VolumeWorkspaces(Files)));

export class E2BDesk extends Cloudflare.DurableObject<E2BDesk>()("E2BDesk", desk(SandboxLive)) {}

export default class E2BApi extends Cloudflare.Worker<E2BApi>()(
  "E2BApi",
  { main: import.meta.url },
  api(E2BDesk),
) {}

/**
 * A pairing E2B cannot serve: it mounts a volume as it creates a sandbox,
 * and these sandboxes are the machine the program runs on.
 */
export class E2BRefused extends Cloudflare.Worker<E2BRefused>()(
  "E2BRefused",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(Effect.provide(AI.LocalSandboxes().pipe(Layer.provide(AIE2B.VolumeWorkspaces(Files))))),
) {}
