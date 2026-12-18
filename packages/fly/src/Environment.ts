import type { Config } from "@distilled.cloud/fly-io";
import { Credentials } from "@distilled.cloud/fly-io";
import type { MainTokenInfo } from "@distilled.cloud/fly-io/machines";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";

export class FlyOrgNotFound extends Data.TaggedError("Fly.OrgNotFound")<{
  message: string;
}> {}

/**
 * Fully-resolved Fly.io environment for a stack.
 *
 * `{ apiKey, apiBaseUrl }` comes from distilled `Credentials`. `orgSlug` is
 * the current token's organization (resolved deterministically from
 * `getCurrentToken`), cached for the process. Resolve it inside lifecycle
 * operations with `FlyEnvironment.current`.
 */
export type FlyEnvironmentShape = Config & {
  readonly orgSlug: string;
};

export class FlyEnvironment extends Context.Service<
  FlyEnvironment,
  Effect.Effect<FlyEnvironmentShape>
>()("Fly::Environment") {
  static current = FlyEnvironment.use((env) => env);
  readonly kind = "Environment" as const;
}

const isOrgScopedToken = (token: MainTokenInfo): boolean =>
  (token.apps === undefined || token.apps.length === 0) &&
  (token.restricted_to_machine === undefined || token.restricted_to_machine.length === 0);

/**
 * Deterministically select an organization slug from `getCurrentToken` entries.
 * Fly returns verified tokens in arbitrary order; prefer unrestricted org-wide
 * tokens over app- or machine-restricted ones, then pick the lexicographically
 * smallest non-empty slug so repeated calls agree regardless of wire order.
 */
const selectOrgSlug = (tokens: ReadonlyArray<MainTokenInfo> | undefined): string | undefined => {
  const withOrg = (tokens ?? []).filter(
    (token): token is MainTokenInfo & { org_slug: string } =>
      typeof token.org_slug === "string" && token.org_slug.trim().length > 0,
  );
  if (withOrg.length === 0) return undefined;
  const unrestricted = withOrg.filter(isOrgScopedToken);
  const candidates = unrestricted.length > 0 ? unrestricted : withOrg;
  const slugs = [...new Set(candidates.map((token) => token.org_slug.trim()))].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return slugs[0];
};

/**
 * Discover the current token's organization slug via `getCurrentToken`.
 * Used by {@link fromCredentials} and by {@link Catalog.currentOrgSlug}.
 */
export const resolveOrgSlug = Effect.fn(function* () {
  const info = yield* machines.getCurrentToken({});
  const orgSlug = selectOrgSlug(info.tokens);
  if (orgSlug === undefined) {
    return yield* new FlyOrgNotFound({
      message: "Fly current token did not include an organization slug.",
    });
  }
  return orgSlug;
});

/**
 * Build a `FlyEnvironment` layer from the distilled `Credentials`
 * service. Provide this after `Credentials.fromAuthProvider()`.
 *
 * `orgSlug` is resolved from `getCurrentToken` and cached so App.list /
 * Catalog do not re-hit `/tokens/current` on every call.
 */
export const fromCredentials = () =>
  Layer.effect(
    FlyEnvironment,
    Effect.gen(function* () {
      const creds = yield* Credentials;
      const http = yield* HttpClient.HttpClient;
      return yield* creds.pipe(
        Effect.flatMap((resolved) =>
          resolveOrgSlug().pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(Credentials, creds),
                Layer.succeed(HttpClient.HttpClient, http),
              ),
            ),
            Effect.map((orgSlug) => ({
              ...resolved,
              orgSlug,
            })),
          ),
        ),
        Effect.orDie,
        Effect.cached,
      );
    }),
  );
