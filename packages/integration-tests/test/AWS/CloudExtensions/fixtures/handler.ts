import * as AppConfig from "@alchemy.run/aws/AppConfig";
import * as CloudExtensions from "@alchemy.run/aws/CloudExtensions";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Output from "alchemy/Output";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

export const SETTINGS = { greeting: "hello from the extension", maxItems: 10 } as const;

const FLAGS = {
  version: "1",
  flags: {
    banner: {
      name: "banner",
      attributes: {
        message: { constraints: { type: "string", required: true } },
      },
    },
  },
  values: {
    banner: { enabled: true, message: "Welcome to the demo" },
  },
} as const;

export class CloudExtensionsTestFunction extends Lambda.Function<Lambda.Function>()(
  "CloudExtensionsTestFunction",
) {}

export default CloudExtensionsTestFunction.make(
  {
    main,
    functionUrl: true,
    // The runtime downloads its profile and the extension on a cold start,
    // and the first read of a configuration waits for AWS AppConfig.
    timeout: Duration.seconds(30),
    architecture: "x86_64",
    // Runs the Cloud Extensions runtime beside the handler.
    layers: [CloudExtensions.LambdaLayer("x86_64")],
  },
  Effect.gen(function* () {
    const profile = yield* CloudExtensions.Profile("Profile", {});
    yield* CloudExtensions.ProfileEntry("AppConfigExtension", {
      profileId: profile.profileId,
      extensionId: "aws:appconfig",
      approve: ["appconfigdata"],
      settings: { pollInterval: 5 },
    });

    const app = yield* AppConfig.Application("App", {});
    const env = yield* AppConfig.Environment("Env", {
      applicationId: app.applicationId,
    });
    const strategy = yield* AppConfig.DeploymentStrategy("AllAtOnce", {
      deploymentDuration: 0,
      growthFactor: 100,
      finalBakeTime: 0,
      replicateTo: "NONE",
    });

    const settings = yield* AppConfig.ConfigurationProfile("Settings", {
      applicationId: app.applicationId,
      locationUri: "hosted",
    });
    const settingsVersion = yield* AppConfig.HostedConfigurationVersion("SettingsV1", {
      applicationId: app.applicationId,
      configurationProfileId: settings.configurationProfileId,
      content: JSON.stringify(SETTINGS),
      contentType: "application/json",
    });
    const settingsDeployment = yield* AppConfig.Deployment("DeploySettings", {
      applicationId: app.applicationId,
      environmentId: env.environmentId,
      deploymentStrategyId: strategy.deploymentStrategyId,
      configurationProfileId: settings.configurationProfileId,
      configurationVersion: Output.interpolate`${settingsVersion.versionNumber}`,
    });

    const flags = yield* AppConfig.ConfigurationProfile("Flags", {
      applicationId: app.applicationId,
      locationUri: "hosted",
      type: "AWS.AppConfig.FeatureFlags",
    });
    const flagsVersion = yield* AppConfig.HostedConfigurationVersion("FlagsV1", {
      applicationId: app.applicationId,
      configurationProfileId: flags.configurationProfileId,
      content: JSON.stringify(FLAGS),
      contentType: "application/json",
    });
    yield* AppConfig.Deployment("DeployFlags", {
      applicationId: app.applicationId,
      environmentId: env.environmentId,
      deploymentStrategyId: strategy.deploymentStrategyId,
      configurationProfileId: flags.configurationProfileId,
      configurationVersion: Output.interpolate`${flagsVersion.versionNumber}`,
      // An environment takes one deployment at a time: wait for the first.
      description: Output.interpolate`after deployment ${settingsDeployment.deploymentNumber}`,
    });

    const getConfiguration = yield* CloudExtensions.GetConfiguration(profile, app, env, settings);
    const getFlag = yield* CloudExtensions.GetFlag(profile, app, env, flags);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);

        if (request.method === "GET" && url.pathname === "/config") {
          const result = yield* getConfiguration();
          return yield* HttpServerResponse.json({
            content: new TextDecoder().decode(result.content),
            contentType: result.contentType,
            revision: result.revision,
          });
        }

        if (request.method === "GET" && url.pathname === "/flag") {
          const result = yield* getFlag({
            flag: url.searchParams.get("name") ?? "banner",
          });
          return yield* HttpServerResponse.json(result);
        }

        if (request.method === "GET" && url.pathname === "/ping") {
          return yield* HttpServerResponse.json({ ok: true });
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname: url.pathname },
          { status: 404 },
        );
      }).pipe(
        // Surface failures as a 500 whose body carries the cause so the
        // test's transient-retry error logs show WHAT failed in the Lambda.
        Effect.catchCause((cause) =>
          Effect.succeed(
            HttpServerResponse.text(
              `${Cause.pretty(cause)}\n${JSON.stringify(Cause.squash(cause))}`,
              { status: 500 },
            ),
          ),
        ),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(CloudExtensions.GetConfigurationHttp, CloudExtensions.GetFlagHttp),
    ),
  ),
);
