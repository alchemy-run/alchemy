import {
  fromApiKey,
  getProjectBySlug,
  getSecretByNameV4,
  listSecretsV4,
  TooManyRequests,
  type GetProjectBySlugError,
  type GetSecretByNameV4Error,
} from "@distilled.cloud/infisical";
import * as Retry from "@distilled.cloud/infisical/Retry";
import { refreshHint } from "alchemy/Auth/AuthProvider";
import { SuppressMissingProviderConfig } from "alchemy/Auth/Profile";
import { resolveProviderConfig } from "alchemy/Auth/Resolve";
import { logLoadedKeys } from "alchemy/Secrets/Log";
import {
  CredentialsConfig,
  resolveSecretsOption,
  type SecretsLayer,
  type SecretsOption,
  type SecretsServices,
} from "alchemy/Secrets/Provider";
import { UserFacingError } from "alchemy/UserFacingError";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
  InfisicalAuth,
  type InfisicalAuthConfig,
  type InfisicalResolvedCredentials,
} from "./AuthProvider.ts";

interface InfisicalSelection {
  /**
   * Project slug, or the project's UUID. Infisical only resolves slugs for
   * machine identities, so a user token must pass the UUID.
   */
  project: string;
  /** Environment slug, e.g. `dev` or `prod`. */
  environment: string;
}

export interface InfisicalOptions extends InfisicalSelection {
  /**
   * Folder to read from.
   * @default "/"
   */
  path?: string;
  /**
   * Also read every sub-folder of `path`.
   * @default false
   */
  recursive?: boolean;
  /**
   * Include secrets imported into the folder from elsewhere. Directly
   * defined secrets win over imported ones.
   * @default true
   */
  includeImports?: boolean;
}

export interface InfisicalSecretReferencesOptions extends InfisicalSelection {
  /** Map Effect Config keys to shared Infisical secrets. */
  references: Readonly<
    Record<
      string,
      {
        /** Secret name in Infisical. */
        readonly name: string;
        /** Folder containing the secret. Defaults to `/`. */
        readonly path?: string;
      }
    >
  >;
}

interface InfisicalCredentials extends InfisicalResolvedCredentials {
  /** Set when the credentials came from a stored Alchemy profile. */
  readonly profileName?: string;
}

/** Human description of which secrets were asked for, for error messages. */
const describeSelection = (options: InfisicalOptions) => {
  const folder = options.path === undefined ? "" : ` path '${options.path}'`;
  return `project '${options.project}' environment '${options.environment}'${folder}`;
};

/**
 * Infisical could not serve the requested secrets. The message says
 * "Infisical" up front and names the selection, so a stack trace never has
 * to be read to know which secrets source broke.
 */
export class InfisicalSecretsError extends Data.TaggedError("InfisicalSecretsError")<{
  readonly selection: InfisicalOptions;
  readonly credentials: InfisicalCredentials;
  /** What the Infisical SDK failed with. */
  readonly cause: { readonly _tag: string; readonly message: string };
}> {
  readonly [UserFacingError] = true;

  override get message() {
    const selection = describeSelection(this.selection);
    switch (this.cause._tag) {
      case "Unauthorized":
        return this.credentials.profileName === undefined
          ? "Infisical rejected the token. Check INFISICAL_TOKEN; to set up a machine identity locally run `alchemy profile edit --add Infisical`."
          : `Infisical credentials were rejected. ${refreshHint("Infisical", this.credentials.profileName)}`;
      case "NotFound":
      case "Forbidden":
        return `Infisical could not read ${selection}: ${this.cause.message}. Check Infisical.Secrets({ project, environment }) and that the identity has read access to it.`;
      default:
        return `Infisical could not download secrets for ${selection}: ${this.cause.message}`;
    }
  }
}

/**
 * Resolve credentials through the Infisical auth provider: `INFISICAL_TOKEN`
 * when present, otherwise the selected profile (which mints a token from
 * the stored machine identity).
 */
const resolveCredentials = Effect.gen(function* () {
  const resolved = yield* resolveProviderConfig<InfisicalAuthConfig, InfisicalResolvedCredentials>(
    "Infisical",
  ).pipe(Effect.provide(InfisicalAuth));
  const { token, apiBaseUrl } = yield* resolved.resolve;
  const credentials: InfisicalCredentials = {
    token,
    apiBaseUrl,
    profileName: resolved.profileName,
  };
  return credentials;
}).pipe(Effect.provide(CredentialsConfig));

const isUUID = Schema.is(Schema.String.check(Schema.isUUID()));

class InvalidInfisicalProjectResponse extends Data.TaggedError("InvalidInfisicalProjectResponse")<{
  readonly message: string;
}> {}

// The v4 secrets API only accepts project IDs, so resolve slugs first.
const resolveProjectId = (project: string) =>
  isUUID(project)
    ? Effect.succeed(project)
    : getProjectBySlug({ slug: project }).pipe(
        Effect.flatMap((response) => {
          const id = typeof response?.id === "string" ? response.id.trim() : "";
          return id.length > 0
            ? Effect.succeed(id)
            : Effect.fail(
                new InvalidInfisicalProjectResponse({
                  message: "The Infisical API did not return a project ID.",
                }),
              );
        }),
      );

const text = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/** Download the selected secrets (plus imports) as a flat env map. */
const downloadSecrets = Effect.fn("downloadInfisicalSecrets")(function* (
  options: InfisicalOptions,
  credentials: InfisicalCredentials,
) {
  const includeImports = options.includeImports ?? true;
  const response = yield* Effect.gen(function* () {
    const projectId = yield* resolveProjectId(options.project);
    return yield* listSecretsV4({
      projectId,
      environment: options.environment,
      secretPath: options.path,
      recursive: options.recursive,
      includeImports,
      viewSecretValue: true,
      expandSecretReferences: true,
      // Without it the API leaves personal secrets out. With it, the API
      // returns one secret per key in each folder, the user's personal one
      // when it exists.
      includePersonalOverrides: true,
    });
  }).pipe(
    Retry.none,
    Effect.provide(
      fromApiKey({
        apiKey: credentials.token,
        apiBaseUrl: credentials.apiBaseUrl,
      }),
    ),
    Effect.timeout("30 seconds"),
    Effect.mapError(
      (cause) => new InfisicalSecretsError({ selection: options, credentials, cause }),
    ),
  );

  // Imports first so a directly defined secret overwrites an imported one.
  const env: Record<string, string> = {};
  for (const imported of response.imports ?? []) {
    for (const secret of imported.secrets) {
      env[text(secret.secretKey)] = text(secret.secretValue);
    }
  }
  for (const secret of response.secrets) {
    env[text(secret.secretKey)] = text(secret.secretValue);
  }
  return env;
});

/** Infisical could not resolve a project or read a configured secret reference. */
export class InfisicalSecretReferenceError extends Data.TaggedError(
  "InfisicalSecretReferenceError",
)<{
  readonly reason: "RateLimited" | "TimedOut" | "Unavailable" | "Hidden";
  readonly message: string;
}> {
  readonly [UserFacingError] = true;
}

type ReferenceReadError =
  | GetProjectBySlugError
  | GetSecretByNameV4Error
  | InvalidInfisicalProjectResponse;

const referenceFailure = (
  cause: ReferenceReadError | Cause.TimeoutError | undefined,
  action: string,
  hint: string,
) => {
  if (cause?._tag === "TooManyRequests") {
    return new InfisicalSecretReferenceError({
      reason: "RateLimited",
      message: `Infisical rate limit exceeded while attempting to ${action}. Wait for the rate limit window to reset before running the command again.`,
    });
  }
  if (cause?._tag === "TimeoutError") {
    return new InfisicalSecretReferenceError({
      reason: "TimedOut",
      message: `Infisical timed out while attempting to ${action}. Check that the Infisical API is reachable.`,
    });
  }
  return new InfisicalSecretReferenceError({
    reason: "Unavailable",
    message: `Infisical could not ${action}. ${hint}`,
  });
};

const readReferenceRequest = <A, R>(
  request: Effect.Effect<A, ReferenceReadError, R>,
  action: string,
  hint: string,
) =>
  request.pipe(
    Effect.timeout("30 seconds"),
    Effect.mapError((cause) => referenceFailure(cause, action, hint)),
  );

const downloadReferences = Effect.fn("downloadInfisicalSecretReferences")(function* (
  options: InfisicalSecretReferencesOptions,
) {
  const references = Object.entries(options.references);
  if (references.length === 0) return {};

  const credentials = yield* resolveCredentials.pipe(
    Effect.mapError((error) => {
      const cause = error._tag === "AuthError" ? error.cause : undefined;
      return referenceFailure(
        cause instanceof TooManyRequests || Cause.isTimeoutError(cause) ? cause : undefined,
        `authenticate for project '${options.project}'`,
        "Check your Infisical profile or the credentials in the environment.",
      );
    }),
  );
  return yield* Effect.gen(function* () {
    const projectId = yield* readReferenceRequest(
      resolveProjectId(options.project),
      `resolve project '${options.project}'`,
      "Check its slug and that the machine identity has access to it.",
    );
    const values = new Map<string, string>();
    const entries: Array<readonly [string, string]> = [];
    for (const [key, selected] of references) {
      // Match the name and folder that Infisical resolves for the request.
      const name = selected.name.trim();
      const folder = `/${(selected.path ?? "").trim().split("/").filter(Boolean).join("/")}`;
      if (name.length === 0) {
        return yield* new InfisicalSecretReferenceError({
          reason: "Unavailable",
          message: `Infisical needs a secret name for config key '${key}'.`,
        });
      }
      const reference = JSON.stringify([folder, name]);
      let value = values.get(reference);
      if (value === undefined) {
        const response = yield* readReferenceRequest(
          getSecretByNameV4({
            secretName: name,
            projectId,
            environment: options.environment,
            secretPath: folder,
            type: "shared",
            viewSecretValue: true,
            expandSecretReferences: true,
            includeImports: true,
          }),
          `read the secret for config key '${key}'`,
          "Check the reference and the identity's read access.",
        );
        const secret = response?.secret;
        if (secret?.secretValueHidden === true) {
          return yield* new InfisicalSecretReferenceError({
            reason: "Hidden",
            message: `Infisical withheld the value for config key '${key}'. Check that the identity can read the secret value.`,
          });
        }
        const secretKey = secret?.secretKey;
        const returnedName = Redacted.isRedacted(secretKey) ? Redacted.value(secretKey) : secretKey;
        const secretValue = secret?.secretValue;
        value = Redacted.isRedacted(secretValue) ? Redacted.value(secretValue) : secretValue;
        if (
          secret?.secretValueHidden !== false ||
          returnedName !== name ||
          typeof value !== "string"
        ) {
          return yield* new InfisicalSecretReferenceError({
            reason: "Unavailable",
            message: `Infisical did not return a readable secret value for config key '${key}'.`,
          });
        }
        values.set(reference, value);
      }
      entries.push([key, value]);
    }
    return Object.fromEntries(entries);
  }).pipe(
    Retry.none,
    Effect.provide(
      fromApiKey({
        apiKey: credentials.token,
        apiBaseUrl: credentials.apiBaseUrl,
      }),
    ),
  );
});

/** A `secrets` entry that loads an Infisical folder or selected secrets. */
export class InfisicalSecretsProvider extends Data.TaggedClass(
  "alchemy/SecretProvider::Infisical",
)<{ readonly layer: SecretsLayer }> {}

const provider = <E, R extends SecretsServices>(
  load: Effect.Effect<{ label: string; env: Record<string, string> }, E, R>,
) =>
  new InfisicalSecretsProvider({
    layer: ConfigProvider.layerAdd(
      Effect.gen(function* () {
        // Auth-provider discovery must work offline, even with broken credentials.
        if (yield* SuppressMissingProviderConfig) return ConfigProvider.fromEnv({ env: {} });
        const { label, env } = yield* load;
        yield* logLoadedKeys(label, Object.keys(env));
        return ConfigProvider.fromEnv({ env, preserveEmptyStrings: true });
      }),
      { asPrimary: true },
    ),
  });

/**
 * Load Infisical secrets into Effect Config without touching `process.env`.
 *
 * Authenticate locally with `alchemy profile edit --add Infisical` and
 * paste a machine identity's universal-auth client id and secret; Alchemy
 * mints a fresh access token on every run. The client secret must remain valid. In
 * CI, set `INFISICAL_TOKEN`, or `INFISICAL_IDENTITY_ID` to log in with the
 * platform's OIDC token.
 *
 * ```ts
 * secrets: [
 *   Infisical.Secrets(({ stage }) => ({
 *     project: "my-app",
 *     environment: stage === "prod" ? "prod" : "dev",
 *   })),
 * ]
 * ```
 */
export const Secrets = (options: SecretsOption<InfisicalOptions>) =>
  provider(
    Effect.gen(function* () {
      const resolved = yield* resolveSecretsOption(options);
      const credentials = yield* resolveCredentials;
      const env = yield* downloadSecrets(resolved, credentials);
      return { label: `Infisical (${describeSelection(resolved)})`, env };
    }),
  );

/**
 * Read selected shared Infisical secrets into Effect Config under the keys you choose.
 * Use the same auth profile or environment credentials as {@link Secrets}.
 * Each distinct folder and secret name is fetched once per load.
 *
 * ```ts
 * secrets: [
 *   Infisical.SecretReferences(({ stage }) => ({
 *     project: "my-app",
 *     environment: stage === "prod" ? "prod" : "dev",
 *     references: {
 *       DATABASE_URL: { name: "PRIMARY_URL", path: "/database" },
 *       API_KEY: { name: "SERVICE_TOKEN" },
 *     },
 *   })),
 * ]
 * ```
 */
export const SecretReferences = (options: SecretsOption<InfisicalSecretReferencesOptions>) =>
  provider(
    Effect.gen(function* () {
      const resolved = yield* resolveSecretsOption(options);
      const env = yield* downloadReferences(resolved);
      return { label: `Infisical references (${describeSelection(resolved)})`, env };
    }),
  );
