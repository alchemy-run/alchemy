import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { asAdmin } from "./Credentials.ts";
import { jsonEqual } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Every Claude Code managed settings request names this beta. */
const MANAGED_SETTINGS_BETA = ["ce-claude-code-managed-settings-2026-10-06"];

export interface ClaudeCodeSettingsProps {
  /**
   * Who managed settings are set for: `organization` gives everyone the
   * same settings, `rbac_groups` gives each group its own
   * ({@link ClaudeCodeGroupSettings}).
   */
  mode: "organization" | "rbac_groups";
  /**
   * The ids of the groups with settings, highest precedence first: a member
   * of several groups gets the first one's. Every group that has settings
   * must be listed once.
   * @default the order the API holds
   */
  groupOrder?: string[];
  /**
   * The settings a member gets when none of their groups has any, in the
   * shape of Claude Code's own `settings.json`.
   * @default none
   */
  defaultSettings?: Record<string, unknown>;
}

export interface ClaudeCodeSettingsAttributes {
  /** Who managed settings are set for. */
  mode: string;
  /** The ids of the groups with settings, highest precedence first. */
  groupOrder: string[];
  /** What the organization had before this stack first changed it. */
  before: {
    mode: string;
    groupOrder: string[];
    defaultSettings: Record<string, unknown> | undefined;
  };
}

export interface ClaudeCodeSettings extends Resource<
  "Anthropic.ClaudeCodeSettings",
  ClaudeCodeSettingsProps,
  ClaudeCodeSettingsAttributes,
  never,
  Providers
> {}

/**
 * How your organization enforces Claude Code settings: for everyone alike
 * or per {@link RbacGroup}, which group wins when a member is in several,
 * and what a member gets when none of their groups has settings. An
 * organization has one, so declare it in one stack only.
 *
 * The configuration exists whether or not a stack declares it. Deploying
 * sets it; destroying the resource puts back what the organization had
 * before the stack first changed it.
 *
 * Managing it takes an Admin API key with the
 * `write:claude_code_managed_settings` scope (`adminApiKey` in the
 * Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://code.claude.com/docs/en/settings
 *
 * ### Enforcing settings per group
 * **Example:** Contractors first, then everyone else's default
 * ```typescript
 * const contractors = yield* Anthropic.RbacGroup("Contractors", {});
 * yield* Anthropic.ClaudeCodeGroupSettings("ContractorSettings", {
 *   group: contractors.rbacGroupId,
 *   settings: { permissions: { deny: ["Bash(curl:*)"] } },
 * });
 * yield* Anthropic.ClaudeCodeSettings("ClaudeCode", {
 *   mode: "rbac_groups",
 *   groupOrder: [contractors.rbacGroupId],
 *   defaultSettings: { permissions: { deny: ["Read(./.env)"] } },
 * });
 * ```
 *
 * @resource
 * @product Claude Code
 */
export const ClaudeCodeSettings = Resource<ClaudeCodeSettings>("Anthropic.ClaudeCodeSettings");

const observeConfiguration = organizations
  .getClaudeCodeManagedSettingsConfiguration({ anthropicBeta: MANAGED_SETTINGS_BETA })
  .pipe(asAdmin);

const observeDefault = organizations
  .getClaudeCodeRbacGroupDefaultManagedSettings({ anthropicBeta: MANAGED_SETTINGS_BETA })
  .pipe(
    Effect.map((found): Record<string, unknown> | undefined => found.settings ?? undefined),
    asAdmin,
  );

/**
 * Sets the mode and, when given, the group order, based on the version
 * just read. A `Conflict` means the order changed in between: read again.
 */
const configure = (mode: string, groupOrder: ReadonlyArray<string> | undefined) =>
  Effect.gen(function* () {
    const current = yield* observeConfiguration;
    const reorder =
      groupOrder !== undefined && !jsonEqual(current.rbac_group_order, [...groupOrder]);
    if (current.mode.type === mode && !reorder) return current;
    return yield* organizations
      .updateClaudeCodeManagedSettingsConfiguration({
        mode: { type: mode },
        ...(reorder
          ? {
              rbac_group_order: [...(groupOrder ?? [])],
              rbac_group_order_version: current.rbac_group_order_version,
            }
          : {}),
        anthropicBeta: MANAGED_SETTINGS_BETA,
      })
      .pipe(asAdmin);
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === "Conflict",
      schedule: Schedule.exponential("200 millis"),
      times: 4,
    }),
  );

const setDefault = (settings: Record<string, unknown> | undefined) =>
  Effect.gen(function* () {
    if (jsonEqual(yield* observeDefault, settings)) return;
    yield* organizations
      .updateClaudeCodeRbacGroupDefaultManagedSettings({
        settings: settings ?? null,
        anthropicBeta: MANAGED_SETTINGS_BETA,
      })
      .pipe(asAdmin);
  });

export const ClaudeCodeSettingsProvider = () =>
  Provider.effect(
    ClaudeCodeSettings,
    Effect.gen(function* () {
      return {
        stables: ["before"],
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const configuration = yield* observeConfiguration;
          return {
            mode: configuration.mode.type,
            groupOrder: [...configuration.rbac_group_order],
            before: output.before,
          };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the singleton always exists; remember what it held.
          const observed = yield* observeConfiguration;
          const before = output?.before ?? {
            mode: observed.mode.type,
            groupOrder: [...observed.rbac_group_order],
            defaultSettings: yield* observeDefault,
          };

          // Sync
          yield* session.note(`Setting Claude Code managed settings to ${news.mode}...`);
          const configuration = yield* configure(news.mode, news.groupOrder);
          yield* setDefault(news.defaultSettings);
          return {
            mode: configuration.mode.type,
            groupOrder: [...configuration.rbac_group_order],
            before,
          };
        }),
        // Puts back what the organization had before the stack changed it.
        // The old order is restored only while it still names the same groups.
        delete: Effect.fn(function* ({ output }) {
          const current = yield* observeConfiguration;
          const sameGroups = jsonEqual(
            [...current.rbac_group_order].sort(),
            [...output.before.groupOrder].sort(),
          );
          yield* configure(output.before.mode, sameGroups ? output.before.groupOrder : undefined);
          yield* setDefault(output.before.defaultSettings);
        }),
      };
    }),
  );
