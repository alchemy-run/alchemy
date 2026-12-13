import * as workos from "@distilled.cloud/workos/workos";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";
import { catchNotFound, listAll } from "./Util.ts";

/** Properties for a WorkOS AuthKit post-logout redirect URI. */
export interface LogoutUriProps {
  /** The post-logout redirect URI. Changing it replaces the entry. */
  uri: string;
}

/** Output attributes of a deployed WorkOS logout URI. */
export interface LogoutUriAttributes {
  /** Logout URI id. */
  id: string;
  /** The post-logout redirect URI. */
  uri: string;
  /** Creation timestamp (ISO 8601). */
  createdAt: string;
  /** Last-update timestamp (ISO 8601). */
  updatedAt: string;
}

/** Props for {@link LogoutUri.lookup}: find a logout URI by value. */
export interface LogoutUriLookup {
  /** Logout URI to find. */
  uri: string;
}

export type LogoutUri = Resource<
  "WorkOS.LogoutUri",
  LogoutUriProps,
  LogoutUriAttributes,
  never,
  Providers,
  LogoutUriLookup
>;

/**
 * A post-logout redirect URI registered on the WorkOS AuthKit
 * application: where users land after sign-out. Same shape and lifecycle
 * as {@link RedirectUri}, on the logout endpoint.
 *
 * There is no get-by-id or update operation for logout URIs, so changing
 * `uri` replaces the entry (delete + create) and reads resolve through
 * the list.
 *
 * ### Registering a Logout URI
 * **Example:** Land on the app root after sign-out
 * ```typescript
 * yield* WorkOS.LogoutUri("PostLogout", {
 *   uri: "https://example.com/",
 * });
 * ```
 *
 * @resource
 */
export const LogoutUri = Resource<LogoutUri>("WorkOS.LogoutUri");

const toAttributes = (api: workos.LogoutUri): LogoutUriAttributes => ({
  id: api.id,
  uri: api.uri,
  createdAt: api.created_at,
  updatedAt: api.updated_at,
});

const listUris = () =>
  listAll((after) =>
    workos.ListLogoutUrisController({
      limit: 100,
      ...(after !== undefined ? { after } : {}),
    }),
  );

const findByUri = (uri: string) =>
  Effect.map(listUris(), (all) => all.find((entry) => entry.uri === uri));

const readLogoutUri = Effect.fn(function* ({
  output,
  olds,
}: {
  output?: LogoutUriAttributes;
  olds?: Partial<LogoutUriProps>;
}) {
  const all = yield* listUris();
  if (output?.id) {
    const found = all.find((entry) => entry.id === output.id);
    return found ? toAttributes(found) : undefined;
  }
  if (olds?.uri) {
    const found = all.find((entry) => entry.uri === olds.uri);
    return found ? toAttributes(found) : undefined;
  }
  return undefined;
});

export const LogoutUriProvider = () =>
  Provider.succeed(LogoutUri, {
    stables: ["id"],

    read: readLogoutUri,

    lookup: ({ uri }) =>
      Effect.map(findByUri(uri), (found) => (found ? toAttributes(found) : undefined)),

    list: () => Effect.map(listUris(), (all) => all.map(toAttributes)),

    diff: ({ news, output }) =>
      Effect.succeed(
        isResolved(news) && output && news.uri !== output.uri
          ? { action: "replace" as const }
          : undefined,
      ),

    reconcile: Effect.fn(function* ({ news, output }) {
      const all = yield* listUris();
      let existing = output?.id ? all.find((entry) => entry.id === output.id) : undefined;
      if (!existing && !output?.id) {
        existing = all.find((entry) => entry.uri === news.uri);
      }

      // No update operation exists. diff normally replaces first; tolerate
      // an adoption carrying a different URI by swapping this stack's own
      // entry.
      if (existing && existing.uri !== news.uri) {
        yield* catchNotFound(workos.DeleteLogoutUrisController({ id: existing.id }));
        existing = undefined;
      }

      if (!existing) {
        existing = yield* workos.CreateLogoutUrisController({ uri: news.uri });
      }

      return toAttributes(existing);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* catchNotFound(workos.DeleteLogoutUrisController({ id: output.id }));
    }),
  });
