import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ConnectSandbox } from "./ConnectSandbox.ts";
import { makeProjectAccess } from "./DaytonaBindings.ts";
import type { Sandbox } from "./Sandbox.ts";
import { makeConnectedSandbox } from "./SandboxClient.ts";

/** {@link ConnectSandbox} over Daytona v2's HTTP API; works on any host. */
export const ConnectSandboxHttp = Layer.effect(
  ConnectSandbox,
  Effect.gen(function* () {
    const access = yield* makeProjectAccess;
    return Effect.fn(function* (sandbox: Sandbox) {
      const { authorize } = yield* access(`${sandbox.LogicalId}Connect`, [
        "read:sandboxes",
        "write:sandboxes",
        "delete:sandboxes",
        "write:snapshots",
        "write:images",
      ]);
      const sandboxId = yield* sandbox.sandboxId;
      const name = yield* sandbox.name;
      const regionId = yield* sandbox.regionId;
      const toolboxProxyUrl = yield* sandbox.toolboxProxyUrl;
      const identity = Effect.all({ id: sandboxId, name, regionId, toolboxProxyUrl });
      return makeConnectedSandbox(identity, authorize);
    });
  }),
);
