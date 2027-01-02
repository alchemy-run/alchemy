import * as secretmanager from "@distilled.cloud/gcp/secretmanager_v1";
import { refreshHint } from "alchemy/Auth/AuthProvider";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { SuppressMissingProviderConfig } from "alchemy/Auth/Profile";
import { resolveProviderConfig } from "alchemy/Auth/Resolve";
import { logLoadedKeys } from "alchemy/Secrets/Log";
import {
  CredentialsConfig,
  resolveSecretsOption,
  type SecretsLayer,
  type SecretsOption,
} from "alchemy/Secrets/Provider";
import { UserFacingError } from "alchemy/UserFacingError";
import { reveal } from "alchemy/Util/Redaction";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import {
  GCP_AUTH_PROVIDER_NAME,
  GcpAuth,
  type GcpAuthConfig,
  type GcpResolvedCredentials,
} from "./AuthProvider.ts";
import { fromAccessToken } from "./Credentials.ts";

/** One secret to load: its ID, or the ID with a version, project or `optional`. */
export type GcpSecretsEntry =
  | string
  | {
      readonly secret: string;
      /**
       * A version number, so a new version is a reviewed change. Defaults
       * to `"latest"`.
       */
      readonly version?: number | "latest";
      /** The secret's project. Defaults to the options' `project`. */
      readonly project?: string;
      /**
       * Skip the secret when it can't be read, so an earlier source
       * applies, instead of failing the load.
       */
      readonly optional?: boolean;
    };

export interface GcpSecretsOptions {
  /** The secrets' project. Defaults to the project of the stack's GCP login. */
  project?: string;
  /**
   * The config keys to load, each from a secret:
   * `{ API_KEY: "my-app-api-key" }` makes `Config.Redacted("API_KEY")`.
   */
  secrets: { readonly [configKey: string]: GcpSecretsEntry };
}

/** A required secret Secret Manager could not serve. */
export interface GcpSecretsFailure {
  readonly configKey: string;
  /** `projects/{project}/secrets/{secret}/versions/{version}` */
  readonly name: string;
  readonly cause: { readonly _tag: string; readonly message?: string };
}

/**
 * Secret Manager could not serve some required secrets. The message says
 * "GCP Secret Manager" up front and names each secret, so a stack trace never
 * has to be read to know which secrets source broke.
 */
export class GcpSecretsError extends Data.TaggedError("GcpSecretsError")<{
  /** Set when the credentials came from a stored Alchemy profile. */
  readonly profileName: string | undefined;
  readonly failures: ReadonlyArray<GcpSecretsFailure>;
}> {
  readonly [UserFacingError] = true;

  override get message() {
    const names = this.failures
      .map(({ configKey, name, cause }) => `${configKey} (${name}: ${cause.message ?? cause._tag})`)
      .join(", ");
    const denied = this.failures.some(({ cause }) => cause._tag === "PermissionDenied");
    const login = !denied
      ? ""
      : this.profileName === undefined
        ? " Check the GCP credentials in the environment."
        : ` ${refreshHint(GCP_AUTH_PROVIDER_NAME, this.profileName)}`;
    return `GCP Secret Manager could not read ${this.failures.length} required secrets: ${names}. Each needs an enabled version, and the GCP login needs roles/secretmanager.secretAccessor on it; mark a secret \`optional\` to skip it instead.${login}`;
  }
}

/** A `secrets` entry that loads GCP Secret Manager secrets by name. */
export class GcpSecretsProvider extends Data.TaggedClass("alchemy/SecretProvider::GCP")<{
  readonly layer: SecretsLayer;
}> {}

/**
 * Load GCP Secret Manager secrets into Effect Config without touching
 * `process.env`. Each config key is read from the secret it names, at its
 * `latest` version unless the entry pins one.
 *
 * Reads with the stack's own GCP login, so it needs no credential of its
 * own: `alchemy profile edit --add GCP` locally, the GCP environment
 * variables in CI. The login needs `roles/secretmanager.secretAccessor` on
 * each secret. A required secret it can't read fails the load and is named;
 * an `optional` one is skipped, so an earlier source applies.
 *
 * ```ts
 * secrets: [
 *   GCP.Secrets(({ stage }) => ({
 *     project: `my-app-${stage}`,
 *     secrets: {
 *       API_KEY: "my-app-api-key",
 *       CLIENT_SECRET: { secret: "oauth-client-secret", version: 3 },
 *       EXTRA: { secret: "extra-token", optional: true },
 *     },
 *   })),
 * ]
 * ```
 */
export const Secrets = (options: SecretsOption<GcpSecretsOptions>): GcpSecretsProvider =>
  new GcpSecretsProvider({
    layer: ConfigProvider.layerAdd(
      Effect.gen(function* () {
        // Auth-provider discovery builds stack layers just to find out which
        // providers are used. It must work offline and with broken
        // credentials, so the user can configure the very login this layer
        // needs.
        if (yield* SuppressMissingProviderConfig) return ConfigProvider.fromEnv({ env: {} });

        const resolved = yield* resolveSecretsOption(options);
        const credentials = yield* resolveCredentials;
        const env = yield* downloadSecrets(resolved, credentials);
        yield* logLoadedKeys("GCP Secret Manager", Object.keys(env));
        return ConfigProvider.fromEnv({ env, preserveEmptyStrings: true });
      }),
      { asPrimary: true },
    ),
  });

/**
 * Resolve the stack's GCP login through the GCP auth provider: environment
 * credentials when present (and always in CI), otherwise the selected
 * profile. The same login the stack's GCP resources use.
 */
const resolveCredentials = Effect.gen(function* () {
  const resolved = yield* resolveProviderConfig<GcpAuthConfig, GcpResolvedCredentials>(
    GCP_AUTH_PROVIDER_NAME,
  ).pipe(Effect.provide(GcpAuth.pipe(Layer.provide(CredentialsStoreLive))));
  const credentials = yield* resolved.resolve;
  return { credentials, profileName: resolved.profileName };
}).pipe(Effect.provide(CredentialsConfig));

/** Read every entry's secret version, concurrently, as a flat env map. */
const downloadSecrets = Effect.fn("downloadGcpSecrets")(function* (
  { project, secrets }: GcpSecretsOptions,
  { credentials, profileName }: Effect.Success<typeof resolveCredentials>,
) {
  const entries = Record.map(secrets, (entry) => {
    const {
      secret,
      version = "latest",
      optional = false,
      project: secretProject = project ?? credentials.project,
    } = typeof entry === "string" ? { secret: entry } : entry;
    return {
      name: `projects/${secretProject}/secrets/${secret}/versions/${version}`,
      optional,
    };
  });
  const reads = yield* Effect.all(
    Record.map(entries, ({ name }) =>
      secretmanager.accessProjectsSecretsVersions({ name }).pipe(
        Effect.map(({ payload }) =>
          Buffer.from(reveal(payload?.data) ?? "", "base64").toString("utf8"),
        ),
        Effect.timeout("30 seconds"),
        Effect.result,
      ),
    ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.provide(
      fromAccessToken({ accessToken: credentials.accessToken, project: credentials.project }),
    ),
  );

  // Fail rather than load the rest, so a required secret never falls back
  // silently to an earlier source.
  const failed = Record.toEntries(Record.getFailures(reads)).map(([configKey, cause]) => ({
    configKey,
    name: entries[configKey]!.name,
    optional: entries[configKey]!.optional,
    cause: { _tag: cause._tag, message: cause.message },
  }));
  const failures = failed.filter(({ optional }) => !optional);
  if (failures.length > 0) {
    return yield* new GcpSecretsError({ profileName, failures });
  }
  for (const { configKey, name } of failed) {
    yield* Effect.logWarning(`Skipped optional secret ${name} for ${configKey}: it can't be read`);
  }
  return Record.getSuccesses(reads);
});
