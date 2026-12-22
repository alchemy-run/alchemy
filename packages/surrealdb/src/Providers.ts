import { Retry as CloudRetry } from "@distilled.cloud/surrealdb-cloud/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { SurrealdbAuth } from "./AuthProvider.ts";
import { Cluster, ClusterProvider } from "./Cluster.ts";
import * as Credentials from "./Credentials.ts";
import { Database, DatabaseProvider } from "./Database.ts";
import { User, UserProvider } from "./User.ts";

/** Service tag bundling the SurrealDB providers, auth and credentials. */
export class Providers extends Provider.ProviderCollection<Providers>()("Surrealdb") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Build the SurrealDB providers Layer: every SurrealDB resource, the profile
 * entry `alchemy profile edit` configures, and the credentials.
 *
 * @example
 * ```ts
 * Alchemy.Stack("App", { providers: Surrealdb.providers() }, ...)
 * ```
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Cluster, Database, User])).pipe(
    Layer.provide(Layer.mergeAll(ClusterProvider(), DatabaseProvider(), UserProvider())),
    // Replaces the SDK's own policy, so `createCluster` opts out with `Retry.none`.
    Layer.provideMerge(Layer.succeed(CloudRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(SurrealdbAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
