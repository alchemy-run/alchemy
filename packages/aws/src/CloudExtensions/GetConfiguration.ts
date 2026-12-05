import type * as appconfigcloudextension from "@distilled.cloud/aws/appconfigcloudextension";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Application } from "../AppConfig/Application.ts";
import type { ConfigurationProfile } from "../AppConfig/ConfigurationProfile.ts";
import type { Environment } from "../AppConfig/Environment.ts";
import type { Profile } from "./Profile.ts";

/**
 * Read the latest deployed AWS AppConfig configuration from the AWS AppConfig
 * extension of the Cloud Extensions runtime running beside the function.
 *
 * The extension keeps each configuration in memory and polls AWS AppConfig in
 * the background, so a call is answered on localhost and repeated calls never
 * reach AWS AppConfig. `content` is the configuration's bytes and `revision`
 * changes whenever the content does.
 *
 * The binding names the profile the runtime loads and grants the function's
 * role what the runtime and the extension need. The function itself must run
 * the runtime: attach `AWS.CloudExtensions.LambdaLayer`, and add the
 * `aws:appconfig` extension to the profile with a `ProfileEntry`.
 *
 * Provide `AWS.CloudExtensions.GetConfigurationHttp` on the hosting function's
 * Effect to satisfy the binding.
 *
 * ### Reading Configuration
 * **Example:** Read a configuration from the local cache
 * ```typescript
 * const getConfiguration = yield* AWS.CloudExtensions.GetConfiguration(
 *   profile,
 *   app,
 *   env,
 *   settings,
 * );
 *
 * const { content, revision } = yield* getConfiguration();
 * const config = JSON.parse(new TextDecoder().decode(content));
 * ```
 *
 * @binding
 */
export interface GetConfiguration extends Binding.Service<
  GetConfiguration,
  "AWS.CloudExtensions.GetConfiguration",
  (
    profile: Profile,
    application: Application,
    environment: Environment,
    configurationProfile: ConfigurationProfile,
  ) => Effect.Effect<
    () => Effect.Effect<
      appconfigcloudextension.GetConfigurationResponse,
      appconfigcloudextension.GetConfigurationError
    >
  >
> {}
export const GetConfiguration = Binding.Service<GetConfiguration>(
  "AWS.CloudExtensions.GetConfiguration",
);
