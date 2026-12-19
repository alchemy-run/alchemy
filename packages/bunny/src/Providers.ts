import { Retry as BunnyRetry } from "@distilled.cloud/bunny/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ApiKey, ApiKeyProvider } from "./Account/ApiKey.ts";
import { BunnyAuth } from "./AuthProvider.ts";
import { EdgeRule, EdgeRuleProvider } from "./CDN/EdgeRule.ts";
import {
  Hostname as CdnHostname,
  HostnameProvider as CdnHostnameProvider,
} from "./CDN/Hostname.ts";
import { PullZone, PullZoneProvider } from "./CDN/PullZone.ts";
import {
  Application as ContainerApplication,
  ApplicationProvider as ContainerApplicationProvider,
} from "./Containers/Application.ts";
import { LogForwarding, LogForwardingProvider } from "./Containers/LogForwarding.ts";
import {
  Registry as ContainerRegistry,
  RegistryProvider as ContainerRegistryProvider,
} from "./Containers/Registry.ts";
import * as Credentials from "./Credentials.ts";
import { Database, DatabaseProvider } from "./Database/Database.ts";
import { Record as DnsRecord, RecordProvider as DnsRecordProvider } from "./DNS/Record.ts";
import { Zone as DnsZone, ZoneProvider as DnsZoneProvider } from "./DNS/Zone.ts";
import { LoadBalancer, LoadBalancerProvider } from "./LoadBalancing/LoadBalancer.ts";
import {
  Origin as LoadBalancerOrigin,
  OriginProvider as LoadBalancerOriginProvider,
} from "./LoadBalancing/Origin.ts";
import {
  OriginGroup as LoadBalancerOriginGroup,
  OriginGroupProvider as LoadBalancerOriginGroupProvider,
} from "./LoadBalancing/OriginGroup.ts";
import { EdgeScript, EdgeScriptProvider } from "./Scripting/EdgeScript.ts";
import {
  Secret as ScriptSecret,
  SecretProvider as ScriptSecretProvider,
} from "./Scripting/Secret.ts";
import {
  Variable as ScriptVariable,
  VariableProvider as ScriptVariableProvider,
} from "./Scripting/Variable.ts";
import { StorageZone, StorageZoneProvider } from "./Storage/StorageZone.ts";
import { Collection, CollectionProvider } from "./Stream/Collection.ts";
import { VideoLibrary, VideoLibraryProvider } from "./Stream/VideoLibrary.ts";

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
  Layer.effect(
    Providers,
    Provider.collection([
      ContainerApplication,
      LogForwarding,
      ContainerRegistry,
      ApiKey,
      LoadBalancer,
      LoadBalancerOriginGroup,
      LoadBalancerOrigin,
      EdgeRule,
      CdnHostname,
      PullZone,
      DnsRecord,
      DnsZone,
      Database,
      EdgeScript,
      ScriptSecret,
      ScriptVariable,
      StorageZone,
      Collection,
      VideoLibrary,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ContainerApplicationProvider(),
        LogForwardingProvider(),
        ContainerRegistryProvider(),
        ApiKeyProvider(),
        LoadBalancerProvider(),
        LoadBalancerOriginGroupProvider(),
        LoadBalancerOriginProvider(),
        EdgeRuleProvider(),
        CdnHostnameProvider(),
        PullZoneProvider(),
        DnsRecordProvider(),
        DnsZoneProvider(),
        DatabaseProvider(),
        EdgeScriptProvider(),
        ScriptSecretProvider(),
        ScriptVariableProvider(),
        StorageZoneProvider(),
        CollectionProvider(),
        VideoLibraryProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(BunnyRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(BunnyAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
