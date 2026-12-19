import { DockerLive } from "@alchemy.run/docker/Docker";
import { Retry as BunnyRetry } from "@distilled.cloud/bunny/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Command from "alchemy/Command";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import { Random, RandomProvider } from "alchemy/Random";
import {
  Server as WebsiteServer,
  ServerProvider as WebsiteServerProvider,
} from "alchemy/Website/Server";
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
import { DatabaseToken, DatabaseTokenProvider } from "./Database/DatabaseToken.ts";
import { AdapterLive as DnsAdapterLive } from "./DNS/Adapter.ts";
import { Record as DnsRecord, RecordProvider as DnsRecordProvider } from "./DNS/Record.ts";
import {
  RecordList as DnsRecordList,
  RecordListProvider as DnsRecordListProvider,
} from "./DNS/RecordList.ts";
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
import {
  AccessList as ShieldAccessList,
  AccessListProvider as ShieldAccessListProvider,
} from "./Shield/AccessList.ts";
import {
  RateLimit as ShieldRateLimit,
  RateLimitProvider as ShieldRateLimitProvider,
} from "./Shield/RateLimit.ts";
import {
  WafRule as ShieldWafRule,
  WafRuleProvider as ShieldWafRuleProvider,
} from "./Shield/WafRule.ts";
import { Zone as ShieldZone, ZoneProvider as ShieldZoneProvider } from "./Shield/Zone.ts";
import { StorageZone, StorageZoneProvider } from "./Storage/StorageZone.ts";
import { Collection, CollectionProvider } from "./Stream/Collection.ts";
import { VideoLibrary, VideoLibraryProvider } from "./Stream/VideoLibrary.ts";
import { AssetDeployment, AssetDeploymentProvider } from "./Website/AssetDeployment.ts";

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
      DnsRecordList,
      DnsZone,
      Database,
      DatabaseToken,
      EdgeScript,
      ScriptSecret,
      ScriptVariable,
      ShieldAccessList,
      ShieldRateLimit,
      ShieldWafRule,
      ShieldZone,
      StorageZone,
      Collection,
      VideoLibrary,
      AssetDeployment,
      WebsiteServer,
      Random,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ContainerApplicationProvider().pipe(Layer.provide(DockerLive)),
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
        DnsRecordListProvider(),
        DnsZoneProvider(),
        DatabaseProvider(),
        DatabaseTokenProvider(),
        EdgeScriptProvider(),
        ScriptSecretProvider(),
        ScriptVariableProvider(),
        ShieldAccessListProvider(),
        ShieldRateLimitProvider(),
        ShieldWafRuleProvider(),
        ShieldZoneProvider(),
        StorageZoneProvider(),
        CollectionProvider(),
        VideoLibraryProvider(),
        AssetDeploymentProvider(),
        WebsiteServerProvider(),
        // `Alchemy.Random`: a secret two hosts share, as nothing signs calls between them.
        RandomProvider(),
      ),
    ),
    // `domain.dns: Bunny.DNS.Adapter()` on any platform's custom domain.
    Layer.provideMerge(DnsAdapterLive),
    // `Bunny.Website.*`: the build command and the dev server.
    Layer.provideMerge(Command.providers()),
    Layer.provideMerge(Layer.succeed(BunnyRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(BunnyAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
