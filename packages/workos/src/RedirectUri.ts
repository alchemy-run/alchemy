import * as workos from "@distilled.cloud/workos/workos";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";
import { catchNotFound, listAll } from "./Util.ts";

/** Properties for a WorkOS AuthKit redirect URI. The URI is the identity. */
export interface RedirectUriProps {
  /** The redirect URI itself (e.g. an auth callback URL). Changing it replaces the URI. */
  uri: string;
}

/** Output attributes of a deployed WorkOS redirect URI. */
export interface RedirectUriAttributes {
  /** Redirect URI id. */
  id: string;
  /** The redirect URI. */
  uri: string;
  /** Creation timestamp (ISO 8601). */
  createdAt: string;
  /** Last-update timestamp (ISO 8601). */
  updatedAt: string;
}

/** Props for {@link RedirectUri.lookup}: find a redirect URI by value. */
export interface RedirectUriLookup {
  /** Redirect URI to find. */
  uri: string;
}

export type RedirectUri = Resource<
  "WorkOS.RedirectUri",
  RedirectUriProps,
  RedirectUriAttributes,
  never,
  Providers,
  RedirectUriLookup
>;

/**
 * A redirect URI registered on the WorkOS AuthKit application. WorkOS
 * only redirects sign-in results to registered URIs, so every callback
 * origin the app uses needs one entry here.
 *
 * Adoption is by `uri` value. The WorkOS update operation cannot change
 * a URI, so changing `uri` replaces the entry (delete + create).
 *
 * ### Registering a Redirect URI
 * **Example:** The production auth callback
 * ```typescript
 * yield* WorkOS.RedirectUri("ProdCallback", {
 *   uri: "https://example.com/api/auth/callback",
 * });
 * ```
 *
 * @resource
 */
export const RedirectUri = Resource<RedirectUri>("WorkOS.RedirectUri");

const toAttributes = (api: workos.RedirectUri): RedirectUriAttributes => ({
  id: api.id ?? "",
  uri: api.uri ?? "",
  createdAt: api.created_at ?? "",
  updatedAt: api.updated_at ?? "",
});

const getById = (id: string) => catchNotFound(workos.GetRedirectUrisController({ id }));

const listUris = () =>
  listAll((after) =>
    workos.ListRedirectUrisController({
      limit: 100,
      ...(after !== undefined ? { after } : {}),
    }),
  );

const findByUri = (uri: string) =>
  Effect.map(listUris(), (all) => all.find((entry) => entry.uri === uri));

const readRedirectUri = Effect.fn(function* ({
  output,
  olds,
}: {
  output?: RedirectUriAttributes;
  olds?: Partial<RedirectUriProps>;
}) {
  if (output?.id) {
    const found = yield* getById(output.id);
    return found ? toAttributes(found) : undefined;
  }
  if (olds?.uri) {
    const found = yield* findByUri(olds.uri);
    return found ? toAttributes(found) : undefined;
  }
  return undefined;
});

export const RedirectUriProvider = () =>
  Provider.succeed(RedirectUri, {
    stables: ["id"],

    read: readRedirectUri,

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
      let existing = output?.id ? yield* getById(output.id) : undefined;
      if (!existing && !output?.id) {
        existing = yield* findByUri(news.uri);
      }

      // The update operation cannot change a URI. diff normally replaces
      // first; tolerate an adoption carrying a different URI by swapping
      // this stack's own entry.
      if (existing && existing.uri !== news.uri) {
        yield* catchNotFound(workos.DeleteRedirectUrisController({ id: existing.id ?? "" }));
        existing = undefined;
      }

      if (!existing) {
        existing = yield* workos.CreateRedirectUrisController({ uri: news.uri });
      }

      return toAttributes(existing);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* catchNotFound(workos.DeleteRedirectUrisController({ id: output.id }));
    }),
  });
