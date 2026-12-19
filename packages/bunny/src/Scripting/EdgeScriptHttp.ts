import * as Effect from "effect/Effect";
import type { ApiKeyPermission } from "../Account/ApiKey.ts";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { EdgeScript } from "./EdgeScript.ts";

/**
 * Shared scaffolding for the HTTP-backed bindings on an Edge Script
 * (statistics, logs).
 *
 * Each binding adds one permission, limited to the bound script, to the
 * host's scoped API key through {@link BunnyBindings.Bind}, and calls its
 * distilled operations with that key.
 *
 * NOT exported from `index.ts`.
 */
export const makeHttpEdgeScriptBinding = <Operations, Client>(options: {
  /** The distilled operations, each resolved with {@link BunnyBindings.withCredentials}. */
  operations: Effect.Effect<Operations>;
  /** The one permission the operations need on the bound script. */
  permission: ApiKeyPermission;
  /** Label the binding: ``(bind, script) => bind`Bunny.Scripting.ListLogs(${script})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    script: EdgeScript,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (operations: Operations, scriptId: Effect.Effect<number>) => Client;
}) =>
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const operations = yield* options.operations;

    return Effect.fn(function* (script: EdgeScript) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* options.bind(
          bind,
          script,
        )({ permissions: [options.permission], resources: { edgescript: [script.scriptId] } });
      }
      const scriptId = yield* script.scriptId;
      return options.makeClient(operations, scriptId);
    });
  });
