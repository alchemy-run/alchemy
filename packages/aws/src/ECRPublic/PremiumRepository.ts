import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { AccountID } from "../Environment.ts";
import { type Partition } from "../Partition.ts";
import type { Providers } from "../Providers.ts";
import { withGlobalRegion } from "../Region.ts";

export class ECRPublicPremiumRepositoryUnexpectedResponse extends Data.TaggedError(
  "ECRPublicPremiumRepositoryUnexpectedResponse",
)<{
  readonly message: string;
}> {}

// Amazon ECR Public is served only from the partition's global region
// (us-east-1 in `aws`), whatever the stack's region is.
const pin = withGlobalRegion;

export type PremiumRepositoryName = string;
export type PremiumRepositoryArn =
  `arn:${Partition}:ecr-public::${AccountID}:repository/${PremiumRepositoryName}`;

/**
 * Whether a premium repository is listed. `DRAFT` is the state a repository is
 * created in; `AVAILABLE` lists it in the Amazon ECR Public Gallery once one of
 * its AWS Marketplace products is public; `HIDDEN` takes it out of the gallery.
 */
export type PremiumRepositoryState = "DRAFT" | "AVAILABLE" | "HIDDEN";

/**
 * Catalog display metadata shown on the Amazon ECR Public Gallery page of a
 * premium repository.
 */
export interface PremiumRepositoryCatalogData {
  /** Short description of the contents of the repository. */
  description?: string;
  /** CPU architectures the images support (e.g. `["x86-64", "ARM 64"]`). */
  architectures?: string[];
  /** Operating systems the images support (e.g. `["Linux"]`). */
  operatingSystems?: string[];
  /** Detailed "about" markdown shown on the gallery page. */
  aboutText?: string;
  /** Usage instructions markdown shown on the gallery page. */
  usageText?: string;
  /** Gallery categories the repository is listed under (e.g. `["DATABASES"]`). */
  categories?: ecrpublic.RepositoryCategory[];
}

export interface PremiumRepositoryProps {
  /**
   * Name of the premium repository. If omitted, a unique name is generated.
   * Must be lowercase. Changing it replaces the repository.
   */
  repositoryName?: string;
  /**
   * IDs of the AWS Marketplace products that sell access to this repository,
   * from one to five. The products are listed and priced in AWS Marketplace;
   * this resource only links to them.
   *
   * Once the repository leaves the `DRAFT` state, products can be added but
   * not removed.
   */
  marketplaceProducts: string[];
  /**
   * Catalog display metadata for the gallery page. Fields you set replace the
   * stored values; fields you leave out are not changed.
   */
  catalogData?: PremiumRepositoryCatalogData;
  /**
   * Repository permission policy JSON. Omit it to leave the repository
   * without a policy.
   */
  policyText?: string;
  /**
   * Whether the repository is listed. A repository is created in `DRAFT`;
   * omit this to leave the state as it is.
   */
  state?: PremiumRepositoryState;
  /**
   * Name of a free public repository in the same registry to show beside this
   * one in the gallery. A repository has at most one associated repository.
   */
  associatedRepositoryName?: string;
  /**
   * User-defined tags to apply to the repository.
   */
  tags?: Record<string, string>;
}

export interface PremiumRepository extends Resource<
  "AWS.ECRPublic.PremiumRepository",
  PremiumRepositoryProps,
  {
    /** The name of the premium repository. */
    repositoryName: PremiumRepositoryName;
    /** The ARN of the premium repository. */
    repositoryArn: PremiumRepositoryArn;
    /** The URI entitled customers pull from. */
    repositoryUri: string;
    /** The AWS account ID of the registry. */
    registryId: string;
    /** The AWS Marketplace product IDs that sell access to the repository. */
    marketplaceProducts: string[];
    /** Whether the repository is a draft, available or hidden. */
    state: string;
    /** The free repository shown beside this one in the gallery, if any. */
    associatedRepositoryName: string | undefined;
    /** The JSON repository permissions policy, if any. */
    policyText: string | undefined;
    /** The tags attached to the repository. */
    tags: Record<string, string>;
  },
  never,
  Providers,
  PremiumRepositoryLookup
> {}

/**
 * Props for {@link PremiumRepository.lookup}: find a premium repository this
 * stack doesn't manage, in the ambient account.
 */
export interface PremiumRepositoryLookup {
  /** The repository name of the existing premium repository. */
  repositoryName: string;
}

/**
 * An Amazon ECR Public premium repository: a repository of paid content sold
 * through AWS Marketplace. Only customers entitled by a purchase of one of its
 * Marketplace products can pull its images, and images are scanned for
 * vulnerabilities when they are pushed.
 *
 * The registry must be verified and have an approved custom registry alias, or
 * creation fails with `ValidationException`. ECR Public is hosted only in
 * `us-east-1`; this resource pins every control-plane call there regardless of
 * the stack region.
 *
 * ### Creating Premium Repositories
 * A premium repository links to one to five AWS Marketplace products and starts
 * in the `DRAFT` state.
 *
 * **Example:** Draft Premium Repository
 * ```typescript
 * const repo = yield* AWS.ECRPublic.PremiumRepository("Pro", {
 *   marketplaceProducts: ["prod-abcdefghijklm"],
 * });
 * ```
 *
 * **Example:** With Catalog Metadata
 * ```typescript
 * const repo = yield* AWS.ECRPublic.PremiumRepository("Pro", {
 *   marketplaceProducts: ["prod-abcdefghijklm"],
 *   catalogData: {
 *     description: "Hardened Postgres images with long-term support",
 *     architectures: ["x86-64", "ARM 64"],
 *     operatingSystems: ["Linux"],
 *     categories: ["DATABASES"],
 *   },
 * });
 * ```
 *
 * ### Publishing
 * `state: "AVAILABLE"` lists the repository in the Amazon ECR Public Gallery
 * once one of its Marketplace products is public. `"HIDDEN"` takes it out.
 *
 * **Example:** List The Repository In The Gallery
 * ```typescript
 * const repo = yield* AWS.ECRPublic.PremiumRepository("Pro", {
 *   marketplaceProducts: ["prod-abcdefghijklm"],
 *   state: "AVAILABLE",
 * });
 * ```
 *
 * **Example:** Show A Free Repository Beside It
 * ```typescript
 * const community = yield* AWS.ECRPublic.PublicRepository("Community", {});
 *
 * const repo = yield* AWS.ECRPublic.PremiumRepository("Pro", {
 *   marketplaceProducts: ["prod-abcdefghijklm"],
 *   associatedRepositoryName: community.repositoryName,
 * });
 * ```
 *
 * ### Access Policies
 * **Example:** Grant Cross-Account Push
 * ```typescript
 * const repo = yield* AWS.ECRPublic.PremiumRepository("Pro", {
 *   marketplaceProducts: ["prod-abcdefghijklm"],
 *   policyText: JSON.stringify({
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Sid: "AllowPush",
 *         Effect: "Allow",
 *         Principal: { AWS: "arn:aws:iam::123456789012:root" },
 *         Action: ["ecr-public:BatchCheckLayerAvailability", "ecr-public:PutImage"],
 *       },
 *     ],
 *   }),
 * });
 * ```
 *
 * ### Deleting
 * A premium repository must be empty before it can be deleted. While it is a
 * draft, remove images with `BatchDeleteImage`; afterwards, deprecate them with
 * `AWS.ECRPublic.SetImageStatus` and wait for the deprecation period to end.
 *
 * ### Looking up an existing premium repository
 * `PremiumRepository.lookup` references a premium repository Alchemy doesn't
 * manage, found by `repositoryName`. It is read during plan/deploy and never
 * created, updated or deleted.
 *
 * **Example:** Reference an existing premium repository
 * ```typescript
 * const existing = AWS.ECRPublic.PremiumRepository.lookup({ repositoryName: "pro" });
 * ```
 *
 * @resource
 */
export const PremiumRepository = Resource<PremiumRepository>("AWS.ECRPublic.PremiumRepository");

const toCatalogInput = (
  catalogData: PremiumRepositoryCatalogData | undefined,
): ecrpublic.RepositoryCatalogDataInput | undefined =>
  catalogData
    ? {
        description: catalogData.description,
        architectures: catalogData.architectures,
        operatingSystems: catalogData.operatingSystems,
        aboutText: catalogData.aboutText,
        usageText: catalogData.usageText,
        categories: catalogData.categories,
      }
    : undefined;

const toTagRecord = (tags: ecrpublic.Tag[] | undefined): Record<string, string> =>
  Object.fromEntries(
    (tags ?? [])
      .filter(
        (t): t is { Key: string; Value: string } =>
          typeof t.Key === "string" && typeof t.Value === "string",
      )
      .map((t) => [t.Key, t.Value]),
  );

const sameMembers = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value) => b.includes(value));

type Observed = ecrpublic.PremiumRepository & {
  repositoryName: string;
  repositoryArn: string;
  repositoryUri: string;
};

const isComplete = (repository: ecrpublic.PremiumRepository | undefined): repository is Observed =>
  repository?.repositoryName != null &&
  repository.repositoryArn != null &&
  repository.repositoryUri != null;

const freeAssociation = (repository: ecrpublic.PremiumRepository) =>
  repository.associatedRepositories?.find((r) => r.repositoryType === "FREE")?.repositoryName;

export const PremiumRepositoryProvider = () =>
  Provider.effect(
    PremiumRepository,
    Effect.gen(function* () {
      const toRepositoryName = (id: string, props: { repositoryName?: string } = {}) =>
        props.repositoryName
          ? Effect.succeed(props.repositoryName)
          : createPhysicalName({ id, maxLength: 205, lowercase: true });

      const observe = (repositoryName: string) =>
        pin(ecrpublic.describePremiumRepositories({ repositoryNames: [repositoryName] })).pipe(
          Effect.map((r) => r.repositories[0]),
          Effect.catchTag("RepositoryNotFoundException", () => Effect.undefined),
        );

      const readPolicy = (repositoryName: string) =>
        pin(ecrpublic.getPremiumRepositoryPolicy({ repositoryName })).pipe(
          Effect.map((r) => r.policyText),
          Effect.catchTag("RepositoryPolicyNotFoundException", () => Effect.undefined),
        );

      const readTags = (repositoryArn: string) =>
        pin(ecrpublic.listTagsForResource({ resourceArn: repositoryArn })).pipe(
          Effect.map((r) => toTagRecord(r.tags)),
        );

      const toAttrs = Effect.fn(function* (repository: Observed) {
        return {
          repositoryName: repository.repositoryName,
          repositoryArn: repository.repositoryArn as PremiumRepositoryArn,
          repositoryUri: repository.repositoryUri,
          registryId: repository.registryId!,
          marketplaceProducts: repository.marketplaceProducts ?? [],
          state: repository.state ?? "DRAFT",
          associatedRepositoryName: freeAssociation(repository),
          policyText: yield* readPolicy(repository.repositoryName),
          tags: yield* readTags(repository.repositoryArn),
        };
      });

      const syncPolicy = Effect.fn(function* (repositoryName: string, desired: string | undefined) {
        const observed = yield* readPolicy(repositoryName);
        if (desired) {
          if (observed !== desired) {
            yield* pin(
              ecrpublic.setPremiumRepositoryPolicy({ repositoryName, policyText: desired }),
            );
          }
        } else if (observed !== undefined) {
          yield* pin(ecrpublic.deletePremiumRepositoryPolicy({ repositoryName })).pipe(
            Effect.catchTag("RepositoryPolicyNotFoundException", () => Effect.void),
          );
        }
      });

      const syncAssociation = Effect.fn(function* (
        repositoryName: string,
        observed: string | undefined,
        desired: string | undefined,
      ) {
        if (observed === desired) return;
        if (observed !== undefined) {
          yield* pin(
            ecrpublic.disassociateRepositories({
              repositoryName,
              repositoryType: "PREMIUM",
              associatedRepositoryName: observed,
              associatedRepositoryType: "FREE",
            }),
          ).pipe(Effect.catchTag("AssociationNotFoundException", () => Effect.void));
        }
        if (desired !== undefined) {
          yield* pin(
            ecrpublic.associateRepositories({
              repositoryName,
              repositoryType: "PREMIUM",
              associatedRepositoryName: desired,
              associatedRepositoryType: "FREE",
            }),
          ).pipe(Effect.catchTag("AssociationAlreadyExistsException", () => Effect.void));
        }
      });

      const syncTags = Effect.fn(function* (
        repositoryArn: string,
        desiredTags: Record<string, string>,
      ) {
        const { removed, upsert } = diffTags(yield* readTags(repositoryArn), desiredTags);
        if (upsert.length > 0) {
          yield* pin(ecrpublic.tagResource({ resourceArn: repositoryArn, tags: upsert }));
        }
        if (removed.length > 0) {
          yield* pin(ecrpublic.untagResource({ resourceArn: repositoryArn, tagKeys: removed }));
        }
      });

      return {
        stables: ["repositoryArn", "repositoryName", "repositoryUri", "registryId"],
        diff: Effect.fn(function* ({ id, olds, news }) {
          if (!isResolved(news)) return;
          if (
            (yield* toRepositoryName(id, olds ?? {})) !== (yield* toRepositoryName(id, news ?? {}))
          ) {
            return { action: "replace" } as const;
          }
        }),
        lookup: Effect.fn(function* ({ repositoryName }) {
          const repository = yield* observe(repositoryName);
          return isComplete(repository) ? yield* toAttrs(repository) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const repositoryName =
            output?.repositoryName ?? (yield* toRepositoryName(id, olds ?? {}));
          const repository = yield* observe(repositoryName);
          if (!isComplete(repository)) return undefined;
          const attrs = yield* toAttrs(repository);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const repositoryName = output?.repositoryName ?? (yield* toRepositoryName(id, news));
          const desiredTags = { ...(yield* createInternalTags(id)), ...news.tags };
          const catalogData = toCatalogInput(news.catalogData);

          // Observe — cloud state is authoritative.
          let repository = yield* observe(repositoryName);

          // Ensure — create if missing. Tolerate the AlreadyExists race.
          if (!isComplete(repository)) {
            repository = yield* pin(
              ecrpublic.createPremiumRepository({
                repositoryName,
                catalogData,
                marketplaceProducts: news.marketplaceProducts,
                tags: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
              }),
            ).pipe(
              Effect.map((r) => r.premiumRepository),
              Effect.catchTag("RepositoryAlreadyExistsException", () => observe(repositoryName)),
            );
            if (!isComplete(repository)) {
              return yield* new ECRPublicPremiumRepositoryUnexpectedResponse({
                message: `Failed to create or read premium repository ${repositoryName}`,
              });
            }
          } else if (catalogData) {
            // Create already stored the catalog data; fields left out are kept.
            yield* pin(ecrpublic.putPremiumRepositoryCatalogData({ repositoryName, catalogData }));
          }

          // Sync products — the call replaces the whole list.
          if (!sameMembers(repository.marketplaceProducts ?? [], news.marketplaceProducts)) {
            yield* pin(
              ecrpublic.putPremiumRepositoryProducts({
                repositoryName,
                marketplaceProducts: news.marketplaceProducts,
              }),
            );
          }

          yield* syncPolicy(repositoryName, news.policyText);
          yield* syncAssociation(
            repositoryName,
            freeAssociation(repository),
            news.associatedRepositoryName,
          );
          yield* syncTags(repository.repositoryArn, desiredTags);

          // Sync state last, so a repository is listed only once it is configured.
          let state = repository.state ?? "DRAFT";
          if (news.state !== undefined && news.state !== state) {
            yield* pin(
              ecrpublic.setRepositoryState({
                repositoryName,
                repositoryType: "PREMIUM",
                state: news.state,
              }),
            );
            state = news.state;
          }

          yield* session.note(repository.repositoryArn);
          return {
            repositoryName,
            repositoryArn: repository.repositoryArn as PremiumRepositoryArn,
            repositoryUri: repository.repositoryUri,
            registryId: repository.registryId!,
            marketplaceProducts: news.marketplaceProducts,
            state,
            associatedRepositoryName: news.associatedRepositoryName,
            policyText: news.policyText,
            tags: desiredTags,
          };
        }),
        list: () =>
          Effect.gen(function* () {
            const repositories = yield* pin(
              ecrpublic.describePremiumRepositories.pages({}).pipe(
                Stream.runCollect,
                Effect.map((chunk) => Array.from(chunk).flatMap((page) => page.repositories)),
              ),
            );
            return yield* Effect.forEach(repositories.filter(isComplete), toAttrs, {
              concurrency: 10,
            });
          }),
        delete: Effect.fn(function* ({ output }) {
          yield* pin(
            ecrpublic.deletePremiumRepository({ repositoryName: output.repositoryName }),
          ).pipe(Effect.catchTag("RepositoryNotFoundException", () => Effect.void));
        }),
      };
    }),
  );
