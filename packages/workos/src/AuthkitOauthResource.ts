import * as workos from "@distilled.cloud/workos/workos";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";
import { catchNotFound, listAll } from "./Util.ts";

/**
 * Properties for an AuthKit OAuth resource indicator (the MCP resource
 * values an authorization server accepts). The uri is the identity.
 */
export interface AuthkitOauthResourceProps {
  /** The resource indicator URI. Changing it replaces the entry. */
  uri: string;
  /** Mark as the default resource indicator. Applied at creation (there is no update operation; changing it recreates the entry). */
  default?: boolean;
}

/** Output attributes of a deployed AuthKit OAuth resource. */
export interface AuthkitOauthResourceAttributes {
  /** OAuth resource id. */
  id: string;
  /** The resource indicator URI. */
  uri: string;
  /** Whether this is the default resource indicator. */
  isDefault: boolean;
  /** Creation timestamp (ISO 8601). */
  createdAt: string;
  /** Last-update timestamp (ISO 8601). */
  updatedAt: string;
}

/** Props for {@link AuthkitOauthResource.lookup}: find a resource by URI. */
export interface AuthkitOauthResourceLookup {
  /** Resource indicator URI to find. */
  uri: string;
}

export type AuthkitOauthResource = Resource<
  "WorkOS.AuthkitOauthResource",
  AuthkitOauthResourceProps,
  AuthkitOauthResourceAttributes,
  never,
  Providers,
  AuthkitOauthResourceLookup
>;

/**
 * An AuthKit OAuth resource indicator: a resource URI the AuthKit
 * authorization server will mint tokens for (e.g. an MCP server URL).
 *
 * Adoption is by `uri` value. There is no get-by-id or update operation,
 * so reads resolve through the list, changing `uri` replaces the entry,
 * and changing `default` recreates it.
 *
 * ### Registering an OAuth Resource
 * **Example:** An MCP server as the default resource
 * ```typescript
 * yield* WorkOS.AuthkitOauthResource("McpResource", {
 *   uri: "https://example.com/mcp",
 *   default: true,
 * });
 * ```
 *
 * @resource
 */
export const AuthkitOauthResource = Resource<AuthkitOauthResource>("WorkOS.AuthkitOauthResource");

const toAttributes = (api: workos.AuthkitOauthResource): AuthkitOauthResourceAttributes => ({
  id: api.id,
  uri: api.uri,
  isDefault: api.default,
  createdAt: api.created_at,
  updatedAt: api.updated_at,
});

const listResources = () =>
  listAll((after) =>
    workos.ListAuthkitOauthResourcesController({
      limit: 100,
      ...(after !== undefined ? { after } : {}),
    }),
  );

const findByUri = (uri: string) =>
  Effect.map(listResources(), (all) => all.find((entry) => entry.uri === uri));

const readAuthkitOauthResource = Effect.fn(function* ({
  output,
  olds,
}: {
  output?: AuthkitOauthResourceAttributes;
  olds?: Partial<AuthkitOauthResourceProps>;
}) {
  const all = yield* listResources();
  if (output?.id) {
    const found = all.find((entry) => entry.id === output.id);
    if (found) return toAttributes(found);
  }
  if (olds?.uri) {
    const found = all.find((entry) => entry.uri === olds.uri);
    return found ? toAttributes(found) : undefined;
  }
  return undefined;
});

export const AuthkitOauthResourceProvider = () =>
  Provider.succeed(AuthkitOauthResource, {
    stables: ["id"],

    read: readAuthkitOauthResource,

    lookup: ({ uri }) =>
      Effect.map(findByUri(uri), (found) => (found ? toAttributes(found) : undefined)),

    list: () => Effect.map(listResources(), (all) => all.map(toAttributes)),

    diff: ({ news, output }) =>
      Effect.succeed(
        isResolved(news) && output && news.uri !== output.uri
          ? { action: "replace" as const }
          : undefined,
      ),

    reconcile: Effect.fn(function* ({ news, output }) {
      const all = yield* listResources();
      let existing: workos.AuthkitOauthResource | undefined;
      if (output?.id) {
        existing = all.find((entry) => entry.id === output.id);
      } else {
        existing = all.find((entry) => entry.uri === news.uri);
      }

      // No update operation exists: a different uri (or a default flag
      // that no longer matches) recreates this stack's own entry. diff
      // normally replaces first on a uri change.
      if (
        existing &&
        (existing.uri !== news.uri ||
          (news.default !== undefined && existing.default !== news.default))
      ) {
        yield* catchNotFound(workos.DeleteAuthkitOauthResourcesController({ id: existing.id }));
        existing = undefined;
      }

      if (!existing) {
        existing = yield* workos.CreateAuthkitOauthResourcesController({
          uri: news.uri,
          ...(news.default !== undefined ? { default: news.default } : {}),
        });
      }

      return toAttributes(existing);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* catchNotFound(workos.DeleteAuthkitOauthResourcesController({ id: output.id }));
    }),
  });
