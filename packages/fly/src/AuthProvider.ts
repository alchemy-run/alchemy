import type { ConfigError } from "@distilled.cloud/core/errors";
import { DEFAULT_API_BASE_URL, normalizeApiBaseUrl } from "@distilled.cloud/fly-io";
import {
  AuthError,
  AuthProviderLayer,
  type ConfigureField,
  type ConfigureMethod,
  type ProviderDetails,
} from "alchemy/Auth/AuthProvider";
import { displayRedacted } from "alchemy/Auth/Credentials";
import {
  getEnv,
  getEnvRedacted,
  getEnvRedactedRequired,
  mapPromptCancellation,
} from "alchemy/Auth/Env";
import * as Interaction from "alchemy/Interaction";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
  createOrgToken,
  type FlyLoginError,
  type FlyOrganization,
  getOrganization,
  listOrganizations,
  mintSpritesToken,
  revokeSpritesToken,
  startBrowserSession,
  tokenOrganization,
} from "./internal/Login.ts";

export const FLY_AUTH_PROVIDER_NAME = "Fly";
export const FLY_API_TOKEN_ENV = "FLY_API_TOKEN";
export const FLY_API_HOSTNAME_ENV = "FLY_API_HOSTNAME";
export const SPRITES_TOKEN_ENV = "SPRITES_TOKEN";

/**
 * A Fly profile entry. Both methods store a token that manages one
 * organization, plus a Sprites token minted from it:
 *
 * - `browser`: Alchemy signs you in to Fly.io in the browser, you pick an
 *   organization, and Alchemy creates both tokens.
 * - `stored`: you paste a Fly.io token. An org token is used as it is; a
 *   user token (`fly auth token`) gets an org token created from it.
 *
 * A profile saved without a Sprites token gets one the first time a stack
 * uses Sprites.
 */
export const FlyAuthConfigSchema = Schema.Struct({
  method: Schema.Union([Schema.Literal("stored"), Schema.Literal("browser")]),
  apiKey: Schema.String,
  apiBaseUrl: Schema.optional(Schema.String),
  /** The organization's real slug, which the Sprites API takes. */
  org: Schema.optional(Schema.String),
  spritesToken: Schema.optional(Schema.String),
  /** Alchemy minted `spritesToken`, so removing the provider revokes it. */
  spritesTokenMinted: Schema.optional(Schema.Boolean),
});
export type FlyAuthConfig = typeof FlyAuthConfigSchema.Type;

export type FlyResolvedCredentials = {
  type: "token";
  apiKey: Redacted.Redacted<string>;
  apiBaseUrl: string;
  /**
   * Sprites token. The Sprites API rejects a Fly token, so Sprites take
   * their own, which Alchemy mints from the Fly token.
   */
  spritesToken?: Redacted.Redacted<string>;
  /**
   * Mints a Sprites token and saves it to the profile, for a profile saved
   * without one. Absent for environment credentials, which never write.
   */
  mintSpritesToken?: Effect.Effect<Redacted.Redacted<string>, AuthError>;
  source: { type: FlyAuthConfig["method"] | "env"; details?: string };
};

const toAuthError = (e: FlyLoginError | AuthError | ConfigError | Interaction.InteractionError) =>
  e._tag === "AuthError" ? e : AuthError.make({ message: `Fly: ${e.message}`, cause: e });

const tokenName = (profileName: string) => `alchemy ${profileName}`;

const tokenField: ConfigureField = {
  name: "apiKey",
  label: "Fly.io token",
  description:
    "An org token (`fly tokens create org`, or Tokens in the Fly.io dashboard) or your user token (`fly auth token`).",
  secret: true,
  validate: (value) => (value.trim().length > 0 ? undefined : "Paste a Fly.io token"),
};

const flagFields: ReadonlyArray<ConfigureField> = [
  tokenField,
  {
    name: "org",
    label: "Fly.io organization",
    description: "Slug of the organization to use. Needed only for a user token with several.",
    optional: true,
  },
  {
    name: "spritesToken",
    label: "Sprites token",
    description: "Leave out to have Alchemy create one.",
    secret: true,
    optional: true,
  },
  {
    name: "apiBaseUrl",
    label: "Fly API hostname",
    placeholder: DEFAULT_API_BASE_URL,
    optional: true,
  },
];

/** Pick the organization: the one named, the only one, or ask. */
const chooseOrganization = Effect.fn(function* (
  token: Redacted.Redacted<string>,
  named: string | undefined,
  interactive: boolean,
) {
  if (named !== undefined) return yield* getOrganization(token, named);
  const orgs = yield* listOrganizations(token);
  if (orgs.length === 1) return orgs[0]!;
  if (orgs.length === 0) {
    return yield* AuthError.make({ message: "Fly: this token can't see any organization." });
  }
  if (!interactive) {
    return yield* AuthError.make({
      message: `Fly: this token can see several organizations. Pick one with --set org=<slug>: ${orgs
        .map((org) => org.slug)
        .join(", ")}.`,
    });
  }
  return yield* Interaction.select<FlyOrganization>({
    message: "Fly.io organization",
    options: orgs.map((org) => ({ value: org, label: org.name, description: org.slug })),
    searchable: orgs.length > 8,
  }).pipe(mapPromptCancellation);
});

/**
 * Turn whatever token the user has into the profile's: an org token is kept,
 * a user token gets an org token created from it. Then mint the Sprites
 * token, unless one was given.
 */
const completeProfile = Effect.fn(function* (input: {
  profileName: string;
  method: FlyAuthConfig["method"];
  token: Redacted.Redacted<string>;
  org?: string;
  apiBaseUrl?: string;
  spritesToken?: string;
  interactive: boolean;
}) {
  const tokenOrg = yield* tokenOrganization(input.token, input.apiBaseUrl);
  let apiKey = input.token;
  let org: FlyOrganization;
  if (tokenOrg !== undefined) {
    org = yield* getOrganization(input.token, tokenOrg).pipe(
      // An org token may not read its organization over GraphQL; its slug
      // from the Machines API is enough to mint a Sprites token.
      Effect.orElseSucceed((): FlyOrganization => ({
        id: "",
        slug: tokenOrg,
        rawSlug: tokenOrg,
        name: tokenOrg,
      })),
    );
  } else {
    org = yield* chooseOrganization(input.token, input.org, input.interactive);
    apiKey = yield* createOrgToken(input.token, org, tokenName(input.profileName));
    yield* Interaction.success(
      `Fly: created token "${tokenName(input.profileName)}" for ${org.slug}.`,
    );
  }

  let spritesToken = input.spritesToken;
  const minted = spritesToken === undefined;
  if (spritesToken === undefined) {
    spritesToken = yield* mintSpritesToken(apiKey, org.rawSlug, tokenName(input.profileName)).pipe(
      Effect.map(Redacted.value),
      Effect.tap(() =>
        Interaction.success(`Fly: created Sprites token "${tokenName(input.profileName)}".`),
      ),
      // Sprites are optional: a profile without the token still deploys
      // everything else, and gets one the first time it uses Sprites.
      Effect.catch((e) =>
        Interaction.warning(
          `Fly: ${e.message} Alchemy will try again the first time a stack uses Sprites.`,
        ).pipe(Effect.as(undefined)),
      ),
    );
  }

  yield* Interaction.success(`Fly: profile uses ${org.rawSlug}.`);
  return {
    method: input.method,
    apiKey: Redacted.value(apiKey),
    ...(input.apiBaseUrl ? { apiBaseUrl: input.apiBaseUrl } : {}),
    org: org.rawSlug,
    ...(spritesToken ? { spritesToken, spritesTokenMinted: minted } : {}),
  } satisfies FlyAuthConfig;
});

/** `fly auth login`'s browser sign-in, then the same setup as a pasted token. */
const browserLogin = (profileName: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const session = yield* startBrowserSession(tokenName(profileName));
      const userToken = yield* Interaction.browserLogin({
        provider: "Fly.io",
        url: session.url,
        waitFor: Effect.flatMap(session.code, session.redeem),
        manualCode: {
          label: "Paste the code Fly.io shows after you approve",
          validate: (value) => (value.trim().length > 0 ? undefined : "Paste the code"),
          exchange: session.redeem,
        },
      });
      return yield* completeProfile({
        profileName,
        method: "browser",
        token: userToken,
        interactive: true,
      });
    }),
  );

const pasteToken = (profileName: string) =>
  Interaction.password({
    message: tokenField.label,
    description: tokenField.description,
    validate: tokenField.validate,
  }).pipe(
    mapPromptCancellation,
    Effect.flatMap((pasted) =>
      completeProfile({
        profileName,
        method: "stored",
        token: Redacted.make(pasted.trim()),
        interactive: true,
      }),
    ),
  );

const resolveApiBaseUrl = (explicit?: string) =>
  getEnv(FLY_API_HOSTNAME_ENV).pipe(
    Effect.map((fromEnv) => normalizeApiBaseUrl(explicit ?? fromEnv)),
  );

const readEnvironment = Effect.gen(function* () {
  const apiKey = yield* getEnvRedactedRequired(FLY_API_TOKEN_ENV);
  const apiBaseUrl = yield* resolveApiBaseUrl();
  const spritesToken = yield* getEnvRedacted(SPRITES_TOKEN_ENV);
  return {
    type: "token" as const,
    apiKey,
    apiBaseUrl,
    spritesToken,
    source: { type: "env" as const, details: FLY_API_TOKEN_ENV },
  } satisfies FlyResolvedCredentials;
});

/**
 * Layer that registers the Fly {@link AuthProvider} into the
 * {@link AuthProviders} registry.
 *
 * `alchemy profile edit --add fly` signs you in to Fly.io in the browser (or
 * takes a pasted token), asks which organization to use when there are
 * several, and creates the org token and Sprites token the profile stores.
 * Without a terminal, `--method stored --set apiKey=…` does the same.
 *
 * In CI, `FLY_API_TOKEN` is the org token and `SPRITES_TOKEN` the Sprites
 * token (create one with `fly tokens create sprites`); `FLY_API_HOSTNAME`
 * optionally overrides the API root.
 */
export const FlyAuth = AuthProviderLayer<FlyAuthConfig, FlyResolvedCredentials>()(
  FLY_AUTH_PROVIDER_NAME,
  Effect.gen(function* () {
    const configure = (profileName: string) =>
      Interaction.select<FlyAuthConfig["method"]>({
        message: "Sign in to Fly.io",
        options: [
          {
            value: "browser",
            label: "Sign in with your browser",
            description: "recommended — Alchemy creates the tokens it needs",
          },
          {
            value: "stored",
            label: "Paste a Fly.io token",
            description: "an org token, or your user token from `fly auth token`",
          },
        ],
      }).pipe(
        mapPromptCancellation,
        Effect.flatMap((method) =>
          method === "browser" ? browserLogin(profileName) : pasteToken(profileName),
        ),
        Effect.mapError(toAuthError),
      );

    const configureMethods: ReadonlyArray<ConfigureMethod> = [
      { method: "stored", fields: flagFields },
    ];

    const configureWith = (
      profileName: string,
      input: { readonly method: string; readonly values: Record<string, string> },
    ) =>
      Effect.gen(function* () {
        if (input.method !== "stored") {
          return yield* AuthError.make({
            message: `Fly: unknown method '${input.method}'. Valid methods: stored. (Browser sign-in is interactive-only.)`,
          });
        }
        const known = new Set(flagFields.map((field) => field.name));
        const unknown = Object.keys(input.values).find((key) => !known.has(key));
        if (unknown !== undefined) {
          return yield* AuthError.make({
            message: `Fly: unknown field '${unknown}'. Valid fields: ${[...known].join(", ")}.`,
          });
        }
        const token = input.values.apiKey?.trim();
        if (!token) {
          return yield* AuthError.make({
            message: "Fly: missing required field 'apiKey'. Pass it with --set apiKey=<token>.",
          });
        }
        return yield* completeProfile({
          profileName,
          method: "stored",
          token: Redacted.make(token),
          org: input.values.org || undefined,
          apiBaseUrl: input.values.apiBaseUrl || undefined,
          spritesToken: input.values.spritesToken || undefined,
          interactive: false,
        });
      }).pipe(Effect.mapError(toAuthError));

    // Tokens don't expire unless created to, so signing in again only
    // repeats the browser flow; a pasted token stays as it is.
    const login = (profileName: string, config: FlyAuthConfig) =>
      config.method === "browser"
        ? browserLogin(profileName).pipe(Effect.mapError(toAuthError))
        : Effect.succeed(config);

    // Revoke the Sprites token Alchemy minted, so a removed profile leaves
    // none behind. A token the user supplied is theirs to keep.
    const logout = (_profileName: string, config: FlyAuthConfig) =>
      config.spritesTokenMinted === true &&
      config.spritesToken !== undefined &&
      config.org !== undefined
        ? revokeSpritesToken(
            Redacted.make(config.apiKey),
            config.org,
            Redacted.make(config.spritesToken),
          ).pipe(
            Effect.catch((e) =>
              Effect.logWarning(`Fly: could not revoke the Sprites token: ${e.message}`),
            ),
          )
        : Effect.void;

    const details = (_profileName: string, config: FlyAuthConfig) =>
      Effect.succeed<ProviderDetails>({
        lines: [
          { key: "apiKey", value: displayRedacted(Redacted.make(config.apiKey)) },
          ...(config.org ? [{ key: "org", value: config.org }] : []),
          {
            key: "spritesToken",
            value: config.spritesToken
              ? displayRedacted(Redacted.make(config.spritesToken))
              : "created on first Sprites use",
          },
          ...(config.apiBaseUrl ? [{ key: "apiBaseUrl", value: config.apiBaseUrl }] : []),
          { key: "source", value: config.method },
        ],
      });

    const read = (
      profileName: string,
      config: FlyAuthConfig,
      updateConfig?: (config: FlyAuthConfig) => Effect.Effect<void, AuthError>,
    ) =>
      Effect.gen(function* () {
        const apiKey = Redacted.make(config.apiKey);
        const mintSpritesTokenOnce =
          config.spritesToken === undefined && updateConfig !== undefined
            ? yield* Effect.cached(
                Effect.gen(function* () {
                  const org =
                    config.org ??
                    (yield* tokenOrganization(apiKey, config.apiBaseUrl).pipe(
                      Effect.flatMap((slug) =>
                        slug === undefined
                          ? Effect.succeed(undefined)
                          : getOrganization(apiKey, slug).pipe(
                              Effect.map((org) => org.rawSlug),
                              Effect.orElseSucceed(() => slug),
                            ),
                      ),
                    ));
                  if (org === undefined) {
                    return yield* AuthError.make({
                      message: `Fly: profile '${profileName}' has no organization to create a Sprites token in.`,
                    });
                  }
                  const token = yield* mintSpritesToken(apiKey, org, tokenName(profileName));
                  yield* updateConfig({
                    ...config,
                    org,
                    spritesToken: Redacted.value(token),
                    spritesTokenMinted: true,
                  });
                  yield* Effect.logInfo(
                    `Fly: created Sprites token "${tokenName(profileName)}" and saved it to profile '${profileName}'.`,
                  );
                  return token;
                }).pipe(Effect.mapError(toAuthError)),
              )
            : undefined;
        return {
          type: "token" as const,
          apiKey,
          apiBaseUrl: normalizeApiBaseUrl(config.apiBaseUrl),
          spritesToken:
            config.spritesToken === undefined ? undefined : Redacted.make(config.spritesToken),
          ...(mintSpritesTokenOnce ? { mintSpritesToken: mintSpritesTokenOnce } : {}),
          source: { type: config.method },
        } satisfies FlyResolvedCredentials;
      });

    return {
      configSchema: FlyAuthConfigSchema,
      configure,
      configureWith,
      configureMethods,
      login,
      logout,
      details,
      read,
      readEnvironment,
      environment: [
        {
          name: FLY_API_TOKEN_ENV,
          required: true,
          secret: true,
          description: "Fly.io org token (`fly tokens create org`).",
        },
        {
          name: FLY_API_HOSTNAME_ENV,
          required: false,
          description: "Fly Machines API hostname override.",
        },
        {
          name: SPRITES_TOKEN_ENV,
          required: false,
          secret: true,
          description: "Sprites token (`fly tokens create sprites`); needed only for Sprites.",
        },
      ],
    };
  }),
);
