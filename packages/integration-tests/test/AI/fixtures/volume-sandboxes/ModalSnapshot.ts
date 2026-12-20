import * as AI from "@alchemy.run/ai";
import * as AIModal from "@alchemy.run/ai/Modal";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Modal from "@alchemy.run/modal";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { api, desk } from "../sandboxes/desk.ts";

const Base = Effect.gen(function* () {
  const app = yield* Modal.App("ModalSnapshotApp", {});
  return yield* Modal.Image("ModalSnapshotBase", {
    app,
    image: "debian:bookworm-slim",
    // Modal gives identical builds one image id, and destroying a stack
    // deletes it: an image of its own keeps this suite apart from the others.
    commands: ["RUN echo snapshot > /fixture.txt"],
  });
});

/** Sandboxes whose disk is saved as an image when they are suspended. */
const SandboxLive = AIModal.Sandboxes(Base).pipe(Layer.provide(AIModal.SnapshotWorkspaces()));

export class ModalSnapshotDesk extends Cloudflare.DurableObject<ModalSnapshotDesk>()(
  "ModalSnapshotDesk",
  desk(SandboxLive),
) {}

export default class ModalSnapshotApi extends Cloudflare.Worker<ModalSnapshotApi>()(
  "ModalSnapshotApi",
  { main: import.meta.url },
  api(ModalSnapshotDesk),
) {}

/** A pairing Modal cannot serve: only its own sandboxes have a disk it can save. */
export class ModalSnapshotRefused extends Cloudflare.Worker<ModalSnapshotRefused>()(
  "ModalSnapshotRefused",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(Effect.provide(AI.LocalSandboxes().pipe(Layer.provide(AIModal.SnapshotWorkspaces())))),
) {}
