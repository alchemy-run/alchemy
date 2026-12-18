import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { asAdmin } from "./Credentials.ts";
import type { PluginInstallation } from "./Plugin.ts";
import type { Providers } from "./Providers.ts";

/** Every plugin request names this beta. */
const PLUGINS_BETA = ["ce-plugins-2026-09-01"];

/** The marketplace the props name does not exist. */
export class PluginMarketplaceNotFound extends Data.TaggedError(
  "Anthropic.PluginMarketplaceNotFound",
)<{
  readonly message: string;
}> {}

export interface PluginMarketplaceProps {
  /**
   * The id of a marketplace your organization already has. Marketplaces
   * are connected in the Console; the API cannot create one. Changing it
   * replaces this resource.
   */
  marketplace: string;
  /**
   * Whether members get the marketplace's plugins unless a plugin says
   * otherwise: `available` to install, `auto_install`, `required`, or
   * `not_available`.
   */
  defaultInstallation: PluginInstallation;
}

export interface PluginMarketplaceAttributes {
  /** The marketplace's id. */
  marketplaceId: string;
  /** The marketplace's name. */
  name: string;
  /** Whether members get its plugins by default. */
  defaultInstallation: string;
  /** The default before this stack first changed it; destroying puts it back. */
  defaultInstallationBefore: string | undefined;
}

export interface PluginMarketplace extends Resource<
  "Anthropic.PluginMarketplace",
  PluginMarketplaceProps,
  PluginMarketplaceAttributes,
  never,
  Providers
> {}

/**
 * The default for one of your organization's Claude Code plugin
 * marketplaces: whether members get its plugins, unless a {@link Plugin}
 * says otherwise.
 *
 * A marketplace is connected in the Console, so this resource configures
 * one that exists and never creates or removes it. Destroying the resource
 * puts back the default it had before the stack first changed it.
 *
 * Managing it takes an Admin API key with the `write:plugins` scope
 * (`adminApiKey` in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://code.claude.com/docs/en/plugin-marketplaces
 *
 * ### Setting a marketplace's default
 * **Example:** Install every plugin of the internal marketplace
 * ```typescript
 * yield* Anthropic.PluginMarketplace("Internal", {
 *   marketplace: "plgmkt_01WCz1FkmYMm4gnmykNKUu3Q",
 *   defaultInstallation: "auto_install",
 * });
 * ```
 *
 * @resource
 * @product Claude Code
 */
export const PluginMarketplace = Resource<PluginMarketplace>("Anthropic.PluginMarketplace");

const observeMarketplace = (marketplaceId: string) =>
  organizations
    .getPluginMarketplace({ marketplace_id: marketplaceId, anthropicBeta: PLUGINS_BETA })
    .pipe(
      Effect.map((found): organizations.BetaPluginMarketplace | undefined => found),
      Effect.catchTag("NotFound", () => Effect.undefined),
      asAdmin,
    );

const setDefault = (marketplaceId: string, preference: string) =>
  organizations
    .updatePluginMarketplace({
      marketplace_id: marketplaceId,
      default_installation_preference: preference,
      anthropicBeta: PLUGINS_BETA,
    })
    .pipe(asAdmin);

export const PluginMarketplaceProvider = () =>
  Provider.effect(
    PluginMarketplace,
    Effect.gen(function* () {
      return {
        stables: ["marketplaceId", "defaultInstallationBefore"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (news.marketplace !== output.marketplaceId) return { action: "replace" } as const;
        }),
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const marketplace = yield* observeMarketplace(output.marketplaceId);
          if (marketplace === undefined) return undefined;
          return {
            marketplaceId: marketplace.id,
            name: marketplace.name,
            defaultInstallation: marketplace.default_installation_preference ?? "",
            defaultInstallationBefore: output.defaultInstallationBefore,
          };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the marketplace must already exist.
          let marketplace = yield* observeMarketplace(news.marketplace);
          if (marketplace === undefined) {
            return yield* new PluginMarketplaceNotFound({
              message: `There is no plugin marketplace ${news.marketplace}. Connect one in the Console and use its id.`,
            });
          }
          const before =
            output !== undefined
              ? output.defaultInstallationBefore
              : (marketplace.default_installation_preference ?? undefined);

          // Sync
          if (marketplace.default_installation_preference !== news.defaultInstallation) {
            yield* session.note(`Setting the default of marketplace ${marketplace.name}...`);
            marketplace = yield* setDefault(marketplace.id, news.defaultInstallation);
          }
          return {
            marketplaceId: marketplace.id,
            name: marketplace.name,
            defaultInstallation: marketplace.default_installation_preference ?? "",
            defaultInstallationBefore: before,
          };
        }),
        // Puts back the default the marketplace had; the marketplace stays.
        delete: Effect.fn(function* ({ output }) {
          const marketplace = yield* observeMarketplace(output.marketplaceId);
          const before = output.defaultInstallationBefore;
          if (marketplace === undefined || before === undefined) return;
          if (marketplace.default_installation_preference !== before) {
            yield* setDefault(marketplace.id, before);
          }
        }),
      };
    }),
  );
