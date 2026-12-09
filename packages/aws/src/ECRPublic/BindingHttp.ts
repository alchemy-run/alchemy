import * as Effect from "effect/Effect";
import * as AWSBindings from "../AWSBindings.ts";
import { withGlobalRegion } from "../Region.ts";
import type { PremiumRepository } from "./PremiumRepository.ts";
import type { PublicRepository } from "./Repository.ts";

/**
 * Shared HTTP scaffolding for the Amazon ECR Public runtime bindings.
 *
 * NOT exported from `index.ts` — every `{Op}Http.ts` in this service is a
 * thin `Layer.effect(Cap, make…HttpBinding({ … }))` over one of the builders
 * below. Everything except the operation, the IAM action list, and (for the
 * repository-scoped builder) the injected repository name is boilerplate.
 *
 * Amazon ECR Public is a single global registry served exclusively from the
 * partition's global region (`us-east-1` in `aws`), so every operation is resolved with the Region
 * pinned via {@link pinEcrPublic} — exactly like the resource provider in
 * `Repository.ts`.
 *
 * Per the `ecr-public` service authorization reference, repository-scoped
 * actions authorize on the repository ARN, while registry-level actions
 * (`GetAuthorizationToken`, `DescribeRegistries`, `GetRegistryCatalogData`)
 * support no repository resource type, so the registry builder grants on
 * `Resource: ["*"]`.
 */

/** Pin a distilled `ecr-public` effect to the service's home region. */
export const pinEcrPublic = withGlobalRegion;

const makeRepositoryHttpBinding =
  <Repository extends PublicRepository | PremiumRepository>() =>
  <I extends { repositoryName: string }, A, E, R, Injected extends Partial<I> = {}>(options: {
    capability: string;
    iamActions: readonly string[];
    operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
    inject?: Injected;
  }) =>
    Effect.gen(function* () {
      const bind = yield* AWSBindings.Bind;
      const op = yield* options.operation.pipe(pinEcrPublic, AWSBindings.withCredentials);

      return Effect.fn(function* (repository: Repository) {
        const RepositoryName = yield* repository.repositoryName;
        if (!globalThis.__ALCHEMY_RUNTIME__) {
          yield* bind`AWS.ECRPublic.${options.capability}(${repository})`({
            policyStatements: [
              {
                Effect: "Allow",
                Action: [...options.iamActions],
                Resource: [repository.repositoryArn],
              },
            ],
          });
        }
        return Effect.fn(`AWS.ECRPublic.${options.capability}(${repository.LogicalId})`)(function* (
          request?: Omit<I, "repositoryName" | keyof Injected>,
        ) {
          // The region must also be pinned at the call site: the yield-time
          // snapshot is only a fallback — the calling fiber's ambient Region
          // (the host Function's own region) wins over it.
          return yield* pinEcrPublic(
            op({
              ...request,
              ...options.inject,
              repositoryName: yield* RepositoryName,
            } as unknown as I),
          );
        });
      });
    });

/**
 * Build the impl Effect for an operation scoped to one
 * {@link PublicRepository}. The runtime callable injects the bound
 * repository's name as the request's `repositoryName`; the deploy-time half
 * grants `iamActions` on the repository's ARN.
 *
 * `capability` is the short name used in the binding sid and runtime span
 * (e.g. `"DescribeImages"`), `iamActions` are granted on the repository ARN,
 * and `operation` is the distilled operation.
 */
export const makePublicRepositoryHttpBinding = makeRepositoryHttpBinding<PublicRepository>();

/**
 * Build the impl Effect for an operation scoped to one
 * {@link PremiumRepository}. Same contract as
 * {@link makePublicRepositoryHttpBinding}; `inject` carries request fields the
 * binding fixes for the caller (`repositoryType: "PREMIUM"` on the operations
 * shared with free repositories).
 */
export const makePremiumRepositoryHttpBinding = makeRepositoryHttpBinding<PremiumRepository>();

/**
 * Build the impl Effect for a registry-level ECR Public operation
 * (`GetAuthorizationToken`, `DescribeRegistries`, `GetRegistryCatalogData` —
 * none of which are repository-scoped, so the grant is on
 * `Resource: ["*"]`).
 */
export const makePublicRegistryHttpBinding = <I extends object, A, E, R>(options: {
  /**
   * Short capability name used in the binding sid and runtime span, e.g.
   * `"GetAuthorizationToken"`.
   */
  capability: string;
  /** IAM actions granted on `Resource: ["*"]`. */
  iamActions: readonly string[];
  /** The distilled operation implementing the capability. */
  operation: Effect.Effect<(input: I) => Effect.Effect<A, E>, never, R>;
  /**
   * ARN formats to grant the actions on instead of `*`, with `${Partition}`,
   * `${Region}`, and `${Account}` filled in at deploy (`AWSBindings.accountArn`).
   */
  arns?: readonly string[];
}) =>
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const op = yield* options.operation.pipe(pinEcrPublic, AWSBindings.withCredentials);

    return Effect.fn(function* () {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`AWS.ECRPublic.${options.capability}()`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [...options.iamActions],
              Resource: AWSBindings.grantResources(options.arns),
            },
          ],
        });
      }
      return Effect.fn(`AWS.ECRPublic.${options.capability}`)(function* (request?: I) {
        // Call-site region pin — see makePublicRepositoryHttpBinding above.
        return yield* pinEcrPublic(op((request ?? {}) as I));
      });
    });
  });
