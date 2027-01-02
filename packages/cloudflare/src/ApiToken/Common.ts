import type { IamResources, PermissionGroupInputMeta } from "@distilled.cloud/cloudflare/accounts";
import {
  PERMISSION_GROUPS,
  PERMISSION_GROUPS_BY_NAME,
  type PermissionGroup,
  type PermissionGroupName,
} from "./PermissionGroups.ts";

/**
 * Resource keys recognized by Cloudflare API token policies.
 *
 * Cloudflare requires the account ID to be embedded directly in the resource
 * key (e.g. `com.cloudflare.api.account.<accountId>`); pass the fully-qualified
 * key — no rewriting is performed.
 *
 * Individual-Worker roles (e.g. `"Individual Workers Editor"`) take a
 * `com.cloudflare.edge.worker.script.<workerId>` key, where `<workerId>` is the
 * Worker's script tag (the Worker's `workerId` attribute). Cloudflare only
 * accepts it nested under the account key, and only on account-owned tokens.
 *
 * @see https://developers.cloudflare.com/fundamentals/api/reference/permissions/
 */
export type ResourceKey =
  | `com.cloudflare.api.account.${string}`
  | `com.cloudflare.api.account.zone.${string}`
  | `com.cloudflare.edge.r2.bucket.${string}`
  | `com.cloudflare.edge.worker.script.${string}`
  | (string & {});

/**
 * A permission group reference: either a typed Cloudflare permission-group
 * name (resolved against the static catalog) or an explicit `{ id }` for
 * names outside the catalog. When several groups share a name, the policy's
 * resource keys select the scope. Pass an explicit `{ id }` if the resource
 * keys don't identify a single group.
 */
export type PermissionGroupRef = PermissionGroupName | { id: string; meta?: PermissionGroupMeta };

/**
 * Descriptive attributes of a permission group, as Cloudflare documents them
 * on token policies. Optional; Cloudflare does not store them on the token.
 */
export type PermissionGroupMeta = PermissionGroupInputMeta;

/**
 * Value of a resource entry in an {@link Policy}. Usually `"*"`, but
 * account-owned tokens must nest zone resources under the account resource —
 * e.g. `{ "com.cloudflare.api.account.<id>": { "com.cloudflare.api.account.zone.*": "*" } }`
 * — so a nested object is also allowed.
 */
export type ResourceScope = string | { [K in ResourceKey]?: string };

/**
 * Resources of a {@link Policy}: every value is a string, or every value is
 * a nested map. Cloudflare takes one of the two forms, not a mix
 * (`map[string] or map[map[string]]`).
 */
export type PolicyResources =
  | { [K in ResourceKey]?: string }
  | { [K in ResourceKey]?: { [K in ResourceKey]?: string } };

export interface Policy {
  effect: "allow" | "deny";
  permissionGroups: PermissionGroupRef[];
  resources: PolicyResources;
}

export interface Condition {
  requestIp?: {
    in?: string[];
    notIn?: string[];
  };
}

export type Props = {
  /**
   * Token name. Defaults to a generated physical name based on the
   * resource's logical id, app name, and stage.
   */
  name?: string;
  /**
   * The Cloudflare account ID that owns this token. Defaults to the
   * account ID resolved from the ambient {@link CloudflareEnvironment}.
   */
  accountId?: string;
  /**
   * Access policies attached to the token. Cloudflare requires at least one
   * policy on a token; if you omit `policies` here, the policies must instead
   * be contributed by bindings (see {@link ApiTokenBinding}).
   */
  policies?: Policy[];
  /** ISO 8601 expiration timestamp. */
  expiresOn?: string;
  /** ISO 8601 "not before" timestamp. */
  notBefore?: string;
  /** Optional usage conditions (e.g. IP allowlist). */
  condition?: Condition;
};

/**
 * Binding contract for {@link AccountApiToken} / {@link UserApiToken}.
 *
 * A binding contributes additional access policies to the token. This lets a
 * downstream resource (e.g. a runtime capability that needs to call a specific
 * Cloudflare API) create a token and attach exactly the policies it requires,
 * without the token's owner having to enumerate them up front.
 *
 * Binding-contributed policies are merged with any `policies` passed directly
 * as props; the union must contain at least one policy.
 */
export type ApiTokenBinding = {
  /** Access policies to attach to the token. */
  policies?: Policy[];
};

/**
 * Collect the policies a token should be created with: those passed directly
 * as props, plus those contributed by bindings.
 */
export const collectPolicies = (
  props: Policy[] | undefined,
  bindings: { data: ApiTokenBinding }[],
): Policy[] => [...(props ?? []), ...bindings.flatMap((binding) => binding.data.policies ?? [])];

export type ResolvedPolicy = {
  effect: "allow" | "deny";
  permissionGroups: { id: string; meta?: PermissionGroupMeta }[];
  resources: IamResources;
};

export const resolvePermissionGroup = (ref: PermissionGroupRef) => {
  if (typeof ref === "string") {
    const group = PERMISSION_GROUPS_BY_NAME[ref];
    if (!group) {
      // Should be unreachable due to the typed union, but guard anyway in
      // case Cloudflare retires a name we still have in the catalog.
      throw new Error(
        `Unknown Cloudflare permission group: "${ref}". Pass an explicit { id } instead.`,
      );
    }
    return { id: group.id };
  }
  return ref.meta ? { id: ref.id, meta: ref.meta } : { id: ref.id };
};

const resolveResources = (resources: PolicyResources): IamResources =>
  isFlatResources(resources) ? withoutUndefined(resources) : withoutUndefined(resources);

const isFlatResources = (
  resources: PolicyResources,
): resources is { [K in ResourceKey]?: string } =>
  Object.values(resources).every((value) => value === undefined || typeof value === "string");

const withoutUndefined = <V>(map: { [key: string]: V | undefined }): { [key: string]: V } => {
  const out: { [key: string]: V } = {};
  for (const [key, value] of Object.entries(map)) {
    if (value === undefined) continue;
    out[key] = value;
  }
  return out;
};

// A nested resource is the target. Its enclosing account owns the token.
const targetKeys = (resources: IamResources) =>
  Object.entries(resources).flatMap(([key, value]) =>
    value === undefined
      ? []
      : typeof value === "string"
        ? [key]
        : Object.keys(withoutUndefined(value)),
  );

const resolvePolicyGroup = (
  ref: PermissionGroupRef,
  resources: IamResources,
  fromState: boolean,
) => {
  if (typeof ref !== "string") return resolvePermissionGroup(ref);
  const candidates: PermissionGroup[] = PERMISSION_GROUPS.filter((group) => group.name === ref);
  if (candidates.length < 2) return resolvePermissionGroup(ref);

  // A zone key also starts with the account scope. Only its longest match counts.
  const scopes = candidates.flatMap((group) => group.scopes).sort((a, b) => b.length - a.length);
  const matches = new Set(
    targetKeys(resources).map((key) =>
      scopes.find((scope) => key === scope || key.startsWith(`${scope}.`)),
    ),
  );
  const groups = candidates.filter((group) => group.scopes.some((scope) => matches.has(scope)));
  if (groups.length === 1 && !matches.has(undefined)) return { id: groups[0]!.id };

  // An ambiguous policy saved by an older version must still be diffable so
  // it can be replaced with an explicit id.
  if (fromState) return resolvePermissionGroup(ref);
  throw new Error(
    `Cloudflare permission group "${ref}" exists in more than one scope. ` +
      "The policy's resources do not identify one group. Pass an explicit { id } instead.",
  );
};

export const resolvePolicies = (policies: Policy[], { fromState = false } = {}): ResolvedPolicy[] =>
  policies.map((policy) => {
    const resources = resolveResources(policy.resources);
    return {
      effect: policy.effect,
      permissionGroups: policy.permissionGroups.map((ref) =>
        resolvePolicyGroup(ref, resources, fromState),
      ),
      resources,
    };
  });

/**
 * Find a `com.cloudflare.edge.worker.script.*` key placed at the top level of
 * a policy's resources. Cloudflare answers those with a 500 that distilled
 * retries indefinitely, so callers reject them up front.
 */
export const findTopLevelWorkerScriptKey = (policies: ResolvedPolicy[]): string | undefined =>
  policies
    .flatMap((policy) => Object.keys(policy.resources))
    .find((key) => key.startsWith("com.cloudflare.edge.worker.script."));

export const policyFingerprint = (policies: ResolvedPolicy[]): string =>
  JSON.stringify(
    policies.map((p) => ({
      effect: p.effect,
      permissionGroups: [...p.permissionGroups]
        .map((g) => ({ id: g.id, meta: g.meta ?? null }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      resources: Object.keys(p.resources)
        .sort()
        .map((k) => [k, p.resources[k]]),
    })),
  );

export const conditionFingerprint = (condition: Condition | undefined): string =>
  JSON.stringify({
    in: [...(condition?.requestIp?.in ?? [])].sort(),
    notIn: [...(condition?.requestIp?.notIn ?? [])].sort(),
  });

export const buildConditionPayload = (condition: Condition | undefined) =>
  condition
    ? {
        requestIp: condition.requestIp
          ? {
              in: condition.requestIp.in,
              notIn: condition.requestIp.notIn,
            }
          : undefined,
      }
    : undefined;
