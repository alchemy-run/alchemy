import * as apiKeys from "@distilled.cloud/daytona-v2/api_keys";
import type { Credentials, Endpoints } from "@distilled.cloud/daytona-v2/Credentials";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { createInternalTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import { fromApiKey, fromRuntimeConfig } from "./Credentials.ts";
import { toLabels } from "./internal/Labels.ts";
import { OrgApiKey } from "./OrgApiKey.ts";
import { ProjectApiKey } from "./ProjectApiKey.ts";

/**
 * How a Daytona v2 runtime binding reaches the API from any host.
 *
 * Daytona v2 does not support third-party cloud OIDC workload federation for
 * project/organization API access; instead, each binding mints its own
 * least-privilege {@link ProjectApiKey} (or {@link OrgApiKey} for org-level
 * reads) for its host at deploy time, keeping the token `Redacted` in the
 * host's `RuntimeContext`. Toolbox calls on a sandbox further mint
 * short-lived sandbox access tokens via `withSandboxToken`.
 */
export interface DaytonaV2Access {
  /**
   * Run Daytona v2 operations with the host's minted key. Provides
   * `Credentials` and `HttpClient`; the result requires only `RuntimeContext`.
   */
  readonly authorize: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext>;
  /** The project ID the key acts on. */
  readonly projectId: Effect.Effect<string, never, RuntimeContext>;
  /** The organization ID the key acts on, when known. */
  readonly orgId: Effect.Effect<string | undefined, never, RuntimeContext>;
}

/**
 * Organization-scoped runtime access, backed by a least-privilege
 * {@link OrgApiKey}.
 */
export interface DaytonaV2OrgAccess {
  readonly authorize: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext>;
  readonly orgId: Effect.Effect<string, never, RuntimeContext>;
}

/**
 * An existing Daytona v2 project API key a binding uses instead of minting its
 * own. Minting a key needs a user session at deploy; an existing key does not,
 * so stacks that hold one can deploy from CI. Read it with `Config.Redacted`
 * in the host's init so Alchemy binds it to the host as a secret.
 */
export interface ExistingApiKey extends Pick<
  Endpoints,
  "apiBaseUrl" | "toolboxBaseUrl" | "region"
> {
  readonly apiKey: Redacted.Redacted<string>;
}

const existingKeyAccess = (key: ExistingApiKey): DaytonaV2Access => {
  const credentials = Layer.mergeAll(Layer.orDie(fromApiKey(key)), FetchHttpClient.layer);
  const authorize = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provide(credentials));
  const current = authorize(apiKeys.getCurrentApiKey({})).pipe(Effect.orDie);
  return {
    authorize,
    projectId: Effect.map(current, (k) => k.project_id),
    orgId: Effect.map(current, (k) => k.context.org_id),
  };
};

/**
 * Resolve once when a binding's layer is built: mints (at deploy) and reads
 * back (at runtime) a least-privilege {@link ProjectApiKey} for the current
 * host, or uses the {@link ExistingApiKey} the binding was given.
 */
export const makeProjectAccess = Effect.gen(function* () {
  const Key = yield* ProjectApiKey;
  return Effect.fn(function* (purpose: string, permissions: string[], existing?: ExistingApiKey) {
    if (existing !== undefined) return existingKeyAccess(existing);
    const host = yield* Binding.Host;
    // Explicitly opt out of v0 key sync so least-privilege v2 runtime keys never
    // inherit Daytona's default `sync_to_v0: true` org-wide v0 read copy.
    const key = yield* Key(`${host?.LogicalId ?? ""}${purpose}ApiKey`, {
      permissions,
      syncToV0: false,
    });
    const token = yield* key.token;
    const apiBaseUrl = yield* key.apiBaseUrl;
    const toolboxBaseUrl = yield* key.toolboxBaseUrl;
    const region = yield* key.region;
    const projectId = yield* key.projectId;
    const orgId = yield* key.orgId;

    const authorize = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const creds = fromRuntimeConfig({
          token: yield* token,
          apiBaseUrl: yield* apiBaseUrl,
          toolboxBaseUrl: yield* toolboxBaseUrl,
          region: yield* region,
        });
        return yield* effect.pipe(Effect.provide(Layer.mergeAll(creds, FetchHttpClient.layer)));
      });

    return {
      authorize,
      projectId,
      orgId,
    } satisfies DaytonaV2Access;
  });
});

/**
 * Resolve once when an org-scoped binding's layer is built: mints (at deploy)
 * and reads back (at runtime) a least-privilege {@link OrgApiKey}.
 */
export const makeOrgAccess = Effect.gen(function* () {
  const Key = yield* OrgApiKey;
  return Effect.fn(function* (purpose: string, permissions: string[]) {
    const host = yield* Binding.Host;
    const key = yield* Key(`${host?.LogicalId ?? ""}${purpose}OrgApiKey`, { permissions });
    const token = yield* key.token;
    const apiBaseUrl = yield* key.apiBaseUrl;
    const orgId = yield* key.orgId;

    const authorize = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const base = yield* apiBaseUrl;
        const creds = fromRuntimeConfig({
          token: yield* token,
          apiBaseUrl: base,
          toolboxBaseUrl: `${base.replace(/\/+$/, "")}/toolbox`,
        });
        return yield* effect.pipe(Effect.provide(Layer.mergeAll(creds, FetchHttpClient.layer)));
      });

    return {
      authorize,
      orgId,
    } satisfies DaytonaV2OrgAccess;
  });
});

/**
 * Ownership labels a runtime binding applies to created sandboxes:
 * `alchemy.stack`, `alchemy.stage`, and `alchemy.id`.
 */
export const makeOwnerLabels = Effect.gen(function* () {
  const host = yield* Binding.Host;
  const id = host?.LogicalId ?? "";
  const owner = Output.fromEffect(createInternalTags(id)) as unknown as {
    bind(key: string): Effect.Effect<unknown>;
  };
  const tags = yield* owner.bind(`${id}DaytonaV2Owner`);
  return Effect.map(
    tags as Effect.Effect<Record<string, string> | undefined, never, RuntimeContext>,
    (labels) => toLabels(labels),
  );
});

/** User labels with Alchemy owner labels on top (`alchemy.*` cannot be overwritten). */
export const withOwnerLabels = (
  user: Record<string, string | undefined> | undefined,
  owner: Record<string, string>,
) => ({
  ...Object.fromEntries(
    Object.entries(user ?? {}).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !entry[0].startsWith("alchemy."),
    ),
  ),
  ...owner,
});
