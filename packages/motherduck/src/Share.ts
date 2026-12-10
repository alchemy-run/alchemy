import * as Mcp from "@distilled.cloud/motherduck/mcp";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { rowsOf, sqlIdentifier, sqlPrincipal, sqlString } from "./internal/Sql.ts";
import type { Providers } from "./Providers.ts";

/** A share vanished right after its create or during an update. */
export class ShareUnavailable extends Data.TaggedError("ShareUnavailable")<{
  readonly share: string;
  readonly message: string;
}> {}

/** Share options MotherDuck would refuse, found before any statement runs. */
export class InvalidShare extends Data.TaggedError("InvalidShare")<{
  readonly message: string;
}> {}

/** The users and roles granted read access to a restricted share. */
export interface ShareGrants {
  /** Usernames of organization members, e.g. `jane_doe`. */
  users?: string[];
  /** Names of organization roles. */
  roles?: string[];
}

/**
 * Who may attach a share: `organization` is every member of the owner's
 * organization, `unrestricted` anyone who has the share URL, `restricted`
 * only the users the owner grants it to.
 */
export type ShareAccess = "organization" | "unrestricted" | "restricted";

/** Whether a share is listed for the people who may attach it, or reachable only by its URL. */
export type ShareVisibility = "discoverable" | "hidden";

/**
 * When a share picks up changes to its database: `automatic` within about
 * a minute of a write, `manual` only when the owner runs `UPDATE SHARE`.
 */
export type ShareUpdate = "automatic" | "manual";

export interface ShareProps {
  /**
   * Share name, unique among the shares of the deploying user. Names match
   * whatever their letter case, hold at most 254 characters, and cannot
   * contain a period. If omitted, a unique name is generated from the
   * stack, stage, and logical ID. Changing it replaces the share.
   */
  name?: string;
  /**
   * Name of the database to share (e.g. `db.name`). Changing it replaces
   * the share.
   */
  database: string;
  /**
   * Who may attach the share. Changing it replaces the share.
   * @default "organization"
   */
  access?: ShareAccess;
  /**
   * Whether the share is listed for the people who may attach it.
   * MotherDuck allows `hidden` only with `access: "restricted"`. Changing
   * it replaces the share.
   * @default "discoverable"
   */
  visibility?: ShareVisibility;
  /**
   * When the share picks up changes to its database. Changing it replaces
   * the share.
   * @default "automatic"
   */
  update?: ShareUpdate;
  /**
   * The schemas and tables the share exposes, as `INCLUDE_PATTERN` patterns
   * in order (`"reporting.*"`, `"finance.salaries"`). An empty list exposes
   * nothing. If omitted, the share exposes the whole database. Changing it
   * updates the share in place, and its URL stays the same.
   */
  include?: string[];
  /**
   * The users and roles that may read the share. Only a share with
   * `access: "restricted"` takes grants. The list is exact: a deploy grants
   * the missing ones and revokes every grant not declared here, including
   * ones made by hand. Changing it updates the share in place.
   * @default no grants
   */
  grants?: ShareGrants;
}

export interface ShareAttributes {
  /** Share name. */
  name: string;
  /**
   * URL others attach the share with: `ATTACH '<url>'`. It changes when the
   * share is replaced.
   */
  url: string;
  /** Name of the shared database. */
  database: string;
  /** Who may attach the share. */
  access: ShareAccess;
  /** Whether the share is listed for the people who may attach it. */
  visibility: ShareVisibility;
  /** When the share picks up changes to its database. */
  update: ShareUpdate;
  /** The `INCLUDE_PATTERN` patterns the share exposes, or `undefined` for the whole database. */
  include: string[] | undefined;
  /** The users and roles granted read access, each sorted by name. */
  grants: { users: string[]; roles: string[] };
}

export type Share = Resource<"MotherDuck.Share", ShareProps, ShareAttributes, never, Providers>;

/**
 * A MotherDuck share: a read-only, zero-copy view of a {@link Database}
 * that other users attach by URL.
 *
 * MotherDuck has no statement that changes a share's access, visibility or
 * update mode, so a change to any of them replaces the share, and its URL
 * changes with it. Its `include` patterns and its `grants` change in place.
 * @see https://motherduck.com/docs/sql-reference/motherduck-sql-reference/create-share/
 *
 * ### Sharing a Database
 * **Example:** Share with the whole organization
 * ```typescript
 * const db = yield* MotherDuck.Database("Warehouse", {});
 * const share = yield* MotherDuck.Share("WarehouseShare", {
 *   database: db.name,
 * });
 * ```
 *
 * **Example:** Share with anyone who has the URL
 * ```typescript
 * const share = yield* MotherDuck.Share("Public", {
 *   database: db.name,
 *   access: "unrestricted",
 * });
 * ```
 *
 * **Example:** A hidden share for invited users, published by hand
 * ```typescript
 * const share = yield* MotherDuck.Share("Partners", {
 *   database: db.name,
 *   access: "restricted",
 *   visibility: "hidden",
 *   update: "manual",
 * });
 * ```
 *
 * **Example:** Expose one schema and one table
 * ```typescript
 * const share = yield* MotherDuck.Share("Reporting", {
 *   database: db.name,
 *   include: ["reporting.*", "finance.salaries"],
 * });
 * ```
 *
 * ### Sharing with specific users
 * A share with `access: "restricted"` is readable only by the users and
 * roles in `grants`. The list is exact: each deploy grants the missing ones
 * and revokes the rest, so a grant made by hand is removed.
 *
 * **Example:** Grant a restricted share to two users and a role
 * ```typescript
 * const share = yield* MotherDuck.Share("Partners", {
 *   database: db.name,
 *   access: "restricted",
 *   grants: {
 *     users: ["jane_doe", "sam_lee"],
 *     roles: ["analysts"],
 *   },
 * });
 * ```
 *
 * **Example:** Grant to a service account from the same stack
 * ```typescript
 * const reader = yield* MotherDuck.ServiceAccount("Reader", {
 *   username: "warehouse_reader",
 * });
 * const share = yield* MotherDuck.Share("Partners", {
 *   database: db.name,
 *   access: "restricted",
 *   grants: { users: [reader.username] },
 * });
 * ```
 *
 * ### Attaching a Share
 * **Example:** Hand the URL to a consumer
 * ```typescript
 * const share = yield* MotherDuck.Share("WarehouseShare", { database: db.name });
 * // In the consumer's DuckDB session: ATTACH '<share.url>' AS warehouse;
 * return { shareUrl: share.url };
 * ```
 *
 * ### Declaring a Share that already exists
 * MotherDuck has no tags, so Alchemy can't tell who created a share. One
 * that already exists under a `name` you chose is only taken over with
 * `--adopt` or `adopt(true)`. If its options differ from the declared
 * ones, it is created again under the same name, with a new URL.
 *
 * **Example:** Take over an existing share
 * ```typescript
 * const share = yield* MotherDuck.Share("WarehouseShare", {
 *   name: "warehouse",
 *   database: "warehouse",
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Share
 */
export const Share = Resource<Share>("MotherDuck.Share");

const shareName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 63, delimiter: "_" });

/** The SQL keyword of each option value; only these ever reach a statement. */
const KEYWORD = {
  organization: "ORGANIZATION",
  unrestricted: "UNRESTRICTED",
  restricted: "RESTRICTED",
  discoverable: "DISCOVERABLE",
  hidden: "HIDDEN",
  automatic: "AUTOMATIC",
  manual: "MANUAL",
} as const;

/** The declared options, with the defaults a deploy sends. */
const desired = (props: ShareProps) => ({
  database: props.database,
  access: props.access ?? "organization",
  visibility: props.visibility ?? "discoverable",
  update: props.update ?? "automatic",
});

const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((name, index) => name === b[index]);

/** Those of `names` that `others` lacks. Names match whatever their letter case. */
const without = (names: ReadonlyArray<string> | undefined, others: ReadonlyArray<string> = []) => {
  const taken = new Set(others.map((name) => name.toLowerCase()));
  return (names ?? []).filter((name) => !taken.has(name.toLowerCase()));
};

/** The deploying user's share with this name, whatever its letter case. */
const observe = Effect.fn(function* (name: string) {
  // `query` needs a database to run in; `queryRw` does not.
  const [row] = rowsOf(
    yield* Mcp.queryRw({
      sql: `select name, url, source_db_name, lower(access) as access, lower(visibility) as visibility, lower("update") as "update", include_pattern from md_information_schema.owned_shares where lower(name) = lower(${sqlString(name)})`,
    }),
  );
  if (!row) return undefined;
  const access: ShareAccess =
    row.access === "unrestricted"
      ? "unrestricted"
      : row.access === "restricted"
        ? "restricted"
        : "organization";
  // Only a restricted share has grantees. `owned_shares.grants` does not
  // tell a user from a role; this function does.
  const grantees =
    access === "restricted"
      ? rowsOf(
          yield* Mcp.queryRw({
            sql: `select grantee_name, grantee_type from md_list_share_grantees(${sqlString(String(row.name))})`,
          }),
        )
      : [];
  const granted = (type: string) =>
    grantees
      .filter((grantee) => grantee.grantee_type === type)
      .map((grantee) => String(grantee.grantee_name))
      .sort();
  const share: ShareAttributes = {
    name: String(row.name),
    url: String(row.url),
    database: String(row.source_db_name),
    access,
    visibility: row.visibility === "hidden" ? "hidden" : "discoverable",
    update: row.update === "manual" ? "manual" : "automatic",
    include: Array.isArray(row.include_pattern) ? row.include_pattern.map(String) : undefined,
    grants: { users: granted("user"), roles: granted("role") },
  };
  return share;
});

const matches = (share: ShareAttributes, want: ReturnType<typeof desired>) =>
  share.database.toLowerCase() === want.database.toLowerCase() &&
  share.access === want.access &&
  share.visibility === want.visibility &&
  share.update === want.update;

/**
 * The declared patterns as the one string literal `INCLUDE_PATTERN` takes.
 * MotherDuck splits it on commas, so a pattern cannot hold one.
 */
const includeLiteral = (include: ReadonlyArray<string>) => {
  const patterns = include.map((pattern) => pattern.trim());
  const bad = patterns.find((pattern) => pattern === "" || /[,\p{Cc}]/u.test(pattern));
  return bad === undefined
    ? Effect.succeed({ patterns, sql: sqlString(patterns.join(", ")) })
    : Effect.fail(
        new InvalidShare({
          message: `Share include pattern ${JSON.stringify(bad)} is not valid: a pattern is not empty and holds no comma or control character`,
        }),
      );
};

/** `USER "a", ROLE "b"`: the grantee list of one `GRANT` or `REVOKE`. */
const granteeList = (users: ReadonlyArray<string>, roles: ReadonlyArray<string>) =>
  Effect.all([
    ...users.map((user) => Effect.map(sqlPrincipal("User", user), (quoted) => `USER ${quoted}`)),
    ...roles.map((role) => Effect.map(sqlPrincipal("Role", role), (quoted) => `ROLE ${quoted}`)),
  ]).pipe(Effect.map((grantees) => grantees.join(", ")));

export const ShareProvider = () =>
  Provider.succeed(Share, {
    stables: ["name"],
    // No `list`: nothing marks a share as made by Alchemy, so listing would
    // hand every share the user owns to an account-wide teardown.
    diff: Effect.fn(function* ({ id, olds, news, output }) {
      if (!isResolved(news)) return undefined;
      const name = output?.name ?? (yield* shareName(id, olds?.name));
      if (news.name !== undefined && news.name.toLowerCase() !== name.toLowerCase()) {
        return { action: "replace" } as const;
      }
      // No statement alters these in place. `include` and `grants` are
      // left to the default comparison, which updates.
      if (output !== undefined && !matches(output, desired(news))) {
        return { action: "replace", deleteFirst: news.name !== undefined } as const;
      }
    }),
    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const name = output?.name ?? (yield* shareName(id, olds?.name));
      const share = yield* observe(name);
      if (!share) return undefined;
      // No tags: a share found under a name the user chose, with no state,
      // may be someone's own work — unless it is the generation a
      // delete-first replacement is about to free.
      const ours =
        output !== undefined ||
        olds?.name === undefined ||
        previous?.name.toLowerCase() === share.name.toLowerCase();
      return ours ? share : Unowned(share);
    }),
    reconcile: Effect.fn(function* ({ id, news, output, session }) {
      const name = output?.name ?? (yield* shareName(id, news.name));
      const want = desired(news);

      // Validate everything a statement will carry, before any call.
      if (news.grants !== undefined && want.access !== "restricted") {
        return yield* new InvalidShare({
          message: `Share ${name} declares grants, which need access "restricted", not ${JSON.stringify(want.access)}`,
        });
      }
      const quoted = yield* sqlIdentifier("Share", name);
      const database = yield* sqlIdentifier("Database", want.database);
      const include = news.include && (yield* includeLiteral(news.include));
      const users = news.grants?.users ?? [];
      const roles = news.grants?.roles ?? [];
      yield* granteeList(users, roles);

      // Observe
      let share = yield* observe(name);

      // Ensure: no statement alters the access, visibility or update mode,
      // so a share that is missing or differs in one (an adopted one, or one
      // changed by hand) is created again under its name. Its URL changes,
      // and its grants are gone.
      if (!share || !matches(share, want)) {
        yield* session.note(`Creating share ${name}...`);
        yield* Mcp.queryRw({
          sql: `CREATE OR REPLACE SHARE ${quoted} FROM ${database} (ACCESS ${KEYWORD[want.access]}, VISIBILITY ${KEYWORD[want.visibility]}, UPDATE ${KEYWORD[want.update]}${include ? `, INCLUDE_PATTERN ${include.sql}` : ""})`,
        });
        share = yield* observe(name);
        if (!share) {
          return yield* new ShareUnavailable({
            share: name,
            message: `MotherDuck share ${name} vanished after create`,
          });
        }
      }
      const current = share;
      let changed = false;

      // Sync the include patterns, in place.
      if (
        include ? !current.include || !sameList(current.include, include.patterns) : current.include
      ) {
        yield* session.note(`Updating the include patterns of share ${name}...`);
        yield* Mcp.queryRw({
          sql: include
            ? `ALTER SHARE ${quoted} SET INCLUDE_PATTERN ${include.sql}`
            : `ALTER SHARE ${quoted} RESET INCLUDE_PATTERN`,
        });
        changed = true;
      }

      // Sync the grants against the observed grantees. Only a restricted
      // share has any; both statements are no-ops when repeated.
      if (want.access === "restricted") {
        const missing = yield* granteeList(
          without(users, current.grants.users),
          without(roles, current.grants.roles),
        );
        const undeclared = yield* granteeList(
          without(current.grants.users, users),
          without(current.grants.roles, roles),
        );
        if (missing) {
          yield* session.note(`Granting share ${name}...`);
          yield* Mcp.queryRw({ sql: `GRANT READ ON SHARE ${quoted} TO ${missing}` });
        }
        if (undeclared) {
          yield* session.note(`Revoking undeclared grants of share ${name}...`);
          yield* Mcp.queryRw({ sql: `REVOKE READ ON SHARE ${quoted} FROM ${undeclared}` });
        }
        changed ||= missing !== "" || undeclared !== "";
      }

      if (!changed) return current;
      const synced = yield* observe(name);
      return (
        synced ??
        (yield* new ShareUnavailable({
          share: name,
          message: `MotherDuck share ${name} vanished during its update`,
        }))
      );
    }),
    delete: Effect.fn(function* ({ output }) {
      // `IF EXISTS` makes a share that is already gone a no-op.
      const quoted = yield* sqlIdentifier("Share", output.name);
      yield* Mcp.queryRw({ sql: `DROP SHARE IF EXISTS ${quoted}` });
    }),
  });
