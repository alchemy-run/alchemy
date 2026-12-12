import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { sameValue } from "./internal/Compare.ts";
import { planRestore, planSync } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/** A CAPTCHA provider Auth0 can show. */
export type CaptchaProviderId =
  | "auth_challenge"
  | "simple_captcha"
  | "recaptcha_v2"
  | "recaptcha_enterprise"
  | "hcaptcha"
  | "friendly_captcha"
  | "arkose";

/** A third-party CAPTCHA provider's site key and secret. */
export interface CaptchaSiteKeyAndSecret {
  /** The provider's site key. */
  siteKey: string;
  /**
   * The provider's secret key. Auth0 never returns it, so Alchemy detects
   * a change against a hash of what it last sent.
   */
  secret: string | Redacted.Redacted<string>;
}

export interface CaptchaProps {
  /**
   * The provider Auth0 shows when bot detection challenges a user. A
   * third-party provider needs its block below (in this stack or set
   * before).
   */
  activeProviderId?: CaptchaProviderId;
  /** Auth0's own challenge (`auth_challenge`). */
  authChallenge?: {
    /** Whether the login goes on when the challenge can't be shown. */
    failOpen: boolean;
  };
  /** Google reCAPTCHA v2 (`recaptcha_v2`). */
  recaptchaV2?: CaptchaSiteKeyAndSecret;
  /** Google reCAPTCHA Enterprise (`recaptcha_enterprise`). */
  recaptchaEnterprise?: {
    /** The reCAPTCHA Enterprise site key. */
    siteKey: string;
    /** The Google Cloud API key. Auth0 never returns it. */
    apiKey: string | Redacted.Redacted<string>;
    /** The Google Cloud project ID. */
    projectId: string;
  };
  /** hCaptcha (`hcaptcha`). */
  hcaptcha?: CaptchaSiteKeyAndSecret;
  /** Friendly Captcha (`friendly_captcha`). */
  friendlyCaptcha?: CaptchaSiteKeyAndSecret;
  /** Arkose Labs (`arkose`). */
  arkose?: CaptchaSiteKeyAndSecret & {
    /** Subdomain of the client API. @default "client-api" */
    clientSubdomain?: string;
    /** Subdomain of the verify API. @default "verify-api" */
    verifySubdomain?: string;
    /** Whether the login goes on when Arkose can't be reached. */
    failOpen?: boolean;
  };
}

export interface CaptchaAttributes {
  /** The provider Auth0 shows. */
  activeProviderId: string | undefined;
  /** Auth0's own challenge settings. */
  authChallenge: { failOpen: boolean | undefined } | undefined;
  /** The site key of each configured third-party provider, by provider ID. */
  siteKeys: Record<string, string>;
  /**
   * SHA-256 of the provider secrets Alchemy last sent. Auth0 never returns
   * secret values, so a change is detected against this hash; the secrets
   * themselves are never stored.
   */
  secretsHash: string | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name (a provider block without its
   * secret). `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type Captcha = Resource<"Auth0.Captcha", CaptchaProps, CaptchaAttributes, never, Providers>;

/**
 * The tenant's CAPTCHA settings: which provider Auth0 shows when
 * {@link BotDetection} (or another attack protection) challenges a user,
 * and each provider's keys.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. It manages only the settings given in its props: on the first
 * deploy it records each one's current value, and destroying the stack
 * writes those values back. Auth0 never returns a provider's secret, so a
 * third-party provider block is written back only when it was empty
 * before (it is cleared); a block that held another site key keeps the
 * one this stack set. `alchemy nuke` never resets the settings.
 *
 * @see https://auth0.com/docs/secure/attack-protection/configure-captcha
 *
 * ### Choosing a provider
 * **Example:** Auth0's own challenge
 * ```typescript
 * yield* Auth0.Captcha("Captcha", {
 *   activeProviderId: "auth_challenge",
 *   authChallenge: { failOpen: false },
 * });
 * ```
 *
 * **Example:** hCaptcha with a secret from config
 * ```typescript
 * yield* Auth0.Captcha("Captcha", {
 *   activeProviderId: "hcaptcha",
 *   hcaptcha: {
 *     siteKey: "10000000-ffff-ffff-ffff-000000000001",
 *     secret: yield* Config.Redacted("HCAPTCHA_SECRET"),
 *   },
 * });
 * ```
 *
 * @resource
 * @product Attack Protection
 */
export const Captcha = Resource<Captcha>("Auth0.Captcha");

/** The third-party provider blocks: they carry a secret Auth0 never returns. */
const SECRET_PROVIDERS = [
  "recaptcha_v2",
  "recaptcha_enterprise",
  "hcaptcha",
  "friendly_captcha",
  "arkose",
] as const;
type SecretProvider = (typeof SECRET_PROVIDERS)[number];

/** The fields of a provider block that hold a secret. */
const SECRET_FIELDS: Record<SecretProvider, ReadonlyArray<string>> = {
  recaptcha_v2: ["secret"],
  recaptcha_enterprise: ["api_key"],
  hcaptcha: ["secret"],
  friendly_captcha: ["secret"],
  arkose: ["secret"],
};

/**
 * The fields that clear a provider block: Auth0 accepts the block with
 * empty keys (`PATCH { hcaptcha: { site_key: "", secret: "" } }` answers 200
 * and `GET` then returns `site_key: ""`, observed 2026-12-11).
 */
const CLEARED: Record<SecretProvider, Record<string, string>> = {
  recaptcha_v2: { site_key: "", secret: "" },
  recaptcha_enterprise: { site_key: "", api_key: "", project_id: "" },
  hcaptcha: { site_key: "", secret: "" },
  friendly_captcha: { site_key: "", secret: "" },
  arkose: { site_key: "", secret: "" },
};

const plainValue = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

const withoutUndefined = (record: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

/** The provider blocks the props set, in Management API shape (secrets included). */
const providerBlocks = (
  props: CaptchaProps,
): Partial<Record<SecretProvider, Record<string, unknown>>> =>
  withoutUndefined({
    recaptcha_v2: props.recaptchaV2 && {
      site_key: props.recaptchaV2.siteKey,
      secret: props.recaptchaV2.secret,
    },
    recaptcha_enterprise: props.recaptchaEnterprise && {
      site_key: props.recaptchaEnterprise.siteKey,
      api_key: props.recaptchaEnterprise.apiKey,
      project_id: props.recaptchaEnterprise.projectId,
    },
    hcaptcha: props.hcaptcha && {
      site_key: props.hcaptcha.siteKey,
      secret: props.hcaptcha.secret,
    },
    friendly_captcha: props.friendlyCaptcha && {
      site_key: props.friendlyCaptcha.siteKey,
      secret: props.friendlyCaptcha.secret,
    },
    arkose:
      props.arkose &&
      withoutUndefined({
        site_key: props.arkose.siteKey,
        secret: props.arkose.secret,
        client_subdomain: props.arkose.clientSubdomain,
        verify_subdomain: props.arkose.verifySubdomain,
        fail_open: props.arkose.failOpen,
      }),
  }) as Partial<Record<SecretProvider, Record<string, unknown>>>;

/** A provider block without its secret: what `GET` can show. */
const publicPart = (provider: SecretProvider, block: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(block).filter(([field]) => !SECRET_FIELDS[provider].includes(field)),
  );

/** The settings without secrets the props set: the provider and Auth0's challenge. */
const plainSettings = (props: CaptchaProps | undefined): Record<string, unknown> =>
  withoutUndefined({
    active_provider_id: props?.activeProviderId,
    auth_challenge: props?.authChallenge && { fail_open: props.authChallenge.failOpen },
  });

/** A hash of the provider secrets the props set. */
const hashSecrets = (blocks: Partial<Record<SecretProvider, Record<string, unknown>>>) =>
  sha256(
    JSON.stringify([
      "alchemy:auth0-captcha-secrets",
      SECRET_PROVIDERS.flatMap((provider) => {
        const block = blocks[provider];
        if (block === undefined) return [];
        return [
          [
            provider,
            SECRET_FIELDS[provider].map((field) =>
              plainValue(block[field] as string | Redacted.Redacted<string>),
            ),
          ],
        ];
      }),
    ]),
  );

const isSecretProvider = (key: string): key is SecretProvider =>
  (SECRET_PROVIDERS as ReadonlyArray<string>).includes(key);

const pick = (record: Record<string, unknown> | undefined, keep: (key: string) => boolean) =>
  Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => keep(key)));

/**
 * The block that writes a captured provider block back: an empty one is
 * cleared; one that held keys can't be (its secret was never returned), so
 * it is left as it is.
 */
const restoreProvider = (
  provider: SecretProvider,
  captured: unknown,
): Record<string, unknown> | undefined => {
  const block = (captured ?? {}) as Record<string, unknown>;
  if (typeof block.site_key === "string" && block.site_key !== "") return undefined;
  return { ...pick(block, (field) => field !== "site_key"), ...CLEARED[provider] };
};

const observe = auth0
  .getCaptcha({})
  .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const write = (body: Record<string, unknown>) =>
  auth0
    .patchCaptcha(body as auth0.PatchCaptchaRequest)
    .pipe(Effect.map((settings) => settings as Record<string, unknown>));

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
  secretsHash: string | undefined,
): CaptchaAttributes => {
  const authChallenge = observed.auth_challenge as { fail_open?: boolean } | undefined;
  const siteKeys: Record<string, string> = {};
  for (const provider of SECRET_PROVIDERS) {
    const siteKey = (observed[provider] as { site_key?: unknown } | undefined)?.site_key;
    if (typeof siteKey === "string" && siteKey !== "") siteKeys[provider] = siteKey;
  }
  return {
    activeProviderId: observed.active_provider_id as string | undefined,
    authChallenge: authChallenge && { failOpen: authChallenge.fail_open },
    siteKeys,
    secretsHash,
    captured,
  };
};

/** The PATCH that writes everything captured back, or `undefined` when nothing differs. */
const restoreAll = (observed: Record<string, unknown>, captured: Record<string, unknown>) => {
  const body: Record<string, unknown> = {
    ...planRestore(
      observed,
      pick(captured, (key) => !isSecretProvider(key)),
    ),
  };
  for (const provider of SECRET_PROVIDERS) {
    if (!(provider in captured)) continue;
    const restored = restoreProvider(provider, captured[provider]);
    if (restored !== undefined && !sameValue(observed[provider], publicPart(provider, restored))) {
      body[provider] = restored;
    }
  }
  return Object.keys(body).length > 0 ? body : undefined;
};

export const CaptchaProvider = () =>
  Provider.succeed(Captcha, {
    // The settings always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      const observed = yield* observe;
      // A singleton always exists and has no owner to check.
      return toAttrs(observed, output?.captured ?? {}, output?.secretsHash);
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* observe;
      const previous = output?.captured ?? {};
      const blocks = providerBlocks(news);
      const secretsHash = yield* hashSecrets(blocks);
      const secretsChanged = secretsHash !== output?.secretsHash;

      // The active provider and Auth0's challenge: capture, release, sync.
      const plan = planSync(
        plainSettings(news),
        observed,
        pick(previous, (key) => !isSecretProvider(key)),
      );
      const body: Record<string, unknown> = { ...plan.body };
      const captured: Record<string, unknown> = { ...plan.captured };

      // Provider blocks: capture what GET shows the first time one is set;
      // send it when its public part differs or a secret changed; write a
      // block the props no longer set back.
      for (const provider of SECRET_PROVIDERS) {
        const block = blocks[provider];
        if (block !== undefined) {
          captured[provider] =
            provider in previous ? previous[provider] : (observed[provider] ?? null);
          if (secretsChanged || !sameValue(observed[provider], publicPart(provider, block))) {
            body[provider] = block;
          }
        } else if (provider in previous) {
          const restored = restoreProvider(provider, previous[provider]);
          if (
            restored !== undefined &&
            !sameValue(observed[provider], publicPart(provider, restored))
          ) {
            body[provider] = restored;
          }
        }
      }

      const current = Object.keys(body).length > 0 ? yield* write(body) : observed;
      return toAttrs(current, captured, Object.keys(blocks).length > 0 ? secretsHash : undefined);
    }),

    delete: Effect.fn(function* ({ output }) {
      const body = restoreAll(yield* observe, output.captured ?? {});
      if (body !== undefined) yield* write(body);
    }),
  });
