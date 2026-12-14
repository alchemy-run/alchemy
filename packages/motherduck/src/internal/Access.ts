import * as Mcp from "@distilled.cloud/motherduck/mcp";
import * as Effect from "effect/Effect";
import { sqlString } from "./Sql.ts";

/** Who a Dive, Flight or Guide is shared with. */
export interface Grantee {
  /**
   * `user` for one user or service account, `role` for everyone holding a
   * role, `organization` for every member of the organization.
   */
  type: "user" | "role" | "organization";
  /**
   * The username for `user`, the role name for `role`. Leave it out for
   * `organization`. Names match whatever their letter case.
   */
  name?: string;
}

type Kind = "dive" | "flight" | "guide";

/** The table functions that list an object's grantees. No tool reads them back for every kind. */
const listFunction = {
  dive: "MD_LIST_DIVE_GRANTEES",
  flight: "MD_LIST_FLIGHT_GRANTEES",
  guide: "MD_LIST_GUIDE_GRANTEES",
} as const;

/** The organization comes back under an `_ORG_<hex>` name, so only its type identifies it. */
const key = (grantee: Grantee) =>
  grantee.type === "organization"
    ? "organization"
    : `${grantee.type}:${grantee.name?.toLowerCase()}`;

/** The grantees MotherDuck reports for an object. */
export const listGrantees = (kind: Kind, id: string) =>
  // `query` needs a database to run in; `queryRw` does not.
  // ponytail: one result holds 2,000 rows; page the function if an object ever has more grantees.
  Mcp.queryRw({
    sql: `select grantee_name, grantee_type from ${listFunction[kind]}(${sqlString(id)})`,
  }).pipe(
    Effect.map(({ rows }) =>
      (rows ?? []).map(([name, type]): Grantee => {
        const granteeType = type === "user" || type === "role" ? type : "organization";
        return granteeType === "organization"
          ? { type: granteeType }
          : { type: granteeType, name: String(name) };
      }),
    ),
  );

/**
 * Make an object's grantees exactly `desired`: revoke the observed ones
 * that are not declared, grant the declared ones that are not observed.
 * Returns whether anything changed.
 */
export const syncGrants = Effect.fn(function* (
  kind: Kind,
  id: string,
  desired: ReadonlyArray<Grantee>,
) {
  const observed = yield* listGrantees(kind, id);
  const missingFrom = (others: ReadonlyArray<Grantee>) => (grantee: Grantee) =>
    !others.some((other) => key(other) === key(grantee));
  const revoke = observed.filter(missingFrom(desired));
  const grant = desired.filter(missingFrom(observed));
  if (revoke.length > 0) {
    yield* Mcp.revokeAccess({ resource_type: kind, id, grantees: revoke });
  }
  if (grant.length > 0) {
    yield* Mcp.grantAccess({ resource_type: kind, id, grantees: grant });
  }
  return revoke.length > 0 || grant.length > 0;
});
