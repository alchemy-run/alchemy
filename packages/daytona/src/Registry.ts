import * as registries from "@distilled.cloud/daytona/v2/registries";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { rejectV0State } from "./internal/V0State.ts";
import type { Providers } from "./Providers.ts";

export type RegistryKind = registries.RegistryKind;

export interface RegistryProps {
  /**
   * Registry host, e.g. `ghcr.io`, `index.docker.io`, or an ECR host.
   * Changing it replaces the registry entry.
   */
  host: string;
  /**
   * Authentication kind: `"basic"`, `"ghcr"`, `"gcr"`, `"ecr"`, or `"ecr_role"`.
   * For `"ecr_role"`, set `username` to the IAM role ARN and omit `password`.
   * @default "basic"
   */
  kind?: RegistryKind;
  /** Registry username (or IAM role ARN when `kind` is `"ecr_role"`). Updated in place. */
  username: string;
  /**
   * Registry password or access token (write-only). Required for every kind
   * except `"ecr_role"`. Updated in place.
   */
  password?: string | Redacted.Redacted<string>;
  /** Optional user-facing description. Updated in place. */
  description?: string;
}

export interface RegistryAttributes {
  /** Normalized registry host (Docker Hub aliases collapse to `index.docker.io`). */
  host: string;
  /** Authentication kind. */
  kind: RegistryKind;
  /** Registry username (or IAM role ARN for `ecr_role`). */
  username: string;
  /** Optional description. */
  description: string | undefined;
  /** When the registry credentials were created. */
  createdAt: string;
  /** When the registry credentials were last updated. */
  updatedAt: string;
}

export type Registry = Resource<
  "Daytona.Registry",
  RegistryProps,
  RegistryAttributes,
  never,
  Providers,
  RegistryLookup
>;

/** Props for {@link Registry.lookup}: find registry credentials by host. */
export interface RegistryLookup {
  /** Registry host. */
  host: string;
}

/**
 * Private container registry credentials in a Daytona project, keyed by
 * `host`. Daytona matches the image's registry host automatically when
 * pulling private images into {@link Image} or {@link Sandbox}, so nothing
 * references the registry directly; declare it before the images that pull
 * from it.
 *
 * :::caution
 * A project holds one set of credentials per host, and changing `host`
 * replaces them. Docker Hub aliases (`docker.io`, `registry-1.docker.io`,
 * `registry.hub.docker.com`) are the same host, `index.docker.io`.
 * `username`, `password`, `kind` and `description` update in place; the
 * password is written on every deploy, since Daytona never returns it.
 * :::
 *
 * ### Docker Hub
 * **Example:** Pull private Docker Hub images with an access token
 * ```typescript
 * export const DockerHub = Daytona.Registry("DockerHub", {
 *   host: "docker.io",
 *   username: "acme",
 *   password: Config.Redacted("DOCKERHUB_TOKEN"),
 * });
 * ```
 *
 * ### GitHub Container Registry
 * **Example:** Authenticate to GHCR with a personal access token
 * ```typescript
 * export const Ghcr = Daytona.Registry("Ghcr", {
 *   host: "ghcr.io",
 *   kind: "ghcr",
 *   username: "acme-org",
 *   password: Config.Redacted("GHCR_TOKEN"),
 * });
 * ```
 *
 * ### Amazon ECR
 * **Example:** Let Daytona assume an IAM role without storing static keys
 * ```typescript
 * export const Ecr = Daytona.Registry("Ecr", {
 *   host: "123456789012.dkr.ecr.us-east-1.amazonaws.com",
 *   kind: "ecr_role",
 *   username: "arn:aws:iam::123456789012:role/daytona-ecr-pull",
 * });
 * ```
 *
 * ### Rotating Credentials
 * **Example:** Read the token from config and redeploy to rotate it
 * ```typescript
 * // Changing the token updates the credentials in place.
 * export const Ghcr = Daytona.Registry("Ghcr", {
 *   host: "ghcr.io",
 *   kind: "ghcr",
 *   username: "acme-bot",
 *   password: Config.Redacted("GHCR_TOKEN_2026_12"),
 *   description: "acme-bot read:packages token",
 * });
 * ```
 *
 * ### Pulling a Private Image
 * **Example:** Boot a sandbox from an image on GHCR
 * ```typescript
 * import * as Output from "alchemy/Output";
 *
 * // In the Stack: build the reference from the registry's `host`, so the
 * // pull waits until the credentials exist.
 * const ghcr = yield* Daytona.Registry("Ghcr", {
 *   host: "ghcr.io",
 *   kind: "ghcr",
 *   username: "acme-org",
 *   password: Config.Redacted("GHCR_TOKEN"),
 * });
 * const agent = yield* Daytona.Image("Agent", {
 *   image: Output.interpolate`${ghcr.host}/acme-org/agent:1.4.2`,
 * });
 * const runner = yield* Daytona.Sandbox("Runner", { image: agent });
 * ```
 *
 * ### Looking up an Existing Registry
 * **Example:** Reference registry credentials managed outside this stack
 * ```typescript
 * const ghcr = Daytona.Registry.lookup({ host: "ghcr.io" });
 * ```
 *
 * @resource
 * @product Registry
 */
export const Registry = Resource<Registry>("Daytona.Registry");

const toAttributes = (r: registries.Registry): RegistryAttributes => ({
  host: r.host,
  kind: r.kind,
  username: r.username,
  description: r.description ?? undefined,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const DOCKER_HUB_ALIASES = new Set([
  "docker.io",
  "registry-1.docker.io",
  "registry.hub.docker.com",
]);

const normalizeRegistryHost = (host: string): string => {
  const lower = host.trim().toLowerCase();
  return DOCKER_HUB_ALIASES.has(lower) ? "index.docker.io" : lower;
};

// The live API answers `GET /registries/{host}` with 404 even for a registry
// it just stored (seen 2026-12-02, again 2026-12-07), so observe through the
// list instead.
const getRegistryByHost = (host: string) => {
  const wanted = normalizeRegistryHost(host);
  return registries.listRegistries.items({}).pipe(
    Stream.filter((r) => r.host === wanted),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
  );
};

export const RegistryProvider = () =>
  Provider.effect(
    Registry,
    Effect.succeed({
      stables: ["host", "createdAt"],
      list: Effect.fn(function* () {
        const all = yield* registries.listRegistries.items({}).pipe(Stream.runCollect);
        return Array.from(all).map(toAttributes);
      }),
      diff: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.Registry", output, "host");
        if (!isResolved(news) || output === undefined) return undefined;
        if (normalizeRegistryHost(news.host) !== normalizeRegistryHost(output.host)) {
          return { action: "replace" } as const;
        }
      }),
      lookup: Effect.fn(function* ({ host }) {
        const found = yield* getRegistryByHost(host);
        return found === undefined ? undefined : toAttributes(found);
      }),
      read: Effect.fn(function* ({ olds, output, previous }) {
        yield* rejectV0State("Daytona.Registry", output, "host");
        const host = output?.host ?? olds?.host;
        if (host === undefined) return undefined;
        const found = yield* getRegistryByHost(host);
        if (found === undefined) return undefined;
        const attrs = toAttributes(found);
        // Registries are keyed solely by host and have no labels or generated names.
        return output !== undefined ? attrs : unownedUnlessPrevious(attrs, previous, "host");
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.Registry", output, "host");
        // `PUT /registries/{host}` is an idempotent upsert; password is write-only.
        const saved = yield* registries.setRegistry({
          host: normalizeRegistryHost(news.host),
          kind: news.kind,
          username: news.username,
          password: news.password,
          description: news.description ?? null,
        });
        return toAttributes(saved);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* rejectV0State("Daytona.Registry", output, "host");
        yield* registries
          .deleteRegistry({ host: output.host })
          .pipe(Effect.catchTag("NotFound", () => Effect.void));
      }),
    }),
  );
