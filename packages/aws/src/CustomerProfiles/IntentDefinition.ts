import * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import { listDomainNames, readProfileTags, syncProfileTags } from "./internal.ts";

export interface IntentDefinitionProps {
  /**
   * Name of the Customer Profiles domain the definition belongs to. Changing
   * it replaces the definition.
   */
  domainName: string;

  /**
   * The intent domain the definition configures. A Customer Profiles domain
   * has one definition per intent domain. Changing it replaces the
   * definition.
   * @default "DEFAULT"
   */
  intentDomain?: customerProfiles.IntentDomain;

  /**
   * The intent types to configure, one entry per type, at least one. The list
   * is the whole definition: a type left out is no longer configured.
   * `AWS.CustomerProfiles.ListIntentTypes` returns the types an intent domain
   * offers.
   */
  intents: customerProfiles.IntentConfig[];

  /**
   * User tags to attach to the definition. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface IntentDefinition extends Resource<
  "AWS.CustomerProfiles.IntentDefinition",
  IntentDefinitionProps,
  {
    /** Name of the Customer Profiles domain the definition belongs to. */
    domainName: string;
    /** The intent domain the definition configures. */
    intentDomain: string;
    /** ARN of the intent definition. */
    intentDefinitionArn: string;
    /** The intent types the definition configures. */
    intents: customerProfiles.IntentConfig[];
  },
  never,
  Providers
> {}

/**
 * The intent definition of a Customer Profiles domain: which Predictive
 * Intent types are enabled. Predictive Intent reads a profile's recent web
 * clickstream activity and generates the enabled intents for it, such as how
 * price-driven the customer is or what they last searched for.
 *
 * ### Enabling Intents
 * **Example:** Enable Price Sensitivity
 * ```typescript
 * const domain = yield* AWS.CustomerProfiles.Domain("Customers");
 *
 * const intents = yield* AWS.CustomerProfiles.IntentDefinition("Intents", {
 *   domainName: domain.domainName,
 *   intents: [{ PriceSensitivityConfig: { Enabled: true } }],
 * });
 * ```
 *
 * **Example:** Enable Several Intent Types
 * ```typescript
 * yield* AWS.CustomerProfiles.IntentDefinition("Intents", {
 *   domainName: domain.domainName,
 *   intents: [
 *     { PriceSensitivityConfig: { Enabled: true } },
 *     { WebSessionSummaryConfig: { Enabled: true } },
 *     { UpgradeUpsellPropensityConfig: { Enabled: true } },
 *     { LastSearchIntentConfig: { Enabled: true } },
 *   ],
 *   tags: { team: "growth" },
 * });
 * ```
 *
 * **Example:** Turn One Type Off and Keep It Listed
 * ```typescript
 * yield* AWS.CustomerProfiles.IntentDefinition("Intents", {
 *   domainName: domain.domainName,
 *   intents: [
 *     { PriceSensitivityConfig: { Enabled: true } },
 *     { LastSearchIntentConfig: { Enabled: false } },
 *   ],
 * });
 * ```
 *
 * ### Reading Intents at Runtime
 * **Example:** Get a Profile's Intents from a Lambda Function
 * ```typescript
 * // init: grants profile:BatchGetIntentForProfile on the domain's intents
 * const getIntents = yield* AWS.CustomerProfiles.BatchGetIntentForProfile(domain);
 *
 * // runtime
 * const { Intents, Errors } = yield* getIntents({
 *   IntentDomain: "DEFAULT",
 *   Intents: ["PRICE_SENSITIVITY"],
 *   KeyName: "_profileId",
 *   KeyValues: [profileId],
 * });
 * ```
 *
 * @resource
 */
export const IntentDefinition = Resource<IntentDefinition>("AWS.CustomerProfiles.IntentDefinition");

/**
 * The API returns the configurations in its own order, so compare them as a
 * set of `type -> enabled` pairs.
 */
const fingerprint = (intents: readonly customerProfiles.IntentConfig[]) =>
  JSON.stringify(
    intents
      .flatMap((config) =>
        Object.entries(config).flatMap(([type, value]) =>
          value === undefined ? [] : [[type, value.Enabled] as const],
        ),
      )
      .sort(([a], [b]) => a.localeCompare(b)),
  );

export const IntentDefinitionProvider = () =>
  Provider.effect(
    IntentDefinition,
    Effect.gen(function* () {
      const arnOf = Effect.fn(function* (domainName: string, intentDomain: string) {
        const { partition, region, accountId } = yield* AWSEnvironment.current;
        return `arn:${partition}:profile:${region}:${accountId}:domains/${domainName}/intents/${intentDomain}`;
      });

      // A missing domain and a missing definition are both
      // ResourceNotFoundException.
      const observe = (domainName: string, intentDomain: string) =>
        customerProfiles
          .getIntentDefinition({ DomainName: domainName, IntentDomain: intentDomain })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));

      return IntentDefinition.Provider.of({
        stables: ["domainName", "intentDomain", "intentDefinitionArn"],
        // A domain has one definition per intent domain, and DEFAULT is the
        // only intent domain the service offers.
        list: () =>
          listDomainNames.pipe(
            Effect.flatMap((names) =>
              Effect.forEach(names, (domainName) =>
                observe(domainName, "DEFAULT").pipe(
                  Effect.flatMap((live) =>
                    live
                      ? Effect.map(arnOf(domainName, "DEFAULT"), (intentDefinitionArn) => ({
                          domainName,
                          intentDomain: "DEFAULT",
                          intentDefinitionArn,
                          intents: live.Intents,
                        }))
                      : Effect.undefined,
                  ),
                ),
              ),
            ),
            Effect.map((items) => items.filter((item) => item !== undefined)),
          ),
        read: Effect.fn(function* ({ id, olds, output }) {
          const domainName = output?.domainName ?? olds?.domainName;
          if (domainName === undefined) return undefined;
          const intentDomain = output?.intentDomain ?? olds?.intentDomain ?? "DEFAULT";
          const live = yield* observe(domainName, intentDomain);
          if (!live) return undefined;
          const intentDefinitionArn = yield* arnOf(domainName, intentDomain);
          const attrs = { domainName, intentDomain, intentDefinitionArn, intents: live.Intents };
          const tags = yield* readProfileTags(intentDefinitionArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (!isResolved(news)) return undefined;
          const oldDomainName = output?.domainName ?? olds.domainName;
          const oldIntentDomain = output?.intentDomain ?? olds.intentDomain ?? "DEFAULT";
          // The domain and the intent domain are the definition's identity.
          if (
            news.domainName !== oldDomainName ||
            (news.intentDomain ?? "DEFAULT") !== oldIntentDomain
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, session }) {
          const domainName = news.domainName;
          const intentDomain = news.intentDomain ?? "DEFAULT";
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };
          const intentDefinitionArn = yield* arnOf(domainName, intentDomain);

          // OBSERVE
          const live = yield* observe(domainName, intentDomain);

          // ENSURE + SYNC intents. PutIntentDefinition is an upsert that
          // replaces the whole set; tags it is sent apply only on creation.
          if (!live || fingerprint(live.Intents) !== fingerprint(news.intents)) {
            yield* customerProfiles.putIntentDefinition({
              DomainName: domainName,
              IntentDomain: intentDomain,
              Intents: news.intents,
              Tags: live ? undefined : desiredTags,
            });
          }

          // SYNC tags against the observed cloud tags.
          const observedTags = yield* readProfileTags(intentDefinitionArn);
          yield* syncProfileTags(intentDefinitionArn, observedTags, desiredTags);

          yield* session.note(intentDefinitionArn);
          return { domainName, intentDomain, intentDefinitionArn, intents: news.intents };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* customerProfiles
            .deleteIntentDefinition({
              DomainName: output.domainName,
              IntentDomain: output.intentDomain,
            })
            .pipe(
              Effect.asVoid,
              Effect.catchTag("ResourceNotFoundException", () => Effect.void),
            );
        }),
      });
    }),
  );
