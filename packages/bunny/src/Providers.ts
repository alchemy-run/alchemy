import { Retry as BunnyRetry } from "@distilled.cloud/bunny/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { BunnyAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { StorageZone, StorageZoneProvider } from "./Storage/StorageZone.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Bunny") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * bunny.net providers and credentials: every bunny.net resource, the
 * bunny.net `AuthProvider` (so `alchemy profile edit` can configure it), the
 * resolved account API key, and an `HttpClient`.
 *
 * @example
 * ```typescript
 * import * as Alchemy from "alchemy";
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 *
 * export default Alchemy.Stack(
 *   "MyStack",
 *   { providers: Bunny.providers(), state: Alchemy.localState() },
 *   Effect.gen(function* () {
 *     const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 *     return { storageZone: assets.name };
 *   }),
 * );
 * ```
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([StorageZone])).pipe(
    Layer.provide(Layer.mergeAll(StorageZoneProvider())),
    Layer.provideMerge(Layer.succeed(BunnyRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(BunnyAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
