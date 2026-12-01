import * as NodeHttp2 from "@distilled.cloud/core/grpc-transport-node-http2";
import { Retry as YandexCloudRetry } from "@distilled.cloud/yandex-cloud/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { YandexCloudAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import * as Environment from "./Environment.ts";
import { Function, FunctionProvider } from "./Functions/Function.ts";
import { ServiceAccount, ServiceAccountProvider } from "./IAM/ServiceAccount.ts";
import { Bucket, BucketProvider } from "./Storage/Bucket.ts";
import { Database, DatabaseProvider } from "./YDB/Database.ts";
import { Table, TableProvider } from "./YDB/Table.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("YandexCloud") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Build a layer that registers all Yandex Cloud resource providers, the
 * Yandex Cloud `AuthProvider`, the resolved `Credentials` and
 * `YandexCloudEnvironment`, an `HttpClient`, and the HTTP/2 transport the
 * gRPC-only operations (YDB access bindings) need.
 *
 * @example
 * ```typescript
 * import * as Alchemy from "alchemy";
 * import * as YandexCloud from "@alchemy.run/yandex-cloud";
 * import * as Effect from "effect/Effect";
 *
 * export default Alchemy.Stack(
 *   "MyStack",
 *   { providers: YandexCloud.providers(), state: Alchemy.localState() },
 *   Effect.gen(function* () {
 *     return {};
 *   }),
 * );
 * ```
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([Bucket, Database, Function, ServiceAccount, Table]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        BucketProvider(),
        DatabaseProvider(),
        FunctionProvider(),
        ServiceAccountProvider(),
        TableProvider(),
      ),
    ),
    Layer.provideMerge(Environment.fromAuthProvider()),
    Layer.provideMerge(Layer.succeed(YandexCloudRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(YandexCloudAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(NodeHttp2.layer),
    Layer.orDie,
  );
