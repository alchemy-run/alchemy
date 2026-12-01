import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted, getEnvRequired } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  storedValueText,
  type StoredAuthConfig,
  type StoredValues,
} from "alchemy/Auth/StoredAuthProvider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const YANDEX_CLOUD_AUTH_PROVIDER_NAME = "YandexCloud";
export const YC_IAM_TOKEN_ENV = "YC_IAM_TOKEN";
export const YC_OAUTH_TOKEN_ENV = "YC_OAUTH_TOKEN";
export const YC_SERVICE_ACCOUNT_KEY_ENV = "YC_SERVICE_ACCOUNT_KEY";
export const YC_CLOUD_ID_ENV = "YC_CLOUD_ID";
export const YC_FOLDER_ID_ENV = "YC_FOLDER_ID";
export const YC_ZONE_ENV = "YC_ZONE";
/** Zone when neither the environment nor the profile names one. */
export const DEFAULT_YANDEX_CLOUD_ZONE = "ru-central1-a";

export type YandexCloudAuthConfig = StoredAuthConfig;

/**
 * The secret a deploy authenticates with. Every Yandex Cloud API takes an
 * IAM token; the OAuth token and the service account key are exchanged for
 * one (and refreshed) by the `Credentials` layer.
 */
export type YandexCloudToken =
  | { readonly type: "oauth"; readonly oauthToken: Redacted.Redacted<string> }
  | { readonly type: "iam"; readonly iamToken: Redacted.Redacted<string> }
  | {
      readonly type: "serviceAccountKey";
      /** The authorized key's JSON (`yc iam key create --output key.json`). */
      readonly json: Redacted.Redacted<string>;
    };

export type YandexCloudResolvedCredentials = {
  token: YandexCloudToken;
  /** The folder resources are created in. */
  folderId: string;
  /** The cloud that holds the folder, when known. */
  cloudId: string | undefined;
  /** Default availability zone for zonal resources. */
  zone: string;
  source: { type: YandexCloudAuthConfig["method"] | "env"; details?: string };
};

const TOKEN_FIELDS = ["oauthToken", "iamToken", "serviceAccountKey"] as const;

const validateJson = (value: string) => {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return typeof parsed.id === "string" &&
      typeof parsed.service_account_id === "string" &&
      typeof parsed.private_key === "string"
      ? undefined
      : "Expected an authorized key JSON with id, service_account_id and private_key";
  } catch {
    return "Expected an authorized key JSON (yc iam key create --output key.json)";
  }
};

/** Exactly one of the token fields must be set. */
const requireOneToken = (values: StoredValues): Effect.Effect<StoredValues, AuthError> => {
  const set = TOKEN_FIELDS.filter((name) => values[name] !== undefined);
  return set.length === 1
    ? Effect.succeed(values)
    : Effect.fail(
        AuthError.make({
          message:
            set.length === 0
              ? `${YANDEX_CLOUD_AUTH_PROVIDER_NAME}: set one of ${TOKEN_FIELDS.join(", ")}.`
              : `${YANDEX_CLOUD_AUTH_PROVIDER_NAME}: set only one of ${set.join(", ")}.`,
        }),
      );
};

const tokenOf = (values: StoredValues): YandexCloudToken => {
  const serviceAccountKey = storedSecret(values.serviceAccountKey);
  if (serviceAccountKey !== undefined)
    return { type: "serviceAccountKey", json: serviceAccountKey };
  const iamToken = storedSecret(values.iamToken);
  if (iamToken !== undefined) return { type: "iam", iamToken };
  return { type: "oauth", oauthToken: storedSecret(values.oauthToken) ?? Redacted.make("") };
};

const tokenFromEnvironment = Effect.all({
  serviceAccountKey: getEnvRedacted(YC_SERVICE_ACCOUNT_KEY_ENV),
  oauthToken: getEnvRedacted(YC_OAUTH_TOKEN_ENV),
  iamToken: getEnvRedacted(YC_IAM_TOKEN_ENV),
}).pipe(
  Effect.flatMap((values) =>
    requireOneToken(values).pipe(
      Effect.mapError(() =>
        AuthError.make({
          message: `${YANDEX_CLOUD_AUTH_PROVIDER_NAME}: set exactly one of ${YC_SERVICE_ACCOUNT_KEY_ENV}, ${YC_OAUTH_TOKEN_ENV} or ${YC_IAM_TOKEN_ENV}.`,
        }),
      ),
    ),
  ),
  Effect.map(tokenOf),
);

const yandexCloudAuth = makeStoredAuthProvider<YandexCloudResolvedCredentials>({
  provider: YANDEX_CLOUD_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "oauthToken",
      label: "Yandex OAuth token",
      description:
        "A Yandex account OAuth token (https://yandex.cloud/docs/iam/concepts/authorization/oauth-token). Set this, an IAM token or a service account key.",
      secret: true,
      optional: true,
    },
    {
      name: "serviceAccountKey",
      label: "Service account authorized key (JSON)",
      description: "The contents of `yc iam key create --output key.json`. Recommended for CI.",
      secret: true,
      optional: true,
      validate: validateJson,
    },
    {
      name: "iamToken",
      label: "IAM token",
      description: "`yc iam create-token`. Expires after at most 12 hours and is never refreshed.",
      secret: true,
      optional: true,
    },
    { name: "folderId", label: "Folder ID", description: "`yc resource-manager folder list`" },
    { name: "cloudId", label: "Cloud ID", optional: true },
    {
      name: "zone",
      label: "Default availability zone",
      optional: true,
      placeholder: DEFAULT_YANDEX_CLOUD_ZONE,
    },
  ],
  complete: requireOneToken,
  toResolved: (values) => ({
    token: tokenOf(values),
    folderId: storedValueText(values.folderId) ?? "",
    cloudId: storedValueText(values.cloudId),
    zone: storedValueText(values.zone) ?? DEFAULT_YANDEX_CLOUD_ZONE,
    source: { type: "stored" },
  }),
  readEnvironment: Effect.all({
    token: tokenFromEnvironment,
    folderId: getEnvRequired(YC_FOLDER_ID_ENV),
    cloudId: getEnv(YC_CLOUD_ID_ENV),
    zone: getEnv(YC_ZONE_ENV),
  }).pipe(
    Effect.map(({ token, folderId, cloudId, zone }) => ({
      token,
      folderId,
      cloudId,
      zone: zone ?? DEFAULT_YANDEX_CLOUD_ZONE,
      source: { type: "env" as const, details: `${tokenEnvName(token)}, ${YC_FOLDER_ID_ENV}` },
    })),
  ),
  environment: [
    {
      name: YC_SERVICE_ACCOUNT_KEY_ENV,
      alternatives: [YC_OAUTH_TOKEN_ENV, YC_IAM_TOKEN_ENV],
      required: true,
      secret: true,
    },
    { name: YC_FOLDER_ID_ENV, required: true },
    { name: YC_CLOUD_ID_ENV, required: false },
    { name: YC_ZONE_ENV, required: false },
  ],
});

const tokenEnvName = (token: YandexCloudToken) =>
  token.type === "serviceAccountKey"
    ? YC_SERVICE_ACCOUNT_KEY_ENV
    : token.type === "oauth"
      ? YC_OAUTH_TOKEN_ENV
      : YC_IAM_TOKEN_ENV;

/**
 * Layer that registers the Yandex Cloud {@link AuthProvider} into the
 * {@link AuthProviders} registry.
 *
 * A profile stores one of a Yandex OAuth token, a service account's
 * authorized key or an IAM token, plus the folder to deploy into. In CI the
 * same come from `YC_SERVICE_ACCOUNT_KEY` / `YC_OAUTH_TOKEN` /
 * `YC_IAM_TOKEN` and `YC_FOLDER_ID` (`YC_CLOUD_ID` and `YC_ZONE` optional).
 */
export const YandexCloudAuth = yandexCloudAuth.layer;
