import * as Api from "@distilled.cloud/depot/ci-secrets";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import type * as Redacted from "effect/Redacted";
import { requireResource } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface SecretLookup {
  /** CI secret name used by workflows. */
  name: string;
  /** Name of this variant within the secret. */
  variantName: string;
}

export interface SecretProps extends SecretLookup {
  /** Write-only secret value. */
  value: Redacted.Redacted<string>;
  /** Description displayed by Depot. */
  description?: string;
  /** Variant selectors, such as a repository, environment, branch, or workflow. */
  attributes?: Api.Attribute[];
}

export type Secret = Resource<
  "Depot.CI.Secret",
  SecretProps,
  Api.SecretVariant,
  never,
  Providers,
  SecretLookup
>;

/**
 * A Depot CI secret variant. Attributes determine which workflows can use it.
 *
 * ### Scoping to a repository
 * **Example:** Configure a workflow secret
 * ```typescript
 * yield* Depot.CI.Secret("AppToken", {
 *   name: "NPM_TOKEN",
 *   variantName: "app",
 *   value: yield* Config.Redacted("NPM_TOKEN"),
 *   attributes: [{ key: "repository", value: "owner/app" }],
 * });
 * ```
 *
 * @resource
 * @product CI
 */
export const Secret = Resource<Secret>("Depot.CI.Secret");

export const SecretProvider = () =>
  Provider.effect(
    Secret,
    Effect.gen(function* () {
      const get = yield* Api.getSecret;
      const getVariant = yield* Api.getSecretVariant;
      const create = yield* Api.createSecretVariant;
      const updateMetadata = yield* Api.updateSecretVariantMetadata;
      const updateValue = yield* Api.updateSecretVariantValue;
      const remove = yield* Api.deleteSecretVariant;
      const byId = (id: string) =>
        getVariant({ id }).pipe(
          Effect.map(({ variant }) => variant),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );
      const find = ({ name, variantName }: SecretLookup) =>
        get({ name }).pipe(
          Effect.map((response) =>
            response.secret?.variants.find((variant) => variant.name === variantName),
          ),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );

      return {
        stables: ["id", "secretId"],
        lookup: find,
        diff: Effect.fn(function* ({ olds, news }) {
          if (
            isResolved(news) &&
            (news.name !== olds.name || news.variantName !== olds.variantName)
          ) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) return yield* byId(output.id);
          const variant = yield* find(olds);
          return variant && variant.id !== previous?.id ? Unowned(variant) : variant;
        }),
        reconcile: Effect.fn(function* ({ news, olds, output }) {
          const metadata = {
            description: news.description ?? "",
            attributes: news.attributes ?? [],
          };
          const current = output && (yield* byId(output.id));
          if (!current) {
            const response = yield* create({
              secretName: news.name,
              variantName: news.variantName,
              value: news.value,
              ...metadata,
            });
            return yield* requireResource(response.variant, "CreateSecretVariant");
          }
          const response = yield* updateMetadata({
            variantId: current.id,
            name: news.variantName,
            ...metadata,
          });
          const variant = yield* requireResource(response.variant, "UpdateSecretVariantMetadata");
          if (Equal.equals(news.value, olds?.value)) return variant;
          const updated = yield* updateValue({ variantId: current.id, value: news.value });
          return yield* requireResource(updated.variant, "UpdateSecretVariantValue");
        }),
        delete: ({ output }) =>
          remove({ variantId: output.id }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );
