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
        list: () => list({}).pipe(Effect.map(({ upstreamRegistries }) => upstreamRegistries)),
        lookup: find,
        diff: Effect.fn(function* ({ olds, news }) {
          if (!("upstreamUrl" in news) || !isResolved(news.name) || !isResolved(news.authType))
            return { action: "replace", deleteFirst: olds.name !== undefined } as const;
          if (olds.name !== news.name || olds.authType !== news.authType) {
            return {
              action: "replace",
              deleteFirst: olds.name !== undefined && olds.name === news.name,
            } as const;
          }
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) return yield* find({ id: output.id });
          const name = olds?.name ?? (yield* physicalName(id));
          const registry = yield* find({ name });
          return registry && olds?.name !== undefined && registry.id !== previous?.id
            ? Unowned(registry)
            : registry;
        }),
        reconcile: Effect.fn(function* ({ id, news, olds, output }) {
          const current = output && (yield* find({ id: output.id }));
          const name = news.name ?? (yield* physicalName(id));
          if (olds && (olds.name !== news.name || olds.authType !== news.authType))
            return yield* new ProviderConflict({ resource: "upstream registry" });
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
