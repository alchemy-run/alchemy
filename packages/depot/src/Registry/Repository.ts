import * as Api from "@distilled.cloud/depot/registry";
import { none } from "@distilled.cloud/depot/Retry";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ProviderConflict, requireResource, waitForReady } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface RepositoryProps {
  /** Repository path within the organization's registry, such as `team/app`. */
  repository: string;
  /** Optional configuration for a read-through mirror. */
  upstream?: {
    /** Existing Depot upstream registry. */
    upstreamRegistryId: string;
    /** Image repository path on the upstream registry. */
    upstreamRepository: string;
  };
}

export interface RepositoryAttrs {
  /** Repository path within the organization's registry. */
  repository: string;
  /** Scope returned by Depot when it lists the repository. */
  scope?: string;
  /** Creation time, when returned by Depot. */
  createdAt?: string;
}

export type Repository = Resource<
  "Depot.Registry.Repository",
  RepositoryProps,
  RepositoryAttrs,
  never,
  Providers,
  { repository: string }
>;

/**
 * Creates a repository for OCI artifacts in Depot Registry. Destroying the
 * repository deletes its images. Use a new path when changing the upstream.
 *
 * ### Creating repositories
 * **Example:** Create a repository for application images
 * ```typescript
 * const images = yield* Depot.Registry.Repository("Images", { repository: "team/app" });
 * yield* Depot.Registry.RetentionPolicy("Retention", { repository: images.repository, keepCount: 20 });
 * ```
 *
 * @resource
 * @product Registry
 */
export const Repository = Resource<Repository>("Depot.Registry.Repository");

const sameRepository = (current: RepositoryAttrs, known: RepositoryAttrs | undefined) =>
  current.repository === known?.repository &&
  (known.createdAt === undefined || current.createdAt === known.createdAt) &&
  (known.scope === undefined || current.scope === known.scope);

export const RepositoryProvider = () =>
  Provider.effect(
    Repository,
    Effect.gen(function* () {
      const create = yield* Api.createRepository;
      const remove = yield* Api.deleteRepository;
      const find = ({ repository }: { repository: string }) =>
        Api.listRepositories.items({ query: repository }).pipe(
          Stream.filter(({ name }) => name === repository),
          Stream.runHead,
          Effect.map(
            Option.map(({ name, scope, createdAt }): RepositoryAttrs => ({
              repository: name,
              scope,
              createdAt,
            })),
          ),
          Effect.map(Option.getOrUndefined),
        );

      return {
        stables: ["repository"],
        replacementIdentity: { attribute: "repository", prop: "repository" },
        lookup: find,
        diff: ({ olds, news, output }) =>
          Effect.succeed(
            "repository" in news &&
              isResolved(news.repository) &&
              (output?.repository ?? olds.repository) !== news.repository
              ? ({ action: "replace" } as const)
              : undefined,
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          const current = yield* find(olds);
          return current && !sameRepository(current, output ?? previous)
            ? Unowned(current)
            : current;
        }),
        reconcile: Effect.fn(function* ({ news, olds, output }) {
          if (output && output.repository !== news.repository)
            return yield* new ProviderConflict({ resource: "registry repository" });
          if (olds && !deepEqual(olds.upstream, news.upstream)) {
            return yield* new ProviderConflict({
              resource: "repository with an immutable upstream",
            });
          }
          const current = yield* find(news);
          if (current) {
            if (sameRepository(current, output) && (olds || !news.upstream)) return current;
            return yield* new ProviderConflict({ resource: "registry repository" });
          }
          const response = yield* create(news).pipe(none);
          if (news.upstream)
            yield* requireResource(response.upstreamRepository, "CreateRepository");
          return yield* waitForReady(
            find(news),
            news.repository,
            () => "listed",
            () => true,
            () => false,
          );
        }),
        delete: Effect.fn(function* ({ output }) {
          const current = yield* find(output);
          if (!current) return;
          if (!sameRepository(current, output)) {
            return yield* new ProviderConflict({ resource: "registry repository" });
          }
          yield* remove({ repository: output.repository }).pipe(
            none,
            Effect.catchTag("DepotNotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
