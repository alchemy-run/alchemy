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
 * Answer a `/workspace/<action>?key=<key>` request, or `undefined` for any
 * other path.
 */
export const workspaceRoutes = (
  sandboxes: AI.Sandboxes["Service"],
  url: URL,
): Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, RuntimeContext> | undefined => {
  if (!url.pathname.startsWith("/workspace/")) return undefined;
  const action = url.pathname.slice("/workspace/".length);
  const key = url.searchParams.get("key") ?? "";
  return Effect.gen(function* () {
    if (action === "write") {
      const sandbox = sandboxOf(yield* sandboxes.open(key));
      yield* sandbox.writeFile(FILE, `kept by ${key}\n`);
      return yield* HttpServerResponse.json({ wrote: true });
    }
    if (action === "read") {
      const sandbox = sandboxOf(yield* sandboxes.open(key));
      const found = yield* sandbox.exec(`cat ${FILE}`);
      return yield* HttpServerResponse.json({
        text: found.exitCode === 0 ? (found.stdout ?? "") : null,
      });
    }
    if (action === "suspend") {
      yield* sandboxes.suspend(key);
      return yield* HttpServerResponse.json({ suspended: true });
    }
    if (action === "remove") {
      yield* sandboxes.remove(key);
      // Removing what is gone does nothing.
      yield* sandboxes.remove(key);
      return yield* HttpServerResponse.json({ removed: true });
    }
    return HttpServerResponse.text("not found", { status: 404 });
  });
};
