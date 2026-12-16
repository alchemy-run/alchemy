import { createHash } from "node:crypto";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { syncGrants, type Grantee } from "./internal/Access.ts";
import { readAllContent } from "./internal/Content.ts";
import { sqlString } from "./internal/Sql.ts";
import type { Providers } from "./Providers.ts";

/** A title is held by several Dives, or a Dive vanished right after its create. */
export class DiveUnavailable extends Data.TaggedError("DiveUnavailable")<{
  readonly title: string;
  readonly message: string;
}> {}

/**
 * Review status of a Dive. `draft` is a new Dive's status; `ready` and
 * `endorsed` mark a version as reviewed; `archived` hides the Dive from
 * listings while it stays readable by id.
 */
export type DiveStatus = "draft" | "ready" | "endorsed" | "archived";

export interface DiveProps {
  /**
   * Title of the Dive. Titles are not unique in MotherDuck. Changing it
   * renames the same Dive.
   */
  title: string;
  /**
   * Short description of the Dive. MotherDuck cannot clear a description:
   * leaving it out later keeps the stored one.
   */
  description?: string;
  /**
   * Source of the Dive: a JSX/React component with a default export. A
   * change publishes a new version.
   */
  content: string;
  /**
   * Review status of the current version. Publishing new content moves the
   * status to the new version. Without `status`, Alchemy leaves the status
   * alone.
   */
  status?: DiveStatus;
  /**
   * Who may open the Dive, besides its owner. The list is exact: a grantee
   * MotherDuck reports that is not listed is revoked, and `[]` revokes
   * everyone. Without `grants`, Alchemy leaves access alone.
   *
   * Opening a Dive does not give access to the data it queries; share that
   * separately.
   */
  grants?: Grantee[];
}

export interface DiveAttributes {
  /** UUID of the Dive. */
  id: string;
  /** Title of the Dive. */
  title: string;
  /** Description of the Dive, when it has one. */
  description: string | undefined;
  /** Number of the latest version. Versions start at 1; each content change adds one. */
  currentVersion: number;
  /** Review status of the Dive. */
  status: DiveStatus;
  /** Username of the Dive's owner. */
  ownerName: string | undefined;
  /**
   * Link to the Dive in the MotherDuck app. MotherDuck returns it only when
   * a Dive is created or renamed, so an adopted Dive has none until then.
   */
  url: string | undefined;
  /**
   * SHA-256 of the `content` last published from this resource, and of the
   * source MotherDuck stored for it. MotherDuck may rewrite a source it
   * stores (it adds `REQUIRED_DATABASES` when a Dive queries a database and
   * declares none), so a deploy publishes a version only when the declared
   * content changed or the stored source was edited elsewhere.
   */
  contentHash: string | undefined;
  /** See {@link DiveAttributes.contentHash}. */
  storedHash: string | undefined;
}

/** What a Dive's attributes remember about its content. */
type ContentHashes = Pick<DiveAttributes, "contentHash" | "storedHash">;

const NO_HASHES: ContentHashes = { contentHash: undefined, storedHash: undefined };

const sha256 = (text: string) => Effect.sync(() => createHash("sha256").update(text).digest("hex"));

export type Dive = Resource<"MotherDuck.Dive", DiveProps, DiveAttributes, never, Providers>;

/**
 * A MotherDuck Dive: a data app, written as a React component, that lives
 * in MotherDuck and queries it live. The Dive belongs to the user of the
 * deploying token.
 *
 * Alchemy tracks a Dive by its id. A `title` change renames it, a `content`
 * change publishes a new version, and neither replaces it.
 * @see https://motherduck.com/docs/key-tasks/ai-and-motherduck/dives/
 *
 * ### Creating a Dive
 * **Example:** A Dive from an inline component
 * ```typescript
 * const dive = yield* MotherDuck.Dive("Revenue", {
 *   title: "Revenue by month",
 *   description: "Monthly revenue from the orders table",
 *   content: `
 *     export default function Dive() {
 *       return <h1>Revenue by month</h1>;
 *     }
 *   `,
 * });
 * ```
 *
 * **Example:** A Dive from a file
 * ```typescript
 * const fs = yield* FileSystem.FileSystem;
 * const dive = yield* MotherDuck.Dive("Revenue", {
 *   title: "Revenue by month",
 *   content: yield* fs.readFileString("./dives/revenue.jsx"),
 * });
 * ```
 *
 * ### Sharing a Dive
 * `grants` is the exact list of who may open the Dive.
 *
 * **Example:** Share with the whole organization
 * ```typescript
 * yield* MotherDuck.Dive("Revenue", {
 *   title: "Revenue by month",
 *   content,
 *   grants: [{ type: "organization" }],
 * });
 * ```
 *
 * **Example:** Share with a role and one user
 * ```typescript
 * yield* MotherDuck.Dive("Revenue", {
 *   title: "Revenue by month",
 *   content,
 *   grants: [
 *     { type: "role", name: "admin" },
 *     { type: "user", name: "ada" },
 *   ],
 * });
 * ```
 *
 * ### Marking a Dive as reviewed
 * **Example:** Endorse the current version
 * ```typescript
 * yield* MotherDuck.Dive("Revenue", {
 *   title: "Revenue by month",
 *   content,
 *   status: "endorsed",
 * });
 * ```
 *
 * ### Deleting a Dive
 * A Dive is retained by default: `alchemy destroy` and removing the
 * resource stop tracking it and leave it in MotherDuck. Opt into deletion
 * with `RemovalPolicy.destroy()`.
 *
 * **Example:** A Dive that outlives the stack (the default)
 * ```typescript
 * yield* MotherDuck.Dive("Revenue", { title: "Revenue by month", content });
 * ```
 *
 * **Example:** A Dive deleted with the stack
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * yield* MotherDuck.Dive("Preview", {
 *   title: "Preview",
 *   content,
 * }).pipe(RemovalPolicy.destroy());
 * ```
 *
 * ### Declaring a Dive that already exists
 * MotherDuck has no tags and Dive titles are not unique, so Alchemy can't
 * tell who created a Dive. When the deploying user already owns one Dive
 * with the declared `title`, including one a previous destroy left behind,
 * it is only taken over with `--adopt` or `adopt(true)`. Several Dives
 * with that title fail the deploy.
 *
 * **Example:** Take over an existing Dive
 * ```typescript
 * yield* MotherDuck.Dive("Revenue", {
 *   title: "Revenue by month",
 *   content,
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Dive
 */
export const Dive = Resource<Dive>("MotherDuck.Dive", { defaultRemovalPolicy: "retain" });

const STATUSES: ReadonlyArray<DiveStatus> = ["draft", "ready", "endorsed", "archived"];

/** A Dive as `readDive` and `listDives` return it, once it is known to have an id. */
type Stored = (Mcp.ReadDiveResponseDive | Mcp.ListDivesResponseDivesItem) & { id: string };

/**
 * MotherDuck marks every member of a result optional. A Dive that comes
 * back without an id can't be tracked, so it fails here instead.
 */
const identified = <D extends { id?: string | undefined }>(dive: D | undefined, title: string) =>
  dive?.id === undefined
    ? Effect.fail(
        new DiveUnavailable({
          title,
          message: `MotherDuck returned Dive "${title}" without an id`,
        }),
      )
    : Effect.succeed({ ...dive, id: dive.id });

const toAttributes = (
  dive: Stored,
  title: string,
  url: string | undefined,
  hashes: ContentHashes,
): DiveAttributes => ({
  id: dive.id,
  title: dive.title ?? title,
  description: dive.description ?? undefined,
  currentVersion: dive.current_version ?? 1,
  status: STATUSES.find((status) => status === dive.status) ?? "draft",
  ownerName: dive.owner_name,
  url,
  ...hashes,
});

/** The Dive with its whole source, or `undefined` when it is gone. */
const observe = (id: string, title: string) =>
  readAllContent(
    (content_offset) => Mcp.readDive({ id, content_offset }),
    ({ dive }) => ({ content: dive?.content, window: dive?.content_read }),
  ).pipe(
    Effect.flatMap(({ first, content }) =>
      Effect.map(identified(first.dive, title), (dive) => ({ dive, content })),
    ),
    Effect.catchTag("DiveNotFound", () => Effect.undefined),
  );

export const DiveProvider = () =>
  Provider.succeed(Dive, {
    stables: ["id"],
    // No `list`: nothing marks a Dive as made by Alchemy, so listing would
    // hand every Dive the user owns to an account-wide teardown.
    read: Effect.fn(function* ({ olds, output }) {
      if (output !== undefined) {
        const found = yield* Mcp.readDive({ id: output.id, content_limit: 1 }).pipe(
          Effect.catchTag("DiveNotFound", () => Effect.undefined),
        );
        return (
          found &&
          toAttributes(yield* identified(found.dive, output.title), output.title, output.url, {
            contentHash: output.contentHash,
            storedHash: output.storedHash,
          })
        );
      }
      // No state: a Dive the user already owns under this title may be
      // anyone's work, so taking it over needs `--adopt`.
      // ponytail: one page of 100 keyword matches; page MD_LIST_DIVES if a title ever has more.
      const { dives } = yield* Mcp.listDives({
        keywords: olds.title,
        include_archived: true,
        limit: 100,
      });
      const [match, ...others] = (dives ?? []).filter((dive) => dive.title === olds.title);
      if (match === undefined) return undefined;
      if (others.length > 0) {
        return yield* new DiveUnavailable({
          title: olds.title,
          message: `${others.length + 1} MotherDuck Dives are titled "${olds.title}"; rename or delete the others, or give this one another title`,
        });
      }
      return Unowned(
        toAttributes(yield* identified(match, olds.title), olds.title, undefined, NO_HASHES),
      );
    }),
    reconcile: Effect.fn(function* ({ news, output, session }) {
      // Observe: a Dive has no natural key, so the id in state is its identity.
      let observed = output ? yield* observe(output.id, news.title) : undefined;
      let url = output?.url;
      let created = false;

      // Ensure
      if (!observed) {
        yield* session.note(`Creating Dive "${news.title}"...`);
        const saved = yield* Mcp.saveDive({
          title: news.title,
          description: news.description,
          content: news.content,
        });
        const dive = yield* identified(saved.dive, news.title);
        created = true;
        url = saved.dive_app_url;
        observed = yield* observe(dive.id, news.title);
        if (!observed) {
          return yield* new DiveUnavailable({
            title: news.title,
            message: `MotherDuck Dive ${dive.id} vanished after create`,
          });
        }
      }
      const id = observed.dive.id;

      // Sync content. Every content update publishes a version, even an
      // identical one, so it is sent only when the stored source differs.
      // MotherDuck may rewrite what it stores, so the stored source is in
      // sync when it equals the declared content, or when it is still what
      // MotherDuck stored for this same content the last time it was sent.
      const contentHash = yield* sha256(news.content);
      const inSync =
        created ||
        observed.content === news.content ||
        (output?.contentHash === contentHash &&
          output.storedHash === (yield* sha256(observed.content)));
      const published = !inSync;
      if (published) {
        yield* session.note(`Publishing a new version of Dive "${news.title}"...`);
        yield* Mcp.updateDive({ id, content: news.content });
      }

      // Sync metadata. An update keeps a field left out, so both are sent.
      if (
        observed.dive.title !== news.title ||
        (news.description !== undefined && news.description !== observed.dive.description)
      ) {
        const renamed = yield* Mcp.updateDive({
          id,
          title: news.title,
          description: news.description,
        });
        url = renamed.dive_app_url ?? url;
      }

      // Sync status. No tool sets it; the MD_UPDATE_DIVE_STATUS table
      // function does, and stamps the status on the current version.
      const stamped = observed.dive.status_applies_to_version;
      if (
        news.status !== undefined &&
        (news.status !== observed.dive.status ||
          published ||
          (stamped != null && stamped !== observed.dive.current_version))
      ) {
        yield* Mcp.queryRw({
          sql: `select status from MD_UPDATE_DIVE_STATUS(id=${sqlString(id)}, status=${sqlString(news.status)})`,
        });
      }

      // Sync grants against the observed grantees.
      if (news.grants !== undefined) yield* syncGrants("dive", id, news.grants);

      // Return what MotherDuck now stores.
      const stored = yield* observe(id, news.title);
      if (!stored) {
        return yield* new DiveUnavailable({
          title: news.title,
          message: `MotherDuck Dive ${id} vanished during deploy`,
        });
      }
      return toAttributes(stored.dive, news.title, url, {
        contentHash,
        storedHash: yield* sha256(stored.content),
      });
    }),
    // Reached only with `RemovalPolicy.destroy()`: a Dive is retained by default.
    delete: Effect.fn(function* ({ output }) {
      yield* Mcp.deleteDive({ id: output.id }).pipe(
        Effect.catchTag("DiveNotFound", () => Effect.void),
      );
    }),
  });
