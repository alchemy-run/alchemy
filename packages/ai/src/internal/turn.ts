/**
 * A model's middleware on a harness whose model is called by something
 * else: a managed service, or a CLI in a sandbox.
 *
 * @module
 */
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import {
  type EngineTurnError,
  EngineTurnFailed,
  type EngineValues,
  type HarnessError,
} from "../Harness.ts";
import type { ModelService } from "../Model.ts";
import { storedAs } from "../Process.ts";
import { messageOf } from "./HostTools.ts";

/**
 * Run `step` through `model`'s middleware, as the session `conversationId`
 * was started as.
 *
 * A harness that calls the model itself runs each round through the
 * middleware. These harnesses hand the model's rounds to something else,
 * so the middleware runs where the host still decides: once, around what
 * the host starts. A middleware that refuses fails the turn before any of
 * it runs, and nothing reaches the model.
 */
export const throughModel =
  (model: ModelService | undefined, values: EngineValues, conversationId: string) =>
  <A, R>(
    step: Effect.Effect<A, EngineTurnError | HarnessError, R>,
  ): Effect.Effect<A, EngineTurnError | HarnessError, R | RuntimeContext> =>
    model === undefined
      ? step
      : Effect.flatMap(storedAs(values, conversationId), (as) =>
          model
            .round(as)(step)
            .pipe(
              Effect.mapError((cause) =>
                typeof cause === "object" &&
                cause !== null &&
                "_tag" in cause &&
                (cause._tag === "HarnessError" ||
                  cause._tag === "EngineTurnFailed" ||
                  cause._tag === "EngineTurnCancelled" ||
                  cause._tag === "EngineMaxTurnRequests")
                  ? (cause as EngineTurnError | HarnessError)
                  : new EngineTurnFailed({
                      message: `The model's middleware refused the turn: ${messageOf(cause)}`,
                    }),
              ),
            ),
        );
