import type * as appconfigcloudextension from "@distilled.cloud/aws/appconfigcloudextension";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Application } from "../AppConfig/Application.ts";
import type { ConfigurationProfile } from "../AppConfig/ConfigurationProfile.ts";
import type { Environment } from "../AppConfig/Environment.ts";
import type { Profile } from "./Profile.ts";

/**
 * A {@link GetFlag} request: the flag to read and the context its variant
 * rules are evaluated against.
 */
export interface GetFlagRequest extends Omit<
  appconfigcloudextension.GetFlagRequest,
  "application" | "environment" | "configuration"
> {}

/**
 * Read one feature flag of an AWS AppConfig feature flag profile from the AWS
 * AppConfig extension of the Cloud Extensions runtime running beside the
 * function.
 *
 * The extension evaluates the flag's variant rules locally against the
 * `context` of the request and returns whether the flag is enabled, the
 * matched variant and its typed attribute values. The configuration profile
 * must have the type `AWS.AppConfig.FeatureFlags`.
 *
 * The binding names the profile the runtime loads and grants the function's
 * role what the runtime and the extension need. The function itself must run
 * the runtime: attach `AWS.CloudExtensions.LambdaLayer`, and add the
 * `aws:appconfig` extension to the profile with a `ProfileEntry`.
 *
 * Provide `AWS.CloudExtensions.GetFlagHttp` on the hosting function's Effect
 * to satisfy the binding.
 *
 * ### Reading Feature Flags
 * **Example:** Read a flag
 * ```typescript
 * const getFlag = yield* AWS.CloudExtensions.GetFlag(profile, app, env, flags);
 *
 * const { enabled, attributes } = yield* getFlag({ flag: "banner" });
 * ```
 *
 * **Example:** Evaluate a flag's variants for one caller
 * ```typescript
 * const { enabled, variant } = yield* getFlag({
 *   flag: "checkout",
 *   context: { country: "UK", tier: "gold" },
 * });
 * ```
 *
 * @binding
 */
export interface GetFlag extends Binding.Service<
  GetFlag,
  "AWS.CloudExtensions.GetFlag",
  (
    profile: Profile,
    application: Application,
    environment: Environment,
    configurationProfile: ConfigurationProfile,
  ) => Effect.Effect<
    (
      request: GetFlagRequest,
    ) => Effect.Effect<
      appconfigcloudextension.GetFlagResponse,
      appconfigcloudextension.GetFlagError
    >
  >
> {}
export const GetFlag = Binding.Service<GetFlag>("AWS.CloudExtensions.GetFlag");
