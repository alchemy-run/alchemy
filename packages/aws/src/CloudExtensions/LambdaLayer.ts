import * as ssm from "@distilled.cloud/aws/ssm";
import * as Output from "alchemy/Output";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/**
 * The public parameter AWS publishes the Cloud Extensions runtime layer under
 * was missing or empty in the region the stack deploys to.
 */
export class LambdaLayerUnavailable extends Data.TaggedError("LambdaLayerUnavailable")<{
  readonly parameterName: string;
  readonly message: string;
}> {}

/**
 * The ARN of the Lambda layer that runs the Cloud Extensions runtime, for the
 * region the stack deploys to. A function with the layer starts the runtime
 * beside its handler; the runtime loads one profile and serves its extensions
 * on `localhost:5333`.
 *
 * AWS publishes the newest layer version in a public parameter, read on every
 * plan, so a redeploy picks up a new release of the runtime.
 *
 * @example
 * ```typescript
 * export default MyFunction.make(
 *   {
 *     main: import.meta.url,
 *     architecture: "arm64",
 *     layers: [AWS.CloudExtensions.LambdaLayer("arm64")],
 *   },
 *   // ...
 * );
 * ```
 *
 * @param architecture The function's instruction set architecture.
 */
export const LambdaLayer = (architecture: "x86_64" | "arm64" = "x86_64"): Output.Output<string> => {
  const parameterName = `/aws/service/aws-cloudextensions/lambda-layer-${architecture}`;
  return Output.fromEffect(
    ssm.getParameter({ Name: parameterName }).pipe(
      Effect.flatMap((response) =>
        response.Parameter?.Value === undefined
          ? Effect.fail(
              new LambdaLayerUnavailable({
                parameterName,
                message: `SSM parameter ${parameterName} has no value`,
              }),
            )
          : // The SDK redacts every parameter value; a public layer ARN is no secret.
            Effect.succeed(
              Redacted.isRedacted(response.Parameter.Value)
                ? Redacted.value(response.Parameter.Value)
                : response.Parameter.Value,
            ),
      ),
      Effect.mapError(
        (cause) =>
          new LambdaLayerUnavailable({
            parameterName,
            message: `Could not read the Cloud Extensions Lambda layer from ${parameterName}: ${cause.message}`,
          }),
      ),
      // An Output's effect can't fail; an unreadable layer stops the deploy.
      Effect.orDie,
    ),
  ) as Output.Output<string>;
};
