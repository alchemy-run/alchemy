import * as artifacts from "@distilled.cloud/cloudflare/unstable/artifacts";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Providers } from "../Providers.ts";

export interface RepositoryProps {
  /**
   * Name of the Artifacts namespace that holds the repository. Cloudflare
   * creates the namespace with its first repository. Changing it replaces the
   * repository with a new, empty one.
   */
  namespace: string;
  /**
   * Repository name, unique in its namespace. Changing it replaces the
   * repository with a new, empty one.
   * @default ${app}-${stage}-${id}
   */
  name?: string;
  /**
   * Short description of the repository. Cloudflare only accepts it when the
   * repository is created.
   */
  description?: string;
  /**
   * The default branch. Cloudflare only accepts it when the repository is
   * created.
   * @default "main"
   */
  defaultBranch?: string;
  /**
   * Whether the repository rejects pushes. Cloudflare only accepts it when the
   * repository is created.
   * @default false
   */
  readOnly?: boolean;
}

/** Props for {@link Repository.lookup}: find a repository this stack doesn't manage. */
export interface RepositoryLookup {
  /** Name of the namespace that holds the repository. */
  namespace: string;
  /** Repository name. */
  name: string;
}

/**
 * A setting Cloudflare fixes when it creates a repository was changed.
 * Artifacts has no update API, and a replacement would be an empty
 * repository, so the deploy stops instead.
 */
export class RepositorySettingImmutable extends Data.TaggedError("RepositorySettingImmutable")<{
  readonly message: string;
  readonly repository: string;
  readonly settings: ReadonlyArray<"description" | "defaultBranch" | "readOnly">;
}> {}

export interface Repository extends Resource<
  "Cloudflare.Artifacts.Repository",
  RepositoryProps,
  {
    /** The Cloudflare-assigned ID of the repository. */
    repoId: string;
    /** The repository's name in its namespace. */
    repoName: string;
    /** Name of the namespace that holds the repository. */
    namespace: string;
    /** The Cloudflare account the repository belongs to. */
    accountId: string;
    /** HTTPS git remote URL, without a credential. */
    remote: string;
    /** The default branch. */
    defaultBranch: string;
    /** The repository's description, if it has one. */
    description: string | undefined;
    /** Whether the repository rejects pushes. */
    readOnly: boolean;
  },
  never,
  Providers,
  RepositoryLookup
> {}

/**
 * A git repository hosted on Cloudflare Artifacts.
 *
 * Declare a repository here when it is part of your infrastructure. When your
 * app makes repositories as it runs (one per user, one per agent), bind the
 * namespace with {@link ReadWriteNamespace} and create them there.
 *
 * Repositories default to **retain** on removal: destroying the stack leaves
 * the repository and its history on Cloudflare. Opt in to deletion with
 * `destroy()` from `alchemy/RemovalPolicy`.
 *
 * Cloudflare has no API to change a repository after it is created. Changing
 * `description`, `defaultBranch` or `readOnly` fails the deploy with
 * `RepositorySettingImmutable` rather than replace your history with an empty
 * repository.
 *
 * ### Creating a Repository
 * **Example:** Basic repository
 * ```typescript
 * const repo = yield* Cloudflare.Artifacts.Repository("Site", {
 *   namespace: "my-app",
 *   name: "site",
 *   description: "The marketing site",
 * });
 * const remote = repo.remote;
 * ```
 *
 * **Example:** Delete the repository with the stack
 * ```typescript
 * import { destroy } from "alchemy/RemovalPolicy";
 *
 * const scratch = yield* Cloudflare.Artifacts.Repository("Scratch", {
 *   namespace: "my-app",
 * }).pipe(destroy());
 * ```
 *
 * ### Pushing to it
 * **Example:** Clone, fetch and push from a program
 * ```typescript
 * const repo = yield* Cloudflare.Artifacts.PushRepository(Site);
 * // in fetch:
 * const { url, env } = yield* repo.remote;
 * ```
 *
 * ### Looking up an existing repository
 * **Example:** By namespace and name
 * ```typescript
 * const repo = Cloudflare.Artifacts.Repository.lookup({
 *   namespace: "my-app",
 *   name: "site",
 * });
 * ```
 *
 * @resource
 * @product Artifacts
 * @category Developer Platform
 */
export const Repository = Resource<Repository>("Cloudflare.Artifacts.Repository", {
  defaultRemovalPolicy: "retain",
});

export const RepositoryProvider = () =>
  Provider.succeed(Repository, {
    stables: ["repoId", "repoName", "namespace", "accountId", "remote"],

    diff: Effect.fn(function* ({ id, olds, news, output }) {
      if (!isResolved(news)) return undefined;
      const { accountId } = yield* yield* CloudflareEnvironment;
      if (output !== undefined && output.accountId !== accountId) {
        return { action: "replace" } as const;
      }
      const namespace = output?.namespace ?? olds?.namespace;
      const name = output?.repoName ?? (yield* createRepoName(id, olds?.name));
      // A generated name stays authoritative once deployed: only an explicit
      // name can move the repository.
      if (
        (namespace !== undefined && news.namespace !== namespace) ||
        (news.name !== undefined && news.name !== name)
      ) {
        return { action: "replace" } as const;
      }
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const accountId = output?.accountId ?? (yield* yield* CloudflareEnvironment).accountId;
      const { namespace } = news;
      const name = news.name ?? output?.repoName ?? (yield* createRepoName(id, undefined));

      // Observe
      let observed = yield* getRepo({ accountId, namespace, name });

      // Ensure
      if (observed === undefined) {
        const create = artifacts.createNamespaceRepo({
          accountId,
          namespace,
          name,
          description: news.description,
          defaultBranch: news.defaultBranch,
          readOnly: news.readOnly,
        });
        yield* create.pipe(
          // A new namespace is created by its first repository, but one that
          // was deleted comes back only when it is created by name.
          Effect.catchTag("NamespaceNotActive", () =>
            artifacts.createNamespace({ accountId, namespace }).pipe(
              Effect.catchTag("NamespaceAlreadyExists", () => Effect.void),
              Effect.andThen(create),
            ),
          ),
          // Created by a concurrent or interrupted deploy: read it below.
          Effect.catchTag("RepoAlreadyExists", () => Effect.void),
        );
        observed = yield* artifacts.getNamespaceRepo({ accountId, namespace, name }).pipe(
          Effect.retry({
            while: (e) => e._tag === "RepoNotFound",
            schedule: Schedule.spaced("2 seconds"),
            times: 10,
          }),
        );
      }

      // Every setting is create-only, so there is nothing to sync, only to check.
      const attributes = toAttributes(observed, namespace, accountId);
      const settings = (["description", "defaultBranch", "readOnly"] as const).filter(
        (key) => news[key] !== undefined && news[key] !== (attributes[key] ?? ""),
      );
      if (settings.length > 0) {
        const repository = `${namespace}/${name}`;
        return yield* new RepositorySettingImmutable({
          message:
            `Cloudflare can't change ${settings.join(", ")} of the Artifacts repository "${repository}" after it is created. ` +
            `Restore the previous value, or give the repository a new name to create another one.`,
          repository,
          settings,
        });
      }
      return attributes;
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* artifacts
        .deleteNamespaceRepo({
          accountId: output.accountId,
          namespace: output.namespace,
          name: output.repoName,
        })
        .pipe(Effect.catchTag("RepoNotFound", () => Effect.void));
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const accountId = output?.accountId ?? (yield* yield* CloudflareEnvironment).accountId;
      const namespace = output?.namespace ?? olds?.namespace;
      if (namespace === undefined) return undefined;
      const name = output?.repoName ?? (yield* createRepoName(id, olds?.name));
      const repo = yield* getRepo({ accountId, namespace, name });
      if (repo === undefined) return undefined;
      const attributes = toAttributes(repo, namespace, accountId);
      // Artifacts has no tags to mark a repository as ours. A generated name
      // is this stack's own; one the user wrote may be anybody's.
      return output === undefined && olds?.name !== undefined ? Unowned(attributes) : attributes;
    }),

    lookup: Effect.fn(function* ({ namespace, name }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const repo = yield* getRepo({ accountId, namespace, name });
      return repo === undefined ? undefined : toAttributes(repo, namespace, accountId);
    }),

    list: Effect.fn(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      return yield* artifacts.listNamespaces.items({ accountId }).pipe(
        Stream.flatMap(({ namespace }) =>
          artifacts.listNamespaceRepos
            .items({ accountId, namespace })
            .pipe(Stream.map((repo) => toAttributes(repo, namespace, accountId))),
        ),
        Stream.runCollect,
        Effect.map((repos) => Array.from(repos)),
      );
    }),
  });

const getRepo = (repo: { accountId: string; namespace: string; name: string }) =>
  artifacts.getNamespaceRepo(repo).pipe(Effect.catchTag("RepoNotFound", () => Effect.undefined));

const createRepoName = (id: string, name: string | undefined) =>
  name !== undefined
    ? Effect.succeed(name)
    : createPhysicalName({ id, maxLength: 63 }).pipe(Effect.map((it) => it.toLowerCase()));

const toAttributes = (
  repo: artifacts.GetNamespaceRepoResponse,
  namespace: string,
  accountId: string,
): Repository["Attributes"] => ({
  repoId: repo.id,
  repoName: repo.name,
  namespace,
  accountId,
  remote: repo.remote,
  defaultBranch: repo.defaultBranch,
  description: repo.description ?? undefined,
  readOnly: repo.readOnly,
});
