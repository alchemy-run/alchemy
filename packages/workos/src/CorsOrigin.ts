import * as workos from "@distilled.cloud/workos/workos";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";
import { catchNotFound, listAll } from "./Util.ts";

/** Properties for a WorkOS AuthKit CORS origin. The origin is the identity. */
export interface CorsOriginProps {
  /** The origin (scheme + host + port). Changing it replaces the entry. */
  origin: string;
}

/** Output attributes of a deployed WorkOS CORS origin. */
export interface CorsOriginAttributes {
  /** CORS origin id. */
  id: string;
  /** The origin. */
  origin: string;
  /** Creation timestamp (ISO 8601). */
  createdAt: string;
  /** Last-update timestamp (ISO 8601). */
  updatedAt: string;
}

/** Props for {@link CorsOrigin.lookup}: find a CORS origin by value. */
export interface CorsOriginLookup {
  /** Origin to find. */
  origin: string;
}

export type CorsOrigin = Resource<
  "WorkOS.CorsOrigin",
  CorsOriginProps,
  CorsOriginAttributes,
  never,
  Providers,
  CorsOriginLookup
>;

/**
 * A CORS origin allowed to call WorkOS AuthKit browser APIs from the
 * registered application. Adoption is by `origin` value. There is no
 * update operation, so changing `origin` replaces the entry
 * (delete + create).
 *
 * ### Allowing a CORS Origin
 * **Example:** The production origin
 * ```typescript
 * yield* WorkOS.CorsOrigin("AppOrigin", { origin: "https://example.com" });
 * ```
 *
 * @resource
 */
export const CorsOrigin = Resource<CorsOrigin>("WorkOS.CorsOrigin");

const toAttributes = (api: workos.CorsOriginResponse): CorsOriginAttributes => ({
  id: api.id ?? "",
  origin: api.origin ?? "",
  createdAt: api.created_at ?? "",
  updatedAt: api.updated_at ?? "",
});

const listOrigins = () =>
  listAll((after) =>
    workos.ListCorsOriginsController({
      limit: 100,
      ...(after !== undefined ? { after } : {}),
    }),
  );

const findByOrigin = (origin: string) =>
  Effect.map(listOrigins(), (all) => all.find((entry) => entry.origin === origin));

// No get-by-id operation exists for CORS origins, so read resolves
// through the list like lookup does.
const readCorsOrigin = Effect.fn(function* ({
  output,
  olds,
}: {
  output?: CorsOriginAttributes;
  olds?: Partial<CorsOriginProps>;
}) {
  const all = yield* listOrigins();
  if (output?.id) {
    const found = all.find((entry) => entry.id === output.id);
    return found ? toAttributes(found) : undefined;
  }
  if (olds?.origin) {
    const found = all.find((entry) => entry.origin === olds.origin);
    return found ? toAttributes(found) : undefined;
  }
  return undefined;
});

export const CorsOriginProvider = () =>
  Provider.succeed(CorsOrigin, {
    stables: ["id"],

    read: readCorsOrigin,

    lookup: ({ origin }) =>
      Effect.map(findByOrigin(origin), (found) => (found ? toAttributes(found) : undefined)),

    list: () => Effect.map(listOrigins(), (all) => all.map(toAttributes)),

    diff: ({ news, output }) =>
      Effect.succeed(
        isResolved(news) && output && news.origin !== output.origin
          ? { action: "replace" as const }
          : undefined,
      ),

    reconcile: Effect.fn(function* ({ news, output }) {
      const all = yield* listOrigins();
      let existing = output?.id ? all.find((entry) => entry.id === output.id) : undefined;
      if (!existing && !output?.id) {
        existing = all.find((entry) => entry.origin === news.origin);
      }

      // No update operation exists. diff normally replaces first; tolerate
      // an adoption carrying a different origin by swapping this stack's
      // own entry.
      if (existing && existing.origin !== news.origin) {
        yield* catchNotFound(workos.DeleteCorsOriginsController({ id: existing.id ?? "" }));
        existing = undefined;
      }

      if (!existing) {
        existing = yield* workos.CreateCorsOriginsControllerCorsOrigin({
          origin: news.origin,
        });
      }

      return toAttributes(existing);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* catchNotFound(workos.DeleteCorsOriginsController({ id: output.id }));
    }),
  });
