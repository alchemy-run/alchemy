import * as workspaces from "@distilled.cloud/aws/workspaces";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { inRegion, regionOf } from "./internal.ts";

export interface AccountModelProps {
  /**
   * ID of a model from the supported model catalog, such as
   * `anthropic.claude-sonnet-5-5`. Changing it replaces the entry.
   */
  modelId: string;

  /**
   * AWS region whose model list to add the model to. Defaults to the stack's
   * region. Agentic WorkSpaces is not available in every region. Changing
   * the region replaces the entry.
   */
  region?: string;
}

export interface AccountModel extends Resource<
  "AWS.WorkSpaces.AccountModel",
  AccountModelProps,
  {
    /** The ID of the model. */
    modelId: string;
    /** The display name of the model, such as `Claude Sonnet 5.5`. */
    modelName: string | undefined;
    /** The region whose model list holds the model. */
    region: string;
  },
  never,
  Providers
> {}

/**
 * A model on the account's Agentic WorkSpaces model list: the models that
 * persona configurations and WorkSpaces in the account may use.
 *
 * The account must be set up first (see `AgenticAccountSetup`). An account
 * can list up to 25 models. Destroying the entry removes the model from the
 * list; persona configurations that name it keep the reference, but requests
 * to the model are blocked.
 *
 * ### Allowing a Model
 * **Example:** Allow one model
 * ```typescript
 * import * as WorkSpaces from "@alchemy.run/aws/WorkSpaces";
 *
 * const sonnet = yield* WorkSpaces.AccountModel("Sonnet", {
 *   modelId: "anthropic.claude-sonnet-5-5",
 * });
 * ```
 *
 * **Example:** Set the account up and allow a model in one stack
 * ```typescript
 * const setup = yield* WorkSpaces.AgenticAccountSetup("Agentic", {
 *   region: "us-east-2",
 * });
 *
 * // Passing `setup.region` makes the model wait for setup.
 * const sonnet = yield* WorkSpaces.AccountModel("Sonnet", {
 *   modelId: "anthropic.claude-sonnet-5-5",
 *   region: setup.region,
 * });
 * ```
 *
 * ### Using a Model in a Persona
 * **Example:** Give a persona's agents the model
 * ```typescript
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   modelIds: [sonnet.modelId],
 * });
 * ```
 *
 * @resource
 */
export const AccountModel = Resource<AccountModel>("AWS.WorkSpaces.AccountModel");

const toAttributes = (
  live: workspaces.AccountModel,
  region: string,
): AccountModel["Attributes"] => ({
  modelId: live.ModelId,
  modelName: live.Name,
  region,
});

/** Find a model on the account's model list. */
const findAccountModel = (modelId: string) =>
  workspaces.listAccountModels.items({}).pipe(
    Stream.filter((model) => model.ModelId === modelId),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
  );

export const AccountModelProvider = () =>
  Provider.effect(
    AccountModel,
    Effect.gen(function* () {
      return AccountModel.Provider.of({
        stables: ["modelId", "region"],

        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          return yield* workspaces.listAccountModels.items({}).pipe(
            Stream.map((live) => toAttributes(live, region)),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
          );
        }),

        // List entries carry no tags. One this stack has no record of was
        // added by someone else, and destroying it would take it from them.
        read: Effect.fn(function* ({ olds, output }) {
          const modelId = output?.modelId ?? olds?.modelId;
          if (modelId === undefined) return undefined;
          const region = yield* regionOf(output?.region ?? olds?.region);
          const live = yield* findAccountModel(modelId).pipe(inRegion(region));
          if (live === undefined) return undefined;
          const attrs = toAttributes(live, region);
          return output === undefined ? Unowned(attrs) : attrs;
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (
            news.modelId !== olds.modelId ||
            (yield* regionOf(news.region)) !== (yield* regionOf(olds.region))
          ) {
            return { action: "replace" } as const;
          }
        }),

        reconcile: Effect.fn(function* ({ news, output, session }) {
          const modelId = output?.modelId ?? news.modelId;
          const region = yield* regionOf(output?.region ?? news.region);

          return yield* inRegion(region)(
            Effect.gen(function* () {
              // OBSERVE
              let live = yield* findAccountModel(modelId);

              // ENSURE — the operation ignores a model already on the list.
              if (live === undefined) {
                yield* workspaces.associateAccountModels({ ModelIds: [modelId] });
                yield* session.note(`Added ${modelId} to the account's model list`);
                live = yield* findAccountModel(modelId);
              }

              return toAttributes(live ?? { ModelId: modelId, Status: "ASSOCIATED" }, region);
            }),
          );
        }),

        // The operation ignores a model that is not on the list.
        delete: Effect.fn(function* ({ output }) {
          yield* workspaces
            .disassociateAccountModels({ ModelIds: [output.modelId] })
            .pipe(inRegion(output.region));
        }),
      });
    }),
  );
