import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { observedTags, syncTags } from "./common.ts";

export interface LookupProps {
  /**
   * Name of the lookup table, as telemetry queries refer to it. Unique
   * within the account and Region. Changing the name replaces the table —
   * the API has no rename operation.
   * @default a generated physical name
   */
  lookupName?: string;
  /**
   * A human-readable description of the lookup table.
   */
  description?: string;
  /**
   * The table's content as CSV: a header row naming the columns, then one
   * line per row. Every column is stored as a string. Changing the content
   * replaces every row.
   */
  body: string | Redacted.Redacted<string>;
  /**
   * ARN of a customer managed KMS key that encrypts the table's content.
   * @default an AWS owned key
   */
  kmsKeyArn?: string;
  /**
   * Tags to apply to the lookup table. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Lookup extends Resource<
  "AWS.CloudWatchOmni.Lookup",
  LookupProps,
  {
    /**
     * Service-generated ID of the lookup table, the last segment of its ARN.
     */
    lookupId: string;
    /**
     * Name of the lookup table.
     */
    lookupName: string;
    /**
     * ARN of the lookup table.
     */
    lookupArn: string;
    /**
     * Column names, from the header row of the CSV content.
     */
    columns: string[];
    /**
     * Number of rows in the table.
     */
    rowCount: number;
  },
  never,
  Providers,
  LookupLookup
> {}

/**
 * Props for {@link Lookup.lookup}: find a lookup table this stack doesn't
 * manage, in the ambient account and region.
 */
export interface LookupLookup {
  /** The name of the existing lookup table. */
  lookupName: string;
}

/**
 * A CloudWatch Omni lookup table: a named set of rows, loaded from CSV, that
 * telemetry queries can join against.
 *
 * ### Creating Lookup Tables
 * **Example:** A lookup table from inline CSV
 * ```typescript
 * import * as CloudWatchOmni from "@alchemy.run/aws/CloudWatchOmni";
 *
 * const owners = yield* CloudWatchOmni.Lookup("ServiceOwners", {
 *   description: "Which team owns each service",
 *   body: ["service,team", "checkout,payments", "search,discovery"].join("\n"),
 * });
 * ```
 *
 * **Example:** Encrypt the content with your own KMS key
 * ```typescript
 * const key = yield* AWS.KMS.Key("LookupKey", {});
 *
 * const owners = yield* CloudWatchOmni.Lookup("ServiceOwners", {
 *   body: "service,team\ncheckout,payments\n",
 *   kmsKeyArn: key.keyArn,
 * });
 * ```
 *
 * ### Reading a Lookup Table at Runtime
 * **Example:** Read the table's CSV from a Lambda function
 * ```typescript
 * // init — bind the operation to the lookup table
 * const getLookupData = yield* CloudWatchOmni.GetLookupData(owners);
 *
 * // runtime — the table's ARN is injected automatically
 * const { rows } = yield* getLookupData();
 * ```
 *
 * ### Looking up an existing lookup table
 * `Lookup.lookup` references a lookup table Alchemy doesn't manage (created
 * in the console or by another stack), found by `lookupName`. It is read
 * during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing lookup table
 * ```typescript
 * const existing = AWS.CloudWatchOmni.Lookup.lookup({ lookupName: "service_owners" });
 * ```
 *
 * @resource
 */
export const Lookup = Resource<Lookup>("AWS.CloudWatchOmni.Lookup");

const text = (value: string | Redacted.Redacted<string>): string =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/** Compare CSV content ignoring line-ending and trailing-newline differences. */
const sameCsv = (a: string, b: string) =>
  a.replaceAll("\r\n", "\n").trimEnd() === b.replaceAll("\r\n", "\n").trimEnd();

export const LookupProvider = () =>
  Provider.effect(
    Lookup,
    Effect.gen(function* () {
      const createLookupName = Effect.fn(function* (
        id: string,
        props: Pick<LookupProps, "lookupName">,
      ) {
        return (
          props.lookupName ??
          (yield* createPhysicalName({
            id,
            maxLength: 64,
            delimiter: "_",
            lowercase: true,
          })).replaceAll("-", "_")
        );
      });

      // GetLookup only takes the table's id or ARN, so a table is found by
      // name through the account's listing.
      const findByName = (lookupName: string) =>
        omni.listLookups.items({}).pipe(
          Stream.filter((summary) => summary.name === lookupName),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      // Operations take the table's id, the last segment of its ARN.
      const idOf = (lookupArn: string) => lookupArn.slice(lookupArn.lastIndexOf("/") + 1);

      const getLookup = (lookupArn: string) =>
        omni
          .getLookup({ identifier: idOf(lookupArn) })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));

      const observe = Effect.fn(function* (lookupName: string, lookupArn: string | undefined) {
        const arn = lookupArn ?? (yield* findByName(lookupName))?.arn;
        return arn === undefined ? undefined : yield* getLookup(arn);
      });

      const attributes = (lookup: omni.GetLookupResponse) => ({
        lookupId: idOf(lookup.arn),
        lookupName: lookup.name,
        lookupArn: lookup.arn,
        columns: lookup.columns,
        rowCount: lookup.rowCount,
      });

      return Lookup.Provider.of({
        stables: ["lookupId", "lookupName", "lookupArn"],
        list: () =>
          omni.listLookups.items({}).pipe(
            Stream.map((summary) => ({
              lookupId: idOf(summary.arn),
              lookupName: summary.name,
              lookupArn: summary.arn,
              columns: summary.columns,
              rowCount: summary.rowCount,
            })),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        lookup: Effect.fn(function* ({ lookupName }) {
          const found = yield* observe(lookupName, undefined);
          return found === undefined ? undefined : attributes(found);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const lookupName = output?.lookupName ?? (yield* createLookupName(id, olds ?? {}));
          const found = yield* observe(lookupName, output?.lookupArn);
          if (found === undefined) return undefined;
          const attrs = attributes(found);
          const tags = yield* observedTags(found.arn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ id, news, olds }) {
          if (!isResolved(news)) return undefined;
          const oldName = yield* createLookupName(id, olds ?? {});
          const newName = yield* createLookupName(id, news);
          if (oldName !== newName) {
            return { action: "replace" } as const;
          }
          // fall through: engine default update logic for mutable fields
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const lookupName = output?.lookupName ?? (yield* createLookupName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };
          const body = text(news.body);

          // 1. OBSERVE — `output` only caches the ARN; the table may be gone.
          let live = yield* observe(lookupName, output?.lookupArn);

          if (live === undefined) {
            // 2. ENSURE — a concurrent create surfaces as ConflictException;
            //    re-observe by name and fall through to sync.
            const created = yield* omni
              .createLookup({
                name: lookupName,
                description: news.description,
                body: Redacted.make(body),
                kmsKeyArn: news.kmsKeyArn,
                tags: desiredTags,
              })
              .pipe(Effect.catchTag("ConflictException", () => Effect.undefined));
            live = yield* observe(lookupName, created?.arn);
            if (live === undefined) {
              return yield* new omni.ResourceNotFoundException({
                message: `lookup table '${lookupName}' was not found after it was created`,
              });
            }
          }

          // 3. SYNC — description, key and content, each against observed
          //    state. UpdateLookup changes only the fields it is given.
          const observedBody = yield* omni
            .getLookupData({ identifier: idOf(live.arn) })
            .pipe(Effect.map((data) => text(data.rows)));
          const bodyChanged = !sameCsv(observedBody, body);
          const descriptionChanged = (live.description ?? "") !== (news.description ?? "");
          const keyChanged = news.kmsKeyArn !== undefined && live.kmsKeyArn !== news.kmsKeyArn;
          if (bodyChanged || descriptionChanged || keyChanged) {
            yield* omni.updateLookup({
              identifier: idOf(live.arn),
              description: descriptionChanged ? (news.description ?? "") : undefined,
              body: bodyChanged ? Redacted.make(body) : undefined,
              kmsKeyArn: keyChanged ? news.kmsKeyArn : undefined,
            });
            live = (yield* getLookup(live.arn)) ?? live;
          }

          // 3b. SYNC TAGS — against observed cloud tags, so adoption converges.
          yield* syncTags(live.arn, desiredTags);

          yield* session.note(lookupName);
          return attributes(live);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* omni
            .deleteLookup({ identifier: idOf(output.lookupArn) })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
        }),
      });
    }),
  );
