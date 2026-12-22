import * as cloud from "@distilled.cloud/surrealdb-cloud";
import { DEFAULT_API_BASE_URL } from "@distilled.cloud/surrealdb-cloud/Credentials";
import {
  AuthError,
  AuthProviderLayer,
  NeedsReauth,
  type ConfigureField,
} from "alchemy/Auth/AuthProvider";
import { displayRedacted } from "alchemy/Auth/Credentials";
import { CREDENTIAL_REFRESH_WINDOW } from "alchemy/Auth/CredentialsCache";
import { getEnv, getEnvRedacted, mapPromptCancellation } from "alchemy/Auth/Env";
import {
  collectFieldValues,
  storedSecret,
  validateFieldValues,
  type StoredValues,
} from "alchemy/Auth/StoredAuthProvider";
import * as Interaction from "alchemy/Interaction";
import { exec } from "alchemy/Util/exec";
import { reveal } from "alchemy/Util/Redaction";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ChildProcess } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/** Name of the SurrealDB Cloud provider in the auth registry. */
export const SURREALDB_AUTH_PROVIDER_NAME = "Surrealdb";

/**
 * A SurrealDB Cloud profile entry:
 *
 * - `cli`: the SurrealDB CLI's own login (`surreal cloud auth login`). It can
 *   do what your role allows. The CLI keeps and renews the tokens; the Alchemy
 *   profile stores none.
 * - `stored`: a personal access token (`sdbp_…`). SurrealDB lets it read the
 *   Cloud API and open a cluster's database, but not create, change or delete
 *   a cluster.
 *
 * Either may name the `organization` (an id or a name) clusters are created
 * in. It is needed only when the login belongs to several.
 */
export const SurrealdbAuthConfigSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("cli"),
    cliProfile: Schema.optional(Schema.String),
    organization: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    method: Schema.Literal("stored"),
    token: Schema.String,
    organization: Schema.optional(Schema.String),
  }),
]);
export type SurrealdbAuthConfig = typeof SurrealdbAuthConfigSchema.Type;
type CliConfig = Extract<SurrealdbAuthConfig, { method: "cli" }>;

/** Resolved SurrealDB Cloud credentials. */
export interface SurrealdbResolvedCredentials {
  /** A login's access token, or a personal access token. */
  token: Redacted.Redacted<string>;
  /** The Cloud session that goes with a login. Without one, the token can only read. */
  sessionToken: Redacted.Redacted<string> | undefined;
  apiBaseUrl: string;
  /** Organization id or name. */
  organization: string | undefined;
  /** When the login must be read again, in epoch milliseconds. */
  expiresAt: number | undefined;
}

const organizationField: ConfigureField = {
  name: "organization",
  label: "SurrealDB Cloud organization",
  description: "Its id or name. Needed only when you belong to several.",
  optional: true,
};

const cliFields: ReadonlyArray<ConfigureField> = [
  {
    name: "cliProfile",
    label: "SurrealDB CLI profile",
    description: "The CLI's own profile name. Defaults to the one the CLI uses.",
    optional: true,
  },
  organizationField,
];

const storedFields: ReadonlyArray<ConfigureField> = [
  {
    name: "token",
    label: "SurrealDB Cloud personal access token",
    description:
      "Create one with `surreal cloud token create`. It can't create, change or delete clusters.",
    secret: true,
    validate: (value) =>
      value.trim().startsWith("sdbp_") ? undefined : "Expected an sdbp_… token",
  },
  organizationField,
];

const nonBlank = (value: string | undefined) => value?.trim() || undefined;

const toConfig = (
  method: SurrealdbAuthConfig["method"],
  values: StoredValues,
): SurrealdbAuthConfig => {
  const organization = nonBlank(reveal(values.organization));
  const cliProfile = nonBlank(reveal(values.cliProfile));
  return method === "cli"
    ? { method, ...(cliProfile && { cliProfile }), ...(organization && { organization }) }
    : {
        method,
        token: (reveal(values.token) ?? "").trim(),
        ...(organization && { organization }),
      };
};

const cliArgs = ({ cliProfile }: CliConfig, ...args: ReadonlyArray<string>) => [
  "cloud",
  ...(cliProfile === undefined ? [] : ["--profile", cliProfile]),
  ...args,
];

const cliMissing = (cause: unknown) =>
  AuthError.make({
    message:
      "Surrealdb: could not run `surreal`. Install the SurrealDB CLI (https://surrealdb.com/install).",
    cause,
  });

/** Run a non-interactive `surreal cloud` command and return what it printed. */
const runCli = (config: CliConfig, ...args: ReadonlyArray<string>) =>
  exec(ChildProcess.make("surreal", cliArgs(config, "--no-input", ...args))).pipe(
    Effect.scoped,
    Effect.mapError(cliMissing),
    Effect.flatMap(({ exitCode, stdout, stderr }) =>
      exitCode === 0
        ? Effect.succeed(stdout)
        : Effect.fail(
            AuthError.make({
              message: `Surrealdb: \`surreal cloud ${args.join(" ")}\` failed: ${stderr.trim()}`,
            }),
          ),
    ),
  );

/** Sign in with the CLI's own browser or device flow. */
const cliLogin = (config: CliConfig) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make("surreal", cliArgs(config, "auth", "login"), {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    return yield* handle.exitCode;
  }).pipe(
    Effect.scoped,
    Effect.mapError(cliMissing),
    Effect.flatMap((exitCode) =>
      exitCode === 0
        ? Effect.void
        : Effect.fail(
            AuthError.make({
              message: `Surrealdb: \`surreal cloud auth login\` exited with code ${exitCode}.`,
            }),
          ),
    ),
  );

const Expiry = Schema.Struct({ expires_in: Schema.Number });

const CliStatus = Schema.fromJsonString(
  Schema.Struct({
    profile: Schema.String,
    signed_in: Schema.Boolean,
    store: Schema.String,
    cloud_session: Expiry.pipe(Schema.NullOr, Schema.optional),
    audiences: Expiry.pipe(Schema.Array, Schema.NullOr, Schema.optional),
  }),
);

const ExpiringToken = Schema.Struct({ token: Schema.String, expires_at: Schema.Number });

/** The CLI's credential file. `fabric` is its name for the Cloud API's audience. */
const CliStore = Schema.fromJsonString(
  Schema.Struct({
    profiles: Schema.Record(
      Schema.String,
      Schema.Struct({
        access_tokens: Schema.optional(Schema.Struct({ fabric: Schema.optional(ExpiringToken) })),
        cloud: Schema.optional(ExpiringToken),
      }),
    ),
  }),
);

const readCliStatus = (config: CliConfig) =>
  runCli(config, "auth", "status", "--json").pipe(
    Effect.flatMap((output) =>
      Schema.decodeEffect(CliStatus)(output).pipe(
        Effect.mapError((cause) =>
          AuthError.make({
            message: "Surrealdb: could not read `surreal cloud auth status --json`.",
            cause,
          }),
        ),
      ),
    ),
  );

/** The CLI's login, renewed by the CLI first when it is about to expire. */
const readCliLogin = Effect.fn(function* (profileName: string, config: CliConfig) {
  const needsLogin = (detail: string) =>
    NeedsReauth.make({
      provider: SURREALDB_AUTH_PROVIDER_NAME,
      profile: profileName,
      message: `SurrealDB Cloud: ${detail}. Run \`surreal ${cliArgs(config, "auth", "login").join(" ")}\`.`,
    });
  const status = yield* readCliStatus(config);
  if (!status.signed_in) return yield* needsLogin("the SurrealDB CLI is not signed in");
  const remaining = [
    status.cloud_session?.expires_in ?? 0,
    ...(status.audiences ?? []).map((audience) => audience.expires_in),
  ];
  if (Math.min(...remaining) <= Duration.toSeconds(CREDENTIAL_REFRESH_WINDOW)) {
    yield* runCli(config, "auth", "refresh");
  }
  const fs = yield* FileSystem.FileSystem;
  const { profiles } = yield* fs.readFileString(status.store).pipe(
    Effect.flatMap(Schema.decodeEffect(CliStore)),
    Effect.mapError((cause) =>
      AuthError.make({
        message: `Surrealdb: could not read the SurrealDB CLI's login in ${status.store}.`,
        cause,
      }),
    ),
  );
  const login = profiles[status.profile];
  const token = login?.access_tokens?.fabric;
  if (token === undefined || login?.cloud === undefined) {
    return yield* needsLogin("the SurrealDB CLI holds no login session");
  }
  return {
    token: Redacted.make(token.token),
    sessionToken: Redacted.make(login.cloud.token),
    apiBaseUrl: DEFAULT_API_BASE_URL,
    organization: config.organization,
    expiresAt: Math.min(token.expires_at, login.cloud.expires_at) * 1000,
  } satisfies SurrealdbResolvedCredentials;
});

const resolve = (profileName: string, config: SurrealdbAuthConfig) =>
  config.method === "cli"
    ? readCliLogin(profileName, config)
    : Effect.succeed<SurrealdbResolvedCredentials>({
        token: Redacted.make(config.token),
        sessionToken: undefined,
        apiBaseUrl: DEFAULT_API_BASE_URL,
        organization: config.organization,
        expiresAt: undefined,
      });

/** Ask which organization to work in, unless there is only one or it is already named. */
const chooseOrganization = Effect.fn(function* (profileName: string, config: SurrealdbAuthConfig) {
  if (config.organization !== undefined) return config;
  const { token, sessionToken } = yield* resolve(profileName, config);
  const organizations = yield* cloud.listOrganizations({}).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.effect(
          cloud.Credentials,
          Effect.map(cloud.check({ token, sessionToken }), Effect.succeed),
        ),
        FetchHttpClient.layer,
      ),
    ),
    Effect.mapError((cause) =>
      AuthError.make({ message: "Surrealdb: could not list your organizations.", cause }),
    ),
  );
  if (organizations.length <= 1) return config;
  const organization = yield* Interaction.select({
    message: "SurrealDB Cloud organization to work in",
    options: organizations.map(({ id, name }) => ({ value: id, label: name })),
  }).pipe(mapPromptCancellation);
  return { ...config, organization };
});

const asAuthError = Effect.mapError((error: AuthError | NeedsReauth) =>
  error._tag === "AuthError" ? error : AuthError.make({ message: error.message, cause: error }),
);

const signIn = (config: SurrealdbAuthConfig) =>
  config.method === "cli" ? cliLogin(config) : Effect.void;

const configure = Effect.fn(function* (profileName: string) {
  const method = yield* Interaction.select({
    message: "SurrealDB Cloud authentication method",
    options: [
      {
        value: "cli" as const,
        label: "SurrealDB CLI login",
        description: "Sign in with `surreal cloud auth login`; can create and change clusters",
      },
      {
        value: "stored" as const,
        label: "Personal access token",
        description: "Databases and users on an existing cluster; can't change clusters",
      },
    ],
  }).pipe(mapPromptCancellation);
  // The organization is picked from a list once the credential works.
  const fields = method === "cli" ? [] : storedFields.filter((field) => field.secret);
  const config = toConfig(method, yield* collectFieldValues(fields));
  yield* signIn(config);
  return yield* chooseOrganization(profileName, config).pipe(asAuthError);
});

const readEnvironment = Effect.gen(function* () {
  const token = yield* getEnvRedacted("SURREAL_CLOUD_TOKEN");
  if (token === undefined || Redacted.value(token).trim() === "") {
    return yield* AuthError.make({
      message: "SurrealDB Cloud credentials not found. Set SURREAL_CLOUD_TOKEN.",
    });
  }
  return {
    token: Redacted.make(Redacted.value(token).trim()),
    sessionToken: yield* getEnvRedacted("SURREAL_CLOUD_SESSION_TOKEN"),
    apiBaseUrl: (yield* getEnv("SURREAL_CLOUD_API")) ?? DEFAULT_API_BASE_URL,
    organization: nonBlank(yield* getEnv("SURREAL_CLOUD_ORG")),
    expiresAt: undefined,
  } satisfies SurrealdbResolvedCredentials;
});

/** Registers SurrealDB Cloud with `alchemy profile edit`. */
export const SurrealdbAuth = AuthProviderLayer<SurrealdbAuthConfig, SurrealdbResolvedCredentials>()(
  SURREALDB_AUTH_PROVIDER_NAME,
  {
    configSchema: SurrealdbAuthConfigSchema,
    configure,
    configureMethods: [
      { method: "cli", fields: cliFields },
      { method: "stored", fields: storedFields },
    ],
    configureWith: (_, { method, values }) =>
      method === "cli" || method === "stored"
        ? validateFieldValues(
            SURREALDB_AUTH_PROVIDER_NAME,
            method === "cli" ? cliFields : storedFields,
            values,
          ).pipe(Effect.map((collected) => toConfig(method, collected)))
        : Effect.fail(
            AuthError.make({
              message: `Surrealdb: unknown method '${method}'. Valid methods: cli, stored.`,
            }),
          ),
    // The CLI renews its login itself, and forgets one it can no longer renew.
    login: (_, config) =>
      config.method === "cli"
        ? runCli(config, "auth", "refresh").pipe(
            Effect.catchTag("AuthError", () => cliLogin(config)),
            Effect.as(config),
          )
        : Effect.succeed(config),
    // The login belongs to the CLI: `surreal cloud auth logout` ends it.
    logout: () => Effect.void,
    read: resolve,
    details: (profileName, config) =>
      Effect.map(resolve(profileName, config), ({ token, organization }) => ({
        lines: [
          { key: "method", value: config.method },
          { key: "token", value: displayRedacted(storedSecret(token) ?? token) },
          ...(organization === undefined ? [] : [{ key: "organization", value: organization }]),
        ],
      })),
    readEnvironment,
    environment: [
      {
        name: "SURREAL_CLOUD_TOKEN",
        required: true,
        secret: true,
        description: "Personal access token, or a login's access token.",
      },
      {
        name: "SURREAL_CLOUD_SESSION_TOKEN",
        required: false,
        secret: true,
        description: "Cloud session that goes with a login's access token. Lasts an hour.",
      },
      {
        name: "SURREAL_CLOUD_ORG",
        required: false,
        description: "Organization id or name; defaults to the only one.",
      },
      {
        name: "SURREAL_CLOUD_API",
        required: false,
        description: "Cloud API origin override.",
      },
    ],
  },
);
