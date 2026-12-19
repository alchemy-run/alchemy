import * as Effect from "effect/Effect";
import type { ApiKeyPermission } from "../Account/ApiKey.ts";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { Application } from "./Application.ts";

/**
 * Shared scaffolding for the HTTP-backed bindings on a Magic Containers
 * application (logs, statistics, overview, restart, exec).
 *
 * Each binding adds one permission, limited to the bound application, to the
 * host's scoped API key through {@link BunnyBindings.Bind}, and calls its
 * distilled operations with that key.
 *
 * NOT exported from `index.ts`.
 */
export const makeHttpApplicationBinding = <Operations, Client>(options: {
  /** The distilled operations, each resolved with {@link BunnyBindings.withCredentials}. */
  operations: Effect.Effect<Operations>;
  /** The one permission the operations need on the bound application. */
  permission: ApiKeyPermission;
  /** Label the binding: ``(bind, app) => bind`Bunny.Containers.Restart(${app})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    application: Application,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (operations: Operations, appId: Effect.Effect<string>) => Client;
}) =>
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const operations = yield* options.operations;

    return Effect.fn(function* (application: Application) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* options.bind(
          bind,
          application,
        )({
          permissions: [options.permission],
          resources: { magiccontainers: [application.applicationId] },
        });
      }
      const appId = yield* application.applicationId;
      return options.makeClient(operations, appId);
    });
  });
