import type * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as Stream from "effect/Stream";

/** A request's filters: the request without its paging and header members. */
type Filters<Request> = Omit<Request, "limit" | "page" | "anthropicBeta" | "anthropicVersion">;

/** Read your organization's plugins and marketplaces, and check one before adding it. */
export interface PluginsClient {
  /** The organization's plugins. */
  list(
    options?: Filters<organizations.ListPluginsRequest>,
  ): Stream.Stream<organizations.BetaPlugin, organizations.ListPluginsError, RuntimeContext>;
  /** One plugin's versions, newest first. */
  versions(
    pluginId: string,
  ): Stream.Stream<
    organizations.BetaPluginVersion,
    organizations.ListPluginVersionsError,
    RuntimeContext
  >;
  /** One version of a plugin, or `undefined`. */
  version(
    pluginId: string,
    version: string,
  ): Effect.Effect<
    organizations.BetaPluginVersion | undefined,
    organizations.GetPluginVersionError,
    RuntimeContext
  >;
  /** A version's files as an archive, streamed as it arrives. */
  download(
    pluginId: string,
    version: string,
  ): Stream.Stream<
    Uint8Array,
    organizations.GetPluginVersionContentError | HttpClientError.HttpClientError,
    RuntimeContext
  >;
  /** Who a plugin is shared with. */
  shares(
    pluginId: string,
    options?: Pick<organizations.ListPluginSharesRequest, "target_type">,
  ): Stream.Stream<
    organizations.BetaPluginShare,
    organizations.ListPluginSharesError,
    RuntimeContext
  >;
  /** The organization's plugin marketplaces. */
  marketplaces(
    options?: Filters<organizations.ListPluginMarketplacesRequest>,
  ): Stream.Stream<
    organizations.BetaPluginMarketplace,
    organizations.ListPluginMarketplacesError,
    RuntimeContext
  >;
  /** Checks a marketplace in a git repository, without adding it. */
  validateRepository(
    repositoryUrl: string,
    options?: { readonly ref?: string },
  ): Effect.Effect<
    organizations.BetaPluginMarketplaceValidationReport,
    organizations.ValidatePluginMarketplaceRepositoryError,
    RuntimeContext
  >;
  /** Checks a marketplace in an archive, without adding it. */
  validateArchive(
    archive: Blob | Uint8Array | ArrayBuffer,
  ): Effect.Effect<
    organizations.BetaPluginMarketplaceValidationReport,
    organizations.ValidatePluginMarketplaceArchiveError,
    RuntimeContext
  >;
}

/**
 * Read your organization's Claude Code plugins and marketplaces from your
 * own code, and check a marketplace before anyone adds it: a page that
 * lists what each group has installed, or a CI step that validates a
 * marketplace repository on every push.
 *
 * To publish a plugin, declare a {@link Plugin}.
 *
 * Plugins take a credential with the plugin scopes. An Admin API key
 * without them is refused with `MissingScopes`.
 *
 * :::caution
 * The host is given the organization's Admin API key, bound into it as a
 * secret. Bind this only into a host you trust with that.
 * :::
 *
 * ### Reading plugins
 * **Example:** Every plugin and its newest version
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const plugins = yield* Anthropic.ReadPlugins();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const all = yield* plugins.list().pipe(Stream.runCollect);
 *         const newest = yield* plugins.versions(all[0].id).pipe(Stream.runHead);
 *         return yield* HttpServerResponse.json({ plugins: all.length, newest: Option.getOrUndefined(newest)?.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadPluginsHttp)),
 * ) {}
 * ```
 *
 * ### Checking a marketplace
 * **Example:** Validate a repository before adding it
 * ```typescript
 * const report = yield* plugins.validateRepository("https://github.com/acme/plugins", {
 *   ref: "main",
 * });
 * ```
 *
 * @binding
 * @product Claude Code
 */
export interface ReadPlugins extends Binding.Service<
  ReadPlugins,
  "Anthropic.ReadPlugins",
  () => Effect.Effect<PluginsClient>
> {}

export const ReadPlugins = Binding.Service<ReadPlugins>("Anthropic.ReadPlugins");
