import { createHash } from "node:crypto";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { readAllContent } from "./internal/Content.ts";
import { sqlString } from "./internal/Sql.ts";
import type { Providers } from "./Providers.ts";

/** A title is held by several Guides, or a Guide vanished right after its create. */
export class GuideUnavailable extends Data.TaggedError("GuideUnavailable")<{
  readonly title: string;
  readonly message: string;
}> {}

/** An object a Guide explains. */
export interface GuideReference {
  /**
   * `catalog` for a database, schema, table, column, view or macro;
   * `dive`, `flight` or `guide` for one of those objects.
   */
  type: "catalog" | "dive" | "flight" | "guide";
  /**
   * `catalog` only: the database's MotherDuck url, such as `md:my_db` or a
   * `md:_share/...` url. The database must exist.
   */
  url?: string;
  /** `catalog` only: schema name. */
  schema?: string;
  /** `catalog` only: table name. Needs `schema`. */
  table?: string;
  /** `catalog` only: column name. Needs `table`. */
  column?: string;
  /** `catalog` only: view name. Needs `schema`; excludes `table` and `macro`. */
  view?: string;
  /** `catalog` only: macro name. Needs `schema`; excludes `table` and `view`. */
  macro?: string;
  /** `dive`, `flight` and `guide`: the id of the object. */
  uuid?: string;
  /** Why the Guide refers to this object. */
  description?: string;
}

export interface GuideProps {
  /**
   * Title of the Guide. Titles are not unique in MotherDuck. Changing it
   * renames the same Guide.
   */
  title: string;
  /**
   * The Guide's markdown body. A change publishes a new version.
   */
  content: string;
  /**
   * Slash-separated folder the Guide is listed under, such as
   * `revenue-billing` or `core/metrics`, with no leading or trailing slash.
   * Without it the Guide has no topic.
   */
  topic?: string;
  /**
   * One-line summary shown in the Guide index. Without it the Guide has no
   * description.
   */
  description?: string;
  /**
   * Who may read the Guide: `user` keeps it private to its owner,
   * `organization` shares it with every member of the organization. Every
   * deploy sets it back to the declared value.
   * @default "user"
   */
  access?: "user" | "organization";
  /**
   * The objects the Guide explains. A change publishes a new version.
   * @default []
   */
  references?: GuideReference[];
}

export interface GuideAttributes {
  /** UUID of the Guide. */
  id: string;
  /** Title of the Guide. */
  title: string;
  /** Topic the Guide is listed under, when it has one. */
  topic: string | undefined;
  /** Description of the Guide, when it has one. */
  description: string | undefined;
  /** Who may read the Guide: its owner (`user`) or the whole `organization`. */
  access: "user" | "organization";
  /**
   * Number of the latest version. Versions start at 1; every change of
   * `content` or `references` adds one.
   */
  currentVersion: number;
  /** Username of the Guide's owner. */
  ownerName: string | undefined;
}

export type Guide = Resource<"MotherDuck.Guide", GuideProps, GuideAttributes, never, Providers>;

/**
 * A MotherDuck Guide: a markdown document, stored in MotherDuck, that
 * agents read to learn how your data is meant to be used. The Guide belongs
 * to the user of the deploying token.
 *
 * Alchemy tracks a Guide by its id. A `title`, `topic` or `description`
 * change edits it in place, a `content` or `references` change publishes a
 * new version, and nothing replaces it.
 *
 * ### Creating a Guide
 * **Example:** A Guide from inline markdown
 * ```typescript
 * const guide = yield* MotherDuck.Guide("Revenue", {
 *   title: "How revenue is computed",
 *   topic: "core/metrics",
 *   description: "Definitions of MRR, ARR and NRR",
 *   content: "# Revenue\n\nMRR is the sum of `subscriptions.amount`...\n",
 * });
 * ```
 *
 * **Example:** A Guide from a file
 * ```typescript
 * const fs = yield* FileSystem.FileSystem;
 * const guide = yield* MotherDuck.Guide("Revenue", {
 *   title: "How revenue is computed",
 *   content: yield* fs.readFileString("./guides/revenue.md"),
 * });
 * ```
 *
 * ### Sharing a Guide
 * A Guide is private to its owner unless `access` is `organization`.
 * Alchemy reads the access back on every deploy and corrects it, so a
 * Guide shared, or unshared, by hand returns to what is declared.
 *
 * **Example:** Share with the whole organization
 * ```typescript
 * yield* MotherDuck.Guide("Revenue", {
 *   title: "How revenue is computed",
 *   content,
 *   access: "organization",
 * });
 * ```
 *
 * ### Linking a Guide to what it explains
 * **Example:** Refer to a table and a Dive
 * ```typescript
 * yield* MotherDuck.Guide("Revenue", {
 *   title: "How revenue is computed",
 *   content,
 *   references: [
 *     {
 *       type: "catalog",
 *       url: "md:analytics",
 *       schema: "main",
 *       table: "subscriptions",
 *       description: "MRR is computed over this table",
 *     },
 *     { type: "dive", uuid: dive.id },
 *   ],
 * });
 * ```
 *
 * ### Deleting a Guide
 * A Guide is retained by default: `alchemy destroy` and removing the
 * resource stop tracking it and leave it in MotherDuck. Opt into deletion
 * with `RemovalPolicy.destroy()`. A deleted Guide can no longer be read,
 * listed or restored; declaring it again creates a new Guide, with a new
 * id, under the same title.
 *
 * **Example:** A Guide that outlives the stack (the default)
 * ```typescript
 * yield* MotherDuck.Guide("Revenue", { title: "How revenue is computed", content });
 * ```
 *
 * **Example:** A Guide deleted with the stack
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * yield* MotherDuck.Guide("Preview", {
 *   title: "Preview",
 *   content,
 * }).pipe(RemovalPolicy.destroy());
 * ```
 *
 * ### Declaring a Guide that already exists
 * MotherDuck has no tags, so Alchemy marks each version it publishes with
 * an `external_id` naming the stack, stage and resource. A Guide a previous
 * destroy left behind carries that mark, and the next deploy of the same
 * resource finds it by its title and continues with it. A Guide with the
 * declared `title` that the deploying user owns and that lacks the mark is
 * only taken over with `--adopt` or `adopt(true)`; several such Guides fail
 * the deploy.
 *
 * **Example:** Take over a Guide written by hand
 * ```typescript
 * yield* MotherDuck.Guide("Revenue", {
 *   title: "How revenue is computed",
 *   content,
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Guide
 */
export const Guide = Resource<Guide>("MotherDuck.Guide", { defaultRemovalPolicy: "retain" });

/** `external_id` holds at most this many characters. */
const MAX_MARKER_LENGTH = 255;

/**
 * The `external_id` of every version this resource publishes. It names the
 * stack, stage and resource, and is hashed when that is too long to store.
 */
const ownershipMarker = Effect.fn(function* (fqn: string) {
  const stack = yield* Stack;
  const stage = yield* Stage;
  const marker = `alchemy:${stack.name}:${stage}:${fqn}`;
  if (marker.length <= MAX_MARKER_LENGTH) return marker;
  return `alchemy:${yield* Effect.sync(() => createHash("sha256").update(marker).digest("hex"))}`;
});

/** A Guide as `getGuide` returns it, once it is known to have an id. */
type Stored = Mcp.GetGuideResponse & { uuid: string };

/**
 * MotherDuck marks every member of a result optional. A Guide that comes
 * back without an id can't be tracked, so it fails here instead.
 */
const identified = (guide: Mcp.GetGuideResponse, title: string) =>
  guide.uuid === undefined
    ? Effect.fail(
        new GuideUnavailable({
          title,
          message: `MotherDuck returned Guide "${title}" without an id`,
        }),
      )
    : Effect.succeed({ ...guide, uuid: guide.uuid });

const toAttributes = (guide: Stored, title: string): GuideAttributes => ({
  id: guide.uuid,
  title: guide.title ?? title,
  topic: guide.topic ?? undefined,
  description: guide.description ?? undefined,
  access: guide.access === "organization" ? "organization" : "user",
  currentVersion: guide.version ?? 1,
  ownerName: guide.owner_name,
});

/**
 * The `external_id` of a Guide's current version. `getGuide` leaves it
 * out; the MD_GET_GUIDE table function returns it.
 */
const externalIdOf = (id: string) =>
  Mcp.queryRw({
    sql: `select version_external_id from MD_GET_GUIDE(id = ${sqlString(id)})`,
  }).pipe(Effect.map(({ rows }) => rows?.[0]?.[0]));

/** The Guide with its whole content and its marker, or `undefined` when it is gone. */
const observe = Effect.fn(function* (id: string, title: string) {
  const read = yield* readAllContent(
    (content_offset) => Mcp.getGuide({ uuid: id, content_offset }),
    (guide) => ({ content: guide.content, window: guide.content_read }),
  ).pipe(Effect.catchTag("GuideNotFound", () => Effect.undefined));
  if (!read) return undefined;
  return {
    guide: yield* identified(read.first, title),
    content: read.content,
    externalId: yield* externalIdOf(id),
  };
});

/** The ids of every Guide the caller can see, or only those with this title. */
const listIds = (title?: string) =>
  // The list tool walks one topic per call; the table function lists them all.
  // ponytail: one query result holds 2,000 rows; page with `offset` past that.
  Mcp.queryRw({
    sql: `select id from MD_LIST_GUIDES("limit" = 1000000)${title === undefined ? "" : ` where title = ${sqlString(title)}`}`,
  }).pipe(Effect.map(({ rows }) => (rows ?? []).map(([id]) => String(id))));

/** A Guide's cheap fields and marker, or `undefined` when it is gone. */
const peek = Effect.fn(function* (id: string) {
  const guide = yield* Mcp.getGuide({ uuid: id, content_limit: 1 }).pipe(
    Effect.catchTag("GuideNotFound", () => Effect.undefined),
  );
  return (
    guide && { guide: { ...guide, uuid: guide.uuid ?? id }, externalId: yield* externalIdOf(id) }
  );
});

/** A reference as one comparable string. MotherDuck returns `uuid` under a name per type. */
const referenceKey = (reference: Mcp.GetGuideResponseReferencesItem, target: string | undefined) =>
  JSON.stringify([
    reference.type,
    reference.url ?? null,
    reference.schema ?? null,
    reference.table ?? null,
    reference.column ?? null,
    reference.view ?? null,
    reference.macro ?? null,
    target?.toLowerCase() ?? null,
    reference.description ?? null,
  ]);

const sameReferences = (
  stored: ReadonlyArray<Mcp.GetGuideResponseReferencesItem>,
  desired: ReadonlyArray<GuideReference>,
) =>
  stored.length === desired.length &&
  stored
    .map((reference) =>
      referenceKey(reference, reference.guide_id ?? reference.dive_id ?? reference.flight_id),
    )
    .sort()
    .join("\n") ===
    desired
      .map((reference) => referenceKey(reference, reference.uuid))
      .sort()
      .join("\n");

export const GuideProvider = () =>
  Provider.succeed(Guide, {
    stables: ["id"],
    // Every Guide whose current version carries an Alchemy marker.
    list: Effect.fn(function* () {
      // ponytail: two calls per Guide in the organization; fine for hundreds.
      const ids = yield* listIds();
      const guides = yield* Effect.forEach(ids, peek, { concurrency: 5 });
      return guides.flatMap((found) =>
        found && typeof found.externalId === "string" && found.externalId.startsWith("alchemy:")
          ? [toAttributes(found.guide, found.guide.title ?? "")]
          : [],
      );
    }),
    // Access, and a version published by hand, change outside Alchemy
    // without any prop changing, so every plan reads them back; a
    // difference, or a Guide that is gone, is an update.
    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news) || output === undefined) return undefined;
      const stored = yield* Mcp.getGuide({ uuid: output.id, content_limit: 1 }).pipe(
        Effect.catchTag("GuideNotFound", () => Effect.undefined),
      );
      if (
        stored === undefined ||
        (stored.access ?? "user") !== (news.access ?? "user") ||
        stored.version !== output.currentVersion
      ) {
        return { action: "update" } as const;
      }
      return undefined;
    }),
    read: Effect.fn(function* ({ fqn, olds, output }) {
      if (output !== undefined) {
        const found = yield* Mcp.getGuide({ uuid: output.id, content_limit: 1 }).pipe(
          Effect.catchTag("GuideNotFound", () => Effect.undefined),
        );
        return found && toAttributes(yield* identified(found, output.title), output.title);
      }
      // No state: look among the Guides with this title for the one this
      // resource marked, such as one a destroy retained.
      const marker = yield* ownershipMarker(fqn);
      const titled = yield* listIds(olds.title);
      const peeked = yield* Effect.forEach(titled, peek, { concurrency: 5 });
      const candidates = peeked.filter((found) => found !== undefined);
      const several = (count: number, kind: string) =>
        new GuideUnavailable({
          title: olds.title,
          message: `${count} MotherDuck Guides titled "${olds.title}" ${kind}; rename or delete the others, or give this one another title`,
        });

      const ours = candidates.filter((found) => found.externalId === marker);
      if (ours.length > 1) return yield* several(ours.length, "carry this resource's marker");
      if (ours[0]) return toAttributes(ours[0].guide, olds.title);

      // Without the marker, a Guide the user owns under this title may be
      // anyone's work, so taking it over needs `--adopt`. Another user's
      // Guide can't be changed at all and is no candidate.
      const foreign = candidates.filter((found) => found.guide.is_owner);
      if (foreign.length > 1) return yield* several(foreign.length, "exist");
      return foreign[0] && Unowned(toAttributes(foreign[0].guide, olds.title));
    }),
    reconcile: Effect.fn(function* ({ fqn, news, output, session }) {
      const marker = yield* ownershipMarker(fqn);
      const references = news.references ?? [];
      const access = news.access ?? "user";

      // Observe: a Guide has no natural key, so the id in state is its identity.
      let observed = output ? yield* observe(output.id, news.title) : undefined;

      // Ensure
      if (!observed) {
        yield* session.note(`Creating Guide "${news.title}"...`);
        const created = yield* Mcp.createGuide({
          title: news.title,
          content: news.content,
          topic: news.topic,
          description: news.description,
          access,
          references,
          external_id: marker,
        });
        const id = created.guide?.id;
        observed = id === undefined ? undefined : yield* observe(id, news.title);
        if (!observed) {
          return yield* new GuideUnavailable({
            title: news.title,
            message: `MotherDuck Guide ${id ?? `"${news.title}"`} vanished after create`,
          });
        }
      }
      const { guide } = observed;
      const uuid = guide.uuid;

      // Sync the version. Every update appends one, even an identical one,
      // so it is sent only when something stored differs. The marker lives
      // on the version, so it is sent every time; a version published
      // outside Alchemy, or an adopted Guide, lacks it and gets one here.
      if (
        observed.content !== news.content ||
        !sameReferences(guide.references ?? [], references) ||
        observed.externalId !== marker
      ) {
        yield* session.note(`Publishing a new version of Guide "${news.title}"...`);
        yield* Mcp.updateGuide({ uuid, content: news.content, references, external_id: marker });
      }

      // Sync metadata. An update keeps a field left out, and an empty
      // string clears one, so all three are sent.
      if (
        guide.title !== news.title ||
        (guide.topic ?? "") !== (news.topic ?? "") ||
        (guide.description ?? "") !== (news.description ?? "")
      ) {
        yield* Mcp.updateGuideMetadata({
          uuid,
          title: news.title,
          topic: news.topic ?? "",
          description: news.description ?? "",
        });
      }

      // Sync access against what MotherDuck reports now, not what was last deployed.
      if ((guide.access ?? "user") !== access) {
        yield* session.note(
          access === "organization"
            ? `Sharing Guide "${news.title}" with the organization...`
            : `Making Guide "${news.title}" private...`,
        );
        yield* Mcp.setGuideAccess({ uuid, access });
      }

      // Return what MotherDuck now stores.
      return toAttributes(
        yield* identified(yield* Mcp.getGuide({ uuid, content_limit: 1 }), news.title),
        news.title,
      );
    }),
    // Reached only with `RemovalPolicy.destroy()`: a Guide is retained by default.
    delete: Effect.fn(function* ({ output }) {
      yield* Mcp.deleteGuide({ uuid: output.id }).pipe(
        Effect.catchTag("GuideNotFound", () => Effect.void),
      );
    }),
  });
