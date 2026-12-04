import * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import { listDomainNames, syncProfileTags, tagsOf } from "./internal.ts";

export interface DomainProps {
  /**
   * Name of the domain. If omitted, a unique name is generated from the app,
   * stage, and logical ID. A domain can't be renamed, so changing the name
   * replaces the domain and deletes every profile in it.
   */
  domainName?: string;

  /**
   * How many days profiles and their objects are kept before they expire.
   * @default 365
   */
  defaultExpirationDays?: number;

  /**
   * ARN of the KMS key that encrypts the domain's data when an object type
   * doesn't name its own key. If omitted, the data is encrypted with a key
   * AWS owns.
   */
  defaultEncryptionKey?: string;

  /**
   * URL of the SQS queue that receives errors from ingesting data from
   * third-party applications. The queue's policy must let Customer Profiles
   * send messages to it.
   */
  deadLetterQueueUrl?: string;

  /**
   * User tags to attach to the domain. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Domain extends Resource<
  "AWS.CustomerProfiles.Domain",
  DomainProps,
  {
    /** Name of the domain. */
    domainName: string;
    /** ARN of the domain. */
    domainArn: string;
    /** How many days profiles and their objects are kept. */
    defaultExpirationDays: number;
  },
  never,
  Providers,
  DomainLookup
> {}

/**
 * Props for {@link Domain.lookup}: find a domain this stack doesn't manage, in
 * the ambient account and region.
 */
export interface DomainLookup {
  /** The name of the existing domain. */
  domainName: string;
}

/**
 * An Amazon Connect Customer Profiles domain: the container for customer
 * profiles, their object types, keys, and the intent definitions that turn on
 * Predictive Intent.
 *
 * ### Creating Domains
 * **Example:** Basic Domain
 * ```typescript
 * const domain = yield* AWS.CustomerProfiles.Domain("Customers");
 * ```
 *
 * **Example:** Keep Profiles for 30 Days
 * ```typescript
 * const domain = yield* AWS.CustomerProfiles.Domain("Customers", {
 *   defaultExpirationDays: 30,
 *   tags: { team: "growth" },
 * });
 * ```
 *
 * **Example:** Encrypt with Your Own Key
 * ```typescript
 * const key = yield* AWS.KMS.Key("CustomersKey");
 *
 * const domain = yield* AWS.CustomerProfiles.Domain("Customers", {
 *   defaultEncryptionKey: key.keyArn,
 * });
 * ```
 *
 * ### Predictive Intent
 * **Example:** Enable Intent Types on the Domain
 * ```typescript
 * yield* AWS.CustomerProfiles.IntentDefinition("Intents", {
 *   domainName: domain.domainName,
 *   intents: [{ PriceSensitivityConfig: { Enabled: true } }],
 * });
 * ```
 *
 * ### Looking up an existing domain
 * `Domain.lookup` references a domain Alchemy doesn't manage (created in the
 * console or by another stack), found by `domainName`. It is read during
 * plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing domain
 * ```typescript
 * const existing = AWS.CustomerProfiles.Domain.lookup({ domainName: "customers" });
 * ```
 *
 * @resource
 */
export const Domain = Resource<Domain>("AWS.CustomerProfiles.Domain");

const DEFAULT_EXPIRATION_DAYS = 365;

/** The names CreateDomain accepts. */
const DOMAIN_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export const DomainProvider = () =>
  Provider.effect(
    Domain,
    Effect.gen(function* () {
      // `props` may be undefined at runtime: every DomainProps field is
      // optional, so callers can omit the props object entirely.
      const createName = Effect.fn(function* (id: string, props: DomainProps | undefined) {
        return props?.domainName ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      const arnOf = Effect.fn(function* (domainName: string) {
        const { partition, region, accountId } = yield* AWSEnvironment.current;
        return `arn:${partition}:profile:${region}:${accountId}:domains/${domainName}`;
      });

      // The API rejects a name it could never have created with a
      // validation error, not a not-found. No such domain exists, so a
      // create that failed on its name can still be read and destroyed.
      const observe = (domainName: string) =>
        DOMAIN_NAME.test(domainName)
          ? customerProfiles
              .getDomain({ DomainName: domainName })
              .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined))
          : Effect.undefined;

      const attrsOf = Effect.fn(function* (live: customerProfiles.GetDomainResponse) {
        return {
          domainName: live.DomainName,
          domainArn: yield* arnOf(live.DomainName),
          defaultExpirationDays: live.DefaultExpirationDays ?? DEFAULT_EXPIRATION_DAYS,
        };
      });

      return Domain.Provider.of({
        stables: ["domainName", "domainArn"],
        list: () =>
          listDomainNames.pipe(
            Effect.flatMap((names) =>
              Effect.forEach(names, (name) =>
                observe(name).pipe(
                  Effect.flatMap((live) => (live ? attrsOf(live) : Effect.undefined)),
                ),
              ),
            ),
            Effect.map((items) => items.filter((item) => item !== undefined)),
          ),
        lookup: Effect.fn(function* ({ domainName }) {
          if (domainName === undefined) return undefined;
          const live = yield* observe(domainName);
          return live ? yield* attrsOf(live) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const domainName = output?.domainName ?? (yield* createName(id, olds));
          const live = yield* observe(domainName);
          if (!live) return undefined;
          const attrs = yield* attrsOf(live);
          return (yield* hasAlchemyTags(id, tagsOf(live.Tags))) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (!isResolved(news)) return undefined;
          const oldName = output?.domainName ?? (yield* createName(id, olds));
          const newName = news?.domainName ?? oldName;
          // A domain can't be renamed.
          if (oldName !== newName) return { action: "replace" } as const;
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const domainName = output?.domainName ?? (yield* createName(id, news));
          const expirationDays = news?.defaultExpirationDays ?? DEFAULT_EXPIRATION_DAYS;
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news?.tags, ...internalTags };

          // OBSERVE
          let live = yield* observe(domainName);

          // ENSURE
          if (!live) {
            yield* customerProfiles.createDomain({
              DomainName: domainName,
              DefaultExpirationDays: expirationDays,
              DefaultEncryptionKey: news?.defaultEncryptionKey,
              DeadLetterQueueUrl: news?.deadLetterQueueUrl,
              Tags: desiredTags,
            });
            live = yield* customerProfiles.getDomain({ DomainName: domainName });
          }

          // SYNC settings against the observed domain. UpdateDomain clears the
          // key or the queue when it is sent an empty string.
          const encryptionKey = news?.defaultEncryptionKey ?? "";
          const deadLetterQueueUrl = news?.deadLetterQueueUrl ?? "";
          if (
            (live.DefaultExpirationDays ?? DEFAULT_EXPIRATION_DAYS) !== expirationDays ||
            (live.DefaultEncryptionKey ?? "") !== encryptionKey ||
            (live.DeadLetterQueueUrl ?? "") !== deadLetterQueueUrl
          ) {
            yield* customerProfiles.updateDomain({
              DomainName: domainName,
              DefaultExpirationDays: expirationDays,
              DefaultEncryptionKey: encryptionKey,
              DeadLetterQueueUrl: deadLetterQueueUrl,
            });
          }

          // SYNC tags against the observed cloud tags.
          const domainArn = yield* arnOf(domainName);
          yield* syncProfileTags(domainArn, tagsOf(live.Tags), desiredTags);

          yield* session.note(domainName);
          return { domainName, domainArn, defaultExpirationDays: expirationDays };
        }),
        delete: Effect.fn(function* ({ output }) {
          if (!DOMAIN_NAME.test(output.domainName)) return;
          yield* customerProfiles.deleteDomain({ DomainName: output.domainName }).pipe(
            Effect.asVoid,
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
          );
        }),
      });
    }),
  );
