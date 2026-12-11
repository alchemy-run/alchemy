import * as Api from "@distilled.cloud/depot/code-rulesets";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { occupiedReplacement, physicalName, requireResource } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface RulesetProps {
  /** Depot Code repository ID. */
  repositoryId: string;
  /** Ruleset name. Defaults to a generated name. */
  name?: string;
  /** Whether Depot enforces the rules. */
  enforcement?: Api.RulesetEnforcement;
  /** Refs to which the rules apply. */
  target?: Api.RulesetTarget;
  /** Branch matching conditions. */
  conditions?: Api.RulesetConditions;
  /** Ruleset exceptions. */
  bypassActors?: Api.RulesetBypassActorList;
  /** One entry per rule type. */
  rules?: Api.RulesetRuleList;
}

export type RulesetLookup =
  | { repositoryId: string; rulesetId: string }
  | { repositoryId: string; name: string };

export type Ruleset = Resource<
  "Depot.Code.Ruleset",
  RulesetProps,
  { repositoryId: string; ruleset: Api.Ruleset; rulesetId: string },
  never,
  Providers,
  RulesetLookup
>;

/**
 * Branch rules for a Depot Code repository, including review and check requirements.
 *
 * ### Managing repository rules
 * **Example:** Save a ruleset in disabled mode before enabling it
 * ```typescript
 * yield* Depot.Code.Ruleset("Main", {
 *   repositoryId: repository.repositoryId,
 *   name: "Main branch",
 * });
 * ```
 *
 * @resource
 * @product Code
 */
export const Ruleset = Resource<Ruleset>("Depot.Code.Ruleset");

export const RulesetProvider = () =>
  Provider.effect(
    Ruleset,
    Effect.gen(function* () {
      const get = yield* Api.getRepositoryRuleset;
      const list = yield* Api.listRepositoryRulesets;
      const create = yield* Api.createRepositoryRuleset;
      const update = yield* Api.updateRepositoryRuleset;
      const remove = yield* Api.deleteRepositoryRuleset;
      const toAttrs = (repositoryId: string, ruleset: Api.Ruleset | undefined) =>
        ruleset?.id ? { repositoryId, ruleset, rulesetId: ruleset.id } : undefined;
      const find = (key: RulesetLookup) =>
        ("rulesetId" in key
          ? get({ repositoryId: key.repositoryId, rulesetId: key.rulesetId }).pipe(
              Effect.map(({ ruleset }) => ruleset),
            )
          : list({ repositoryId: key.repositoryId }).pipe(
              Effect.map(({ rulesets }) => rulesets.find((ruleset) => ruleset.name === key.name)),
            )
        ).pipe(
          Effect.map((ruleset) => toAttrs(key.repositoryId, ruleset)),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );
      return {
        stables: ["repositoryId", "rulesetId"],
        replacementIdentity: "rulesetId",
        lookup: find,
        diff: Effect.fn(function* ({ olds, news }) {
          if (!("repositoryId" in news) || !isResolved(news.repositoryId)) {
            // The output may resolve to the original repository. An explicit
            // ruleset name there could match the generation being replaced.
            return {
              action: "replace",
              deleteFirst: !("repositoryId" in news) || news.name !== undefined,
            } as const;
          }
          if (news.repositoryId !== olds.repositoryId)
            return { action: "replace", deleteFirst: false } as const;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous, deleteFirst }) {
          if (output) return yield* find(output);
          const name = olds.name ?? (yield* physicalName(id));
          const ruleset = yield* find({ repositoryId: olds.repositoryId, name });
          if (ruleset && olds.name !== undefined && ruleset.rulesetId !== previous?.rulesetId) {
            if (deleteFirst) return yield* occupiedReplacement("ruleset");
            return Unowned(ruleset);
          }
          return ruleset;
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const { repositoryId, ...settings } = news;
          const ruleset = { ...settings, name: settings.name ?? (yield* physicalName(id)) };
          const current = output && (yield* find(output));
          const response = current
            ? yield* update({ repositoryId, rulesetId: current.rulesetId, ruleset })
            : yield* create({ repositoryId, ruleset });
          return yield* requireResource(
            toAttrs(repositoryId, response.ruleset),
            current ? "UpdateRepositoryRuleset" : "CreateRepositoryRuleset",
          );
        }),
        delete: ({ output: { repositoryId, rulesetId } }) =>
          remove({ repositoryId, rulesetId }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );
