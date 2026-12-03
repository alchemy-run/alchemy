import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as AWSBindings from "../AWSBindings.ts";
import type { Domain } from "./Domain.ts";

/**
 * Shared scaffolding for Customer Profiles HTTP bindings.
 *
 * NOT exported from `index.ts`: every `{Op}Http.ts` in this service is a thin
 * `Layer.effect(Cap, make…HttpBinding({ … }))` over one of the builders below.
 */

/**
 * Build the impl Effect for an operation that reads a {@link Domain}'s
 * intents: the deploy-time half grants `actions` on the domain's intent
 * definitions, and the runtime half injects the domain's name as `DomainName`
 * into every request.
 *
 * IAM authorizes these actions on the intent definition
 * (`<domain ARN>/intents/<intent domain>`), not on the domain, and the
 * request picks the intent domain, so the grant covers every intent domain
 * of the one bound domain.
 */
export const makeDomainIntentsHttpBinding = <I extends { DomainName: string }, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.CustomerProfiles.BatchGetIntentForProfile`. */
  tag: string;
  /** The distilled operation. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the domain's intent definitions. */
  actions: readonly string[];
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (domain: Domain) {
      const DomainName = yield* domain.domainName;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${domain})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [Output.interpolate`${domain.domainArn}/intents/*`],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${domain.LogicalId})`)(function* (
        request: Omit<I, "DomainName">,
      ) {
        return yield* op({ ...request, DomainName: yield* DomainName } as I);
      });
    });
  });

/**
 * Build the impl Effect for an operation with no bound resource. The
 * deploy-time half grants `actions` on `*`: these operations read data that
 * belongs to the service, not to a domain.
 */
export const makeCustomerProfilesHttpBinding = <I, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.CustomerProfiles.ListIntentTypes`. */
  tag: string;
  /** The distilled operation, invoked with the caller's request as-is. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on `*`. */
  actions: readonly string[];
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* () {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}()`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: ["*"],
            },
          ],
        });
      }
      return Effect.fn(options.tag)(function* (request?: I) {
        return yield* op((request ?? {}) as I);
      });
    });
  });
