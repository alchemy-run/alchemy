import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import { Credentials } from "@distilled.cloud/daytona/v2/Credentials";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import {
  currentApiKeyContext,
  movesProject,
  organizationOfProject,
  projectIdFor,
  withControlPlaneAuth,
  type ProjectRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import { resolved, type Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

/** A service account, by id. Accepts a `DaytonaV2.ServiceAccount` or `{ serviceAccountId }`. */
export type ApiKeyServiceAccountRef = { readonly serviceAccountId: string } | string;

export interface ProjectApiKeyProps {
  /** Project the API key belongs to. Defaults to the credentials' project. Changing replaces. */
  project?: Ref<ProjectRef>;
  /**
   * Key display name. If omitted, a unique name is generated from the stack,
   * stage, and logical ID. Changing replaces the key.
   */
  name?: string;
  /**
   * Project permissions granted to the key (at least one required). Changing
   * replaces the key.
   */
  permissions: string[];
  /** Optional ISO 8601 expiry timestamp. Changing replaces the key. */
  expiresAt?: string;
  /** Service account that owns this key, or omit for the caller. Changing replaces. */
  serviceAccount?: Ref<ApiKeyServiceAccountRef>;
  /**
   * Whether the v0 <-> v2 key sync copies this key to Daytona v0. Updated in
   * place via `PATCH /projects/{project_id}/api-keys/{key_id}`. Off unless set:
   * Daytona's own default syncs eligible keys, and the v0 copy can read every
   * sandbox, snapshot, and registry in the organization.
   * @default false
   */
  syncToV0?: boolean;
}

export interface ProjectApiKeyAttributes {
  /** API key ID. */
  keyId: string;
  /** Project ID. */
  projectId: string;
  /** Organization ID (when known from caller context). */
  orgId: string | undefined;
  /** Key display name. */
  name: string;
  /** Granted project permissions. */
  permissions: string[];
  /** Expiry timestamp, if any. */
  expiresAt: string | undefined;
  /** Owning service account ID, if any. */
  serviceAccountId: string | undefined;
  /** Whether the key syncs to Daytona v0. */
  syncToV0: boolean;
  /** When the key was created. */
  createdAt: string;
  /** The Daytona v2 API root the key belongs to. */
  apiBaseUrl: string;
  /** The Daytona v2 toolbox root. */
  toolboxBaseUrl: string;
  /** Default region, if configured on the credentials. */
  region: string | undefined;
  /**
   * Secret bearer token (`Authorization: Bearer <token>`). Returned once on
   * creation and kept redacted in state.
   */
  token: Redacted.Redacted<string>;
}

export type ProjectApiKey = Resource<
  "DaytonaV2.ProjectApiKey",
  ProjectApiKeyProps,
  ProjectApiKeyAttributes,
  never,
  Providers
>;

/**
 * A least-privilege Daytona v2 project API key. Runtime bindings
 * (`DaytonaV2.CreateSandbox`, `DaytonaV2.ConnectSandbox`, …) mint one per
 * host automatically with only the permissions they need.
 *
 * The token is returned only when created and stored as `Redacted` in state.
 * Destroying the resource revokes the key.
 *
 * :::caution
 * Minting a key needs a signed-in Daytona v2 session at deploy; with an API
 * key the deploy fails with `UserSessionRequired`. Changing `project`,
 * `name`, `permissions`, `expiresAt`, or `serviceAccount` mints a new key and
 * revokes the old one, so every consumer of `token` must be redeployed with
 * it; `syncToV0` updates in place.
 * :::
 *
 * ### Minting a Scoped Project Key
 * Permissions are `<action>:<object>` strings such as `read:sandboxes`,
 * `write:images` or `delete:volumes`; `DaytonaV2.ReadOrganization`'s
 * `listPermissions` returns the full catalog.
 *
 * **Example:** A key limited to sandbox management
 * ```typescript
 * const key = yield* DaytonaV2.ProjectApiKey("SandboxWorker", {
 *   permissions: ["read:sandboxes", "write:sandboxes", "delete:sandboxes"],
 * });
 * ```
 *
 * **Example:** A read-only key in another project
 * ```typescript
 * export const Staging = DaytonaV2.Project("Staging", { name: "staging" });
 * export const Reader = DaytonaV2.ProjectApiKey("Reader", {
 *   project: Staging,
 *   permissions: ["read:sandboxes", "read:images"],
 * });
 * ```
 *
 * ### Handing the Token to a Host
 * Runtime bindings mint their own keys; mint one yourself for code that
 * calls Daytona without them, such as an async Worker using Daytona's SDK.
 *
 * **Example:** Bind the token to a Worker as a secret
 * ```typescript
 * const key = yield* DaytonaV2.ProjectApiKey("ApiKey", {
 *   permissions: ["read:sandboxes", "write:sandboxes"],
 * });
 * const api = yield* Cloudflare.Worker("Api", {
 *   main: "./src/api.ts",
 *   env: { DAYTONA_API_KEY: key.token },
 * });
 * ```
 *
 * ### Service Account Keys
 * **Example:** A key owned by a CI service account instead of the deployer
 * ```typescript
 * export const CiBot = DaytonaV2.ServiceAccount("CiBot", { roles: ["developer"] });
 * export const CiKey = DaytonaV2.ProjectApiKey("CiKey", {
 *   serviceAccount: CiBot,
 *   permissions: ["read:sandboxes", "write:sandboxes", "delete:sandboxes"],
 * });
 * ```
 *
 * ### Expiry and Rotation
 * **Example:** Rotate by moving the expiry forward
 * ```typescript
 * // Changing `expiresAt` mints a new key and revokes the old one.
 * export const CiKey = DaytonaV2.ProjectApiKey("CiKey", {
 *   permissions: ["read:sandboxes", "write:sandboxes"],
 *   expiresAt: "2027-03-01T00:00:00Z",
 * });
 * ```
 *
 * ### Daytona v0 Key Sync
 * Daytona copies eligible v2 keys to v0 by default, and the v0 copy can read
 * every sandbox, snapshot and registry in the organization. Alchemy keys
 * stay v2-only unless you set `syncToV0`.
 *
 * **Example:** Let a key also work against the v0 API during a migration
 * ```typescript
 * export const Bridge = DaytonaV2.ProjectApiKey("Bridge", {
 *   permissions: ["read:sandboxes"],
 *   syncToV0: true,
 * });
 * ```
 *
 * @resource
 * @product API Key
 */
export const ProjectApiKey = declarable<ProjectApiKey>()(
  Resource<ProjectApiKey>("DaytonaV2.ProjectApiKey"),
);

/** Daytona v2 created a project API key but returned an empty token. */
export class ProjectApiKeyTokenMissing extends Data.TaggedError(
  "DaytonaV2.ProjectApiKeyTokenMissing",
)<{ readonly keyName: string }> {
  override get message() {
    return `Daytona v2 returned no token for new project API key ${this.keyName}`;
  }
}

const sorted = (items: ReadonlyArray<string>) => [...new Set(items)].sort();

const resolveServiceAccountId = (
  ref: Ref<ApiKeyServiceAccountRef> | undefined,
): string | undefined => {
  if (ref === undefined) return undefined;
  const val = resolved(ref);
  return typeof val === "string" ? val : val.serviceAccountId;
};

const cpAuth = withControlPlaneAuth("DaytonaV2.ProjectApiKey");

const currentEndpoints = cpAuth(
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const config = yield* credentials;
    return {
      apiBaseUrl: config.apiBaseUrl,
      toolboxBaseUrl: config.toolboxBaseUrl,
      region: config.region,
    };
  }),
);

const getKeyById = (projectId: string, keyId: string) =>
  cpAuth(
    apiKeys.getProjectApiKey({ project_id: projectId, key_id: keyId }).pipe(
      Effect.map((k) => (k.revoked_at ? undefined : k)),
      Effect.catchTag("NotFound", () => Effect.undefined),
    ),
  );

const findKeyByName = (projectId: string, name: string) =>
  cpAuth(
    apiKeys.listProjectApiKeys.items({ project_id: projectId }).pipe(
      Stream.filter((k) => !k.revoked_at && k.name === name),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const ProjectApiKeyProvider = () =>
  Provider.effect(
    ProjectApiKey,
    Effect.succeed({
      stables: ["keyId", "projectId", "name", "createdAt", "token"],
      nuke: { skip: true },
      list: Effect.fn(function* () {
        const ctx = yield* currentApiKeyContext.pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );
        if (ctx === undefined || ctx.projectId === undefined) return [];
        const keys = yield* cpAuth(
          apiKeys.listProjectApiKeys.items({ project_id: ctx.projectId }).pipe(Stream.runCollect),
        );
        const active = Array.from(keys).filter((k) => !k.revoked_at && k.id !== ctx.keyId);
        if (active.length === 0) return [];
        const endpoints = yield* currentEndpoints;
        return active.map((k) => ({
          keyId: k.id,
          projectId: k.project_id,
          orgId: ctx.orgId,
          name: k.name,
          permissions: k.project_permissions,
          expiresAt: k.expires_at ?? undefined,
          serviceAccountId: k.service_account_id ?? undefined,
          syncToV0: k.sync_to_v0,
          createdAt: k.created_at,
          ...endpoints,
          token: Redacted.make(""),
        }));
      }),
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        if (output === undefined) return undefined;
        // Project and service account IDs are stable, so a pending one means it
        // is being created or replaced: mint the key again there.
        const props = news as ProjectApiKeyProps;
        if (parentPending(props.project) || parentPending(props.serviceAccount)) {
          return {
            action: "replace",
            deleteFirst:
              props.name !== undefined && (!isResolved(props.name) || props.name === output.name),
          } as const;
        }
        if (!isResolved(news)) return undefined;
        const name = yield* resolveName(
          id,
          news.name,
          olds?.name === news.name ? output.name : undefined,
        );
        const saId = resolveServiceAccountId(news.serviceAccount);
        if (
          (yield* movesProject(news.project, output)) ||
          name !== output.name ||
          !deepEqual(sorted(news.permissions), sorted(output.permissions)) ||
          (news.expiresAt ?? undefined) !== (olds?.expiresAt ?? undefined) ||
          saId !== output.serviceAccountId
        ) {
          return {
            action: "replace",
            deleteFirst: news.name !== undefined && name === output.name,
          } as const;
        }
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const projectId = output?.projectId ?? (yield* projectIdFor(olds?.project));
        const name = yield* resolveName(id, olds?.name, output?.name);
        const byId = output ? yield* getKeyById(projectId, output.keyId) : undefined;
        const observed = byId ?? (yield* findKeyByName(projectId, name));
        if (observed === undefined) return undefined;
        const isSameId = output !== undefined && observed.id === output.keyId;
        const endpoints = yield* currentEndpoints;
        const attrs: ProjectApiKeyAttributes = {
          keyId: observed.id,
          projectId: observed.project_id,
          orgId: isSameId ? output.orgId : undefined,
          name: observed.name,
          permissions: observed.project_permissions,
          expiresAt: observed.expires_at ?? undefined,
          serviceAccountId: observed.service_account_id ?? undefined,
          syncToV0: observed.sync_to_v0,
          createdAt: observed.created_at,
          apiBaseUrl: (isSameId ? output.apiBaseUrl : undefined) ?? endpoints.apiBaseUrl,
          toolboxBaseUrl:
            (isSameId ? output.toolboxBaseUrl : undefined) ?? endpoints.toolboxBaseUrl,
          region: (isSameId ? output.region : undefined) ?? endpoints.region,
          token: isSameId ? output.token : Redacted.make(""),
        };
        return (yield* isOwnedName(id, observed.name, isSameId))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "keyId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output, session }) {
        const projectId = yield* projectIdFor(news.project);
        const name = yield* resolveName(id, news.name, output?.name);
        const endpoints = yield* currentEndpoints;
        // The calling key, so reconcile never revokes the credential it runs with.
        const ctx = yield* currentApiKeyContext.pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

        // A key lives in its project's organization. Reuse a known org only when
        // it belongs to this project; otherwise ask the project.
        const orgId =
          (ctx?.projectId === projectId ? ctx.orgId : undefined) ??
          (output?.projectId === projectId ? output.orgId : undefined) ??
          (yield* organizationOfProject(projectId));

        // Observe
        const byId = output ? yield* getKeyById(projectId, output.keyId) : undefined;
        const observed = byId ?? (yield* findKeyByName(projectId, name));

        if (
          observed !== undefined &&
          output !== undefined &&
          observed.id === output.keyId &&
          Redacted.value(output.token) !== ""
        ) {
          // Sync — `syncToV0` is mutable in place.
          let current = observed;
          const syncToV0 = news.syncToV0 ?? false;
          if (syncToV0 !== current.sync_to_v0) {
            current = yield* cpAuth(
              apiKeys.updateProjectApiKey({
                project_id: projectId,
                key_id: current.id,
                sync_to_v0: syncToV0,
              }),
            );
          }
          return {
            ...output,
            orgId,
            permissions: current.project_permissions,
            expiresAt: current.expires_at ?? undefined,
            syncToV0: current.sync_to_v0,
          };
        }

        // Ensure — re-mint only if the observed key is ours (same saved/adopted ID
        // or generated physical name), and never revoke the caller's own active API key.
        const canRevokeObserved =
          observed !== undefined &&
          observed.id !== ctx?.keyId &&
          ((output !== undefined && observed.id === output.keyId) ||
            (yield* isOwnedName(id, observed.name, false)));
        if (canRevokeObserved) {
          yield* session.note(`Re-minting Daytona v2 project API key ${name}...`);
          yield* cpAuth(
            apiKeys
              .revokeProjectApiKey({ project_id: projectId, key_id: observed.id })
              .pipe(Effect.catchTag("NotFound", () => Effect.void)),
          );
        }

        const created = yield* cpAuth(
          apiKeys.createProjectApiKey({
            project_id: projectId,
            name,
            project_permissions: news.permissions,
            expires_at: news.expiresAt,
            service_account_id: resolveServiceAccountId(news.serviceAccount),
            sync_to_v0: news.syncToV0 ?? false,
          }),
        );
        const token = Redacted.isRedacted(created.token)
          ? created.token
          : Redacted.make(created.token);
        if (Redacted.value(token) === "") {
          return yield* new ProjectApiKeyTokenMissing({ keyName: name });
        }
        return {
          keyId: created.id,
          projectId: created.project_id,
          orgId,
          name: created.name,
          permissions: created.project_permissions,
          expiresAt: created.expires_at ?? undefined,
          serviceAccountId: created.service_account_id ?? undefined,
          syncToV0: created.sync_to_v0,
          createdAt: created.created_at,
          ...endpoints,
          token,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          apiKeys
            .revokeProjectApiKey({ project_id: output.projectId, key_id: output.keyId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
