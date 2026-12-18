import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropicAdmin } from "./AnthropicBindings.ts";
import { ReadPlugins, type PluginsClient } from "./ReadPlugins.ts";

/** Every plugin request names this beta. */
const anthropicBeta = ["ce-plugins-2026-09-01"];

/**
 * HTTP implementation of {@link ReadPlugins}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const plugins = yield* Anthropic.ReadPlugins();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadPluginsHttp))
 * ```
 *
 * @layer
 * @product Claude Code
 * @provides Anthropic.ReadPlugins
 */
export const ReadPluginsHttp = Layer.succeed(
  ReadPlugins,
  Effect.fn("Anthropic.ReadPlugins")(function* () {
    const auth = yield* bindAnthropicAdmin;
    const client: PluginsClient = {
      list: (options) =>
        auth.authorizeStream(organizations.listPlugins.items({ ...options, anthropicBeta })),
      versions: (pluginId) =>
        auth.authorizeStream(
          organizations.listPluginVersions.items({ plugin_id: pluginId, anthropicBeta }),
        ),
      version: (pluginId, version) =>
        auth
          .authorize(
            organizations.getPluginVersion({ plugin_id: pluginId, version, anthropicBeta }),
          )
          .pipe(
            Effect.map((found): organizations.BetaPluginVersion | undefined => found),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      download: (pluginId, version) =>
        Stream.unwrap(
          auth
            .authorize(
              organizations.getPluginVersionContent({
                plugin_id: pluginId,
                version,
                anthropicBeta,
              }),
            )
            .pipe(Effect.map((response) => response.body)),
        ),
      shares: (pluginId, options) =>
        auth.authorizeStream(
          organizations.listPluginShares.items({ ...options, plugin_id: pluginId, anthropicBeta }),
        ),
      marketplaces: (options) =>
        auth.authorizeStream(
          organizations.listPluginMarketplaces.items({ ...options, anthropicBeta }),
        ),
      validateRepository: (repositoryUrl, options) =>
        auth.authorize(
          organizations.validatePluginMarketplaceRepository({
            repository_url: repositoryUrl,
            ref: options?.ref,
            anthropicBeta,
          }),
        ),
      validateArchive: (archive) =>
        auth.authorize(organizations.validatePluginMarketplaceArchive({ archive, anthropicBeta })),
    };
    return client;
  }),
);
