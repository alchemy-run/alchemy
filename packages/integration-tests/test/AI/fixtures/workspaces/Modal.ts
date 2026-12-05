import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as AIModal from "@alchemy.run/ai/Modal";
import { sandboxOf } from "@alchemy.run/ai/Sandbox";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Modal from "@alchemy.run/modal";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/** Modal ends an idle sandbox and keeps nothing of it: the next one is empty. The image has git. */
const Sandboxes = AIModal.Sandboxes(
  Effect.gen(function* () {
    const app = yield* Modal.App("AIWorkspaceModalApp", {});
    return yield* Modal.Image("AIWorkspaceModalBase", { app, image: "node:22-bookworm" });
  }),
  { idleTimeout: "2 minutes" },
);

/** What the desk answers, for the sandbox of one key. */
interface Desk {
  exec(key: string, command: string): Effect.Effect<unknown, unknown, RuntimeContext>;
  write(key: string, path: string, text: string): Effect.Effect<unknown, unknown, RuntimeContext>;
  read(key: string, path: string): Effect.Effect<{ text: string }, unknown, RuntimeContext>;
  lose(key: string): Effect.Effect<unknown, unknown, RuntimeContext>;
  remove(key: string): Effect.Effect<unknown, unknown, RuntimeContext>;
}

/**
 * Uses sandboxes whose `/workspace` is kept in this object's storage, as a
 * harness does. `lose` ends a sandbox behind the workspace's back, as Modal
 * does to an idle one.
 */
export class WorkspaceDesk extends Cloudflare.DurableObject<WorkspaceDesk>()(
  "AIWorkspaceModalDesk",
  Effect.gen(function* () {
    const platform = yield* AI.Sandboxes;
    const kept = yield* AI.Sandboxes.pipe(
      Effect.provide(
        AI.Workspace("/workspace").pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(AI.Sandboxes, platform),
              AICloudflare.DurableObjectWorkspaces,
            ),
          ),
        ),
      ),
    );

    return Effect.succeed({
      exec: (key, command) =>
        Effect.flatMap(kept.open(key), (sandbox) => sandbox.exec(command, { timeout: 60_000 })),
      write: (key, path, text) =>
        Effect.flatMap(kept.open(key), (sandbox) => sandboxOf(sandbox).writeFile(path, text)),
      read: (key, path) =>
        Effect.flatMap(kept.open(key), (sandbox) =>
          Effect.map(sandboxOf(sandbox).readTextFile(path), (text) => ({ text })),
        ),
      lose: (key) => platform.remove(key),
      remove: (key) => kept.remove(key),
    } satisfies Desk);
  }).pipe(Effect.provide(Sandboxes)),
) {}

/** `POST /<key>/<action>` with the action's arguments as JSON. */
export default class WorkspaceApi extends Cloudflare.Worker<WorkspaceApi>()(
  "AIWorkspaceModalApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const desks = yield* WorkspaceDesk;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, key, action] = new URL(request.url, "http://api").pathname.split("/");
        if (key === undefined || key === "") {
          return HttpServerResponse.text("not found", { status: 404 });
        }
        // One desk for each key, so a test's sandbox has an object of its own.
        const desk = desks.getByName(key) as unknown as Desk;
        const body = (yield* request.json) as Record<string, string>;
        switch (action) {
          case "exec":
            return yield* HttpServerResponse.json(yield* desk.exec(key, body.command ?? ""));
          case "write":
            yield* desk.write(key, body.path ?? "", body.text ?? "");
            return yield* HttpServerResponse.json({ ok: true });
          case "read":
            return yield* HttpServerResponse.json(yield* desk.read(key, body.path ?? ""));
          case "lose":
            yield* desk.lose(key);
            return yield* HttpServerResponse.json({ ok: true });
          case "remove":
            yield* desk.remove(key);
            return yield* HttpServerResponse.json({ ok: true });
          default:
            return HttpServerResponse.text("not found", { status: 404 });
        }
      }).pipe(
        // Answer with the failure, so a test can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }),
) {}
