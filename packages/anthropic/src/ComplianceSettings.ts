import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { asAdmin } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

export interface ComplianceSettingsProps {
  /**
   * Whether the Compliance API is on. While it is on, the organization's
   * activity is recorded for the Compliance API to return.
   */
  enabled: boolean;
}

export interface ComplianceSettingsAttributes {
  /** Whether the Compliance API is on. */
  enabled: boolean;
  /**
   * Whether it was on before this stack first changed it: what destroying
   * the resource puts back.
   */
  enabledBefore: boolean;
}

export interface ComplianceSettings extends Resource<
  "Anthropic.ComplianceSettings",
  ComplianceSettingsProps,
  ComplianceSettingsAttributes,
  never,
  Providers
> {}

/**
 * Your organization's Compliance API setting: whether activity is recorded
 * for audit. An organization has one, so declare it in one stack only.
 *
 * The setting exists whether or not a stack declares it. Deploying sets it;
 * destroying the resource puts back the value it had before the stack first
 * changed it.
 *
 * Managing it takes the organization's Admin API key (`adminApiKey` in the
 * Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/api/admin-api/compliance/update-compliance-settings
 *
 * ### Turning the Compliance API on
 * **Example:** Record the organization's activity
 * ```typescript
 * yield* Anthropic.ComplianceSettings("Compliance", { enabled: true });
 * ```
 *
 * @resource
 * @product Organization
 */
export const ComplianceSettings = Resource<ComplianceSettings>("Anthropic.ComplianceSettings");

const observe = organizations.getComplianceSettings({}).pipe(
  Effect.map((settings) => settings.state.type === "enabled"),
  asAdmin,
);

const set = (enabled: boolean) =>
  organizations
    .updateComplianceSettings({ state: { type: enabled ? "enabled" : "disabled" } })
    .pipe(
      Effect.map((settings) => settings.state.type === "enabled"),
      asAdmin,
    );

export const ComplianceSettingsProvider = () =>
  Provider.effect(
    ComplianceSettings,
    Effect.gen(function* () {
      return {
        stables: ["enabledBefore"],
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          return { enabled: yield* observe, enabledBefore: output.enabledBefore };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the singleton always exists; remember what it was.
          const observed = yield* observe;
          const enabledBefore = output?.enabledBefore ?? observed;

          // Sync
          if (observed === news.enabled) return { enabled: observed, enabledBefore };
          yield* session.note(`Turning the Compliance API ${news.enabled ? "on" : "off"}...`);
          return { enabled: yield* set(news.enabled), enabledBefore };
        }),
        // Puts back what the organization had before the stack changed it.
        delete: Effect.fn(function* ({ output }) {
          if ((yield* observe) !== output.enabledBefore) yield* set(output.enabledBefore);
        }),
      };
    }),
  );
