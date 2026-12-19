import * as directory from "@distilled.cloud/gcp/admin_directory_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { delegated } from "./Delegation.ts";
import { normalizeCustomer } from "./internal.ts";

export type OrgUnitProps = {
  /**
   * Name of the organizational unit. Changing it renames the unit in
   * place, which changes its path.
   */
  name: string;
  /**
   * Path of the parent unit. Changing it moves the unit in place.
   * @default "/"
   */
  parentOrgUnitPath?: string;
  /**
   * Description of the unit. Left unchanged when omitted.
   */
  description?: string;
  /**
   * Workspace customer id (`C0123abc`) or `my_customer` for the
   * caller's account. Changing it replaces the unit.
   * @default "my_customer"
   */
  customer?: string;
};

export type OrgUnit = Resource<
  "GCP.Directory.OrgUnit",
  OrgUnitProps,
  {
    /** Immutable id of the unit (`id:03ph8a2z...`). */
    orgUnitId: string;
    /** Full path of the unit, e.g. `/Engineering/Interns`. */
    orgUnitPath: string;
    /** Name of the unit. */
    name: string;
    /** Path of the parent unit. */
    parentOrgUnitPath: string;
    /** Id of the parent unit. */
    parentOrgUnitId: string | undefined;
    /** Description of the unit. */
    description: string | undefined;
    /** Customer the unit belongs to. */
    customer: string;
  },
  never,
  Providers
>;

/**
 * An organizational unit: a branch of a Google Workspace account's tree
 * that users and devices are placed in, and that settings and policies
 * apply to.
 *
 * Requires the `admin.directory.orgunit` scope in the service account's
 * domain-wide delegation (see the GCP profile's `workspaceAdmin` and `workspaceServiceAccount`).
 * Renaming or moving the unit updates it in place. The API refuses to
 * delete a unit that still holds users or child units, so delete those
 * first (Alchemy does when they are in the same stack). An existing unit
 * is reported as unowned until adopted.
 *
 * ### Creating an Organizational Unit
 * **Example:** A unit for a team, with a child unit
 * ```typescript
 * const engineering = yield* GCP.Directory.OrgUnit("Engineering", {
 *   name: "Engineering",
 * });
 * const interns = yield* GCP.Directory.OrgUnit("Interns", {
 *   name: "Interns",
 *   parentOrgUnitPath: engineering.orgUnitPath,
 * });
 * ```
 *
 * ### Placing Users
 * **Example:** A user in an organizational unit
 * ```typescript
 * yield* GCP.Directory.User("Ada", {
 *   primaryEmail: "ada@example.com",
 *   givenName: "Ada",
 *   familyName: "Lovelace",
 *   orgUnitPath: engineering.orgUnitPath,
 *   password: Redacted.make("correct-horse-battery-staple"),
 * });
 * ```
 *
 * @resource
 * @category Directory
 */
export const OrgUnit = Resource<OrgUnit>("GCP.Directory.OrgUnit");

const parentOf = (props: OrgUnitProps) => props.parentOrgUnitPath ?? "/";

const pathOf = (props: OrgUnitProps) => `${parentOf(props).replace(/\/+$/, "")}/${props.name}`;

/** The Directory API addresses a unit by its path without the leading `/`, or by id. */
const keyOfPath = (path: string) => path.replace(/^\/+/, "");

const toAttrs = (unit: directory.OrgUnit, customer: string) => ({
  orgUnitId: unit.orgUnitId ?? "",
  orgUnitPath: unit.orgUnitPath ?? "",
  name: unit.name ?? "",
  parentOrgUnitPath: unit.parentOrgUnitPath ?? "/",
  parentOrgUnitId: unit.parentOrgUnitId,
  description: unit.description,
  customer,
});

const getOrgUnit = (customer: string, orgUnitPath: string | undefined) =>
  orgUnitPath === undefined || orgUnitPath.length === 0
    ? Effect.undefined
    : directory
        .getOrgunits({ customerId: customer, orgUnitPath })
        .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

export const OrgUnitProvider = () =>
  Provider.succeed(OrgUnit, {
    stables: ["orgUnitId", "customer"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (normalizeCustomer(olds.customer) !== normalizeCustomer(news.customer)) {
        return { action: "replace" } as const;
      }
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const customer = output?.customer ?? normalizeCustomer(olds?.customer);
      const existing =
        (yield* getOrgUnit(customer, output?.orgUnitId)) ??
        (olds !== undefined ? yield* getOrgUnit(customer, keyOfPath(pathOf(olds))) : undefined);
      if (existing === undefined) return undefined;
      const attrs = toAttrs(existing, customer);
      return output !== undefined ? attrs : Unowned(attrs);
    }, delegated("orgUnit")),

    reconcile: Effect.fn(function* ({ news, output }) {
      const customer = normalizeCustomer(news.customer);
      let current =
        (yield* getOrgUnit(customer, output?.orgUnitId)) ??
        (yield* getOrgUnit(customer, keyOfPath(pathOf(news))));
      if (current === undefined) {
        current = yield* directory
          .insertOrgunits({
            customerId: customer,
            name: news.name,
            parentOrgUnitPath: parentOf(news),
            ...(news.description !== undefined ? { description: news.description } : {}),
          })
          .pipe(
            Effect.catchTag("Conflict", () =>
              directory.getOrgunits({ customerId: customer, orgUnitPath: keyOfPath(pathOf(news)) }),
            ),
          );
      }
      const patch = {
        ...(current.name !== news.name ? { name: news.name } : {}),
        ...((current.parentOrgUnitPath ?? "/") !== parentOf(news)
          ? { parentOrgUnitPath: parentOf(news) }
          : {}),
        ...(news.description !== undefined && news.description !== (current.description ?? "")
          ? { description: news.description }
          : {}),
      };
      if (Object.keys(patch).length > 0) {
        current = yield* directory.patchOrgunits({
          customerId: customer,
          orgUnitPath: current.orgUnitId ?? keyOfPath(pathOf(news)),
          ...patch,
        });
      }
      return toAttrs(current, customer);
    }, delegated("orgUnit")),

    delete: Effect.fn(function* ({ output }) {
      yield* directory
        .deleteOrgunits({
          customerId: output.customer,
          orgUnitPath: output.orgUnitId || keyOfPath(output.orgUnitPath),
        })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }, delegated("orgUnit")),
  });
