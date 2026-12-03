import type { Input } from "alchemy/Input";
import * as Effect from "effect/Effect";
import * as AWSBindings from "../AWSBindings.ts";
import type { Experiment } from "./Experiment.ts";
import type { Lookup } from "./Lookup.ts";
import type { Slo } from "./Slo.ts";
import type { Space } from "./Space.ts";

/**
 * Shared scaffolding for CloudWatch Omni HTTP bindings.
 *
 * NOT exported from `index.ts` — every `{Op}Http.ts` in this service is a
 * thin `Layer.effect(Cap, makeOmniHttpBinding({ … }))`. Everything except
 * the operation, the IAM actions, and the identifiers injected from the
 * bound resource is boilerplate.
 *
 * CloudWatch Omni has no signing name or IAM namespace of its own: requests
 * are signed as `cloudwatch` and its actions are `cloudwatch:*`.
 */

/**
 * Build the impl Effect for an operation scoped to one bound resource. The
 * runtime callable merges the identifiers `inject` resolves from the
 * resource into the caller's request; the deploy-time half grants `actions`
 * on `resources`.
 */
export const makeOmniHttpBinding = <
  Res extends { readonly LogicalId: string },
  I,
  Injected extends Partial<I>,
  A,
  E,
  R,
>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.CloudWatchOmni.GetLookupData`. */
  tag: string;
  /** The distilled operation; the identifiers are injected from the resource. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on `resources`. */
  actions: readonly string[];
  /** Resolve, at init, the Effect that reads the injected identifiers at runtime. */
  inject: (resource: Res) => Effect.Effect<Effect.Effect<Injected>>;
  /** The IAM resources the actions are granted on. */
  resources: (resource: Res) => Input<string>[];
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (resource: Res) {
      const injected = yield* options.inject(resource);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${resource})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: options.resources(resource),
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${resource.LogicalId})`)(function* (
        request?: Omit<I, keyof Injected>,
      ) {
        return yield* op({ ...request, ...(yield* injected) } as unknown as I);
      });
    });
  });

/** Inject the bound lookup table's ID as `identifier`. */
export const lookupIdentifier = Effect.fn(function* (lookup: Lookup) {
  const lookupId = yield* lookup.lookupId;
  return Effect.map(lookupId, (identifier) => ({ identifier }));
});

/** Inject the bound experiment's ID as `experimentId`. */
export const experimentIdentifier = Effect.fn(function* (experiment: Experiment) {
  const id = yield* experiment.experimentId;
  return Effect.map(id, (experimentId) => ({ experimentId }));
});

/** Inject the bound space's ID as `spaceId`. */
export const spaceIdentifier = Effect.fn(function* (space: Space) {
  const id = yield* space.spaceId;
  return Effect.map(id, (spaceId) => ({ spaceId }));
});

/** Inject the bound SLO's space and ID as `spaceId` and `sloId`. */
export const sloIdentifier = Effect.fn(function* (slo: Slo) {
  const spaceId = yield* slo.spaceId;
  const sloId = yield* slo.sloId;
  return Effect.all({ spaceId, sloId });
});
