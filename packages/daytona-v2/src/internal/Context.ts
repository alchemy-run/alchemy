import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import { Credentials } from "@distilled.cloud/daytona/v2/Credentials";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as projects from "@distilled.cloud/daytona/v2/projects";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { AuthContext } from "../Credentials.ts";
import { resolved, type Ref } from "./Ref.ts";

/** The credentials do not identify a Daytona v2 organization. */
export class OrganizationUnknown extends Data.TaggedError("DaytonaV2.OrganizationUnknown")<{}> {
  override get message() {
    return "Could not determine the Daytona v2 organization: pass `organization` explicitly or set DAYTONA_ORGANIZATION_ID";
  }
}

/** The credentials do not identify a Daytona v2 project. */
export class ProjectUnknown extends Data.TaggedError("DaytonaV2.ProjectUnknown")<{}> {
  override get message() {
    return "Could not determine the Daytona v2 project: pass `project` explicitly or set DAYTONA_PROJECT_ID";
  }
}

/**
 * Control-plane operations (organizations, projects, API keys, members, roles,
 * invitations, service accounts, OTel, webhooks, private regions, and runtime
 * binding key minting) require a Daytona v2 user session JWT rather than a
 * project API key.
 */
export class UserSessionRequired extends Data.TaggedError("DaytonaV2.UserSessionRequired")<{
  readonly operation: string;
}> {
  override get message() {
    return `${this.operation} requires Daytona v2 user session JWT credentials (set DAYTONA_JWT_TOKEN and DAYTONA_PROJECT_ID, or configure a JWT profile). Project API keys cannot call control-plane management endpoints.`;
  }
}

/**
 * Run a `user_jwt`-only control-plane operation.
 *
 * - With a `jwt` profile (`AuthContext`), provides the raw `user_jwt` token
 *   instead of the exchanged `platform_token`.
 * - With an `apiKey` profile (`AuthContext`), fails early with
 *   {@link UserSessionRequired}.
 * - With a custom `Credentials` layer (no `AuthContext`), passes through
 *   unchanged.
 */
export const withControlPlaneAuth =
  (operation: string, options?: { readonly allowOrgKey?: boolean }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | UserSessionRequired, R> =>
    Effect.gen(function* () {
      const opt = yield* Effect.serviceOption(AuthContext);
      if (opt._tag === "None") return yield* effect;
      const ctx = yield* opt.value;
      if (ctx.kind === "apiKey") {
        if (options?.allowOrgKey && ctx.isOrgKey) {
          return yield* effect;
        }
        return yield* new UserSessionRequired({ operation });
      }
      if (ctx.userJwtCredentials !== undefined) {
        return yield* Effect.provideService(effect, Credentials, ctx.userJwtCredentials);
      }
      return yield* effect;
    });

/**
 * The current project and organization for the active credentials.
 *
 * - Under a `jwt` profile, reads `projectId`/`orgId` from `AuthContext` without
 *   calling `GET /api-keys/current` (which only accepts `api_key`).
 * - Under an `apiKey` profile or custom `Credentials`, calls
 *   `GET /api-keys/current`.
 */
export const currentApiKeyContext = Effect.gen(function* () {
  const authOpt = yield* Effect.serviceOption(AuthContext);
  if (authOpt._tag === "Some") {
    const ctx = yield* authOpt.value;
    // `GET /api-keys/current` takes only a project API key.
    if (ctx.kind === "jwt" || ctx.isOrgKey) {
      return {
        keyId: undefined as string | undefined,
        projectId: ctx.projectId,
        projectName: undefined as string | undefined,
        orgId: ctx.orgId,
        orgName: undefined as string | undefined,
      };
    }
  }
  const key = yield* apiKeys.getCurrentApiKey({});
  return {
    keyId: key.id as string | undefined,
    projectId: key.project_id as string | undefined,
    projectName: key.context.project_name as string | undefined,
    orgId: key.context.org_id as string | undefined,
    orgName: key.context.org_name as string | undefined,
  };
});

/** The organization a project belongs to (exactly one). */
export const organizationOfProject = (projectId: string) =>
  withControlPlaneAuth("DaytonaV2.getProject")(
    projects.getProject({ project_id: projectId }).pipe(Effect.map((p) => p.org_id)),
  );

const resolveSoleOrganization = withControlPlaneAuth("DaytonaV2.listOrgs")(
  Effect.gen(function* () {
    const page = yield* organizations.listOrgs({ limit: 2 });
    if (page.organizations.length === 1) return page.organizations[0]!.id;
    return yield* new OrganizationUnknown();
  }),
);

/**
 * The organization the credentials act on:
 * - For `jwt` profiles: `DAYTONA_ORGANIZATION_ID` if set, else the org of the
 *   session's project (`DAYTONA_PROJECT_ID`), else the sole org from `listOrgs`.
 * - For `apiKey` profiles: `GET /api-keys/current` (never swallowing 401/403).
 * - For a custom `Credentials` layer without `AuthContext` (a runtime binding's
 *   minted project key): `GET /api-keys/current`.
 */
export const currentOrganizationId = Effect.gen(function* () {
  const authOpt = yield* Effect.serviceOption(AuthContext);
  if (authOpt._tag === "Some") {
    const ctx = yield* authOpt.value;
    if (ctx.orgId !== undefined) return ctx.orgId;
    if (ctx.kind === "jwt") {
      // A user can belong to several organizations, but a project belongs to
      // exactly one: when the session names its project, ask the project.
      if (ctx.projectId !== undefined) return yield* organizationOfProject(ctx.projectId);
      return yield* resolveSoleOrganization;
    }
    if (ctx.isOrgKey) {
      // Organization API keys cannot call project-key-only `GET /api-keys/current`.
      return yield* new OrganizationUnknown();
    }
    const key = yield* apiKeys.getCurrentApiKey({});
    return key.context.org_id;
  }
  const key = yield* apiKeys.getCurrentApiKey({});
  return key.context.org_id;
});

/** The project the credentials act on: `AuthContext.projectId` for JWT, else `GET /api-keys/current`. */
export const currentProjectId = Effect.gen(function* () {
  const authOpt = yield* Effect.serviceOption(AuthContext);
  if (authOpt._tag === "Some") {
    const ctx = yield* authOpt.value;
    if (ctx.kind === "jwt") {
      if (ctx.projectId) return ctx.projectId;
      return yield* new ProjectUnknown();
    }
  }
  return yield* apiKeys.getCurrentApiKey({}).pipe(
    Effect.map((key) => key.project_id),
    Effect.catchTag("NotFound", () => Effect.fail(new ProjectUnknown())),
  );
});

/** An organization, by id. Accepts a `DaytonaV2.Organization` or `{ orgId }`. */
export type OrganizationRef = { readonly orgId: string };

/** A project, by id. Accepts a `DaytonaV2.Project` or `{ projectId }`. */
export type ProjectRef = { readonly projectId: string };

/** The organization a resource acts on: its `organization` prop, else the credentials'. */
export const organizationIdFor = (organization: Ref<OrganizationRef> | undefined) =>
  organization === undefined ? currentOrganizationId : Effect.succeed(resolved(organization).orgId);

/** The project a resource acts on: its `project` prop, else the credentials'. */
export const projectIdFor = (project: Ref<ProjectRef> | undefined) =>
  project === undefined ? currentProjectId : Effect.succeed(resolved(project).projectId);

/** Whether the props now point the resource at a different organization (a replacement). */
export const movesOrganization = (
  organization: Ref<OrganizationRef> | undefined,
  output: { readonly orgId: string },
) => Effect.map(organizationIdFor(organization), (id) => id !== output.orgId);

/** Whether the props now point the resource at a different project (a replacement). */
export const movesProject = (
  project: Ref<ProjectRef> | undefined,
  output: { readonly projectId: string },
) => Effect.map(projectIdFor(project), (id) => id !== output.projectId);

/**
 * The longest `timeout_seconds` a sandbox may have now in the credentials'
 * organization (its own cap, bounded by the plan maximum), or `undefined` when
 * these credentials can't read the organization's limits.
 */
export const maxSandboxTimeoutSeconds = Effect.gen(function* () {
  const orgId = yield* currentOrganizationId;
  const read = organizations.getOrgLimits({ org_id: orgId });
  // A user session reads them as the user; an API key with `read:limits` can too.
  const limits = yield* withControlPlaneAuth("DaytonaV2.getOrgLimits")(read).pipe(
    Effect.catchTag("DaytonaV2.UserSessionRequired", () => read),
  );
  return limits.sandbox_timeout.max_seconds as number | undefined;
}).pipe(
  Effect.catchTag(
    ["Forbidden", "DaytonaV2.UserSessionRequired", "DaytonaV2.OrganizationUnknown"],
    (e) =>
      Effect.logWarning(
        `Daytona v2: can't read the organization's sandbox timeout limit (${e._tag}); the program sandbox keeps the project's or platform's timeout`,
      ).pipe(Effect.as(undefined)),
  ),
);
