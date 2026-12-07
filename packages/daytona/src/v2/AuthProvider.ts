import {
  DEFAULT_API_BASE_URL,
  DEFAULT_TOOLBOX_BASE_URL,
  fromApiKey,
} from "@distilled.cloud/daytona/v2/Credentials";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as projects from "@distilled.cloud/daytona/v2/projects";
import {
  AuthError,
  AuthProviderLayer,
  NeedsReauth,
  refreshHint,
  type ConfigureField,
  type ConfigureMethod,
  type ProviderDetails,
} from "alchemy/Auth/AuthProvider";
import { deviceOAuth } from "alchemy/Auth/BrowserOAuth";
import { displayRedacted } from "alchemy/Auth/Credentials";
import { getEnv, getEnvRedacted, mapPromptCancellation } from "alchemy/Auth/Env";
import { withProfileCredentialsLock } from "alchemy/Auth/Lock";
import { refreshAndSave } from "alchemy/Auth/Refresh";
import {
  collectFieldValues,
  storedSecret,
  storedValueText,
  validateFieldValues,
  type StoredValues,
} from "alchemy/Auth/StoredAuthProvider";
import * as Interaction from "alchemy/Interaction";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as OAuthClient from "./internal/OAuthClient.ts";

export const DAYTONA_V2_AUTH_PROVIDER_NAME = "DaytonaV2";

/**
 * Values stored in a Daytona v2 profile: a project or organization API key,
 * or a user session from `alchemy profile login` (Daytona's device login)
 * bound to one project.
 */
export const DaytonaV2AuthConfigSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("stored"),
    apiKey: Schema.String,
    orgId: Schema.optional(Schema.String),
    apiBaseUrl: Schema.optional(Schema.String),
    toolboxBaseUrl: Schema.optional(Schema.String),
    region: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    method: Schema.Literal("oauth"),
    projectId: Schema.String,
    orgId: Schema.String,
    clientId: Schema.optional(Schema.String),
    access: Schema.String,
    refresh: Schema.String,
    expires: Schema.Number,
    scopes: Schema.String.pipe(Schema.Array, Schema.mutable),
    apiBaseUrl: Schema.optional(Schema.String),
    toolboxBaseUrl: Schema.optional(Schema.String),
    region: Schema.optional(Schema.String),
  }),
]);
export type DaytonaV2AuthConfig = typeof DaytonaV2AuthConfigSchema.Type;

/** Resolved Daytona v2 credentials. */
export type DaytonaV2ResolvedCredentials =
  | {
      readonly type: "apiKey";
      readonly apiKey: Redacted.Redacted<string>;
      readonly orgId?: string;
      readonly apiBaseUrl: string;
      readonly toolboxBaseUrl?: string;
      readonly region?: string;
      readonly source: { readonly type: "stored" | "env"; readonly details?: string };
    }
  | {
      /** A signed-in user's token, exchanged for project platform tokens. */
      readonly type: "jwt";
      readonly jwtToken: Redacted.Redacted<string>;
      readonly projectId: string;
      readonly orgId?: string;
      readonly apiBaseUrl: string;
      readonly toolboxBaseUrl?: string;
      readonly region?: string;
      /** When the user token expires (epoch ms), for a device-login session. */
      readonly expires?: number;
      readonly source: { readonly type: "oauth" | "env"; readonly details?: string };
    };

const apiKeyFields: ReadonlyArray<ConfigureField> = [
  {
    name: "apiKey",
    label: "Daytona v2 API key (project or organization key)",
    secret: true,
  },
  {
    name: "orgId",
    label: "Daytona v2 Organization ID (optional; used with organization API keys)",
    optional: true,
  },
  {
    name: "apiBaseUrl",
    label: "Daytona v2 API URL",
    optional: true,
    placeholder: DEFAULT_API_BASE_URL,
  },
  {
    name: "toolboxBaseUrl",
    label: "Daytona v2 Toolbox URL",
    optional: true,
    placeholder: DEFAULT_TOOLBOX_BASE_URL,
  },
  {
    name: "region",
    label: "Default Daytona v2 region",
    optional: true,
    placeholder: "earth",
  },
];

const storedConfig = (values: StoredValues): DaytonaV2AuthConfig => ({
  method: "stored",
  apiKey: Redacted.value(storedSecret(values.apiKey) ?? Redacted.make("")),
  orgId: storedValueText(values.orgId),
  apiBaseUrl: storedValueText(values.apiBaseUrl),
  toolboxBaseUrl: storedValueText(values.toolboxBaseUrl),
  region: storedValueText(values.region),
});

type OAuthConfig = Extract<DaytonaV2AuthConfig, { method: "oauth" }>;

const toOAuthCredentials = (config: OAuthConfig): OAuthClient.OAuthCredentials => ({
  type: "oauth",
  clientId: config.clientId,
  access: Redacted.make(config.access),
  refresh: Redacted.make(config.refresh),
  expires: config.expires,
  scopes: config.scopes,
});

const fromOAuthCredentials = (fresh: OAuthClient.OAuthCredentials) => ({
  clientId: fresh.clientId,
  access: Redacted.value(fresh.access),
  refresh: Redacted.value(fresh.refresh),
  expires: fresh.expires,
  scopes: fresh.scopes,
});

const pick = <A>(
  noun: string,
  items: ReadonlyArray<A>,
  option: (a: A) => { readonly value: string; readonly label: string },
) =>
  Effect.gen(function* () {
    const [only] = items;
    if (only === undefined) {
      return yield* AuthError.make({ message: `Daytona v2: this user has no ${noun}.` });
    }
    if (items.length === 1) {
      const { value, label } = option(only);
      yield* Interaction.info(`Daytona v2: using ${noun} ${label} (${value})`);
      return value;
    }
    return yield* Interaction.select({
      message: `Select a Daytona v2 ${noun}`,
      options: items.map((item) => {
        const { value, label } = option(item);
        return { value, label, description: value };
      }),
    }).pipe(mapPromptCancellation);
  });

/** Pick the organization and project the session acts on. */
const selectProject = (accessToken: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const orgs = yield* organizations.listOrgs.items({ limit: 200 }).pipe(Stream.runCollect);
    const orgId = yield* pick("organization", Array.from(orgs), (o) => ({
      value: o.id,
      label: o.name,
    }));
    const projectList = yield* projects.listProjects
      .items({ org_id: orgId, limit: 200 })
      .pipe(Stream.runCollect);
    const projectId = yield* pick("project", Array.from(projectList), (p) => ({
      value: p.id,
      label: p.name,
    }));
    return { orgId, projectId };
  }).pipe(
    Effect.provide(Layer.provideMerge(fromApiKey({ apiKey: accessToken }), FetchHttpClient.layer)),
  );

/**
 * Layer that registers the Daytona v2 {@link AuthProvider} into the
 * {@link AuthProviders} registry when built, so `alchemy profile edit` can
 * configure it.
 *
 * Supported methods:
 * - `oauth`: Daytona's device login (the same as `daytona login --device`),
 *   bound to one project. The session refreshes itself, can manage the
 *   organization and projects, and mints the project API keys bindings use.
 * - `stored`: a project or organization API key stored inline.
 *
 * In CI, set `DAYTONA_V2_API_KEY` (or `DAYTONA_API_KEY`), or
 * `DAYTONA_JWT_TOKEN` with `DAYTONA_PROJECT_ID`.
 */
export const DaytonaV2Auth = AuthProviderLayer<DaytonaV2AuthConfig, DaytonaV2ResolvedCredentials>()(
  DAYTONA_V2_AUTH_PROVIDER_NAME,
  Effect.gen(function* () {
    const configureOAuth = Effect.fn(function* (_profileName: string) {
      const authorization = yield* OAuthClient.deviceAuthorize();
      const session = yield* deviceOAuth({
        provider: "Daytona v2",
        authorization,
        token: OAuthClient.deviceToken(authorization),
      });
      const { orgId, projectId } = yield* selectProject(session.access);
      yield* Interaction.success("Daytona v2: signed in.");
      return {
        method: "oauth" as const,
        orgId,
        projectId,
        ...fromOAuthCredentials(session),
      };
    });

    const configureApiKey = (_profileName: string) =>
      collectFieldValues(apiKeyFields).pipe(
        Effect.map(storedConfig),
        Effect.tap(() => Interaction.success("Daytona v2: credentials saved.")),
      );

    // Sign-in needs a browser, so only the API key has a flag-driven form.
    const configureMethods: ReadonlyArray<ConfigureMethod> = [
      { method: "stored", fields: apiKeyFields },
    ];

    const configure = (profileName: string) =>
      Interaction.select({
        message: "Daytona v2 authentication method",
        options: [
          {
            value: "oauth" as const,
            label: "Sign in",
            description: "recommended — device login; can manage the organization and mint keys",
          },
          {
            value: "stored" as const,
            label: "API key",
            description: "a project or organization API key stored inline",
          },
        ],
      }).pipe(
        mapPromptCancellation,
        Effect.flatMap((method) =>
          Match.value(method).pipe(
            Match.when("oauth", () => configureOAuth(profileName)),
            Match.when("stored", () => configureApiKey(profileName)),
            Match.exhaustive,
          ),
        ),
        Effect.mapError((e) =>
          AuthError.make({ message: "failed to configure credentials", cause: e }),
        ),
      );

    const configureWith = (
      _profileName: string,
      input: { readonly method: string; readonly values: Record<string, string> },
    ) =>
      input.method === "stored"
        ? validateFieldValues(DAYTONA_V2_AUTH_PROVIDER_NAME, apiKeyFields, input.values).pipe(
            Effect.map(storedConfig),
            Effect.tap(() => Interaction.success("Daytona v2: credentials saved.")),
          )
        : Effect.fail(
            AuthError.make({
              message: `Daytona v2: unknown method '${input.method}'. Valid methods: stored. (Sign-in is interactive-only.)`,
            }),
          );

    const read = (
      profileName: string,
      config: DaytonaV2AuthConfig,
      updateConfig?: (config: DaytonaV2AuthConfig) => Effect.Effect<void, AuthError>,
    ) =>
      Match.value(config).pipe(
        Match.when({ method: "stored" }, (stored) =>
          Effect.succeed({
            type: "apiKey" as const,
            apiKey: Redacted.make(stored.apiKey),
            orgId: stored.orgId,
            apiBaseUrl: stored.apiBaseUrl ?? DEFAULT_API_BASE_URL,
            toolboxBaseUrl: stored.toolboxBaseUrl,
            region: stored.region,
            source: { type: "stored" as const },
          } satisfies DaytonaV2ResolvedCredentials),
        ),
        Match.when({ method: "oauth" }, (oauth) =>
          Effect.gen(function* () {
            const reauth = refreshHint(DAYTONA_V2_AUTH_PROVIDER_NAME, profileName);
            const session = toOAuthCredentials(oauth);
            if (!OAuthClient.usesCurrentClient(session)) {
              return yield* NeedsReauth.make({
                provider: DAYTONA_V2_AUTH_PROVIDER_NAME,
                profile: profileName,
                message: `Daytona v2 credentials for profile '${profileName}' were issued to another OAuth client. ${reauth}`,
              });
            }
            // Refresh within a minute of expiry and persist it: WorkOS
            // refresh tokens are single-use.
            const now = yield* Clock.currentTimeMillis;
            const fresh =
              session.expires > now + 60_000
                ? session
                : yield* refreshAndSave(
                    OAuthClient.refresh(session).pipe(
                      Effect.mapError((e) =>
                        NeedsReauth.make({
                          provider: DAYTONA_V2_AUTH_PROVIDER_NAME,
                          profile: profileName,
                          message: `Daytona v2 session refresh failed. ${reauth}`,
                          cause: e,
                        }),
                      ),
                    ),
                    (fresh) =>
                      updateConfig?.({ ...oauth, ...fromOAuthCredentials(fresh) }) ?? Effect.void,
                  );
            return {
              type: "jwt" as const,
              jwtToken: fresh.access,
              projectId: oauth.projectId,
              orgId: oauth.orgId,
              apiBaseUrl: oauth.apiBaseUrl ?? DEFAULT_API_BASE_URL,
              toolboxBaseUrl: oauth.toolboxBaseUrl,
              region: oauth.region,
              expires: fresh.expires,
              source: { type: "oauth" as const },
            } satisfies DaytonaV2ResolvedCredentials;
          }),
        ),
        Match.exhaustive,
      );

    const login = (
      profileName: string,
      config: DaytonaV2AuthConfig,
      updateConfig?: (config: DaytonaV2AuthConfig) => Effect.Effect<void, AuthError>,
      reload?: Effect.Effect<DaytonaV2AuthConfig, AuthError>,
    ) =>
      Match.value(config).pipe(
        Match.when({ method: "stored" }, (stored) => Effect.succeed<DaytonaV2AuthConfig>(stored)),
        Match.when({ method: "oauth" }, (oauth) =>
          Effect.gen(function* () {
            if (!OAuthClient.usesCurrentClient(toOAuthCredentials(oauth))) {
              return yield* configureOAuth(profileName);
            }
            // Refresh with the token stored now, read under the lock.
            const outcome = yield* withProfileCredentialsLock(
              profileName,
              Effect.gen(function* () {
                const current = yield* reload ?? Effect.succeed(oauth);
                if (current.method !== "oauth") return { type: "signIn" as const };
                const session = toOAuthCredentials(current);
                if (!OAuthClient.usesCurrentClient(session)) return { type: "signIn" as const };
                const config = yield* refreshAndSave(
                  OAuthClient.refresh(session).pipe(
                    Effect.map((fresh) => ({ ...current, ...fromOAuthCredentials(fresh) })),
                  ),
                  (config) => updateConfig?.(config) ?? Effect.void,
                );
                return {
                  type: "refreshed" as const,
                  config: updateConfig === undefined ? config : undefined,
                };
              }),
            ).pipe(
              Effect.catchTag(
                [
                  "OAuthError",
                  "OAuthNetworkError",
                  "OAuthServerUnavailable",
                  "OAuthInvalidResponse",
                ],
                () => Effect.succeed({ type: "signIn" as const }),
              ),
            );
            if (outcome.type === "signIn") return yield* configureOAuth(profileName);
            yield* Interaction.success("Daytona v2: session refreshed.");
            return outcome.config;
          }),
        ),
        Match.exhaustive,
        Effect.mapError((e) => AuthError.make({ message: "login failed", cause: e })),
      );

    const logout = (_profileName: string, _config: DaytonaV2AuthConfig) => Effect.void;

    const details = (
      profileName: string,
      config: DaytonaV2AuthConfig,
      updateConfig?: (config: DaytonaV2AuthConfig) => Effect.Effect<void, AuthError>,
    ) =>
      Effect.all([read(profileName, config, updateConfig), Clock.currentTimeMillis]).pipe(
        Effect.map(([creds, now]: [DaytonaV2ResolvedCredentials, number]): ProviderDetails => {
          const lines =
            creds.type === "apiKey"
              ? [{ key: "apiKey", value: displayRedacted(creds.apiKey) }]
              : [
                  { key: "accessToken", value: displayRedacted(creds.jwtToken) },
                  { key: "projectId", value: creds.projectId },
                ];
          if (creds.orgId !== undefined) lines.push({ key: "orgId", value: creds.orgId });
          lines.push({ key: "apiBaseUrl", value: creds.apiBaseUrl });
          if (creds.toolboxBaseUrl !== undefined) {
            lines.push({ key: "toolboxBaseUrl", value: creds.toolboxBaseUrl });
          }
          if (creds.region !== undefined) lines.push({ key: "region", value: creds.region });
          if (creds.type === "jwt" && creds.expires !== undefined) {
            const remaining = creds.expires - now;
            const at = new Date(creds.expires).toISOString();
            lines.push({
              key: "expires",
              value:
                remaining <= 0
                  ? `expired (${at})`
                  : `in ${Duration.format(Duration.millis(remaining))} (${at})`,
            });
          }
          lines.push({ key: "source", value: creds.source.type });
          return { lines };
        }),
      );

    const readEnvironment = Effect.gen(function* () {
      const v2ApiKey = yield* getEnvRedacted("DAYTONA_V2_API_KEY");
      const sharedApiKey = yield* getEnvRedacted("DAYTONA_API_KEY");
      const jwtToken = yield* getEnvRedacted("DAYTONA_JWT_TOKEN");
      const projectId = yield* getEnv("DAYTONA_PROJECT_ID");
      const orgId = yield* getEnv("DAYTONA_ORGANIZATION_ID");
      const apiBaseUrl = (yield* getEnv("DAYTONA_V2_API_URL")) ?? DEFAULT_API_BASE_URL;
      const toolboxBaseUrl =
        (yield* getEnv("DAYTONA_V2_TOOLBOX_URL")) ?? (yield* getEnv("DAYTONA_TOOLBOX_URL"));
      const region = yield* getEnv("DAYTONA_REGION");

      if (v2ApiKey && jwtToken) {
        return yield* AuthError.make({
          message: "Daytona v2: DAYTONA_V2_API_KEY and DAYTONA_JWT_TOKEN cannot both be set.",
        });
      }
      if (v2ApiKey) {
        return {
          type: "apiKey" as const,
          apiKey: v2ApiKey,
          orgId,
          apiBaseUrl,
          toolboxBaseUrl,
          region,
          source: { type: "env" as const },
        } satisfies DaytonaV2ResolvedCredentials;
      }
      if (jwtToken) {
        if (!projectId) {
          return yield* AuthError.make({
            message: "Daytona v2: DAYTONA_JWT_TOKEN requires DAYTONA_PROJECT_ID.",
          });
        }
        return {
          type: "jwt" as const,
          jwtToken,
          projectId,
          orgId,
          apiBaseUrl,
          toolboxBaseUrl,
          region,
          source: { type: "env" as const },
        } satisfies DaytonaV2ResolvedCredentials;
      }
      if (sharedApiKey) {
        return {
          type: "apiKey" as const,
          apiKey: sharedApiKey,
          orgId,
          apiBaseUrl,
          toolboxBaseUrl,
          region,
          source: { type: "env" as const },
        } satisfies DaytonaV2ResolvedCredentials;
      }
      return yield* AuthError.make({
        message:
          "Daytona v2 CI credentials not found. Set DAYTONA_V2_API_KEY/DAYTONA_API_KEY, or DAYTONA_JWT_TOKEN and DAYTONA_PROJECT_ID.",
      });
    });

    return {
      configSchema: DaytonaV2AuthConfigSchema,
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
          name: "DAYTONA_V2_API_KEY",
          required: false,
          secret: true,
          description:
            "Project or organization API key for Daytona v2 (takes precedence over DAYTONA_API_KEY when both v0 and v2 are installed).",
        },
        {
          name: "DAYTONA_API_KEY",
          required: false,
          secret: true,
          description:
            "Project or organization API key for Daytona v2, the variable Daytona's own v2 SDKs read (fallback when DAYTONA_V2_API_KEY is unset).",
        },
        {
          name: "DAYTONA_JWT_TOKEN",
          required: false,
          secret: true,
          description:
            "Signed-in user's access token (requires DAYTONA_PROJECT_ID; exchanged for project platform tokens). It doesn't refresh; prefer `alchemy profile login` locally.",
        },
        {
          name: "DAYTONA_PROJECT_ID",
          required: false,
          description: "Project for DAYTONA_JWT_TOKEN.",
        },
        {
          name: "DAYTONA_ORGANIZATION_ID",
          required: false,
          description:
            "Organization for DAYTONA_JWT_TOKEN or an organization API key (`dtno_...`).",
        },
        {
          name: "DAYTONA_V2_API_URL",
          required: false,
          description: `API root (default ${DEFAULT_API_BASE_URL}).`,
        },
        {
          name: "DAYTONA_V2_TOOLBOX_URL",
          required: false,
          description: `Toolbox root (takes precedence over DAYTONA_TOOLBOX_URL; default ${DEFAULT_TOOLBOX_BASE_URL}).`,
        },
        {
          name: "DAYTONA_TOOLBOX_URL",
          required: false,
          description: `Toolbox root fallback (default ${DEFAULT_TOOLBOX_BASE_URL}).`,
        },
        {
          name: "DAYTONA_REGION",
          required: false,
          description: "Default region for x-daytona-region routing.",
        },
      ],
    };
  }),
);
