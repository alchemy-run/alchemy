import * as Effect from "effect/Effect";
import * as AWSBindings from "../AWSBindings.ts";
import type { Endpoint } from "./Endpoint.ts";
import type { FeatureGroup } from "./FeatureGroup.ts";
import type { Leaderboard } from "./Leaderboard.ts";
import type { ModelMonitorConfig } from "./ModelMonitorConfig.ts";

/**
 * Shared scaffolding for Amazon SageMaker HTTP bindings.
 *
 * NOT exported from `index.ts` — every thin `{Op}Http.ts` in this service is
 * a `Layer.effect(Cap, make…HttpBinding({ … }))` over one of the two builders
 * below. Everything except the operation, the IAM action list, and the
 * request shaping is boilerplate.
 */

/**
 * Build the impl Effect for a SageMaker Feature Store data-plane operation
 * scoped to a {@link FeatureGroup}: the deploy-time half grants `actions` on
 * the bound feature group's ARN, and the runtime half injects the feature
 * group's name into every request via `prepare`.
 */
export const makeFeatureGroupHttpBinding = <Req, I, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.SageMaker.GetRecord`. */
  tag: string;
  /** The distilled operation. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the feature group ARN. */
  actions: readonly string[];
  /** Shape the caller's request into the wire request (injecting the name). */
  prepare: (request: Req, featureGroupName: string) => I;
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (featureGroup: FeatureGroup) {
      const FeatureGroupName = yield* featureGroup.featureGroupName;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${featureGroup})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [featureGroup.featureGroupArn],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${featureGroup.LogicalId})`)(function* (request: Req) {
        const featureGroupName = yield* FeatureGroupName;
        return yield* op(options.prepare(request, featureGroupName));
      });
    });
  });

/**
 * Build the impl Effect for a SageMaker control-plane operation scoped to an
 * {@link Endpoint}: the deploy-time half grants `actions` on the bound
 * endpoint's ARN, and the runtime half injects the endpoint's name into
 * every request.
 */
export const makeEndpointHttpBinding = <I extends { EndpointName?: string }, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.SageMaker.DescribeEndpoint`. */
  tag: string;
  /** The distilled operation. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the endpoint ARN. */
  actions: readonly string[];
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (endpoint: Endpoint) {
      const EndpointName = yield* endpoint.endpointName;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${endpoint})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [endpoint.endpointArn],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${endpoint.LogicalId})`)(function* (
        request?: Omit<I, "EndpointName">,
      ) {
        const endpointName = yield* EndpointName;
        return yield* op({ ...request, EndpointName: endpointName } as I);
      });
    });
  });

/**
 * Build the impl Effect for a SageMaker operation scoped to a
 * {@link Leaderboard}: the deploy-time half grants `actions` on the bound
 * leaderboard's ARN, and the runtime half injects the ARN into every request
 * via `prepare`.
 */
export const makeLeaderboardHttpBinding = <Req, I, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.SageMaker.AddCandidate`. */
  tag: string;
  /** The distilled operation. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the leaderboard ARN. */
  actions: readonly string[];
  /** Shape the caller's request into the wire request (injecting the ARN). */
  prepare: (request: Req, leaderboardArn: string) => I;
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (leaderboard: Leaderboard) {
      const LeaderboardArn = yield* leaderboard.leaderboardArn;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${leaderboard})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [leaderboard.leaderboardArn],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${leaderboard.LogicalId})`)(function* (request: Req) {
        return yield* op(options.prepare(request, yield* LeaderboardArn));
      });
    });
  });

/**
 * Build the impl Effect for a SageMaker operation scoped to a
 * {@link ModelMonitorConfig}: the deploy-time half grants `actions` on the
 * bound configuration's ARN, and the runtime half injects the ARN into every
 * request via `prepare`.
 */
export const makeModelMonitorConfigHttpBinding = <Req, I, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.SageMaker.GetModelMonitorConfig`. */
  tag: string;
  /** The distilled operation. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the model monitor configuration ARN. */
  actions: readonly string[];
  /** Shape the caller's request into the wire request (injecting the ARN). */
  prepare: (request: Req, modelMonitorConfigArn: string) => I;
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (monitor: ModelMonitorConfig) {
      const ModelMonitorConfigArn = yield* monitor.modelMonitorConfigArn;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${monitor})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [monitor.modelMonitorConfigArn],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${monitor.LogicalId})`)(function* (request: Req) {
        return yield* op(options.prepare(request, yield* ModelMonitorConfigArn));
      });
    });
  });
