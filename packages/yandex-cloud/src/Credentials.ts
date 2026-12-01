import {
  Credentials,
  fromIamToken,
  fromOAuthToken,
  fromServiceAccountKey,
  parseServiceAccountKey,
} from "@distilled.cloud/yandex-cloud/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  YANDEX_CLOUD_AUTH_PROVIDER_NAME,
  type YandexCloudResolvedCredentials,
  type YandexCloudToken,
} from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  fromIamToken,
  fromOAuthToken,
  fromServiceAccountKey,
  parseServiceAccountKey,
} from "@distilled.cloud/yandex-cloud/Credentials";

/** The distilled layer that turns a profile's secret into IAM tokens. */
const tokenLayer = (token: YandexCloudToken) => {
  switch (token.type) {
    case "iam":
      return fromIamToken({ iamToken: token.iamToken });
    case "oauth":
      return fromOAuthToken({ oauthToken: token.oauthToken });
    case "serviceAccountKey":
      return parseServiceAccountKey(token.json).pipe(
        Effect.map(fromServiceAccountKey),
        Layer.unwrap,
      );
  }
};

const tokenKey = (token: YandexCloudToken) =>
  `${token.type}:${Redacted.value(
    token.type === "iam" ? token.iamToken : token.type === "oauth" ? token.oauthToken : token.json,
  )}`;

/**
 * Build a `Credentials` layer that resolves the Yandex Cloud secret through
 * the Alchemy AuthProvider (the selected profile, or `YC_*` variables) on
 * first use. An OAuth token or service account key is exchanged for IAM
 * tokens, which are cached and refreshed before they expire.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const resolve = yield* lazyCredentials<YandexCloudResolvedCredentials>()(
        YANDEX_CLOUD_AUTH_PROVIDER_NAME,
        (creds) => creds.token,
      );
      const scope = yield* Effect.scope;
      const client = yield* HttpClient.HttpClient;
      // One token source per secret: the exchanging layers cache and refresh
      // the IAM token themselves, so rebuilding one per call would mint a
      // token per request.
      let current: { key: string; source: Context.Service.Shape<typeof Credentials> } | undefined;
      const sourceFor = (token: YandexCloudToken) =>
        Effect.gen(function* () {
          const key = tokenKey(token);
          if (current?.key === key) return current.source;
          const context = yield* Layer.buildWithScope(tokenLayer(token), scope).pipe(
            Effect.provideService(HttpClient.HttpClient, client),
          );
          const source = Context.get(context, Credentials);
          current = { key, source };
          return source;
        });
      // A secret that can't be used (a malformed key) dies, like a missing
      // profile: the engine reports it as `CredentialsRequired`.
      return resolve.pipe(Effect.flatMap(sourceFor), Effect.orDie, Effect.flatten);
    }),
  );

/**
 * The credentials {@link providers} use: a `Credentials` provided from
 * outside wins, otherwise {@link fromAuthProvider}.
 */
export const providedOrDefault = () =>
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fromAuthProvider(),
    ),
    Layer.unwrap,
  );
