import * as AI from "@alchemy.run/ai";
import * as AIModal from "@alchemy.run/ai/Modal";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Modal from "@alchemy.run/modal";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { api, desk } from "../sandboxes/desk.ts";

const Base = Effect.gen(function* () {
  const app = yield* Modal.App("ModalWorkspacesApp", {});
  return yield* Modal.Image("ModalWorkspacesBase", { app, image: "debian:bookworm-slim" });
});

const Files = Modal.Volume("ModalWorkspacesFiles", {});

/** Sandboxes that keep their files on a Volume, mounted as each one is created. */
const SandboxLive = AIModal.Sandboxes(Base).pipe(Layer.provide(AIModal.VolumeWorkspaces(Files)));

export class ModalDesk extends Cloudflare.DurableObject<ModalDesk>()(
  "ModalDesk",
  desk(SandboxLive),
) {}

export default class ModalApi extends Cloudflare.Worker<ModalApi>()(
  "ModalApi",
  { main: import.meta.url },
  api(ModalDesk),
) {}

/**
 * A pairing Modal cannot serve: it mounts a volume as it creates a sandbox,
 * and these sandboxes are the machine the program runs on.
 */
export class ModalRefused extends Cloudflare.Worker<ModalRefused>()(
  "ModalRefused",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(Effect.provide(AI.LocalSandboxes().pipe(Layer.provide(AIModal.VolumeWorkspaces(Files))))),
) {}
