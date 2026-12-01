import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  YANDEX_CLOUD_AUTH_PROVIDER_NAME,
  type YandexCloudResolvedCredentials,
} from "./AuthProvider.ts";

/**
 * Where a stack deploys in Yandex Cloud: the folder resources are created
 * in, its cloud when the profile names it, and the default availability
 * zone for zonal resources.
 */
export interface YandexCloudEnvironmentShape {
  readonly folderId: string;
  readonly cloudId: string | undefined;
  readonly zone: string;
}

export class YandexCloudEnvironment extends Context.Service<
  YandexCloudEnvironment,
  Effect.Effect<YandexCloudEnvironmentShape>
>()("YandexCloud::Environment") {
  static current = YandexCloudEnvironment.use((env) => env);
}

/** The environment of the profile (or `YC_*` variables), resolved on first use. */
export const fromAuthProvider = () =>
  Layer.effect(
    YandexCloudEnvironment,
    lazyCredentials<YandexCloudResolvedCredentials>()(
      YANDEX_CLOUD_AUTH_PROVIDER_NAME,
      ({ folderId, cloudId, zone }): YandexCloudEnvironmentShape => ({ folderId, cloudId, zone }),
    ).pipe(Effect.map(Effect.orDie)),
  );

/** A fixed environment, e.g. for tests or a stack that pins its folder. */
export const make = (env: YandexCloudEnvironmentShape) =>
  Layer.succeed(YandexCloudEnvironment, Effect.succeed(env));
