import * as Api from "@distilled.cloud/depot/ci-variables";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { ProviderConflict, requireResource } from "../internal.ts";
import { sameSelectors } from "../internal/ci-variants.ts";
import type { Providers } from "../Providers.ts";

export interface VariableLookup {
  /** CI variable name used by workflows. */
  name: string;
  /** Name of this variant within the variable. */
  variantName: string;
}

export interface VariableProps extends VariableLookup {
  /** Value made available to workflows. */
  value: string;
  /** Description displayed by Depot. */
  description?: string;
  /** Variant selectors, such as a repository, environment, branch, or workflow. */
  attributes?: Api.Attribute[];
}

export type Variable = Resource<
  "Depot.CI.Variable",
  VariableProps,
  Api.VariableVariant,
  never,
  Providers,
  VariableLookup
>;

/**
 * A Depot CI variable variant. Attributes determine which workflows can use it.
 *
 * ### Scoping to a repository
 * **Example:** Configure a workflow variable
 * ```typescript
 * yield* Depot.CI.Variable("AppEnvironment", {
 *   name: "APP_ENV",
 *   variantName: "app",
 *   value: "production",
 *   attributes: [{ key: "repository", value: "owner/app" }],
 * });
 * ```
 *
 * @resource
 * @product CI
 */
export const Variable = Resource<Variable>("Depot.CI.Variable");

export const VariableProvider = () =>
  Provider.effect(
    Variable,
    Effect.gen(function* () {
      const get = yield* Api.getVariable;
      const getVariant = yield* Api.getVariableVariant;
      const create = yield* Api.createVariableVariant;
      const updateMetadata = yield* Api.updateVariableVariantMetadata;
      const updateValue = yield* Api.updateVariableVariantValue;
      const remove = yield* Api.deleteVariableVariant;
      const byId = (id: string) =>
        getVariant({ id }).pipe(
          Effect.map(({ variant }) => variant),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );
      const variantsByName = (name: string) =>
        get({ name }).pipe(
          Effect.map(({ variable }) => variable?.variants ?? []),
          Effect.catchTag("DepotNotFound", () => Effect.succeed([])),
        );
      const find = ({ name, variantName }: VariableLookup) =>
        variantsByName(name).pipe(
          Effect.map((variants) => variants.find(({ name }) => name === variantName)),
        );

      return {
        stables: ["id", "variableId"],
        replacementIdentity: "id",
        lookup: find,
        diff: Effect.fn(function* ({ olds, news }) {
          if (!("name" in news) || !isResolved(news.name) || news.name !== olds.name)
            return { action: "replace" } as const;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) return yield* byId(output.id);
          const variants = yield* variantsByName(olds.name);
          const matching = variants.filter(
            (variant) =>
              variant.name === olds.variantName ||
              sameSelectors(variant.attributes, olds.attributes),
          );
          if (matching.length > 1)
            return yield* new ProviderConflict({
              resource: "CI variable variant",
              reason:
                "The requested variant name and selectors identify different variants of the Depot CI variable.",
            });
          const variant = matching[0];
          if (!variant) return;
          if (variant.id === previous?.id)
            return yield* new ProviderConflict({
              resource: "CI variable variant",
              reason:
                "The replacement resolves to the current Depot CI variable variant. Deploy again once its name has resolved.",
            });
          return Unowned(variant);
        }),
        reconcile: Effect.fn(function* ({ news, olds, output }) {
          if (olds && olds.name !== news.name)
            return yield* new ProviderConflict({ resource: "CI variable variant" });
          const metadata = {
            description: news.description ?? "",
            attributes: news.attributes ?? [],
          };
          const current = output && (yield* byId(output.id));
          if (!current) {
            const response = yield* create({
              variableName: news.name,
              variantName: news.variantName,
              value: news.value,
              ...metadata,
            });
            return yield* requireResource(response.variant, "CreateVariableVariant");
          }
          const response = yield* updateMetadata({
            variantId: current.id,
            name: news.variantName,
            ...metadata,
          });
          const variant = yield* requireResource(response.variant, "UpdateVariableVariantMetadata");
          if (current.value === news.value) return variant;
          const updated = yield* updateValue({ variantId: current.id, value: news.value });
          return yield* requireResource(updated.variant, "UpdateVariableVariantValue");
        }),
        delete: ({ output }) =>
          remove({ variantId: output.id }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );
