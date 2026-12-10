import * as EnvVars from "@distilled.cloud/braintrust/env_vars";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface EnvVarProps extends Omit<EnvVars.CreateEnvVarRequest, "value"> {
  /** Secret value of the environment variable. */
  readonly value: string | Redacted.Redacted<string>;
}

export type EnvVarAttrs = EnvVars.EnvVar;

export type EnvVar = Resource<"Braintrust.EnvVar", EnvVarProps, EnvVarAttrs, never, Providers>;

const unwrapValue = (value: string | Redacted.Redacted<string>): string =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/**
 * A Braintrust environment variable — an encrypted key/value pair scoped to a
 * project, function, or organization.
 *
 * Changing `object_type`, `object_id`, or `secret_category` replaces the
 * environment variable.
 *
 * @see https://www.braintrust.dev/docs/api-reference/env-vars/create-env-var
 *
 * ### Creating an EnvVar
 * ```typescript
 * const envVar = yield* Braintrust.EnvVar("ApiTokenVar", {
 *   object_type: "project",
 *   object_id: project.id,
 *   name: "EXTERNAL_API_KEY",
 *   value: Redacted.make("secret-value"),
 * });
 * ```
 *
 * @resource
 * @product EnvVar
 */
export const EnvVar = Resource<EnvVar>("Braintrust.EnvVar");

export const EnvVarProvider = () =>
  Provider.effect(
    EnvVar,
    Effect.gen(function* () {
      const create = yield* EnvVars.createEnvVar;
      const get = yield* EnvVars.getEnvVarByEnvVarId;
      const update = yield* EnvVars.updateEnvVar;
      const del = yield* EnvVars.deleteEnvVar;

      return {
        stables: ["id", "object_type", "object_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (
            olds.object_type !== news.object_type ||
            olds.object_id !== news.object_id ||
            olds.secret_category !== news.secret_category
          ) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ output }) {
          if (!output?.id) return undefined;
          return yield* get({ env_var_id: output.id }).pipe(catchNotFound);
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ env_var_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create({
              ...news,
              value: unwrapValue(news.value),
            });
          }

          return yield* update({
            env_var_id: observed.id,
            name: news.name,
            value: unwrapValue(news.value),
            metadata: news.metadata,
            secret_type: news.secret_type,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ env_var_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
