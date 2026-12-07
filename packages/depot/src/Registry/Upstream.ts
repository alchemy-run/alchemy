import * as Api from "@distilled.cloud/depot/registry";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { physicalName, ProviderConflict, requireResource } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface UpstreamProps {
  /** Display name. Defaults to a generated name. */
  name?: string;
  /** OCI registry from which Depot should pull. */
  upstreamUrl: string;
  /** Optional registry username. */
  username?: string;
  /** Write-only password for the upstream registry. */
  password?: Redacted.Redacted<string>;
  /** Registry authentication method. */
  authType?: Api.UpstreamRegistryAuthType;
  /** Role for an AWS ECR upstream. */
  roleArn?: string;
}

export type UpstreamLookup = { id: string } | { name: string };
export type Upstream = Resource<
  "Depot.Registry.Upstream",
  UpstreamProps,
  Api.UpstreamRegistry,
  never,
  Providers,
  UpstreamLookup
>;

/**
 * A registry connection for pull-through caching in Depot Registry.
 *
 * ### Connecting an upstream registry
 * **Example:** Connect to a public OCI registry
 * ```typescript
 * const upstream = yield* Depot.Registry.Upstream("PublicImages", {
 *   upstreamUrl: "https://ghcr.io",
 * });
 * ```
 *
 * @resource
 * @product Registry
 */
export const Upstream = Resource<Upstream>("Depot.Registry.Upstream");

const authType = (type: UpstreamProps["authType"]) =>
  type === undefined || type === "UPSTREAM_REGISTRY_AUTH_TYPE_UNSPECIFIED"
    ? "UPSTREAM_REGISTRY_AUTH_TYPE_BASIC"
    : type;

const upstreamConflict = () =>
  new ProviderConflict({
    resource: "upstream registry",
    reason: "The existing Depot upstream registry has a different name or authentication type.",
  });

export const UpstreamProvider = () =>
  Provider.effect(
    Upstream,
    Effect.gen(function* () {
      const list = yield* Api.listUpstreamRegistries;
      const create = yield* Api.createUpstreamRegistry;
      const update = yield* Api.updateUpstreamRegistry;
      const remove = yield* Api.deleteUpstreamRegistry;
      const find = (key: UpstreamLookup) =>
        list({}).pipe(
          Effect.map(({ upstreamRegistries }) =>
            upstreamRegistries.find((registry) =>
              "id" in key ? registry.id === key.id : registry.name === key.name,
            ),
          ),
        );
      return {
        stables: ["id", "name"],
        replacementIdentity: "id",
        list: () => list({}).pipe(Effect.map(({ upstreamRegistries }) => upstreamRegistries)),
        lookup: find,
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!("upstreamUrl" in news)) return { action: "replace", deleteFirst: true } as const;
          const previousName = output?.name ?? olds.name;
          const changesAuth =
            !isResolved(news.authType) ||
            authType(news.authType) !== authType(output?.authType ?? olds.authType);

          if (!isResolved(news.name))
            return { action: "replace", deleteFirst: changesAuth } as const;

          const name = news.name ?? (olds.name === undefined ? undefined : yield* physicalName(id));
          if ((name !== undefined && name !== previousName) || changesAuth) {
            return {
              action: "replace",
              deleteFirst: news.name !== undefined && news.name === previousName,
            } as const;
          }
        }),
        read: Effect.fn(function* ({ id, olds, output, previous, deleteFirst }) {
          if (output) return yield* find({ id: output.id });
          const name = olds?.name ?? (yield* physicalName(id));
          const registry = yield* find({ name });
          if (!registry) return;
          const authMatches = authType(registry.authType) === authType(olds?.authType);

          if (registry.id === previous?.id) {
            if (deleteFirst && !authMatches) return registry;
            return yield* new ProviderConflict({
              resource: "upstream registry",
              reason:
                "The replacement resolves to the current Depot upstream registry. Deploy again once its identity inputs have resolved.",
            });
          }
          if (!authMatches) return yield* upstreamConflict();
          if (deleteFirst)
            return yield* new ProviderConflict({
              resource: "upstream registry",
              reason:
                "The Depot upstream registry already exists at the replacement destination. Deploy again with resolved identity inputs to adopt it.",
            });
          return olds?.name !== undefined ? Unowned(registry) : registry;
        }),
        reconcile: Effect.fn(function* ({ id, news, olds, output }) {
          const current = output && (yield* find({ id: output.id }));
          // A logical rename keeps the generated physical name recorded in state.
          const recordedName = olds && olds.name === undefined ? output?.name : undefined;
          const name = news.name ?? recordedName ?? (yield* physicalName(id));
          if (
            (current &&
              (current.name !== name || authType(news.authType) !== authType(current.authType))) ||
            (olds &&
              (name !== (output?.name ?? olds.name ?? name) ||
                authType(news.authType) !== authType(output?.authType ?? olds.authType)))
          )
            return yield* upstreamConflict();
          const response = current
            ? yield* update({
                upstreamRegistryId: current.id,
                upstreamUrl: news.upstreamUrl,
                username: news.username ?? (current.username ? "" : undefined),
                password: news.password ?? (current.hasPassword ? "" : undefined),
                roleArn: news.roleArn ?? (current.roleArn ? "" : undefined),
              })
            : yield* create({ ...news, name });
          return yield* requireResource(
            response.upstreamRegistry,
            current ? "UpdateUpstreamRegistry" : "CreateUpstreamRegistry",
          );
        }),
        delete: ({ output }) =>
          remove({ upstreamRegistryId: output.id }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );
