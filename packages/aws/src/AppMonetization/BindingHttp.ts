/**
 * Shared HTTP-binding scaffolding for the AppMonetization service.
 * NOT exported from the service barrel — each `{Op}Http.ts` is a thin
 * `Layer.effect(Cap, makeAppHttpBinding({ ... }))`.
 */
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as AWSBindings from "../AWSBindings.ts";
import type { App } from "./App.ts";
import { inAppMonetizationRegion } from "./internal.ts";

/**
 * Build the implementation effect for an app-scoped App Monetization HTTP
 * binding: resolve the app's id at init, grant the IAM actions on the app at
 * deploy time, and inject the id into every request at runtime as `appId`.
 *
 * App Monetization runs only in `us-east-2`, so every call is made there,
 * whatever region the host runs in.
 */
export const makeAppHttpBinding = <I extends { appId: string }, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.AppMonetization.PutEvent`. */
  tag: string;
  /** The distilled operation; the app's id is injected as `appId`. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the app's ARN. */
  actions: readonly string[];
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (app: App) {
      const appId = yield* app.appId;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${app})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              // Covers both scopes: a `sandbox` request is authorized on
              // the app's ARN too.
              Resource: [Output.interpolate`${app.appArn}`],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${app.LogicalId})`)(function* (request: Omit<I, "appId">) {
        // `appId` is re-added on top of the caller's request, so the spread
        // is exactly an `I`.
        return yield* op({ ...request, appId: yield* appId } as I).pipe(inAppMonetizationRegion);
      });
    });
  });
