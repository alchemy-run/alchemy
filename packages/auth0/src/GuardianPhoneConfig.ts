import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  planSync,
  planWrite,
  propsOf,
  putBody,
  restoreAll,
  withLastWritten,
  wireOf,
} from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/**
 * The phone MFA factor's settings a stack manages. Only the settings given
 * are managed.
 */
export interface GuardianPhoneConfigProps {
  /** Digits in the one-time code Auth0 texts or reads out (4 to 10). @default 6 */
  otpLength?: number;
  /** Seconds the code stays valid (30 to 3600). @default 300 */
  otpExpirationTime?: number;
  /**
   * How Auth0 can deliver the code: by text (`sms`), by a voice call
   * (`voice`), or both. Each needs a tenant phone provider that supports
   * it; without one Auth0 refuses any type
   * (`GuardianPhoneMessageTypeNotSupported`).
   */
  messageTypes?: ("sms" | "voice")[];
}

export interface GuardianPhoneConfigAttributes {
  /** Digits in the code. */
  otpLength: number | undefined;
  /** Seconds the code stays valid. */
  otpExpirationTime: number | undefined;
  /** How Auth0 can deliver the code. */
  messageTypes: string[] | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name. `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type GuardianPhoneConfig = Resource<
  "Auth0.GuardianPhoneConfig",
  GuardianPhoneConfigProps,
  GuardianPhoneConfigAttributes,
  never,
  Providers
>;

/**
 * The settings of the phone MFA factor (the `sms` factor of
 * {@link GuardianFactor}): the one-time code's length and lifetime, and
 * whether Auth0 sends it by text, by voice call, or both.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back. `alchemy nuke` never resets them.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/multi-factor-authentication-factors/configure-sms-voice-notifications-mfa
 *
 * ### Configuring phone codes
 * **Example:** Eight-digit codes valid for five minutes
 * ```typescript
 * yield* Auth0.GuardianPhoneConfig("PhoneCodes", {
 *   otpLength: 8,
 *   otpExpirationTime: 300,
 * });
 * ```
 *
 * ### Choosing how codes are sent
 * **Example:** Text and voice (needs a phone provider that supports both)
 * ```typescript
 * yield* Auth0.GuardianFactor("Sms", { name: "sms", enabled: true });
 * yield* Auth0.GuardianPhoneConfig("PhoneCodes", {
 *   messageTypes: ["sms", "voice"],
 * });
 * ```
 *
 * @resource
 * @product Multi-factor Authentication
 */
export const GuardianPhoneConfig = Resource<GuardianPhoneConfig>("Auth0.GuardianPhoneConfig");

/** The code settings (`/guardian/factors/phone/settings`). */
const CODE_FIELDS = {
  otpLength: "otp_length",
  otpExpirationTime: "otp_expiration_time",
} as const;

const FIELDS = {
  ...CODE_FIELDS,
  messageTypes: "message_types",
} as const satisfies Record<keyof GuardianPhoneConfigProps, string>;

/** The code settings and the message types, read from their two endpoints. */
const observe = Effect.all([auth0.getPhoneFactorSettings({}), auth0.getMessageTypes({})]).pipe(
  Effect.map(([settings, types]): Record<string, unknown> => ({
    ...settings,
    message_types: types.message_types ?? [],
  })),
);

/** Each endpoint is written only when its fields change; the code `PUT` requires both of its fields. */
const write = Effect.fn(function* (
  observed: Record<string, unknown>,
  body: Record<string, unknown>,
) {
  const { message_types, ...code } = body;
  const current = { ...observed };
  // Message types first: Auth0 refuses a type the phone provider can't
  // send, and a refusal then leaves the code settings untouched.
  if (message_types !== undefined) {
    const types = yield* auth0.putMessageTypes({
      message_types: message_types as ("sms" | "voice")[],
    });
    current.message_types = types.message_types ?? [];
  }
  if (Object.keys(code).length > 0) {
    Object.assign(
      current,
      yield* auth0.setPhoneFactorSettings(
        putBody(CODE_FIELDS, observed, code) as unknown as auth0.SetPhoneFactorSettingsRequest,
      ),
    );
  }
  return current;
});

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
): GuardianPhoneConfigAttributes =>
  ({ ...propsOf(FIELDS, observed), captured }) as unknown as GuardianPhoneConfigAttributes;

export const GuardianPhoneConfigProvider = () =>
  Provider.succeed(GuardianPhoneConfig, {
    // The settings always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const observed = yield* observe;
      // A singleton always exists and has no owner to check.
      return toAttrs(
        observed,
        output?.captured ?? planSync(wireOf(FIELDS, olds), observed, undefined).captured,
      );
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* observe;
      const plan = planWrite(wireOf(FIELDS, news), observed, output?.captured);
      const current =
        plan.body === undefined
          ? observed
          : yield* write(withLastWritten(FIELDS, observed, output), plan.body);
      return toAttrs(current, plan.captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      const observed = yield* observe;
      const body = restoreAll(output.captured);
      if (body !== undefined) yield* write(withLastWritten(FIELDS, observed, output), body);
    }),
  });
