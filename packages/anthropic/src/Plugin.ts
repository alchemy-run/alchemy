import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import { hashBundle, readBundle } from "./internal/Bundle.ts";
import type { Providers } from "./Providers.ts";

/** Every plugin request names this beta. */
const PLUGINS_BETA = ["ce-plugins-2026-09-01"];

/** The plugin's files have no manifest. */
export class PluginInvalid extends Data.TaggedError("Anthropic.PluginInvalid")<{
  readonly message: string;
}> {}

/** Whether members get a plugin, and whether they can refuse it. */
export type PluginInstallation = "auto_install" | "available" | "not_available" | "required";

export interface PluginProps {
  /**
   * A directory holding the plugin: a `.claude-plugin/plugin.json`
   * manifest, plus the commands, agents, skills and hooks it ships.
   * Relative to where the deploy runs. Set this or `files`.
   */
  dir?: string;
  /**
   * The plugin's files inline, by path relative to the plugin's root. Must
   * include `.claude-plugin/plugin.json`. Set this or `dir`.
   */
  files?: Record<string, string>;
  /** What changed, shown with the version in the marketplace. */
  releaseNotes?: string;
  /**
   * Whether the organization's members get the plugin: `available` to
   * install, `auto_install` by default, `required`, or `not_available`.
   * @default the marketplace's default
   */
  installation?: PluginInstallation;
  /**
   * The same choice for single groups, by {@link RbacGroup} id: a group's
   * setting wins over the organization's for its members. Groups not listed
   * lose the setting they had.
   * @default no group has a setting of its own
   */
  groupInstallations?: Record<string, PluginInstallation>;
}

export interface PluginAttributes {
  /** The plugin's id. */
  pluginId: string;
  /** The plugin's name, from its manifest. */
  name: string;
  /** The id of the version members are served. */
  servedVersion: string;
  /** SHA-256 of the files the served version was built from. */
  contentHash: string;
}

export interface Plugin extends Resource<
  "Anthropic.Plugin",
  PluginProps,
  PluginAttributes,
  never,
  Providers
> {}

/**
 * A Claude Code plugin in your organization's marketplace: commands,
 * agents, skills and hooks your members install into Claude Code, or get
 * without asking.
 *
 * Changing the files uploads a new version of the same plugin and serves
 * it. Destroying the resource removes the plugin from the marketplace.
 *
 * Managing plugins takes an Admin API key with the `write:plugins` scope
 * (`adminApiKey` in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`). A
 * key with `api:admin` alone is refused.
 * @see https://code.claude.com/docs/en/plugins
 *
 * ### Publishing a Plugin
 * **Example:** A plugin from a folder
 * ```typescript
 * const reviewer = yield* Anthropic.Plugin("Reviewer", { dir: "./plugins/reviewer" });
 * ```
 *
 * **Example:** Installed for every member
 * ```typescript
 * const reviewer = yield* Anthropic.Plugin("Reviewer", {
 *   dir: "./plugins/reviewer",
 *   installation: "auto_install",
 *   releaseNotes: "Adds the /review-security command.",
 * });
 * ```
 *
 * **Example:** Required for one group, available to everyone else
 * ```typescript
 * const contractors = yield* Anthropic.RbacGroup("Contractors", {});
 * yield* Anthropic.Plugin("Reviewer", {
 *   dir: "./plugins/reviewer",
 *   installation: "available",
 *   groupInstallations: { [contractors.rbacGroupId]: "required" },
 * });
 * ```
 *
 * @resource
 * @product Claude Code
 */
export const Plugin = Resource<Plugin>("Anthropic.Plugin");

const MANIFEST = ".claude-plugin/plugin.json";

/** The plugin's files, read from `dir` or taken from `files`, and their hash. */
const loadBundle = Effect.fn(function* (props: PluginProps) {
  const contents = yield* readBundle(props);
  const manifest = contents.find(([name]) => name === MANIFEST);
  if (manifest === undefined) {
    return yield* new PluginInvalid({
      message: `A plugin needs a ${MANIFEST} manifest: set \`dir\` to a folder that has one, or add it to \`files\`.`,
    });
  }
  const name = /"name"\s*:\s*"([^"]+)"/.exec(new TextDecoder().decode(manifest[1]))?.[1];
  if (name === undefined) {
    return yield* new PluginInvalid({ message: `${MANIFEST} must have a \`name\`.` });
  }
  return {
    name,
    files: contents.map(([file, bytes]) => new File([bytes as BlobPart], file)),
    contentHash: yield* hashBundle(contents),
  };
});

const toAttributes = (plugin: organizations.BetaPlugin, contentHash: string): PluginAttributes => ({
  pluginId: plugin.id,
  name: plugin.name,
  servedVersion: plugin.served_version_id,
  contentHash,
});

const observePlugin = (pluginId: string) =>
  organizations.getPlugin({ plugin_id: pluginId, anthropicBeta: PLUGINS_BETA }).pipe(
    Effect.map((plugin): organizations.BetaPlugin | undefined => plugin),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asAdmin,
  );

/** The organization's plugin with this name: a lost state write is found again. */
const findByName = (name: string) =>
  organizations.listPlugins.items({ anthropicBeta: PLUGINS_BETA }).pipe(
    Stream.filter((plugin) => plugin.name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asAdmin,
  );

export const PluginProvider = () =>
  Provider.effect(
    Plugin,
    Effect.gen(function* () {
      return {
        stables: ["pluginId", "name"],
        // Files are read at plan, so a changed file is seen by comparing hashes.
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          const bundle = yield* loadBundle(news);
          if (bundle.contentHash !== output.contentHash) return { action: "update" } as const;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          if (output === undefined) {
            if (olds === undefined) return undefined;
            // A plugin of this name that this stack has no record of
            // publishing is somebody else's until adopted.
            const found = yield* findByName((yield* loadBundle(olds)).name);
            return found === undefined ? undefined : Unowned(toAttributes(found, ""));
          }
          const plugin = yield* observePlugin(output.pluginId);
          return plugin === undefined ? undefined : toAttributes(plugin, output.contentHash);
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          const bundle = yield* loadBundle(news);

          // Observe — the id in state, else the plugin of the manifest's name.
          let plugin =
            output !== undefined
              ? yield* observePlugin(output.pluginId)
              : yield* findByName(bundle.name);

          // Ensure — creating a plugin uploads its first version.
          if (plugin === undefined) {
            yield* session.note("Publishing the plugin...");
            plugin = yield* organizations
              .createPlugin({
                files: [...bundle.files],
                release_notes: news.releaseNotes,
                anthropicBeta: PLUGINS_BETA,
              })
              .pipe(asAdmin);
          } else if (output?.contentHash !== bundle.contentHash) {
            // Sync — changed files are a new version, which is then served.
            yield* session.note(`Publishing a new version of ${plugin.name}...`);
            const version = yield* organizations
              .createPluginVersion({
                plugin_id: plugin.id,
                files: [...bundle.files],
                release_notes: news.releaseNotes,
                anthropicBeta: PLUGINS_BETA,
              })
              .pipe(asAdmin);
            plugin = yield* organizations
              .updatePlugin({
                plugin_id: plugin.id,
                served_version_id: version.id,
                anthropicBeta: PLUGINS_BETA,
              })
              .pipe(asAdmin);
          }

          // Sync — who gets it, against what the API reports.
          if (
            news.installation !== undefined &&
            plugin.organization_installation_preference !== news.installation
          ) {
            yield* organizations
              .setPluginInstallationSetting({
                plugin_id: plugin.id,
                target: "organization",
                installation_preference: news.installation,
                anthropicBeta: PLUGINS_BETA,
              })
              .pipe(asAdmin);
          }

          // Sync — each group's own setting, one call each way.
          if (news.groupInstallations !== undefined) {
            const pluginId = plugin.id;
            const desired = news.groupInstallations;
            const observed = yield* organizations.listPluginInstallationSettings
              .items({
                plugin_id: pluginId,
                target_type: "rbac_group",
                anthropicBeta: PLUGINS_BETA,
              })
              .pipe(Stream.runCollect, asAdmin);
            const held = new Map(
              Array.from(observed).map((setting) => [
                "rbac_group_id" in setting.target ? String(setting.target.rbac_group_id) : "",
                setting.installation_preference as string,
              ]),
            );
            yield* Effect.forEach(
              Object.entries(desired).filter(
                ([group, preference]) => held.get(group) !== preference,
              ),
              ([group, preference]) =>
                organizations
                  .setPluginInstallationSetting({
                    plugin_id: pluginId,
                    target: group,
                    installation_preference: preference,
                    anthropicBeta: PLUGINS_BETA,
                  })
                  .pipe(asAdmin),
            );
            yield* Effect.forEach(
              [...held.keys()].filter((group) => group !== "" && !(group in desired)),
              (group) =>
                organizations
                  .removePluginInstallationSetting({
                    plugin_id: pluginId,
                    target: group,
                    anthropicBeta: PLUGINS_BETA,
                  })
                  .pipe(
                    Effect.catchTag("NotFound", () => Effect.void),
                    asAdmin,
                  ),
            );
          }
          return toAttributes(plugin, bundle.contentHash);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deletePlugin({ plugin_id: output.pluginId, anthropicBeta: PLUGINS_BETA })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asAdmin,
            );
        }),
        // A plugin carries no marker of who published it, so nothing is listed.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): PluginAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
