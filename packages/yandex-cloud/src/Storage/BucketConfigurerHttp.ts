import * as Layer from "effect/Layer";
import { makeBucketRoleBinding, ROLE_OPERATIONS } from "./BindingHttp.ts";
import { BucketConfigurer } from "./BucketConfigurer.ts";

/**
 * BucketConfigurer over Object Storage's S3 API: assigns `storage.configurer` on the bound
 * bucket to the host's service account.
 *
 * @layer
 * @provides YandexCloud.Storage.BucketConfigurer
 */
export const BucketConfigurerHttp = Layer.effect(
  BucketConfigurer,
  makeBucketRoleBinding({
    tag: "YandexCloud.Storage.BucketConfigurer",
    roleId: "storage.configurer",
    operations: ROLE_OPERATIONS.configurer,
  }),
);
