import * as Api from "@distilled.cloud/depot/code";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { physicalName, ProviderConflict, requireResource, waitForReady } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export type RepositoryProps =
  | {
      /** Name of the standalone repository. Defaults to a generated name. */
      name?: string;
      /** Default branch on creation. Later changes leave the existing repository intact. */
      defaultBranch?: string;
      github?: never;
    }
  | {
      /** GitHub repository to mirror, in owner/repository form. */
      github: string;
      name?: never;
      defaultBranch?: never;
    };

export type RepositoryLookup = { repositoryId: string } | { name: string };

export type Repository = Resource<
  "Depot.Code.Repository",
  RepositoryProps,
  Api.Repository,
  never,
  Providers,
  RepositoryLookup
>;

/**
 * A standalone Depot Code repository or a mirror of a repository on GitHub.
 * Changes to the repository source or name replace the repository.
 *
 * ### Creating a standalone repository
 * **Example:** Start a repository on main
 * ```typescript
 * const repository = yield* Depot.Code.Repository("App", { defaultBranch: "main" });
 * ```
 *
 * ### Mirroring GitHub
 * **Example:** Mirror a repository connected to Depot
 * ```typescript
 * const repository = yield* Depot.Code.Repository("Mirror", { github: "owner/app" });
 * ```
 *
 * @resource
 * @product Code
 */
export const Repository = Resource<Repository>("Depot.Code.Repository");

const identityChanged = (
  news: Pick<RepositoryProps, "github" | "name">,
  olds: RepositoryProps,
  output?: Api.Repository,
) =>
  news.github?.toLowerCase() !== (output?.github?.repository ?? olds.github)?.toLowerCase() ||
  (news.name !== undefined && news.name !== (output?.name ?? olds.name));

const repositoryMatches = (repository: Api.Repository, props?: RepositoryProps) =>
  props?.github
    ? repository.github?.repository.toLowerCase() === props.github.toLowerCase()
    : !repository.github && (props?.name === undefined || repository.name === props.name);

const repositoryConflict = () =>
  new ProviderConflict({
    resource: "Code repository",
    reason:
      "The existing Depot Code repository has a different name, repository kind, or GitHub source.",
  });

export const RepositoryProvider = () =>
  Provider.effect(
    Repository,
    Effect.gen(function* () {
      const get = yield* Api.getRepository;
      const create = yield* Api.createRepository;
      const remove = yield* Api.deleteRepository;
      const find = (key: RepositoryLookup) =>
        get(key).pipe(
          Effect.map(({ repository }) => repository),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );
      const findByProps = Effect.fn(function* (id: string, props?: RepositoryProps) {
        if (props?.github) {
          const upstream = props.github.toLowerCase();
          return yield* Api.listRepositories.items({}).pipe(
            Stream.filter((repository) => repository.github?.repository.toLowerCase() === upstream),
            Stream.runHead,
            Effect.map(Option.getOrUndefined),
          );
        }
        const name = props?.name ?? (yield* physicalName(id));
        return yield* find({ name });
      });
      const removeById = (repositoryId: string) =>
        remove({ repositoryId }).pipe(Effect.catchTag("DepotNotFound", () => Effect.void));
      const ready = (repository: Api.Repository) =>
        !repository.github || repository.github.state === "STATE_READY"
          ? Effect.succeed(repository)
          : waitForReady(
              find({ repositoryId: repository.repositoryId }),
              repository.repositoryId,
              (current) => current.github?.state,
              (current) => current.github?.state === "STATE_READY",
              (current) => current.github?.state === "STATE_FAILED",
            );

      return {
        stables: ["repositoryId"],
        replacementIdentity: "repositoryId",
        list: () => Api.listRepositories.items({}).pipe(Stream.runCollect),
        lookup: find,
        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (
            !(isResolved(news) || "github" in news || "name" in news || "defaultBranch" in news) ||
            !isResolved(news.github) ||
            !isResolved(news.name)
          )
            return { action: "replace" } as const;

          const name = news.name ?? (olds.name === undefined ? undefined : yield* physicalName(id));
          if (identityChanged({ github: news.github, name }, olds, output))
            return { action: "replace" } as const;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) return yield* find({ repositoryId: output.repositoryId });
          const repository = yield* findByProps(id, olds);
          if (!repository) return;
          // An unresolved name or source may designate the original repository.
          // Refuse the replacement before cleanup can remove its Git history.
          if (repository.repositoryId === previous?.repositoryId)
            return yield* new ProviderConflict({
              resource: "Code repository",
              reason:
                "The replacement resolves to the current Depot Code repository. Deploy again once its identity inputs have resolved.",
            });
          if (!repositoryMatches(repository, olds)) return yield* repositoryConflict();
          return olds?.github || olds?.name ? Unowned(repository) : repository;
        }),
        reconcile: Effect.fn(function* ({ id, news, olds, output }) {
          const name =
            news.name ?? (olds?.name === undefined ? undefined : yield* physicalName(id));
          const current = output && (yield* find({ repositoryId: output.repositoryId }));
          if (
            (olds && identityChanged({ github: news.github, name }, olds, output)) ||
            (current && !repositoryMatches(current, news))
          )
            return yield* repositoryConflict();
          if (current) return yield* ready(current);
          const response = news.github
            ? yield* create({ github: { repository: news.github } })
            : yield* create({
                standalone: {
                  name: news.name ?? (yield* physicalName(id)),
                  defaultBranch: news.defaultBranch ?? "main",
                },
              });
          const repository = yield* requireResource(response.repository, "CreateRepository");
          return yield* ready(repository).pipe(
            Effect.tapError(() => removeById(repository.repositoryId)),
          );
        }),
        delete: ({ output }) => removeById(output.repositoryId),
      };
    }),
  );
