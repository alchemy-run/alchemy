import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
/**
 * Shared scaffolding for the bindings that call the AWS AppConfig extension
 * on the Cloud Extensions runtime's local endpoint.
 *
 * INTERNAL — deliberately NOT exported from `index.ts`. Each `{Op}Http.ts` is
 * a thin call to {@link makeAppConfigExtensionBinding}: it names the profile
 * the host's runtime loads, grants the host what the runtime and the
 * extension need, and returns the traced client that merges the bound
 * application, environment and configuration into each request.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Application } from "../AppConfig/Application.ts";
import type { ConfigurationProfile } from "../AppConfig/ConfigurationProfile.ts";
import type { Environment } from "../AppConfig/Environment.ts";
import * as AWSBindings from "../AWSBindings.ts";
import { AWSEnvironment } from "../Environment.ts";
import { partitionOf } from "../Partition.ts";
import type { Profile } from "./Profile.ts";

/** The environment variable naming the profile a runtime loads. */
export const PROFILE_ENV = "AWS_CLOUDEXTENSIONS_PROFILE";

/** The configuration a request to the AWS AppConfig extension reads. */
interface ConfigurationTarget {
  application: string;
  environment: string;
  configuration: string;
}

type ExtensionBindingShape = (
  profile: Profile,
  application: Application,
  environment: Environment,
  configurationProfile: ConfigurationProfile,
) => Effect.Effect<(...args: any[]) => Effect.Effect<any, any, any>>;

/**
 * Build the `Layer.effect` for a binding backed by one operation of the AWS
 * AppConfig extension.
 */
export const makeAppConfigExtensionBinding = <
  Self,
  Identifier extends string,
  Shape extends ExtensionBindingShape,
  WireIn extends ConfigurationTarget,
  Out,
  Err,
  OpReq,
>(
  service: Binding.Service<Self, Identifier, Shape>,
  operation: Effect.Effect<(input: WireIn) => Effect.Effect<Out, Err>, never, OpReq>,
): Layer.Layer<Self, never, OpReq> =>
  Layer.effect(
    service,
    Effect.gen(function* () {
      const bind = yield* AWSBindings.Bind;
      const call = yield* AWSBindings.withCredentials(operation);

      return Effect.fn(function* (
        profile: Profile,
        application: Application,
        environment: Environment,
        configurationProfile: ConfigurationProfile,
      ) {
        // Outputs yield DEFERRED effects — resolving them here registers the
        // attributes on the host environment; re-yield per invocation below.
        const applicationId = yield* application.applicationId;
        const environmentId = yield* environment.environmentId;
        const configurationProfileId = yield* configurationProfile.configurationProfileId;
        const label = `${profile.LogicalId}, ${application.LogicalId}, ${environment.LogicalId}, ${configurationProfile.LogicalId}`;

        if (!globalThis.__ALCHEMY_RUNTIME__) {
          const { accountId, region } = yield* AWSEnvironment.current as unknown as Effect.Effect<{
            accountId: string;
            region: string;
          }>;
          yield* bind`${service.key}(${profile}, ${application}, ${environment}, ${configurationProfile})`(
            {
              // The runtime loads exactly one profile, named by this variable.
              env: { [PROFILE_ENV]: profile.profileId },
              policyStatements: [
                {
                  // The runtime retrieves the state of its profile.
                  Effect: "Allow",
                  Action: ["cloudextensions:SyncState"],
                  Resource: ["*"],
                },
                {
                  // The extension reads the configuration with the runtime's
                  // credentials unless the profile or entry sets a role.
                  Effect: "Allow",
                  Action: [
                    "appconfig:StartConfigurationSession",
                    "appconfig:GetLatestConfiguration",
                  ],
                  Resource: [
                    Output.interpolate`arn:${partitionOf(region)}:appconfig:${region}:${accountId}:application/${application.applicationId}/environment/${environment.environmentId}/configuration/${configurationProfile.configurationProfileId}`,
                  ],
                },
              ],
            },
          );
        }

        return Effect.fn(`${service.key}(${label})`)(function* (request?: object) {
          return yield* call({
            ...request,
            application: yield* applicationId,
            environment: yield* environmentId,
            configuration: yield* configurationProfileId,
          } as WireIn);
        });
      }) as unknown as Shape;
    }),
  );
