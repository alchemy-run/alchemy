import * as Api from "@distilled.cloud/depot/projects";
import { none } from "@distilled.cloud/depot/Retry";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { physicalName, ProviderConflict, tokenSecret } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface ProjectTokenProps {
  /** Build project this token authorizes. Changing the project replaces the token. */
  projectId: string;
  /** Optional description appended to the generated token name. */
  description?: string;
}

export interface ProjectTokenAttrs {
  /** Depot token identifier. */
  tokenId: string;
  /** Build project this token authorizes. */
  projectId: string;
  /** Description shown in Depot, including the generated name. */
  description: string;
  /** Secret retained in state after creation. Depot never returns it when reading a token. */
  secret?: Redacted.Redacted<string>;
}

export type ProjectToken = Resource<
  "Depot.Build.ProjectToken",
  ProjectTokenProps,
  ProjectTokenAttrs,
  never,
  Providers
>;

/**
 * Creates a token scoped to one build project. Use a `TrustPolicy` when your CI
 * system can exchange its OIDC token. Project token secrets are available at
 * creation and are retained in Alchemy state.
 *
 * ### Authorize a build client
 * **Example:** Create a project token for a fixed build client
 * ```typescript
 * const token = yield* Depot.Build.ProjectToken("BuildClient", {
 *   projectId: project.projectId,
 *   description: "Release builder",
 * });
 * ```
 *
 * @resource
 * @product Container Builds
 */
export const ProjectToken = Resource<ProjectToken>("Depot.Build.ProjectToken");

export const ProjectTokenProvider = () =>
  Provider.effect(
    ProjectToken,
    Effect.gen(function* () {
      const create = yield* Api.createToken;
      const update = yield* Api.updateToken;
      const remove = yield* Api.deleteToken;
      const revoke = (tokenId: string) =>
        remove({ tokenId }).pipe(Effect.catchTag("DepotNotFound", () => Effect.void));
      const list = (projectId: string, query?: string) =>
        Api.listTokens
          .items({ projectId, query })
          .pipe(Stream.catchTag("DepotNotFound", () => Stream.empty));
      const find = (input: ProjectTokenAttrs) =>
        list(input.projectId).pipe(
          Stream.filter((token) => token.tokenId === input.tokenId),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
        );
      const orphaned = (projectId: string, name: string) =>
        list(projectId, name).pipe(
          Stream.filter(
            (token) => token.description === name || token.description.startsWith(`${name} `),
          ),
        );
      const revokeOrphaned = Effect.fn(function* (projectId: string, name: string) {
        const tokens = yield* orphaned(projectId, name).pipe(Stream.runCollect);
        yield* Effect.forEach(tokens, ({ tokenId }) => revoke(tokenId), { discard: true });
      });

      return {
        stables: ["tokenId", "projectId", "secret"],
        nuke: { skip: true },
        diff: ({ olds, news }) =>
          Effect.succeed(
            !("projectId" in news) ||
              !isResolved(news.projectId) ||
              olds.projectId !== news.projectId
              ? ({ action: "replace" } as const)
              : undefined,
          ),
        read: Effect.fn(function* ({ id, olds, output }) {
          if (output) {
            const current = yield* find(output);
            return current && { ...output, description: current.description };
          }
          if (!olds?.projectId) return undefined;
          const name = yield* physicalName(id);
          const token = yield* orphaned(olds.projectId, name).pipe(Stream.runHead);
          return Option.isSome(token) ? { ...token.value, projectId: olds.projectId } : undefined;
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          if (output && output.projectId !== news.projectId)
            return yield* new ProviderConflict({ resource: "project token" });
          const name = yield* physicalName(id);
          const description = news.description ? `${name} ${news.description}` : name;
          const current = output && (yield* find(output));
          if (output?.secret && current) {
            if (current.description !== description) {
              yield* update({ tokenId: current.tokenId, description });
            }
            return { ...output, description };
          }

          // A previous create may have reached Depot without the secret reaching state.
          yield* revokeOrphaned(news.projectId, name);
          const created = yield* create({ projectId: news.projectId, description }).pipe(none);
          const secret = yield* tokenSecret(created.secret, "ProjectService.CreateToken").pipe(
            Effect.tapError(() => revoke(created.tokenId)),
          );
          return { tokenId: created.tokenId, projectId: news.projectId, description, secret };
        }),
        delete: Effect.fn(function* ({ id, output }) {
          if (output.secret) {
            yield* revoke(output.tokenId);
          } else {
            yield* revokeOrphaned(output.projectId, yield* physicalName(id));
          }
        }),
      };
    }),
  );
