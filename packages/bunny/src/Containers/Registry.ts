import * as containers from "@distilled.cloud/bunny/containers";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a registry call without saving or returning the registry. */
export class RegistryUnexpectedResponse extends Data.TaggedError("RegistryUnexpectedResponse")<{
  readonly message: string;
}> {}

/** The registry is still the image source of one or more applications. */
export class RegistryInUse extends Data.TaggedError("RegistryInUse")<{
  readonly registryId: number;
  readonly applications: ReadonlyArray<string>;
}> {
  override get message() {
    return `bunny.net container registry ${this.registryId} is in use by applications: ${this.applications.join(", ")}`;
  }
}

/**
 * Kind of registry: Docker Hub, GitHub Container Registry, or any registry
 * that follows the OCI Distribution spec (Harbor, GitLab, Quay, …).
 */
export type RegistryType = "dockerHub" | "gitHub" | "oci";

export interface RegistryProps {
  /**
   * Display name of the registry in the dashboard, at most 50 characters. If
   * omitted, a unique name is generated. Changing it renames the registry in
   * place.
   */
  name?: string;
  /**
   * Kind of registry.
   *
   * Changing it replaces the registry: applications that pull through the
   * old one must be pointed at the new `registryId`.
   */
  type: RegistryType;
  /**
   * Host of an `oci` registry, with an optional port, e.g.
   * `registry.example.com` or `registry.example.com:5000`. The registry must
   * be reachable over HTTPS. Required for `oci`, ignored for the others.
   *
   * Changing it replaces the registry.
   */
  hostName?: string;
  /** User or organization name the registry authenticates. */
  userName: string;
  /**
   * Password or access token with pull access. bunny.net checks it against
   * the registry before saving, and never returns it.
   */
  password: Redacted.Redacted<string>;
}

export interface RegistryAttributes {
  /**
   * Numeric id of the registry. Pass it as an application container's
   * `registry` to pull a private image through these credentials.
   */
  registryId: number;
  /** Display name of the registry. */
  name: string;
  /** Kind of registry. */
  type: RegistryType;
  /** Host images are pulled from, e.g. `docker.io`, `ghcr.io`. */
  hostName: string;
  /** User name the registry authenticates. */
  userName: string;
}

/**
 * Props for {@link Registry.lookup}: find a registry this stack doesn't
 * manage by its display name.
 */
export interface RegistryLookup {
  /** Display name of the registry. */
  name: string;
}

export type Registry = Resource<
  "Bunny.Containers.Registry",
  RegistryProps,
  RegistryAttributes,
  never,
  Providers,
  RegistryLookup
>;

/**
 * Credentials for a private image registry, so Magic Containers applications
 * can pull images from Docker Hub, GitHub Container Registry or any
 * OCI-compliant registry. Public images on Docker Hub and GHCR need no
 * registry.
 *
 * bunny.net has no tags or labels. Alchemy recognises a registry as its own
 * by the generated name; a registry found under a `name` you chose, with no
 * prior state, is treated as someone else's until you deploy with `--adopt`.
 *
 * :::caution
 * Changing `type` or `hostName` replaces the registry, which gets a new
 * `registryId`.
 * :::
 * @see https://docs.bunny.net/docs/magic-containers/image-registries
 *
 * ### Connecting a registry
 * **Example:** GitHub Container Registry with a personal access token
 * ```typescript
 * const ghcr = yield* Bunny.Containers.Registry("Ghcr", {
 *   type: "gitHub",
 *   userName: "acme",
 *   password: yield* Config.Redacted("GHCR_TOKEN"),
 * });
 * ```
 *
 * **Example:** A self-hosted OCI registry
 * ```typescript
 * const harbor = yield* Bunny.Containers.Registry("Harbor", {
 *   type: "oci",
 *   hostName: "harbor.example.com",
 *   userName: "robot$magic-containers",
 *   password: yield* Config.Redacted("HARBOR_SECRET"),
 * });
 * ```
 *
 * ### Pulling a private image
 * **Example:** Run an image through the registry's credentials
 * ```typescript
 * const ghcr = yield* Bunny.Containers.Registry("Ghcr", {
 *   type: "gitHub",
 *   userName: "acme",
 *   password: yield* Config.Redacted("GHCR_TOKEN"),
 * });
 *
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.2",
 *   registry: ghcr.registryId,
 *   endpoints: { web: { port: 8080 } },
 * });
 * ```
 *
 * ### Looking up an existing registry
 * **Example:** Reference a registry added in the dashboard
 * ```typescript
 * const shared = Bunny.Containers.Registry.lookup({ name: "Company registry" });
 * ```
 *
 * @resource
 * @product Magic Containers
 */
export const Registry = Resource<Registry>("Bunny.Containers.Registry");

const registryName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 50, delimiter: "-" });

/** bunny.net keeps only the host: a scheme and a namespace path are dropped. */
const hostOf = (hostName: string) =>
  hostName
    .replace(/^https?:\/\//, "")
    .split("/")[0]!
    .toLowerCase();

const HOSTS: Record<Exclude<RegistryType, "oci">, string> = {
  dockerHub: "docker.io",
  gitHub: "ghcr.io",
};

/** The host a registry of `type` pulls from. */
const desiredHost = (props: Pick<RegistryProps, "type" | "hostName">) =>
  props.type === "oci" ? hostOf(props.hostName ?? "") : HOSTS[props.type];

/** The API returns the host but not the type; the two fixed hosts identify it. */
const typeOfHost = (hostName: string): RegistryType =>
  hostName === HOSTS.dockerHub ? "dockerHub" : hostName === HOSTS.gitHub ? "gitHub" : "oci";

/** The registries every account sees (Docker Hub, GHCR, bunny's own) are not the user's. */
const isUsers = (registry: containers.ContainerRegistry) =>
  registry.isPublic !== true && registry.isPlatformManaged !== true;

export const RegistryProvider = () =>
  Provider.effect(
    Registry,
    Effect.gen(function* () {
      const add = yield* containers.addContainerRegistry;
      const get = yield* containers.getContainerRegistry;
      const update = yield* containers.updateContainerRegistry;
      const del = yield* containers.deleteContainerRegistry;
      const list = yield* containers.listContainerRegistries;

      const toAttrs = Effect.fn(function* (registry: containers.ContainerRegistry) {
        if (registry.id === undefined || !registry.displayName || !registry.hostName) {
          return yield* new RegistryUnexpectedResponse({
            message: `bunny.net container registry "${registry.displayName ?? registry.id}" is missing its id, name or host`,
          });
        }
        return {
          registryId: registry.id,
          name: registry.displayName,
          type: typeOfHost(registry.hostName),
          hostName: registry.hostName,
          userName: registry.userName ?? "",
        } satisfies RegistryAttributes;
      });

      const listOwn = list({}).pipe(Effect.map((page) => (page.items ?? []).filter(isUsers)));

      // Display names are not unique; the id is. A name finds the registry
      // only when there is no id to go by.
      const observe = Effect.fn(function* (registryId: number | undefined, name: string) {
        if (registryId !== undefined) {
          const registry = yield* get({ registryId }).pipe(
            Effect.catchTag(["ContainerRegistryNotFound", "NotFound"], () => Effect.undefined),
          );
          if (registry) return registry;
        }
        const own = yield* listOwn;
        return own.find((registry) => registry.displayName === name);
      });

      return {
        stables: ["registryId", "type", "hostName"],

        list: () =>
          listOwn.pipe(
            Effect.map((own) => own.filter((registry) => looksAlchemyNamed(registry.displayName))),
            Effect.flatMap(Effect.forEach(toAttrs)),
          ),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (news.type !== output.type || desiredHost(news) !== output.hostName) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* registryName(id, olds?.name));
          const registry = yield* observe(output?.registryId, name);
          if (!registry) return undefined;
          const attrs = yield* toAttrs(registry);
          // bunny.net has no tags: a registry found under an explicit,
          // user-chosen name without prior state may belong to someone else.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, olds, output }) {
          const name = yield* registryName(id, news.name);
          const body = {
            displayName: name,
            type: news.type,
            hostName: news.type === "oci" ? desiredHost(news) : undefined,
            passwordCredentials: { userName: news.userName, password: news.password },
          };

          // Observe, then ensure. The old name finds a registry that is
          // being renamed when the id is gone from state.
          const observed = yield* observe(output?.registryId, output?.name ?? name);
          if (observed?.id === undefined) {
            const saved = yield* add(body);
            if (saved.id === undefined || saved.id === null) {
              return yield* new RegistryUnexpectedResponse({
                message: `bunny.net did not save container registry "${name}": ${saved.error ?? saved.status}`,
              });
            }
            const updated = yield* get({ registryId: saved.id });
            return yield* toAttrs(updated);
          }

          // Sync. The password is never returned, so the last deployed one
          // is the only baseline; an adopted registry (no `olds`) is written
          // once to make it match.
          const inSync =
            observed.displayName === name &&
            observed.userName === news.userName &&
            olds !== undefined &&
            reveal(olds.password) === reveal(news.password);
          if (inSync) return yield* toAttrs(observed);

          yield* update({ registryId: observed.id, ...body });
          const current = yield* get({ registryId: observed.id });
          return yield* toAttrs(current);
        }),

        // A deleted application releases its registry a moment after the
        // delete call returns, so "in use" is retried briefly.
        delete: Effect.fn(function* ({ output }) {
          yield* del({ registryId: output.registryId }).pipe(
            Effect.flatMap((result) =>
              // The wire answers PascalCase where the spec says camelCase.
              result.status?.toLowerCase() === "inuse" || (result.applications?.length ?? 0) > 0
                ? Effect.fail(
                    new RegistryInUse({
                      registryId: output.registryId,
                      applications: result.applications ?? [],
                    }),
                  )
                : Effect.void,
            ),
            Effect.retry({
              while: (error) => error._tag === "RegistryInUse" || error._tag === "Conflict",
              schedule: Schedule.spaced("3 seconds"),
              times: 8,
            }),
          );
        }),

        lookup: Effect.fn(function* ({ name }) {
          const registry = yield* observe(undefined, name);
          return registry ? yield* toAttrs(registry) : undefined;
        }),
      };
    }),
  );
