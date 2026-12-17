import * as iam from "@distilled.cloud/gcp/iam_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { GcpEnvironment } from "../Environment.ts";
import { inLookupProject } from "../internal/Lookup.ts";
import { createInternalLabels, hasAlchemyLabels } from "../Labels.ts";
import type { Providers } from "../Providers.ts";
import { encodeOwnedDescription, hasOwnedDescription, parseOwnedDescription } from "./internal.ts";

const ROLE_ID_MAX = 64;
const DEFAULT_STAGE: iam.RoleStageEnum = "GA";

export type RoleStage = iam.RoleStageEnum;

export type RoleProps = {
  /** Project that owns the custom role. Defaults to the current GCP project. */
  project?: string;
  /**
   * Custom role id: 3-64 letters, digits, underscores, or periods
   * (`[a-zA-Z0-9_.]{3,64}`). If omitted, a unique id is generated. Changing it
   * replaces the role. Deleted roles reserve their id for 37 days; redeploying
   * the same id in that window undeletes and updates the existing role.
   */
  roleId?: string;
  /** Human-readable title for the role (maximum 100 UTF-8 bytes). */
  title: string;
  /**
   * Human-readable description. Custom roles have no labels, so Alchemy stamps
   * ownership into a `[alchemy …]` prefix and strips it from the `description`
   * attribute. The marker and this text share the API's 256-character limit;
   * overflow is truncated.
   */
  description?: string;
  /**
   * IAM permissions the role grants (e.g. `["storage.objects.get"]`).
   * Deduplicated and sorted so permission order never triggers an update or
   * drift.
   */
  permissions: string[];
  /**
   * Launch stage of the role (`ALPHA`, `BETA`, `GA`, `DEPRECATED`, `DISABLED`,
   * `EAP`).
   * @default "GA"
   */
  stage?: RoleStage;
};

export type Role = Resource<
  "GCP.IAM.Role",
  RoleProps,
  {
    /** Full resource name `projects/{project}/roles/{roleId}`, passed as `role` to `GCP.IAM.Member`. */
    name: string;
    /** Project that owns the custom role. */
    project: string;
    /** Custom role id. */
    roleId: string;
    /** Human-readable title. */
    title: string;
    /** User description (Alchemy ownership marker stripped). */
    description: string | undefined;
    /** Sorted list of permissions the role grants. */
    permissions: string[];
    /** Current launch stage of the role. */
    stage: RoleStage | (string & {});
  },
  never,
  Providers,
  RoleLookup
>;

/**
 * Props for {@link Role.lookup}: find a project custom IAM role this stack
 * doesn't manage by its identifiers, in the ambient project unless `project`
 * names another.
 */
export interface RoleLookup {
  /** Custom role id (the `{roleId}` segment of `projects/{project}/roles/{roleId}`). */
  roleId: string;
  /**
   * Project the role lives in.
   * @default the ambient GCP project
   */
  project?: string;
}

/**
 * A project-level Google Cloud IAM custom role: a named set of permissions
 * that can be granted with `GCP.IAM.Member` where every predefined role holds
 * more than a principal needs.
 *
 * Custom roles have no labels, so Alchemy stamps ownership into a `[alchemy …]`
 * prefix on the role description and strips it back out of the `description`
 * attribute. Deleting a custom role in GCP soft-deletes it for 37 days; if a
 * stack recreates a role with the same `roleId` during that window, reconcile
 * undeletes and converges it in place.
 *
 * ### Creating a Custom Role
 * **Example:** Least-privilege CDN cache invalidator role
 * ```typescript
 * const invalidator = yield* GCP.IAM.Role("CdnCacheInvalidator", {
 *   roleId: "cdnCacheInvalidator",
 *   title: "CDN cache invalidator",
 *   description: "Invalidates Cloud CDN URL map caches without load balancer admin.",
 *   permissions: ["compute.urlMaps.invalidateCache"],
 * });
 * ```
 *
 * ### Granting a Custom Role
 * **Example:** Bind the custom role to a service account
 * ```typescript
 * const app = yield* GCP.IAM.ServiceAccount("App", {});
 * const invalidator = yield* GCP.IAM.Role("CdnCacheInvalidator", {
 *   roleId: "cdnCacheInvalidator",
 *   title: "CDN cache invalidator",
 *   permissions: ["compute.urlMaps.invalidateCache"],
 * });
 * yield* GCP.IAM.Member("AppCdnInvalidator", {
 *   kind: "project",
 *   name: invalidator.project,
 *   role: invalidator.name,
 *   member: Output.interpolate`serviceAccount:${app.email}`,
 * });
 * ```
 *
 * ### Looking up an existing custom role
 * `Role.lookup` references a project custom role Alchemy doesn't manage
 * (created in the console or by another stack). It is read during plan/deploy,
 * never created, updated or deleted, and binds like a declared role.
 *
 * **Example:** Reference an existing custom role
 * ```typescript
 * const role = GCP.IAM.Role.lookup({ roleId: "myCustomRole" });
 * ```
 *
 * @resource
 * @category IAM
 */
export const Role = Resource<Role>("GCP.IAM.Role");

export class RoleNotResolved extends Data.TaggedError("GCP.IAM.RoleNotResolved")<{
  resourceName: string;
}> {}

const nameOf = (project: string, roleId: string) => `projects/${project}/roles/${roleId}`;

const roleIdFromName = (name: string) => name.split("/").pop() ?? name;

const normalizePermissions = (permissions: readonly string[] | undefined): string[] =>
  [...new Set(permissions ?? [])].sort();

// GCP omits `stage` from returned Role definitions when the launch stage is `ALPHA`.
const observedStage = (stage: iam.Role["stage"]): RoleStage | (string & {}) => stage ?? "ALPHA";

const sanitizeRoleId = (value: string): string => {
  let next = value.replace(/[^a-zA-Z0-9_.]/g, "_").slice(0, ROLE_ID_MAX);
  if (next.length < 3) next = `${next}___`.slice(0, 3);
  return next;
};

const toRoleId = (id: string, explicit: string | undefined, existing: string | undefined) =>
  Effect.gen(function* () {
    if (explicit !== undefined) return explicit;
    if (existing !== undefined) return existing;
    return sanitizeRoleId(
      yield* createPhysicalName({
        id,
        maxLength: ROLE_ID_MAX,
        lowercase: true,
      }),
    );
  });

const toAttrs = (role: iam.Role, project: string, roleId: string): Role["Attributes"] => {
  const parsed = parseOwnedDescription(role.description);
  const resolvedRoleId = role.name ? roleIdFromName(role.name) : roleId;
  return {
    name: role.name ?? nameOf(project, resolvedRoleId),
    project,
    roleId: resolvedRoleId,
    title: role.title ?? "",
    description: parsed.description,
    permissions: normalizePermissions(role.includedPermissions),
    stage: observedStage(role.stage),
  };
};

const getByName = (name: string) =>
  iam.getProjectsRoles({ name }).pipe(Effect.catchTag("RoleNotFound", () => Effect.undefined));

// A newly granted `roles/iam.roleAdmin` binding in the same deploy can take a
// moment to propagate before reads/creates are authorized.
const retryPermissionDenied = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "RolePermissionDenied",
      times: 8,
      schedule: Schedule.spaced("3 seconds"),
    }),
  );

const samePermissions = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((permission, index) => permission === right[index]);

export const RoleProvider = () =>
  Provider.succeed(Role, {
    stables: ["name", "project", "roleId"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      const env = yield* GcpEnvironment.current;
      const previousProject = olds?.project ?? output?.project ?? env.project;
      const nextProject = news.project ?? env.project;
      const previousRoleId = olds?.roleId ?? output?.roleId;
      if (
        nextProject !== previousProject ||
        (news.roleId !== undefined &&
          previousRoleId !== undefined &&
          news.roleId !== previousRoleId)
      ) {
        return { action: "replace" as const, deleteFirst: false };
      }
      if (
        olds !== undefined &&
        news.title === olds.title &&
        (news.description ?? "") === (olds.description ?? "") &&
        (news.stage ?? DEFAULT_STAGE) === (olds.stage ?? DEFAULT_STAGE) &&
        samePermissions(
          normalizePermissions(news.permissions),
          normalizePermissions(olds.permissions),
        )
      ) {
        return { action: "noop" as const };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ roleId }) {
      const env = yield* GcpEnvironment.current;
      const existing = yield* getByName(nameOf(env.project, roleId));
      if (existing === undefined || existing.deleted === true) return undefined;
      return toAttrs(existing, env.project, roleId);
    }, inLookupProject),

    read: Effect.fn(function* ({ id, olds, output }) {
      const env = yield* GcpEnvironment.current;
      const project = olds?.project ?? output?.project ?? env.project;
      const roleId = yield* toRoleId(id, olds?.roleId, output?.roleId);
      const existing = yield* getByName(output?.name ?? nameOf(project, roleId));
      // A soft-deleted custom role remains readable for 37 days but grants nothing.
      if (existing === undefined || existing.deleted === true) return undefined;
      const attrs = toAttrs(existing, project, roleId);
      const { labels } = parseOwnedDescription(existing.description);
      return (yield* hasAlchemyLabels(id, labels)) ? attrs : Unowned(attrs);
    }),

    list: () =>
      Effect.gen(function* () {
        const env = yield* GcpEnvironment.current;
        return yield* iam.listProjectsRoles
          .pages({
            parent: `projects/${env.project}`,
            pageSize: 300,
            view: "FULL",
          })
          .pipe(
            Stream.flatMap((page) => Stream.fromIterable(page.roles ?? [])),
            Stream.filter((role) => role.deleted !== true && hasOwnedDescription(role.description)),
            Stream.map((role) => toAttrs(role, env.project, roleIdFromName(role.name ?? ""))),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag("NotFound", () => Effect.succeed([] as Role["Attributes"][])),
          );
      }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* GcpEnvironment.current;
      const project = news.project ?? output?.project ?? env.project;
      const roleId = yield* toRoleId(id, news.roleId, output?.roleId);
      const name = output?.name ?? nameOf(project, roleId);
      const internal = yield* createInternalLabels(id);
      const desiredDescription = encodeOwnedDescription(internal, news.description);
      const desiredPermissions = normalizePermissions(news.permissions);
      const desiredStage = news.stage ?? DEFAULT_STAGE;
      const desiredBody: iam.Role = {
        title: news.title,
        description: desiredDescription,
        includedPermissions: desiredPermissions,
        stage: desiredStage,
      };

      // Observe
      let current = yield* retryPermissionDenied(getByName(name));

      // Ensure
      if (current === undefined) {
        current = yield* retryPermissionDenied(
          iam
            .createProjectsRoles({
              parent: `projects/${project}`,
              roleId,
              role: desiredBody,
            })
            .pipe(
              // Lost a race: another create won, or a delete soft-deleted the id.
              Effect.catchTags({
                RoleAlreadyExists: () => getByName(name),
                RoleIdReserved: () => iam.undeleteProjectsRoles({ name }),
              }),
            ),
        );
      } else if (current.deleted === true) {
        // Deleted role ids cannot be reused for 37 days; undelete and sync.
        current = yield* iam
          .undeleteProjectsRoles({ name })
          .pipe(Effect.catchTag("RoleNotDeleted", () => getByName(name)));
      }

      if (current === undefined) {
        return yield* new RoleNotResolved({ resourceName: name });
      }

      // Sync mutable fields against observed state.
      const observedPermissions = normalizePermissions(current.includedPermissions);
      const needsPatch =
        (current.title ?? "") !== news.title ||
        (current.description ?? "") !== desiredDescription ||
        observedStage(current.stage) !== desiredStage ||
        !samePermissions(observedPermissions, desiredPermissions);

      if (needsPatch) {
        current = yield* iam.patchProjectsRoles({
          name: current.name ?? name,
          updateMask: "title,description,includedPermissions,stage",
          title: news.title,
          description: desiredDescription,
          includedPermissions: desiredPermissions,
          stage: desiredStage,
        });
      }

      return toAttrs(current, project, roleId);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* iam
        .deleteProjectsRoles({ name: output.name })
        .pipe(Effect.catchTag(["RoleNotFound", "RoleAlreadyDeleted"], () => Effect.void));
    }),
  });
