import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { planRestore, planSync } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

export interface RiskAssessmentNewDevice {
  /** How many days a device stays known after a login from it (1 to 365). */
  rememberFor: number;
}

export interface RiskAssessmentProps {
  /**
   * Whether Auth0 assesses the risk of each login (new device, impossible
   * travel, untrusted IP) and exposes it to Actions as
   * `event.authentication.riskAssessment`.
   */
  enabled?: boolean;
  /** The new-device assessor's settings. */
  newDevice?: RiskAssessmentNewDevice;
}

export interface RiskAssessmentAttributes {
  /** Whether Auth0 assesses the risk of each login. */
  enabled: boolean;
  /** The new-device assessor's settings. */
  newDevice: RiskAssessmentNewDevice;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by endpoint (`settings`, `newDevice`) and Management API field
   * name. `delete` writes these back.
   */
  captured: {
    settings: Record<string, unknown>;
    newDevice: Record<string, unknown>;
  };
}

export type RiskAssessment = Resource<
  "Auth0.RiskAssessment",
  RiskAssessmentProps,
  RiskAssessmentAttributes,
  never,
  Providers
>;

/**
 * The tenant's login risk assessment: whether Auth0 scores each login
 * (new device, impossible travel, untrusted IP) for Adaptive MFA and for
 * Actions, and how long the new-device assessor remembers a device.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back. `alchemy nuke` never resets the settings.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/adaptive-mfa
 *
 * ### Assessing login risk
 * **Example:** Remember devices for a week
 * ```typescript
 * yield* Auth0.RiskAssessment("Risk", {
 *   enabled: true,
 *   newDevice: { rememberFor: 7 },
 * });
 * ```
 *
 * **Example:** Turn the assessment off
 * ```typescript
 * yield* Auth0.RiskAssessment("Risk", { enabled: false });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const RiskAssessment = Resource<RiskAssessment>("Auth0.RiskAssessment");

const observeSettings = auth0
  .getRiskAssessmentsSettings({})
  .pipe(Effect.map((settings) => ({ ...settings }) as Record<string, unknown>));

const observeNewDevice = auth0
  .getNewDevice({})
  .pipe(Effect.map((settings) => ({ ...settings }) as Record<string, unknown>));

const writeSettings = (body: Record<string, unknown>) =>
  auth0
    .updateRiskAssessmentsSettings(body as unknown as auth0.UpdateRiskAssessmentsSettingsRequest)
    .pipe(Effect.map((settings) => ({ ...settings }) as Record<string, unknown>));

const writeNewDevice = (body: Record<string, unknown>) =>
  auth0
    .patchNewDevice(body as unknown as auth0.PatchNewDeviceRequest)
    .pipe(Effect.map((settings) => ({ ...settings }) as Record<string, unknown>));

/** The settings PATCH body the props describe. */
const settingsOf = (props: RiskAssessmentProps | undefined): Record<string, unknown> =>
  props?.enabled === undefined ? {} : { enabled: props.enabled };

/** The new-device PATCH body the props describe. */
const newDeviceOf = (props: RiskAssessmentProps | undefined): Record<string, unknown> =>
  props?.newDevice === undefined ? {} : { remember_for: props.newDevice.rememberFor };

const toAttrs = (
  settings: Record<string, unknown>,
  newDevice: Record<string, unknown>,
  captured: RiskAssessmentAttributes["captured"],
): RiskAssessmentAttributes => ({
  enabled: settings.enabled as boolean,
  newDevice: { rememberFor: newDevice.remember_for as number },
  captured,
});

export const RiskAssessmentProvider = () =>
  Provider.succeed(RiskAssessment, {
    // The settings always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const settings = yield* observeSettings;
      const newDevice = yield* observeNewDevice;
      // A singleton always exists and has no owner to check.
      return toAttrs(
        settings,
        newDevice,
        output?.captured ?? {
          settings: planSync(settingsOf(olds), settings, undefined).captured,
          newDevice: planSync(newDeviceOf(olds), newDevice, undefined).captured,
        },
      );
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Each endpoint: observe, capture, write back what the props
      // released, and sync what they set.
      const observedSettings = yield* observeSettings;
      const settingsPlan = planSync(settingsOf(news), observedSettings, output?.captured.settings);
      const settings =
        settingsPlan.body === undefined
          ? observedSettings
          : yield* writeSettings(settingsPlan.body);

      const observedNewDevice = yield* observeNewDevice;
      const newDevicePlan = planSync(
        newDeviceOf(news),
        observedNewDevice,
        output?.captured.newDevice,
      );
      const newDevice =
        newDevicePlan.body === undefined
          ? observedNewDevice
          : yield* writeNewDevice(newDevicePlan.body);

      return toAttrs(settings, newDevice, {
        settings: settingsPlan.captured,
        newDevice: newDevicePlan.captured,
      });
    }),

    delete: Effect.fn(function* ({ output }) {
      const settingsBody = planRestore(yield* observeSettings, output.captured?.settings);
      if (settingsBody !== undefined) yield* writeSettings(settingsBody);
      const newDeviceBody = planRestore(yield* observeNewDevice, output.captured?.newDevice);
      if (newDeviceBody !== undefined) yield* writeNewDevice(newDeviceBody);
    }),
  });
