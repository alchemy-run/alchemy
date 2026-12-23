import * as Auth from "@distilled.cloud/aws/Auth";
import type * as Alchemist from "alchemy/Alchemist";
import { AuthProvidersLive, getAuthProvider, presentEnvironment } from "alchemy/Auth/AuthProvider";
import { loadConfigProvider } from "alchemy/Util/ConfigProvider";
import * as ConfigProvider from "effect/ConfigProvider";
import * as EffectConsole from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  bootstrap as bootstrapAws,
  destroyBootstrap as destroyBootstrapAws,
} from "../AssetsBucket.ts";
import {
  AWS_AUTH_PROVIDER_NAME,
  AwsAuth,
  getAccountId,
  silentConsole,
  type AwsResolvedCredentials,
} from "../AuthProvider.ts";
import * as AWSCredentials from "../Credentials.ts";
import { AWSEnvironment } from "../Environment.ts";
import * as AWSRegion from "../Region.ts";

export interface AwsTarget extends Alchemist.Target {
  /**
   * AWS CLI profile (`~/.aws/config`) to sign with. When omitted, environment
   * credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`)
   * are used if set, and otherwise the `default` profile.
   */
  readonly profile?: string;
  readonly region?: string;
}

const environment = Effect.fn(function* (target: AwsTarget) {
  let configProvider = yield* loadConfigProvider(Option.fromNullishOr(target.envFile));
  if (target.region !== undefined) {
    // `--region` stands in for `AWS_REGION`, so access keys alone are enough.
    configProvider = ConfigProvider.orElse(
      configProvider,
      ConfigProvider.fromUnknown({ AWS_REGION: target.region }),
    );
  }
  const config = ConfigProvider.layer(configProvider);

  const resolved = yield* Effect.gen(function* () {
    // An explicit `--aws-profile` wins over environment credentials, as in the AWS CLI.
    if (target.profile === undefined) {
      const auth = yield* getAuthProvider<{ method: string }, AwsResolvedCredentials>(
        AWS_AUTH_PROVIDER_NAME,
      );
      if (
        auth.readEnvironment !== undefined &&
        (yield* presentEnvironment(auth.environment)) !== undefined
      ) {
        const fromEnv = yield* auth.readEnvironment;
        return { ...fromEnv, profile: undefined };
      }
    }
    // SSO (`sso_account_id`) or console-login (`login_session`) profiles;
    // distilled resolves both.
    const profileName = target.profile ?? "default";
    const profile = yield* Auth.loadProfile(profileName);
    // The credentials effect runs later, inside the built layer, where these
    // services are no longer in context — capture them here so the route's
    // requirements stay visible in its type.
    const credentialServices =
      yield* Effect.context<Effect.Services<ReturnType<typeof Auth.loadProfileCredentials>>>();
    const credentials = Auth.loadProfileCredentials(profileName).pipe(
      Effect.provideService(EffectConsole.Console, silentConsole),
      Effect.provide(credentialServices),
    );
    // A console-login profile records no account id; ask STS.
    const accountId = profile.sso_account_id ?? (yield* Effect.flatMap(credentials, getAccountId));
    return {
      accountId,
      region: profile.region ?? "us-east-1",
      credentials,
      profile: profileName,
    };
  }).pipe(
    Effect.provide(AwsAuth.pipe(Layer.provideMerge(AuthProvidersLive), Layer.provideMerge(config))),
  );

  const region = target.region ?? resolved.region;
  const credentials = resolved.credentials.pipe(
    Effect.map((credentials) => ({ ...credentials, region })),
  );
  const aws = Layer.provideMerge(
    Layer.mergeAll(AWSRegion.fromEnvironment, AWSCredentials.fromEnvironment),
    Layer.succeed(
      AWSEnvironment,
      Effect.succeed({
        accountId: resolved.accountId,
        region,
        credentials,
        profile: resolved.profile,
      }),
    ),
  );
  return {
    accountId: resolved.accountId,
    region,
    layer: Layer.provide(aws, config),
  };
});

/** Provision the AWS deployment assets bucket. */
export const bootstrap = Effect.fn("Alchemist.provider.aws.bootstrap")(function* (
  target: AwsTarget,
) {
  const env = yield* environment(target);
  const result = yield* Effect.provide(bootstrapAws(), env.layer);
  return { accountId: env.accountId, region: env.region, ...result };
});

/** Destroy every Alchemy bootstrap bucket in the region. */
export const teardown = Effect.fn("Alchemist.provider.aws.teardown")(function* (target: AwsTarget) {
  const env = yield* environment(target);
  const result = yield* Effect.provide(destroyBootstrapAws(), env.layer);
  return {
    accountId: env.accountId,
    region: env.region,
    destroyed: result.bucketNames,
  };
});
