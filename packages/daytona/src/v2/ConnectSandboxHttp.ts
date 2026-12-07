import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ConnectSandbox } from "./ConnectSandbox.ts";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import type { Sandbox } from "./Sandbox.ts";
import { makeConnectedSandbox } from "./SandboxClient.ts";

/**
 * {@link ConnectSandbox} over Daytona v2's HTTP API; works on any host.
 *
 * Binds a key with `read:sandboxes` and `write:sandboxes` (toolbox calls and
 * sandbox access tokens need write; the handle can't delete). Daytona v2 keys
 * hold project permissions only, so the key reaches every sandbox in the
 * project, not just this one.
 */
export const ConnectSandboxHttp = Layer.effect(
  ConnectSandbox,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* (sandbox: Sandbox) {
      const key = yield* bind`${sandbox}Connect`({
        permissions: ["read:sandboxes", "write:sandboxes"],
      });
      const authorize = withCredentials(key);
      const sandboxId = yield* sandbox.sandboxId;
      const name = yield* sandbox.name;
      const regionId = yield* sandbox.regionId;
      const toolboxProxyUrl = yield* sandbox.toolboxProxyUrl;
      const identity = Effect.all({ id: sandboxId, name, regionId, toolboxProxyUrl });
      return makeConnectedSandbox(identity, authorize);
    });
  }),
);
