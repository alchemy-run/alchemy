import * as Api from "@distilled.cloud/depot/ci-secrets";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { ProviderConflict, requireResource } from "../internal.ts";
import { sameSelectors } from "../internal/ci-variants.ts";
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
  /**
   * Variant selectors, such as a repository, environment, branch, or workflow.
   * Changing selectors replaces the variant so its new value and audience take effect together.
   */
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
      const variantsByName = (name: string) =>
        get({ name }).pipe(
          Effect.map(({ secret }) => secret?.variants ?? []),
          Effect.catchTag("DepotNotFound", () => Effect.succeed([])),
        );
      const find = ({ name, variantName }: SecretLookup) =>
        variantsByName(name).pipe(
          Effect.map((variants) => variants.find(({ name }) => name === variantName)),
        );

      return {
        stables: ["id", "secretId"],
        replacementIdentity: "id",
        lookup: find,
        diff: Effect.fn(function* ({ olds, news, output }) {
          if (!("name" in news) || !isResolved(news.name))
            return { action: "replace", deleteFirst: true } as const;
          if (news.name !== olds.name) return { action: "replace" } as const;
          if (
            !isResolved(news.attributes) ||
            !sameSelectors(output?.attributes ?? olds.attributes, news.attributes)
          ) {
            return {
              action: "replace",
              // Distinct variant names and selectors can coexist under one secret.
              deleteFirst:
                !isResolved(news.variantName) ||
                news.variantName === (output?.name ?? olds.variantName),
            } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output, previous, deleteFirst }) {
          if (output) return yield* byId(output.id);
          const variants = yield* variantsByName(olds.name);
          const matching = variants.filter(
            (variant) =>
              variant.name === olds.variantName ||
              sameSelectors(variant.attributes, olds.attributes),
          );
          if (matching.length > 1)
            return yield* new ProviderConflict({
              resource: "CI secret variant",
              reason:
                "The requested variant name and selectors identify different variants of the Depot CI secret.",
            });
          const variant = matching[0];
          if (!variant) return;

          const selectorsMatch = sameSelectors(variant.attributes, olds.attributes);
          if (variant.id === previous?.id) {
            if (deleteFirst && !selectorsMatch) return variant;
            return yield* new ProviderConflict({
              resource: "CI secret variant",
              reason:
                "The replacement resolves to the current Depot CI secret variant. Deploy again once its identity inputs have resolved.",
            });
          }
          if (deleteFirst)
            return yield* new ProviderConflict({
              resource: "CI secret variant",
              reason:
                "The Depot CI secret variant already exists at the replacement destination. Deploy again with resolved identity inputs to adopt it.",
            });
          if (deleteFirst === false && !selectorsMatch)
            return yield* new ProviderConflict({
              resource: "CI secret variant",
              reason:
                "The Depot CI secret variant at the replacement destination uses different selectors. Use matching selectors or choose a different variant.",
            });
          return Unowned(variant);
        }),
        reconcile: Effect.fn(function* ({ news, olds, output }) {
          if (olds && olds.name !== news.name)
            return yield* new ProviderConflict({
              resource: "CI secret variant",
              reason:
                "The Depot CI secret name changed during an update. Deploy again to replace the variant.",
            });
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
          // Publishing a new audience separately from the value could expose
          // either value to the wrong workflows. Selector changes replace the variant.
          if (!sameSelectors(current.attributes, news.attributes))
            return yield* new ProviderConflict({
              resource: "CI secret variant",
              reason:
                "The Depot CI secret selectors changed. Refresh its state before rotating the value.",
            });
          // The value is write-only. Reapply it even when the last recorded
          // props match, since an interrupted write may have reached Depot.
          const updated = yield* updateValue({ variantId: current.id, value: news.value });
          const variant = yield* requireResource(updated.variant, "UpdateSecretVariantValue");
          if (
            variant.name === news.variantName &&
            (variant.description ?? "") === metadata.description
          )
            return variant;
          const response = yield* updateMetadata({
            variantId: current.id,
            name: news.variantName,
            ...metadata,
          });
          return yield* requireResource(response.variant, "UpdateSecretVariantMetadata");
        }),
        delete: ({ output }) =>
          remove({ variantId: output.id }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );
