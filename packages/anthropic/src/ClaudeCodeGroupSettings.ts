import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import { FeatureUnavailable, jsonEqual } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Every Claude Code managed settings request names this beta. */
const MANAGED_SETTINGS_BETA = ["ce-claude-code-managed-settings-2026-10-06"];

export interface ClaudeCodeGroupSettingsProps {
  /** The id of the {@link RbacGroup} the settings apply to. Changing it replaces them. */
  group: string;
  /**
   * The managed settings, in the shape of Claude Code's own `settings.json`:
   * permissions, environment variables, hooks, the models allowed. They
   * replace the group's settings whole.
   */
  settings: Record<string, unknown>;
}

export interface ClaudeCodeGroupSettingsAttributes {
  /** The group's id. */
  rbacGroupId: string;
  /** The settings the group's members get. */
  settings: Record<string, unknown>;
}

export interface ClaudeCodeGroupSettings extends Resource<
  "Anthropic.ClaudeCodeGroupSettings",
  ClaudeCodeGroupSettingsProps,
  ClaudeCodeGroupSettingsAttributes,
  never,
  Providers
> {}

/**
 * The Claude Code settings your organization enforces for one
 * {@link RbacGroup}: what its members' Claude Code may run, read and
 * reach, whatever their own settings say.
 *
 * A member in several groups gets the settings of the group that comes
 * first in the organization's group order. A new group's settings join the
 * end of that order.
 *
 * Managing them takes an Admin API key with the
 * `write:claude_code_managed_settings` scope (`adminApiKey` in the
 * Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`). A key with `api:admin`
 * alone is refused.
 * @see https://code.claude.com/docs/en/settings
 *
 * ### Enforcing settings for a group
 * **Example:** Deny shell access to secrets for contractors
 * ```typescript
 * const contractors = yield* Anthropic.RbacGroup("Contractors", {});
 * yield* Anthropic.ClaudeCodeGroupSettings("ContractorSettings", {
 *   group: contractors.rbacGroupId,
 *   settings: {
 *     permissions: { deny: ["Read(./.env)", "Bash(curl:*)"] },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Claude Code
 */
export const ClaudeCodeGroupSettings = Resource<ClaudeCodeGroupSettings>(
  "Anthropic.ClaudeCodeGroupSettings",
);

/** A group's settings; `undefined` when it has none. */
/**
 * Whether settings that answered `NotFound` are gone: an organization
 * without managed settings answers the same for the whole list.
 */
const confirmGone = organizations.listClaudeCodeRbacGroupManagedSettings
  .items({ anthropicBeta: MANAGED_SETTINGS_BETA })
  .pipe(
    Stream.take(1),
    Stream.runDrain,
    Effect.catchTag("NotFound", () =>
      Effect.fail(
        new FeatureUnavailable({
          message:
            "This organization does not have Claude Code managed settings, so a group's settings cannot be read.",
        }),
      ),
    ),
  );

const observeSettings = (rbacGroupId: string) =>
  organizations
    .getClaudeCodeRbacGroupManagedSettings({
      rbac_group_id: rbacGroupId,
      anthropicBeta: MANAGED_SETTINGS_BETA,
    })
    .pipe(
      Effect.map((found): Record<string, unknown> | undefined => found.settings ?? undefined),
      Effect.catchTag("NotFound", () => Effect.as(confirmGone, undefined)),
      asAdmin,
    );

export const ClaudeCodeGroupSettingsProvider = () =>
  Provider.effect(
    ClaudeCodeGroupSettings,
    Effect.gen(function* () {
      return {
        stables: ["rbacGroupId"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (news.group !== output.rbacGroupId) return { action: "replace" } as const;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const rbacGroupId = output?.rbacGroupId ?? olds?.group;
          if (rbacGroupId === undefined) return undefined;
          const settings = yield* observeSettings(rbacGroupId);
          if (settings === undefined) return undefined;
          // Settings this stack has no record of writing are somebody else's.
          return output !== undefined
            ? { rbacGroupId, settings }
            : Unowned({ rbacGroupId, settings });
        }),
        reconcile: Effect.fn(function* ({ news, session }) {
          // Observe
          const observed = yield* observeSettings(news.group);

          // Sync — setting creates the group's settings or replaces them whole.
          if (observed !== undefined && jsonEqual(observed, news.settings)) {
            return { rbacGroupId: news.group, settings: observed };
          }
          yield* session.note(`Setting Claude Code managed settings for ${news.group}...`);
          const set = yield* organizations
            .setClaudeCodeRbacGroupManagedSettings({
              rbac_group_id: news.group,
              settings: news.settings,
              anthropicBeta: MANAGED_SETTINGS_BETA,
            })
            .pipe(asAdmin);
          return { rbacGroupId: news.group, settings: set.settings ?? news.settings };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deleteClaudeCodeRbacGroupManagedSettings({
              rbac_group_id: output.rbacGroupId,
              anthropicBeta: MANAGED_SETTINGS_BETA,
            })
            .pipe(
              Effect.catchTag("NotFound", () => confirmGone),
              asAdmin,
            );
        }),
        // Settings carry no marker of who set them, so nothing is listed.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): ClaudeCodeGroupSettingsAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
