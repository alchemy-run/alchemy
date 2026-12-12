import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  type Captured,
  captureFields,
  changedFields,
  hasFields,
  mergeBodies,
  releaseFields,
  restoreBody,
} from "./internal/Singleton.ts";
import type { Providers } from "./Providers.ts";

/**
 * The tenant-wide Universal Login settings a stack manages. Only the
 * settings given are managed.
 */
export interface PromptProps {
  /**
   * Which login experience the tenant uses: `new` (Universal Login) or
   * `classic`.
   */
  universalLoginExperience?: "new" | "classic";
  /**
   * Whether the login page asks for the identifier (email or username)
   * first and the password on a second screen. Requires the `new`
   * experience.
   */
  identifierFirst?: boolean;
  /**
   * Whether WebAuthn with device biometrics (passkeys on the device) is
   * offered as the first authentication factor. Requires
   * `identifierFirst: true`.
   */
  webauthnPlatformFirstFactor?: boolean;
}

export interface PromptAttributes extends PromptProps {
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name (`null` for a setting Auth0 did not
   * return). `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type Prompt = Resource<"Auth0.Prompt", PromptProps, PromptAttributes, never, Providers>;

/**
 * The tenant's Universal Login settings: which login experience it uses,
 * identifier-first login, and biometrics as the first factor.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back (a flag Auth0 did not return is cleared). A
 * setting removed from the props is written back on the next deploy.
 *
 * @see https://auth0.com/docs/authenticate/login/auth0-universal-login/identifier-first
 *
 * ### Configuring Universal Login
 * **Example:** Identifier-first login
 * ```typescript
 * yield* Auth0.Prompt("Login", {
 *   universalLoginExperience: "new",
 *   identifierFirst: true,
 * });
 * ```
 *
 * **Example:** Passkeys on the device as the first factor
 * ```typescript
 * yield* Auth0.Prompt("Login", {
 *   identifierFirst: true,
 *   webauthnPlatformFirstFactor: true,
 * });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const Prompt = Resource<Prompt>("Auth0.Prompt");

const FIELDS = {
  universalLoginExperience: "universal_login_experience",
  identifierFirst: "identifier_first",
  webauthnPlatformFirstFactor: "webauthn_platform_first_factor",
} as const satisfies Record<keyof PromptProps, string>;

const toWire = (props: PromptProps | undefined): Record<string, unknown> => {
  const body: Record<string, unknown> = {};
  for (const [field, wire] of Object.entries(FIELDS)) {
    const value = props?.[field as keyof PromptProps];
    if (value !== undefined) body[wire] = value;
  }
  return body;
};

/** The flags take `null` to clear them; the experience can't be cleared. */
const unset = (path: string): unknown =>
  path === "identifier_first" || path === "webauthn_platform_first_factor" ? null : undefined;

const toAttrs = (
  managed: Record<string, unknown>,
  observed: Record<string, unknown>,
  captured: Captured,
): PromptAttributes => {
  const attrs: Record<string, unknown> = { captured };
  for (const [field, wire] of Object.entries(FIELDS)) {
    if (wire in managed && observed[wire] !== undefined) attrs[field] = observed[wire];
  }
  return attrs as unknown as PromptAttributes;
};

const observe = auth0
  .getPrompts({})
  .pipe(Effect.map((settings) => settings as Record<string, unknown>));

/** PATCH, then read the settings back whole. */
const write = (body: Record<string, unknown>) =>
  auth0.updatePrompts(body as auth0.UpdatePromptsRequest).pipe(Effect.andThen(() => observe));

export const PromptProvider = () =>
  Provider.succeed(Prompt, {
    // The settings always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const managed = toWire(olds);
      const observed = yield* observe;
      // A singleton always exists and has no owner to check.
      return toAttrs(managed, observed, output?.captured ?? captureFields({}, managed, observed));
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const desired = toWire(news);
      const observed = yield* observe;
      const { kept, released } = releaseFields(
        captureFields(output?.captured, desired, observed),
        desired,
      );
      const body = mergeBodies(
        changedFields(observed, restoreBody(released, unset)),
        changedFields(observed, desired),
      );
      const current = hasFields(body) ? yield* write(body) : observed;
      return toAttrs(desired, current, kept);
    }),

    delete: Effect.fn(function* ({ output }) {
      const observed = yield* observe;
      const body = changedFields(observed, restoreBody(output.captured ?? {}, unset));
      if (hasFields(body)) yield* auth0.updatePrompts(body as auth0.UpdatePromptsRequest);
    }),
  });
