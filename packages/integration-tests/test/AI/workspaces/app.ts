/**
 * What a workspaces conformance fixture serves: the routes `conformance.ts`
 * drives, over whichever `AI.Sandboxes` the fixture was given. A fixture
 * answers `/workspace/*` with {@link workspaceRoutes} and deploys; it never
 * copies the cases.
 */
import type * as AI from "@alchemy.run/ai";
import { sandboxOf } from "@alchemy.run/ai/Sandbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** A file every case writes and looks for, by a path relative to the workspace. */
const FILE = "conformance/kept.txt";

/**
 * Do one action for the sandbox of `key`, and answer what the cases read.
 * `undefined` for an action there is none of. A fixture whose sandboxes sit
 * behind a call of its own (a Durable Object) runs this there.
 */
export const workspaceAction = (
  sandboxes: AI.Sandboxes["Service"],
  action: string,
  key: string,
): Effect.Effect<Record<string, unknown> | undefined, unknown, RuntimeContext> =>
  Effect.gen(function* () {
    if (action === "write") {
      const sandbox = sandboxOf(yield* sandboxes.open(key));
      yield* sandbox.writeFile(FILE, `kept by ${key}\n`);
      return { wrote: true };
    }
    if (action === "read") {
      const sandbox = sandboxOf(yield* sandboxes.open(key));
      const found = yield* sandbox.exec(`cat ${FILE}`);
      return { text: found.exitCode === 0 ? (found.stdout ?? "") : null };
    }
    if (action === "suspend") {
      yield* sandboxes.suspend(key);
      return { suspended: true };
    }
    if (action === "remove") {
      yield* sandboxes.remove(key);
      // Removing what is gone does nothing.
      yield* sandboxes.remove(key);
      return { removed: true };
    }
    return undefined;
  });

/** The action and key of a `/workspace/<action>?key=<key>` request, or `undefined` for any other path. */
export const workspaceRequest = (url: URL): { action: string; key: string } | undefined =>
  url.pathname.startsWith("/workspace/")
    ? {
        action: url.pathname.slice("/workspace/".length),
        key: url.searchParams.get("key") ?? "",
      }
    : undefined;

/**
 * Answer a `/workspace/<action>?key=<key>` request, or `undefined` for any
 * other path.
 */
export const workspaceRoutes = (
  sandboxes: AI.Sandboxes["Service"],
  url: URL,
): Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, RuntimeContext> | undefined => {
  const request = workspaceRequest(url);
  if (request === undefined) return undefined;
  return Effect.flatMap(workspaceAction(sandboxes, request.action, request.key), (answer) =>
    answer === undefined
      ? Effect.succeed(HttpServerResponse.text("not found", { status: 404 }))
      : HttpServerResponse.json(answer),
  );
};
