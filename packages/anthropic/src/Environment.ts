import * as environments from "@distilled.cloud/anthropic/unstable/beta_environments";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  findOwned,
  hasAnyAlchemyMetadata,
  hasOwnershipMetadata,
  jsonEqual,
  MANAGED_AGENTS_BETA,
  metadataPatch,
  ownershipMetadata,
  physicalName,
  userMetadata,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** The container may reach any host. */
export interface UnrestrictedNetworking {
  type: "unrestricted";
}

/** The container may reach only the hosts you list. */
export interface LimitedNetworking {
  type: "limited";
  /**
   * Domains the container can reach.
   * @default []
   */
  allowedHosts?: string[];
  /**
   * Also allow the MCP servers configured on the agent.
   * @default false
   */
  allowMcpServers?: boolean;
  /**
   * Also allow public package registries (PyPI, npm, …). Must be `true`
   * when `packages` are set.
   * @default false
   */
  allowPackageManagers?: boolean;
}

/**
 * Packages installed into the container before the agent starts. Pin a
 * version with the package manager's own syntax (`pandas==2.2.0`,
 * `express@4.18.0`); an unpinned package installs the latest.
 */
export interface EnvironmentPackages {
  /** Ubuntu/Debian packages. */
  apt?: string[];
  /** Rust crates. */
  cargo?: string[];
  /** Ruby gems. */
  gem?: string[];
  /** Go modules. */
  go?: string[];
  /** Node.js packages. */
  npm?: string[];
  /** Python packages. */
  pip?: string[];
}

export interface EnvironmentProps {
  /**
   * Human-readable name. If omitted, a unique name is generated from the
   * stack, stage and logical ID. Renaming updates the environment in place.
   */
  name?: string;
  /** What the environment is for. */
  description?: string;
  /**
   * Where sessions run: `cloud` is a container Anthropic hosts;
   * `self_hosted` is a worker you run that polls the environment's work
   * queue. Changing it replaces the environment.
   * @default "cloud"
   */
  type?: "cloud" | "self_hosted";
  /**
   * Outbound network policy of a cloud environment.
   * @default { type: "unrestricted" }
   */
  networking?: UnrestrictedNetworking | LimitedNetworking;
  /** Packages installed into a cloud environment's container. */
  packages?: EnvironmentPackages;
  /**
   * Your own key-value metadata. Alchemy adds four keys of its own.
   */
  metadata?: Record<string, string>;
}

export interface EnvironmentAttributes {
  /** The environment's id (`env_…`). Sessions and deployments reference it. */
  environmentId: string;
  /** The environment's name. */
  name: string;
  /** Where sessions run. */
  type: "cloud" | "self_hosted";
  /** Your metadata, without Alchemy's ownership stamp. */
  metadata: Record<string, string>;
  /** When the environment was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link Environment.lookup}: find an environment this stack doesn't manage by its id. */
export interface EnvironmentLookup {
  /** The environment's id (`env_…`). */
  environmentId: string;
}

export interface Environment extends Resource<
  "Anthropic.Environment",
  EnvironmentProps,
  EnvironmentAttributes,
  never,
  Providers,
  EnvironmentLookup
> {}

/**
 * A Claude Managed Agents environment: the template for the container a
 * session runs in. It fixes the packages installed and what the container
 * may reach on the network. Many sessions share one environment; each gets
 * its own container.
 *
 * Alchemy stamps its stack, stage and logical ID into the environment's
 * metadata to recognise the environments it owns.
 * @see https://platform.claude.com/docs/en/managed-agents/environments
 *
 * ### Creating an Environment
 * **Example:** A cloud container with open networking
 * ```typescript
 * const environment = yield* Anthropic.Environment("Sandbox", {});
 * ```
 *
 * ### Networking
 * **Example:** Allow only your API and the package registries
 * ```typescript
 * const environment = yield* Anthropic.Environment("Locked", {
 *   networking: {
 *     type: "limited",
 *     allowedHosts: ["api.example.com"],
 *     allowPackageManagers: true,
 *     allowMcpServers: true,
 *   },
 * });
 * ```
 *
 * ### Packages
 * **Example:** A data analysis container
 * ```typescript
 * const environment = yield* Anthropic.Environment("Analysis", {
 *   packages: {
 *     pip: ["pandas", "numpy", "scikit-learn"],
 *     npm: ["express@4.18.0"],
 *     apt: ["ffmpeg"],
 *   },
 * });
 * ```
 *
 * ### Self-hosted
 * A self-hosted environment runs sessions on your own machines: a worker
 * you run polls the environment's work queue.
 *
 * **Example:** An environment for your own workers
 * ```typescript
 * const environment = yield* Anthropic.Environment("OnPrem", { type: "self_hosted" });
 * ```
 *
 * ### Looking up an existing environment
 * **Example:** Reference an environment created in the Console
 * ```typescript
 * const environment = Anthropic.Environment.lookup({
 *   environmentId: "env_011CZkZ9X2dpNyB7HsEFoRfW",
 * });
 * ```
 *
 * @resource
 * @product Environment
 */
export const Environment = Resource<Environment>("Anthropic.Environment");

const toAttributes = (environment: environments.BetaEnvironment): EnvironmentAttributes => ({
  environmentId: environment.id,
  name: environment.name,
  type: environment.config.type === "self_hosted" ? "self_hosted" : "cloud",
  metadata: userMetadata(environment.metadata),
  createdAt: environment.created_at,
});

/** The full configuration the props describe, every default spelled out. */
const desiredConfig = (
  props: EnvironmentProps,
): environments.BetaCloudConfig | environments.BetaSelfHostedConfig => {
  if (props.type === "self_hosted") return { type: "self_hosted" };
  const networking = props.networking ?? { type: "unrestricted" };
  return {
    type: "cloud",
    networking:
      networking.type === "limited"
        ? {
            type: "limited",
            allowed_hosts: networking.allowedHosts ?? [],
            allow_mcp_servers: networking.allowMcpServers ?? false,
            allow_package_managers: networking.allowPackageManagers ?? false,
          }
        : { type: "unrestricted" },
    packages: {
      type: "packages",
      apt: props.packages?.apt ?? [],
      cargo: props.packages?.cargo ?? [],
      gem: props.packages?.gem ?? [],
      go: props.packages?.go ?? [],
      npm: props.packages?.npm ?? [],
      pip: props.packages?.pip ?? [],
    },
  };
};

/** A live environment by id; `undefined` when it is missing or archived. */
const observeEnvironment = (environmentId: string) =>
  environments
    .getEnvironment({ environment_id: environmentId, anthropicBeta: MANAGED_AGENTS_BETA })
    .pipe(
      Effect.map((environment): environments.BetaEnvironment | undefined =>
        environment.archived_at === null ? environment : undefined,
      ),
      Effect.catchTag("NotFound", () => Effect.undefined),
    );

/** The environment a run that crashed before saving state left behind, if any. */
const findOwnedEnvironment = (id: string, instanceId: string) =>
  findOwned(
    id,
    instanceId,
    environments.listEnvironments.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
  );

export const EnvironmentProvider = () =>
  Provider.effect(
    Environment,
    Effect.gen(function* () {
      return {
        stables: ["environmentId", "createdAt"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output !== undefined && (news.type ?? "cloud") !== output.type) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        lookup: Effect.fn(function* ({ environmentId }) {
          const environment = yield* observeEnvironment(environmentId);
          return environment === undefined ? undefined : toAttributes(environment);
        }),
        read: Effect.fn(function* ({ id, instanceId, output }) {
          const environment =
            output !== undefined
              ? yield* observeEnvironment(output.environmentId)
              : yield* findOwnedEnvironment(id, instanceId);
          if (environment === undefined) return undefined;
          const attrs = toAttributes(environment);
          const ours =
            output !== undefined ||
            (yield* hasOwnershipMetadata(id, instanceId, environment.metadata));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const name = yield* physicalName(id, news.name, 256);
          const metadata = { ...news.metadata, ...(yield* ownershipMetadata(id, instanceId)) };
          const config = desiredConfig(news);
          const description = news.description ?? null;

          // Observe — the id in state, else an environment a crashed run stamped.
          let environment =
            output !== undefined
              ? yield* observeEnvironment(output.environmentId)
              : yield* findOwnedEnvironment(id, instanceId);

          // Ensure
          if (environment === undefined) {
            yield* session.note(`Creating environment ${name}...`);
            environment = yield* environments.createEnvironment({
              anthropicBeta: MANAGED_AGENTS_BETA,
              name,
              description,
              config,
              metadata,
            });
          }

          // Sync — against what the API reports.
          const patch = metadataPatch(environment.metadata, metadata);
          if (
            environment.name !== name ||
            environment.description !== description ||
            patch !== undefined ||
            !jsonEqual(environment.config, config)
          ) {
            environment = yield* environments.updateEnvironment({
              anthropicBeta: MANAGED_AGENTS_BETA,
              environment_id: environment.id,
              name,
              description,
              config,
              metadata: patch,
            });
          }
          return toAttributes(environment);
        }),
        delete: Effect.fn(function* ({ output }) {
          // A self-hosted environment with work no worker took refuses a
          // plain delete. The stack owns the environment, so its queue goes
          // with it: sessions still queued there never started.
          yield* environments
            .deleteEnvironment({
              environment_id: output.environmentId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            })
            .pipe(
              Effect.catchTag("WorkQueueNotEmpty", () =>
                environments.deleteEnvironment({
                  environment_id: output.environmentId,
                  force: true,
                  anthropicBeta: MANAGED_AGENTS_BETA,
                }),
              ),
              Effect.catchTag("NotFound", () => Effect.void),
            );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            environments.listEnvironments.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
          );
          return Array.from(all)
            .filter((environment) => hasAnyAlchemyMetadata(environment.metadata))
            .map(toAttributes);
        }),
      };
    }),
  );
