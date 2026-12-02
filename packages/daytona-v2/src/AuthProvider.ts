import {
  DEFAULT_API_BASE_URL,
  DEFAULT_TOOLBOX_BASE_URL,
} from "@distilled.cloud/daytona-v2/Credentials";
import {
  AuthError,
  AuthProviderLayer,
  type ConfigureField,
  type ConfigureMethod,
  type ProviderDetails,
} from "alchemy/Auth/AuthProvider";
import { displayRedacted } from "alchemy/Auth/Credentials";
import { getEnv, getEnvRedacted, mapPromptCancellation } from "alchemy/Auth/Env";
import {
  collectFieldValues,
  storedSecret,
  storedValueText,
  validateFieldValues,
  type StoredValues,
} from "alchemy/Auth/StoredAuthProvider";
import * as Interaction from "alchemy/Interaction";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export const DAYTONA_V2_AUTH_PROVIDER_NAME = "DaytonaV2";

/**
 * Values stored in a Daytona v2 profile: a project/organization API key,
 * or an OIDC JWT exchanged for a project-scoped platform token.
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
    method: Schema.Literal("jwt"),
    jwtToken: Schema.String,
    projectId: Schema.String,
    orgId: Schema.optional(Schema.String),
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
      readonly type: "jwt";
      readonly jwtToken: Redacted.Redacted<string>;
      readonly projectId: string;
      readonly orgId?: string;
      readonly apiBaseUrl: string;
      readonly toolboxBaseUrl?: string;
      readonly region?: string;
      readonly source: { readonly type: "jwt" | "env"; readonly details?: string };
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

const jwtFields: ReadonlyArray<ConfigureField> = [
  {
    name: "jwtToken",
    label: "Daytona v2 OIDC JWT token",
    secret: true,
  },
  {
    name: "projectId",
    label: "Daytona v2 Project ID",
  },
  {
    name: "orgId",
    label: "Daytona v2 Organization ID",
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

const jwtConfig = (values: StoredValues): DaytonaV2AuthConfig => ({
  method: "jwt",
  jwtToken: Redacted.value(storedSecret(values.jwtToken) ?? Redacted.make("")),
  projectId: storedValueText(values.projectId) ?? "",
  orgId: storedValueText(values.orgId),
  apiBaseUrl: storedValueText(values.apiBaseUrl),
  toolboxBaseUrl: storedValueText(values.toolboxBaseUrl),
  region: storedValueText(values.region),
});

/**
 * Layer that registers the Daytona v2 {@link AuthProvider} into the
 * {@link AuthProviders} registry when built, so `alchemy profile edit` can
 * configure it.
 *
 * Supported methods:
 * - `stored`: a Daytona v2 project or organization API key.
 * - `jwt`: an OIDC JWT + `projectId`, exchanged at `POST /auth/token` for
 *   a short-lived platform token.
 */
export const DaytonaV2Auth = AuthProviderLayer<DaytonaV2AuthConfig, DaytonaV2ResolvedCredentials>()(
  DAYTONA_V2_AUTH_PROVIDER_NAME,
  Effect.sync(() => {
    const configureMethods: ReadonlyArray<ConfigureMethod> = [
      { method: "stored", fields: apiKeyFields },
      { method: "jwt", fields: jwtFields },
    ];

    const configure = (_profileName: string) =>
      Interaction.select({
        message: "Daytona v2 authentication method",
        options: [
          {
            value: "stored" as const,
            label: "API key",
            description: "a project or organization API key stored inline",
          },
          {
            value: "jwt" as const,
            label: "JWT token exchange",
            description: "a user OIDC JWT exchanged for a project platform token",
          },
        ],
      }).pipe(
        mapPromptCancellation,
        Effect.flatMap((method) =>
          Match.value(method).pipe(
            Match.when("stored", () =>
              collectFieldValues(apiKeyFields).pipe(
                Effect.map(storedConfig),
                Effect.tap(() => Interaction.success("Daytona v2: credentials saved.")),
              ),
            ),
            Match.when("jwt", () =>
              collectFieldValues(jwtFields).pipe(
                Effect.map(jwtConfig),
                Effect.tap(() => Interaction.success("Daytona v2: credentials saved.")),
              ),
            ),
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
    ) => {
      if (input.method === "stored") {
        return validateFieldValues(DAYTONA_V2_AUTH_PROVIDER_NAME, apiKeyFields, input.values).pipe(
          Effect.map(storedConfig),
          Effect.tap(() => Interaction.success("Daytona v2: credentials saved.")),
        );
      }
      if (input.method === "jwt") {
        return validateFieldValues(DAYTONA_V2_AUTH_PROVIDER_NAME, jwtFields, input.values).pipe(
          Effect.map(jwtConfig),
          Effect.tap(() => Interaction.success("Daytona v2: credentials saved.")),
        );
      }
      return Effect.fail(
        AuthError.make({
          message: `Daytona v2: unknown method '${input.method}'. Valid methods: stored, jwt.`,
        }),
      );
    };

    const read = (_profileName: string, config: DaytonaV2AuthConfig) =>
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
        Match.when({ method: "jwt" }, (jwt) =>
          Effect.succeed({
            type: "jwt" as const,
            jwtToken: Redacted.make(jwt.jwtToken),
            projectId: jwt.projectId,
            orgId: jwt.orgId,
            apiBaseUrl: jwt.apiBaseUrl ?? DEFAULT_API_BASE_URL,
            toolboxBaseUrl: jwt.toolboxBaseUrl,
            region: jwt.region,
            source: { type: "jwt" as const },
          } satisfies DaytonaV2ResolvedCredentials),
        ),
        Match.exhaustive,
      );

    const login = (_profileName: string, config: DaytonaV2AuthConfig) => Effect.succeed(config);
    const logout = (_profileName: string, _config: DaytonaV2AuthConfig) => Effect.void;

    const details = (profileName: string, config: DaytonaV2AuthConfig) =>
      read(profileName, config).pipe(
        Effect.map((creds): ProviderDetails => {
          const lines =
            creds.type === "apiKey"
              ? [
                  { key: "apiKey", value: displayRedacted(creds.apiKey) },
                  ...(creds.orgId ? [{ key: "orgId", value: creds.orgId }] : []),
                  { key: "apiBaseUrl", value: creds.apiBaseUrl },
                ]
              : [
                  { key: "jwtToken", value: displayRedacted(creds.jwtToken) },
                  { key: "projectId", value: creds.projectId },
                  ...(creds.orgId ? [{ key: "orgId", value: creds.orgId }] : []),
                  { key: "apiBaseUrl", value: creds.apiBaseUrl },
                ];
          if (creds.toolboxBaseUrl !== undefined) {
            lines.push({ key: "toolboxBaseUrl", value: creds.toolboxBaseUrl });
          }
          if (creds.region !== undefined) {
            lines.push({ key: "region", value: creds.region });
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
            "Project or organization API key for Daytona v2 (fallback when DAYTONA_V2_API_KEY is unset; alternative to DAYTONA_JWT_TOKEN).",
        },
        {
          name: "DAYTONA_JWT_TOKEN",
          required: false,
          secret: true,
          description:
            "User OIDC JWT (alternative to API key; requires DAYTONA_PROJECT_ID; exchanged into a project platform token).",
        },
        {
          name: "DAYTONA_PROJECT_ID",
          required: false,
          description: "Project ID for JWT token exchange.",
        },
        {
          name: "DAYTONA_ORGANIZATION_ID",
          required: false,
          description:
            "Organization ID for JWT token exchange or organization API keys (`dtno_...`).",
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
