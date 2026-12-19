import * as scripting from "@distilled.cloud/bunny/scripting";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { variableNamed } from "./internal.ts";

/** bunny.net stored an edge script variable and then didn't list it. */
export class VariableUnexpectedResponse extends Data.TaggedError("VariableUnexpectedResponse")<{
  readonly message: string;
}> {}

export interface VariableProps {
  /**
   * Id of the Edge Script the variable belongs to.
   *
   * Changing it replaces the variable.
   */
  scriptId: number;
  /**
   * Name the script reads the variable under (`process.env.<name>`).
   *
   * Changing it replaces the variable.
   */
  name: string;
  /** Value of the variable. Anyone with dashboard access can read it. */
  value: string;
  /**
   * Whether the dashboard marks the variable as required.
   * @default false
   */
  required?: boolean;
}

export interface VariableAttributes {
  /** Id of the Edge Script the variable belongs to. */
  scriptId: number;
  /** Numeric id of the variable. */
  variableId: number;
  /** Name of the variable. */
  name: string;
  /** Value of the variable. */
  value: string;
  /** Whether the variable is marked as required. */
  required: boolean;
}

export type Variable = Resource<
  "Bunny.Scripting.Variable",
  VariableProps,
  VariableAttributes,
  never,
  Providers
>;

/**
 * An environment variable on a bunny.net Edge Script that something else
 * manages: a script created in the dashboard, deployed from GitHub, or
 * owned by another stack. Its identity is the script and the name.
 *
 * Alchemy never publishes a release of a script it doesn't manage, so a
 * change reaches the running script when bunny.net refreshes it, within
 * about a minute, or at once with the script's next release.
 *
 * For a script this stack declares, set `env` on `Bunny.Scripting.EdgeScript`
 * instead: that script deletes every variable its `env` doesn't list,
 * including one declared here.
 *
 * :::caution
 * Changing `scriptId` or `name` replaces the variable: the script stops
 * receiving the old name once it is deleted.
 * :::
 * @see https://bunny.net/docs/scripting/environment-variables
 *
 * ### Setting a variable
 * **Example:** A variable on a script created in the dashboard
 * ```typescript
 * const origin = yield* Bunny.Scripting.Variable("OriginUrl", {
 *   scriptId: 12345,
 *   name: "ORIGIN_URL",
 *   value: "https://origin.example.com",
 * });
 * ```
 *
 * **Example:** A variable from another resource's output
 * ```typescript
 * const legacy = Bunny.Scripting.EdgeScript.lookup({ name: "legacy-api" });
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 *
 * yield* Bunny.Scripting.Variable("AssetsZone", {
 *   scriptId: legacy.scriptId,
 *   name: "STORAGE_ZONE",
 *   value: assets.name,
 *   required: true,
 * });
 * ```
 *
 * @resource
 * @product Edge Scripting
 */
export const Variable = Resource<Variable>("Bunny.Scripting.Variable");

export const VariableProvider = () =>
  Provider.effect(
    Variable,
    Effect.gen(function* () {
      const getScript = yield* scripting.getEdgeScript;
      const upsert = yield* scripting.upsertEdgeScriptVariable;
      const del = yield* scripting.deleteEdgeScriptVariable;

      // A script's variables come with the script; a missing script has none.
      const observe = (scriptId: number, name: string) =>
        getScript({ id: scriptId }).pipe(
          Effect.map((script) => variableNamed(script.EdgeScriptVariables, name)),
          Effect.catchTag("EdgeScriptNotFound", () => Effect.undefined),
        );

      const toAttrs = (
        scriptId: number,
        variable: scripting.EdgeScriptVariableModel,
        name: string,
      ) =>
        variable.Id === undefined
          ? Effect.fail(
              new VariableUnexpectedResponse({
                message: `bunny.net edge script variable "${name}" on script ${scriptId} has no id`,
              }),
            )
          : Effect.succeed({
              scriptId,
              variableId: variable.Id,
              name,
              value: variable.DefaultValue ?? "",
              required: variable.Required ?? false,
            } satisfies VariableAttributes);

      return {
        stables: ["scriptId", "name"],

        // Variables are deleted with their script, which its own list covers.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (news.scriptId !== output.scriptId || news.name !== output.name) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        // Owned through its script: the identity is (scriptId, name).
        read: Effect.fn(function* ({ olds, output }) {
          const scriptId = output?.scriptId ?? olds?.scriptId;
          const name = output?.name ?? olds?.name;
          if (scriptId === undefined || name === undefined) return undefined;
          const variable = yield* observe(scriptId, name);
          return variable ? yield* toAttrs(scriptId, variable, name) : undefined;
        }),

        reconcile: Effect.fn(function* ({ news }) {
          const required = news.required ?? false;
          const observed = yield* observe(news.scriptId, news.name);
          const inSync =
            observed !== undefined &&
            (observed.DefaultValue ?? "") === news.value &&
            (observed.Required ?? false) === required;
          if (observed && inSync) return yield* toAttrs(news.scriptId, observed, news.name);

          // The upsert is keyed by name. (`variables/add` is not: it stores a
          // second variable under a name the script already has.)
          yield* upsert({
            id: news.scriptId,
            Name: news.name,
            Required: required,
            DefaultValue: news.value,
          });
          // Updating an existing variable answers with no body: read it back.
          const stored = yield* observe(news.scriptId, news.name);
          if (!stored) {
            return yield* new VariableUnexpectedResponse({
              message: `bunny.net edge script ${news.scriptId} doesn't list variable "${news.name}" after storing it`,
            });
          }
          return yield* toAttrs(news.scriptId, stored, news.name);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.scriptId, variableId: output.variableId }).pipe(
            Effect.catchTag(
              ["EdgeScriptNotFound", "EdgeScriptVariableNotFound"],
              () => Effect.void,
            ),
          );
        }),
      };
    }),
  );
