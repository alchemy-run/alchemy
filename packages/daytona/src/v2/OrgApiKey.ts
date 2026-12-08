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
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

export interface OrgApiKeyProps {
  /** Organization the key belongs to. Defaults to the credentials' organization. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Key display name. If omitted, generated from stack, stage, and logical ID. Changing replaces. */
  name?: string;
  /** Organization permissions granted to the key (at least one required). Changing replaces. */
  permissions: string[];
  /** Optional ISO 8601 expiry timestamp. Changing replaces. */
  expiresAt?: string;
}

export interface OrgApiKeyAttributes {
  /** API key ID. */
  keyId: string;
  /** Organization ID. */
  orgId: string;
  /** Key display name. */
  name: string;
  /** Granted organization permissions. */
  permissions: string[];
  /** Expiry timestamp, if any. */
  expiresAt: string | undefined;
  /** When the key was created. */
  createdAt: string;
  /** The Daytona v2 API root. */
  apiBaseUrl: string;
  /** Secret bearer token returned once on creation. */
  token: Redacted.Redacted<string>;
}

export type OrgApiKey = Resource<
  "DaytonaV2.OrgApiKey",
  OrgApiKeyProps,
  OrgApiKeyAttributes,
  never,
  Providers
>;

/**
 * A Daytona v2 organization-scoped API key, granting organization-level
 * permissions (such as managing projects, members, roles, audit logs, or
 * private regions).
 *
 * ### Creating an Organization Key
 * **Example:** Read-only organization audit key
 * ```typescript
 * const auditKey = yield* DaytonaV2.OrgApiKey("AuditReader", {
 *   permissions: ["read:audit"],
 * });
 * ```
 *
 * @resource
 * @product API Key
 */
export const OrgApiKey = declarable<OrgApiKey>()(Resource<OrgApiKey>("DaytonaV2.OrgApiKey"));

/** Daytona v2 created an organization API key but returned an empty token. */
export class OrgApiKeyTokenMissing extends Data.TaggedError("DaytonaV2.OrgApiKeyTokenMissing")<{
  readonly keyName: string;
}> {
  override get message() {
    return `Daytona v2 returned no token for new organization API key ${this.keyName}`;
  }
}

const sorted = (items: ReadonlyArray<string>) => [...new Set(items)].sort();

const cpAuth = withControlPlaneAuth("DaytonaV2.OrgApiKey");

const apiRoot = cpAuth(
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    return (yield* credentials).apiBaseUrl;
  }),
);

const getKeyById = (orgId: string, keyId: string) =>
  cpAuth(
    apiKeys.getOrgApiKey({ org_id: orgId, key_id: keyId }).pipe(
      Effect.map((k) => (k.revoked_at ? undefined : k)),
      Effect.catchTag("NotFound", () => Effect.undefined),
    ),
  );

const findKeyByName = (orgId: string, name: string) =>
  cpAuth(
    apiKeys.listOrgApiKeys.items({ org_id: orgId }).pipe(
      Stream.filter((k) => !k.revoked_at && k.name === name),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const OrgApiKeyProvider = () =>
  Provider.effect(
    OrgApiKey,
    Effect.succeed({
      stables: ["keyId", "orgId", "name", "createdAt", "token"],
      nuke: { skip: true },
      list: Effect.fn(function* () {
        const orgId = yield* organizationIdFor(undefined);
        const keys = yield* cpAuth(
          apiKeys.listOrgApiKeys.items({ org_id: orgId }).pipe(Stream.runCollect),
        );
        const active = Array.from(keys).filter((k) => !k.revoked_at);
        if (active.length === 0) return [];
        const apiBaseUrl = yield* apiRoot;
        return active.map((k) => ({
          keyId: k.id,
          orgId: k.org_id,
          name: k.name,
          permissions: k.org_permissions,
          expiresAt: k.expires_at ?? undefined,
          createdAt: k.created_at,
          apiBaseUrl,
          token: Redacted.make(""),
        }));
      }),
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as OrgApiKeyProps;
        if (parentPending(props.organization)) {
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
        if (
          (yield* movesOrganization(news.organization, output)) ||
          name !== output.name ||
          !deepEqual(sorted(news.permissions), sorted(output.permissions)) ||
          (news.expiresAt ?? undefined) !== (olds?.expiresAt ?? undefined)
        ) {
          return {
            action: "replace",
            deleteFirst: news.name !== undefined && name === output.name,
          } as const;
        }
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const name = yield* resolveName(id, olds?.name, output?.name);
        const byId = output ? yield* getKeyById(orgId, output.keyId) : undefined;
        const observed = byId ?? (yield* findKeyByName(orgId, name));
        if (observed === undefined) return undefined;
        const isSameId = output !== undefined && observed.id === output.keyId;
        const attrs: OrgApiKeyAttributes = {
          keyId: observed.id,
          orgId: observed.org_id,
          name: observed.name,
          permissions: observed.org_permissions,
          expiresAt: observed.expires_at ?? undefined,
          createdAt: observed.created_at,
          apiBaseUrl: (isSameId ? output.apiBaseUrl : undefined) ?? (yield* apiRoot),
          token: isSameId ? output.token : Redacted.make(""),
        };
        return (yield* isOwnedName(id, observed.name, isSameId))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "keyId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output, session }) {
        const orgId = yield* organizationIdFor(news.organization);
        const name = yield* resolveName(id, news.name, output?.name);
        const apiBaseUrl = yield* apiRoot;
        const ctx = yield* currentApiKeyContext.pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

        const byId = output ? yield* getKeyById(orgId, output.keyId) : undefined;
        const observed = byId ?? (yield* findKeyByName(orgId, name));
        if (
          observed !== undefined &&
          output !== undefined &&
          observed.id === output.keyId &&
          Redacted.value(output.token) !== ""
        ) {
          return {
            ...output,
            permissions: observed.org_permissions,
            expiresAt: observed.expires_at ?? undefined,
          };
        }
        const canRevokeObserved =
          observed !== undefined &&
          observed.id !== ctx?.keyId &&
          ((output !== undefined && observed.id === output.keyId) ||
            (yield* isOwnedName(id, observed.name, false)));
        if (canRevokeObserved) {
          yield* session.note(`Re-minting Daytona v2 organization API key ${name}...`);
          yield* cpAuth(
            apiKeys
              .revokeOrgApiKey({ org_id: orgId, key_id: observed.id })
              .pipe(Effect.catchTag("NotFound", () => Effect.void)),
          );
        }
        const created = yield* cpAuth(
          apiKeys.createOrgApiKey({
            org_id: orgId,
            name,
            org_permissions: news.permissions,
            expires_at: news.expiresAt,
          }),
        );
        const token = Redacted.isRedacted(created.token)
          ? created.token
          : Redacted.make(created.token);
        if (Redacted.value(token) === "") {
          return yield* new OrgApiKeyTokenMissing({ keyName: name });
        }
        return {
          keyId: created.id,
          orgId: created.org_id,
          name: created.name,
          permissions: created.org_permissions,
          expiresAt: created.expires_at ?? undefined,
          createdAt: created.created_at,
          apiBaseUrl,
          token,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          apiKeys
            .revokeOrgApiKey({ org_id: output.orgId, key_id: output.keyId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
