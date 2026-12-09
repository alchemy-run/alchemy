import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as AWSBindings from "../AWSBindings.ts";
import type { Appliance } from "./Appliance.ts";
import type { ResourceProvider } from "./ResourceProvider.ts";

/**
 * Shared scaffolding for AWS Backup External HTTP bindings.
 *
 * NOT exported from `index.ts` — every `{Op}Http.ts` in this service is a
 * thin `Layer.effect(Cap, make…HttpBinding({ … }))` over one of the three
 * builders below. Everything except the operation, the IAM action list, and
 * (for scoped operations) the injected ARN is boilerplate.
 *
 * Backup External IAM actions live under the `backup-external:` prefix.
 */

/**
 * Build the impl Effect for an account-level operation: listings, the sizing
 * calculation, and resource-target operations. The deploy-time half grants
 * `actions` on `*` — listings and the calculation have no resource to scope
 * to, and resource targets are discovered at run time, so their ARNs are
 * unknown at deploy time.
 */
export const makeBackupExternalAccountHttpBinding = <I, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.BackupExternal.ListAppliances`. */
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

/**
 * Build the impl Effect for an appliance-scoped operation: the runtime
 * callable injects the bound {@link Appliance}'s ARN as `ApplianceArn` and
 * the deploy-time half grants `actions` on the appliance ARN.
 */
export const makeApplianceHttpBinding = <I extends { ApplianceArn: string }, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.BackupExternal.ListNodes`. */
  tag: string;
  /** The distilled operation; `ApplianceArn` is injected from the appliance. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the appliance ARN. */
  actions: readonly string[];
  /**
   * Also grant on the account's appliance nodes. Node actions authorize on
   * the node ARN as well as the appliance ARN, and a node only gets its ARN
   * when it activates, so it is unknown at deploy time.
   */
  nodes?: boolean;
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (appliance: Appliance) {
      const ApplianceArn = yield* appliance.applianceArn;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${appliance})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [
                Output.interpolate`${appliance.applianceArn}`,
                ...(options.nodes
                  ? [
                      // arn:…:appliance:<id> → arn:…:appliance-node:*
                      Output.map(appliance.applianceArn, (arn) =>
                        arn.replace(/:appliance:[^:]+$/, ":appliance-node:*"),
                      ),
                    ]
                  : []),
              ],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${appliance.LogicalId})`)(function* (
        request?: Omit<I, "ApplianceArn">,
      ) {
        return yield* op({ ...request, ApplianceArn: yield* ApplianceArn } as I);
      });
    });
  });

/**
 * Build the impl Effect for a resource-provider-scoped operation: the runtime
 * callable injects the bound {@link ResourceProvider}'s ARN as `Arn` and the
 * deploy-time half grants `actions` on the resource provider ARN.
 */
export const makeResourceProviderHttpBinding = <I extends { Arn: string }, A, E, R>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.BackupExternal.GetResourceProvider`. */
  tag: string;
  /** The distilled operation; `Arn` is injected from the resource provider. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /** IAM actions granted on the resource provider ARN. */
  actions: readonly string[];
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* AWSBindings.withCredentials(options.operation);

    return Effect.fn(function* (resourceProvider: ResourceProvider) {
      const Arn = yield* resourceProvider.resourceProviderArn;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${resourceProvider})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.actions],
              Resource: [Output.interpolate`${resourceProvider.resourceProviderArn}`],
            },
          ],
        });
      }
      return Effect.fn(`${options.tag}(${resourceProvider.LogicalId})`)(function* (
        request?: Omit<I, "Arn">,
      ) {
        return yield* op({ ...request, Arn: yield* Arn } as I);
      });
    });
  });
