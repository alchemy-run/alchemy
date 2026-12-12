import * as Environments from "@distilled.cloud/braintrust/environments";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type EnvironmentProps = Environments.CreateEnvironmentRequest;
export type EnvironmentAttrs = Environments.Environment;

export type Environment = Resource<
  "Braintrust.Environment",
  EnvironmentProps,
  EnvironmentAttrs,
  never,
  Providers
>;

/**
 * A Braintrust deployment environment (e.g. `production`, `staging`, `dev`)
 * used to pin prompt and function versions across rollout stages.
 *
 * Changing `org_name` replaces the environment.
 *
 * @see https://www.braintrust.dev/docs/api-reference/environments/create-environment
 *
 * ### Creating an Environment
 * ```typescript
 * const env = yield* Braintrust.Environment("StagingEnv", {
 *   name: "Staging",
 *   slug: "staging",
 *   description: "Pre-production prompt rollout environment",
 * });
 * ```
 *
 * @resource
 * @product Environment
 */
export const Environment = Resource<Environment>("Braintrust.Environment");

export const EnvironmentProvider = () =>
  Provider.effect(
    Environment,
    Effect.gen(function* () {
      const create = yield* Environments.createEnvironment;
      const get = yield* Environments.getEnvironment;
      const list = yield* Environments.listEnvironments;
      const update = yield* Environments.updateEnvironment;
      const del = yield* Environments.deleteEnvironment;

      return {
        stables: ["id", "org_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.org_name !== news.org_name) {
            return { action: "replace" } as const;
          }
        }),
        list: () => list({}).pipe(Effect.map((res) => res.objects)),
        read: Effect.fn(function* ({ output }) {
          if (!output?.id) return undefined;
          return yield* get({ environment_id: output.id }).pipe(catchNotFound);
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ environment_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            environment_id: observed.id,
            name: news.name,
            slug: news.slug,
            description: news.description,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ environment_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
