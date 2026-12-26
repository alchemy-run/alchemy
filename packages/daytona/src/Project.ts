import * as projects from "@distilled.cloud/daytona/v2/projects";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  currentProjectId,
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import { toSeconds, waitForStatus } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

/** Default lifecycle settings for sandboxes created in this project. */
export interface ProjectLifecycleConfig {
  /** Defaults for ephemeral sandboxes (`null` clears). */
  ephemeral?: {
    idleTimeout?: Duration.Input | null;
    timeout?: Duration.Input | null;
  } | null;
  /** Defaults for persistent sandboxes (`null` clears). */
  persistent?: {
    idleTimeout?: Duration.Input | null;
    onIdleTimeout?: projects.LifecycleAction | null;
    timeout?: Duration.Input | null;
    onTimeout?: projects.LifecycleAction | null;
    wakeOnRequest?: boolean | null;
  } | null;
}

/** Concurrency limits for this project. */
export interface ProjectLimitsConfig {
  /** Maximum concurrent sandboxes (`null` removes project cap). */
  maxConcurrentVms?: number | null;
  /** Maximum concurrent image builds (`null` removes project cap). */
  maxConcurrentBuilds?: number | null;
}

export interface ProjectProps {
  /**
   * Organization that owns this project. Defaults to the credentials'
   * organization. Changing it replaces the project.
   */
  organization?: Ref<OrganizationRef>;
  /**
   * Project name (max 64 chars; `"default"` is reserved). If omitted, a unique
   * name is generated from the stack, stage, and logical ID. Updated in place.
   */
  name?: string;
  /**
   * Monthly spend limit in US cents (100 to 100,000,000,000). Omit or set
   * `null` to remove the budget. Updated in place. Needs the organization
   * plan's `project_budgets` entitlement; without it the deploy fails with
   * `EntitlementRequired`.
   */
  monthlyBudgetCents?: number | null;
  /**
   * Project data policy (`"zdr"` for Zero Data Retention). Switching to
   * `"zdr"` is one-way via the API and requires the organization's ZDR
   * entitlement. Daytona doesn't offer the switch yet: declaring `"zdr"`
   * fails the deploy with `FeatureNotEnabled`, while `"standard"`, every
   * project's default, changes nothing. Updated in place.
   */
  dataPolicy?: projects.DataPolicy;
  /** Default lifecycle policy for sandboxes in this project. Updated in place. */
  lifecyclePolicy?: ProjectLifecycleConfig;
  /** Concurrency limits for sandboxes and image builds. Updated in place. */
  limits?: ProjectLimitsConfig;
}

export interface ProjectAttributes {
  /** Project ID. */
  projectId: string;
  /** Organization ID. */
  orgId: string;
  /** Project name. */
  name: string;
  /** Whether this is the organization's default project. */
  default: boolean;
  /** Project's own data policy (`standard` or `zdr`). */
  dataPolicy: projects.DataPolicy | undefined;
  /** Monthly budget in US cents, or `undefined` when unset. */
  monthlyBudgetCents: number | undefined;
  /** When the project was created. */
  createdAt: string;
  /** When the project was last updated. */
  updatedAt: string;
}

export type Project = Resource<
  "Daytona.Projects.Project",
  ProjectProps,
  ProjectAttributes,
  never,
  Providers,
  ProjectLookup
>;

/** Props for {@link Project.lookup}: find a project by ID. */
export interface ProjectLookup {
  /** Project ID. */
  id: string;
}

/**
 * A Daytona project: the isolation boundary for sandboxes, images,
 * snapshots, volumes, secrets, registries, budgets, lifecycle defaults,
 * concurrency limits, and project API keys.
 *
 * A stack's sandboxes, images and other project resources go into the
 * project of the stack's credentials. Declare a `Project` to create another
 * one and manage its settings, members and keys.
 *
 * :::caution
 * Managing projects needs a signed-in Daytona session
 * (`alchemy profile edit --add Daytona`, then **Sign in**); with an API key
 * the deploy fails with `UserSessionRequired`. Changing `organization`
 * replaces the project; every other prop updates in place.
 * :::
 *
 * ### Creating a Project
 * **Example:** A project with a generated name
 * ```typescript
 * export const Sandboxes = Daytona.Project("Sandboxes", {});
 * ```
 *
 * **Example:** A named staging project (`"default"` is reserved)
 * ```typescript
 * export const Staging = Daytona.Project("Staging", { name: "staging" });
 * ```
 *
 * ### Budgets
 * Set `monthlyBudgetCents` to cap the project's monthly spend; omit it or set
 * `null` to remove the cap.
 *
 * **Example:** A $50/month cap
 * ```typescript
 * export const Staging = Daytona.Project("Staging", {
 *   name: "staging",
 *   monthlyBudgetCents: 5000,
 * });
 * ```
 *
 * ### Lifecycle Defaults
 * Sandboxes in the project that don't set their own `lifecyclePolicy` take
 * these defaults; Daytona's platform default is a 300 s timeout. A stopped
 * sandbox starts in about 0.6–0.85 s, a paused one resumes in about 2.5 s, so
 * prefer `"stop"` unless memory and running processes must survive.
 *
 * **Example:** Stop idle persistent sandboxes and wake them from signed preview URLs
 * ```typescript
 * export const Staging = Daytona.Project("Staging", {
 *   name: "staging",
 *   lifecyclePolicy: {
 *     ephemeral: { idleTimeout: "15 minutes", timeout: "2 hours" },
 *     persistent: {
 *       idleTimeout: "30 minutes",
 *       onIdleTimeout: "stop",
 *       timeout: "8 hours",
 *       onTimeout: "stop",
 *       wakeOnRequest: true,
 *     },
 *   },
 * });
 * ```
 *
 * ### Concurrency Limits
 * **Example:** At most 20 sandboxes and 4 image builds at once
 * ```typescript
 * export const Staging = Daytona.Project("Staging", {
 *   name: "staging",
 *   limits: { maxConcurrentVms: 20, maxConcurrentBuilds: 4 },
 * });
 * ```
 *
 * ### Zero Data Retention
 * Switching to `"zdr"` is one-way and needs the organization's ZDR
 * entitlement; the deploy waits until the policy is effective.
 *
 * **Example:** A ZDR project
 * ```typescript
 * export const Regulated = Daytona.Project("Regulated", { dataPolicy: "zdr" });
 * ```
 *
 * ### Members, Service Accounts and Keys
 * **Example:** Grant a user and a CI service account access, and mint a key
 * ```typescript
 * export const Staging = Daytona.Project("Staging", { name: "staging" });
 * export const CiBot = Daytona.ServiceAccount("CiBot", { roles: ["developer"] });
 *
 * export const Alice = Daytona.ProjectMember("Alice", { project: Staging, userId: "usr_123" });
 * export const CiAccess = Daytona.ProjectServiceAccount("CiAccess", {
 *   project: Staging,
 *   serviceAccount: CiBot,
 * });
 * export const CiKey = Daytona.ApiKey("CiKey", {
 *   project: Staging,
 *   serviceAccount: CiBot,
 *   permissions: ["read:sandboxes", "write:sandboxes"],
 * });
 * ```
 *
 * ### Looking up an Existing Project
 * **Example:** Reference a project managed outside this stack
 * ```typescript
 * const prod = Daytona.Project.lookup({ id: "prj_123" });
 * export const ProdKey = Daytona.ApiKey("ProdKey", {
 *   project: prod,
 *   permissions: ["read:sandboxes"],
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const Project = declarable<Project>()(Resource<Project>("Daytona.Projects.Project"));

const toAttributes = (
  p: projects.Project,
  monthlyBudgetCents: number | undefined,
): ProjectAttributes => ({
  projectId: p.id,
  orgId: p.org_id,
  name: p.name,
  default: p.default,
  dataPolicy: p.data_policy,
  monthlyBudgetCents,
  createdAt: p.created_at,
  updatedAt: p.updated_at,
});

const cpAuth = withControlPlaneAuth("Daytona.Projects.Project");

const getProject = (projectId: string) =>
  cpAuth(
    projects
      .getProject({ project_id: projectId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

/** The project named `name`, by its current record: search can lag a change by a few seconds. */
const findProjectByName = (orgId: string, name: string) =>
  cpAuth(projects.searchProjects.items({ org_id: orgId, name }).pipe(Stream.runHead)).pipe(
    Effect.flatMap((found) =>
      found._tag === "Some" ? getProject(found.value.id) : Effect.undefined,
    ),
    Effect.map((project) => (project?.name === name ? project : undefined)),
  );

const optSeconds = (d: Duration.Input | null | undefined): number | null | undefined =>
  d === undefined ? undefined : d === null ? null : toSeconds(d);

export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Effect.succeed({
      stables: ["projectId", "orgId", "default", "createdAt"],
      list: Effect.fn(function* () {
        const orgId = yield* organizationIdFor(undefined);
        // Only "no project context" means there's no active project to spare;
        // any other failure must stop the listing, or nuke deletes the project
        // these credentials act on.
        const activeProjectId = yield* currentProjectId.pipe(
          Effect.catchTag("Daytona.ProjectUnknown", () => Effect.undefined),
        );
        const all = yield* cpAuth(
          projects.searchProjects.items({ org_id: orgId }).pipe(Stream.runCollect),
        );
        return Array.from(all)
          .filter((p) => !p.default && p.id !== activeProjectId)
          .map((p) => toAttributes(p, undefined));
      }),
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as ProjectProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      lookup: Effect.fn(function* ({ id }) {
        const found = yield* getProject(id);
        return found === undefined ? undefined : toAttributes(found, undefined);
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const byId = output ? yield* getProject(output.projectId) : undefined;
        let found = byId;
        if (found === undefined) {
          const orgId = yield* organizationIdFor(olds?.organization);
          const name = yield* resolveName(id, olds?.name, output?.name, 64);
          found = yield* findProjectByName(orgId, name);
        }
        if (found === undefined) return undefined;
        const budget =
          olds?.monthlyBudgetCents !== undefined || output?.monthlyBudgetCents !== undefined
            ? yield* cpAuth(
                projects
                  .getProjectBudget({ project_id: found.id })
                  .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
              )
            : undefined;
        const attrs = toAttributes(found, budget?.monthly_limit_cents ?? undefined);
        const isSameId = output !== undefined && found.id === output.projectId;
        return (yield* isOwnedName(id, found.name, isSameId, 64))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "projectId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        const orgId = yield* organizationIdFor(news.organization);
        const name = yield* resolveName(id, news.name, output?.name, 64);

        // Observe — reuse by saved/adopted ID, or by name only when generated by this stack.
        const ownedByName = yield* isOwnedName(id, name, false, 64);
        const byId = output ? yield* getProject(output.projectId) : undefined;
        let current = byId ?? (ownedByName ? yield* findProjectByName(orgId, name) : undefined);

        // Ensure
        if (current === undefined) {
          current = yield* cpAuth(
            projects.createProject({ org_id: orgId, name }).pipe(
              Effect.catchTag("Conflict", (err) =>
                ownedByName
                  ? findProjectByName(orgId, name).pipe(
                      // The project that took the name may not be in search yet.
                      Effect.repeat({
                        schedule: Schedule.spaced("1 second"),
                        until: (p) => p !== undefined,
                        times: 10,
                      }),
                      Effect.flatMap((p) =>
                        p !== undefined ? Effect.succeed(p) : Effect.fail(err),
                      ),
                    )
                  : Effect.fail(err),
              ),
            ),
          );
        }

        // Sync — rename
        if (current.name !== name) {
          current = yield* cpAuth(projects.updateProject({ project_id: current.id, name }));
        }

        // Sync — budget
        let budgetCents: number | undefined;
        if (news.monthlyBudgetCents !== undefined || output?.monthlyBudgetCents !== undefined) {
          const observedBudget = yield* cpAuth(
            projects
              .getProjectBudget({ project_id: current.id })
              .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
          );
          const currentCents = observedBudget?.monthly_limit_cents ?? null;
          const desiredCents = news.monthlyBudgetCents ?? null;
          if (desiredCents === null && currentCents !== null) {
            yield* cpAuth(
              projects
                .deleteProjectBudget({ project_id: current.id })
                .pipe(Effect.catchTag("NotFound", () => Effect.void)),
            );
            budgetCents = undefined;
          } else if (desiredCents !== null && desiredCents !== currentCents) {
            const saved = yield* cpAuth(
              projects.setProjectBudget({
                project_id: current.id,
                monthly_limit_cents: desiredCents,
              }),
            );
            budgetCents = saved.monthly_limit_cents ?? undefined;
          } else {
            budgetCents = currentCents ?? undefined;
          }
        }

        // Sync — data policy (one-way switch to `zdr`)
        if (
          news.dataPolicy !== undefined &&
          news.dataPolicy !== (current.data_policy ?? "standard")
        ) {
          const updatedPolicy = yield* cpAuth(
            projects.setProjectDataPolicy({
              project_id: current.id,
              data_policy: news.dataPolicy,
            }),
          );
          if (updatedPolicy.status !== "effective") {
            yield* waitForStatus({
              kind: "project data policy",
              id: current.id,
              observe: cpAuth(projects.getProjectDataPolicy({ project_id: current.id })),
              want: ["effective"],
              fail: [],
              budget: "2 minutes",
            });
          }
          current = yield* cpAuth(projects.getProject({ project_id: current.id }));
        }

        // Sync — lifecycle policy
        if (news.lifecyclePolicy !== undefined) {
          const observed = yield* cpAuth(
            projects.getProjectLifecyclePolicy({ project_id: current.id }),
          );
          const desiredEphemeral =
            news.lifecyclePolicy.ephemeral === undefined
              ? undefined
              : news.lifecyclePolicy.ephemeral === null
                ? null
                : {
                    idle_timeout_seconds: optSeconds(news.lifecyclePolicy.ephemeral.idleTimeout),
                    timeout_seconds: optSeconds(news.lifecyclePolicy.ephemeral.timeout),
                  };
          const desiredPersistent =
            news.lifecyclePolicy.persistent === undefined
              ? undefined
              : news.lifecyclePolicy.persistent === null
                ? null
                : {
                    idle_timeout_seconds: optSeconds(news.lifecyclePolicy.persistent.idleTimeout),
                    on_idle_timeout: news.lifecyclePolicy.persistent.onIdleTimeout,
                    timeout_seconds: optSeconds(news.lifecyclePolicy.persistent.timeout),
                    on_timeout: news.lifecyclePolicy.persistent.onTimeout,
                    wake_on_request: news.lifecyclePolicy.persistent.wakeOnRequest,
                  };
          const obsEp = observed.policy.ephemeral;
          const epChanged =
            desiredEphemeral === null
              ? obsEp.idle_timeout_seconds != null || obsEp.timeout_seconds != null
              : desiredEphemeral !== undefined &&
                ((desiredEphemeral.idle_timeout_seconds !== undefined &&
                  desiredEphemeral.idle_timeout_seconds !== (obsEp.idle_timeout_seconds ?? null)) ||
                  (desiredEphemeral.timeout_seconds !== undefined &&
                    desiredEphemeral.timeout_seconds !== (obsEp.timeout_seconds ?? null)));
          const obsPer = observed.policy.persistent;
          const perChanged =
            desiredPersistent === null
              ? obsPer.idle_timeout_seconds != null ||
                obsPer.on_idle_timeout != null ||
                obsPer.timeout_seconds != null ||
                obsPer.on_timeout != null ||
                obsPer.wake_on_request != null
              : desiredPersistent !== undefined &&
                ((desiredPersistent.idle_timeout_seconds !== undefined &&
                  desiredPersistent.idle_timeout_seconds !==
                    (obsPer.idle_timeout_seconds ?? null)) ||
                  (desiredPersistent.on_idle_timeout !== undefined &&
                    desiredPersistent.on_idle_timeout !== (obsPer.on_idle_timeout ?? null)) ||
                  (desiredPersistent.timeout_seconds !== undefined &&
                    desiredPersistent.timeout_seconds !== (obsPer.timeout_seconds ?? null)) ||
                  (desiredPersistent.on_timeout !== undefined &&
                    desiredPersistent.on_timeout !== (obsPer.on_timeout ?? null)) ||
                  (desiredPersistent.wake_on_request !== undefined &&
                    desiredPersistent.wake_on_request !== (obsPer.wake_on_request ?? null)));
          if (epChanged || perChanged) {
            yield* cpAuth(
              projects.updateProjectLifecyclePolicy({
                project_id: current.id,
                ephemeral: desiredEphemeral,
                persistent: desiredPersistent,
              }),
            );
          }
        }

        // Sync — limits
        if (news.limits !== undefined) {
          const observed = yield* cpAuth(projects.getProjectLimits({ project_id: current.id }));
          const vmsChanged =
            news.limits.maxConcurrentVms !== undefined &&
            news.limits.maxConcurrentVms !== observed.sandboxes.concurrent.limit;
          const buildsChanged =
            news.limits.maxConcurrentBuilds !== undefined &&
            news.limits.maxConcurrentBuilds !== observed.image_builds.concurrent.limit;
          if (vmsChanged || buildsChanged) {
            yield* cpAuth(
              projects.updateProjectLimits({
                project_id: current.id,
                max_concurrent_vms: news.limits.maxConcurrentVms,
                max_concurrent_builds: news.limits.maxConcurrentBuilds,
              }),
            );
          }
        }

        return toAttributes(current, budgetCents);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          projects
            .deleteProject({ project_id: output.projectId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
