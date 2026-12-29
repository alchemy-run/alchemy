import * as AI from "@alchemy.run/ai";
import { sandboxOf } from "@alchemy.run/ai/Sandbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { workspaceAction, workspaceRequest } from "../../workspaces/app.ts";

/** What a desk answers: every `AI.Sandboxes` call, for the sandbox of one key. */
export interface Desk {
  exec(
    key: string,
    command: string | [string, ...string[]],
    options?: { cwd?: string; env?: Record<string, string>; timeout?: number },
  ): Effect.Effect<unknown, unknown, RuntimeContext>;
  start(
    key: string,
    command: string,
    until: string,
  ): Effect.Effect<{ output: string }, unknown, RuntimeContext>;
  write(key: string, path: string, base64: string): Effect.Effect<unknown, unknown, RuntimeContext>;
  read(key: string, path: string): Effect.Effect<{ base64: string }, unknown, RuntimeContext>;
  suspend(key: string): Effect.Effect<unknown, unknown, RuntimeContext>;
  remove(key: string): Effect.Effect<unknown, unknown, RuntimeContext>;
  /** One action of the workspaces conformance cases. */
  workspace(
    action: string,
    key: string,
  ): Effect.Effect<Record<string, unknown> | undefined, unknown, RuntimeContext>;
}

/** A Durable Object that uses the sandboxes of the Layer it is given, as a harness does. */
export const desk = <E, R>(sandboxes: Layer.Layer<AI.Sandboxes, E, R>) =>
  Effect.gen(function* () {
    const service = yield* AI.Sandboxes;

    return Effect.succeed({
      exec: (key, command, options) =>
        Effect.flatMap(service.open(key), (sandbox) => sandbox.exec(command, options)),
      // Follow a background command until it has printed `until`, then kill it.
      start: (key, command, until) =>
        Effect.gen(function* () {
          const sandbox = yield* service.open(key);
          const process = yield* sandbox.start(command);
          const decoder = new TextDecoder();
          let output = "";
          yield* process.output.pipe(
            Stream.takeUntil((piece) => {
              output += decoder.decode(piece.data, { stream: true });
              return output.includes(until);
            }),
            Stream.runDrain,
          );
          yield* process.kill();
          return { output };
        }).pipe(Effect.scoped),
      // Files as a tool reads and writes them, through `AI.Sandbox`.
      write: (key, path, base64) =>
        Effect.flatMap(service.open(key), (sandbox) =>
          sandboxOf(sandbox).writeFile(
            path,
            Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
          ),
        ),
      read: (key, path) =>
        Effect.flatMap(service.open(key), (sandbox) =>
          Effect.map(sandboxOf(sandbox).readFile(path), (bytes) => ({
            base64: Base64.encode(bytes),
          })),
        ),
      suspend: (key) => service.suspend(key),
      remove: (key) => service.remove(key),
      workspace: (action, key) =>
        workspaceAction(service, action, key).pipe(
          // A tagged error does not cross the call to the Worker: say what it was.
          Effect.catchCause((cause) => Effect.die(new Error(Cause.pretty(cause)))),
        ),
    } satisfies Desk);
  }).pipe(Effect.provide(sandboxes));

/**
 * `POST /<key>/<action>` with the action's arguments as JSON, on the desk the
 * Worker hosts, and the workspaces conformance routes.
 */
export const api = <E, R>(desks: Effect.Effect<{ getByName(name: string): Desk }, E, R>) =>
  Effect.gen(function* () {
    const namespace = yield* desks;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        // One desk serves every key, as one harness serves every conversation.
        const object = namespace.getByName("desk");
        // `GET /workspace/<action>?key=`, the workspaces conformance cases.
        const conformance = workspaceRequest(url);
        if (conformance !== undefined) {
          const answer = yield* object.workspace(conformance.action, conformance.key);
          return answer === undefined
            ? HttpServerResponse.text("not found", { status: 404 })
            : yield* HttpServerResponse.json(answer);
        }
        const [, key, action] = url.pathname.split("/");
        if (key === undefined) return HttpServerResponse.text("not found", { status: 404 });
        const body = (yield* request.json) as Record<string, any>;
        switch (action) {
          case "exec":
            return yield* HttpServerResponse.json(
              yield* object.exec(key, body.command, body.options),
            );
          case "start":
            return yield* HttpServerResponse.json(
              yield* object.start(key, body.command, body.until),
            );
          case "write":
            yield* object.write(key, body.path, body.base64);
            return yield* HttpServerResponse.json({ ok: true });
          case "read":
            return yield* HttpServerResponse.json(yield* object.read(key, body.path));
          case "suspend":
            yield* object.suspend(key);
            return yield* HttpServerResponse.json({ ok: true });
          case "remove":
            yield* object.remove(key);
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
  });
