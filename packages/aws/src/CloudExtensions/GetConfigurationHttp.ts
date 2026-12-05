import * as appconfigcloudextension from "@distilled.cloud/aws/appconfigcloudextension";
import { makeAppConfigExtensionBinding } from "./BindingHttp.ts";
import { GetConfiguration } from "./GetConfiguration.ts";

/**
 * Implementation of the {@link GetConfiguration} binding. Calls the AWS
 * AppConfig extension on the Cloud Extensions runtime's local endpoint
 * (`http://localhost:5333/appconfig`), signing each request with the
 * function's own credentials.
 *
 * @example
 * ```typescript
 * export default MyFunction.make(
 *   { main: import.meta.url, layers: [AWS.CloudExtensions.LambdaLayer("arm64")] },
 *   Effect.gen(function* () {
 *     const getConfiguration = yield* AWS.CloudExtensions.GetConfiguration(
 *       profile,
 *       app,
 *       env,
 *       settings,
 *     );
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const { content } = yield* getConfiguration().pipe(Effect.orDie);
 *         return HttpServerResponse.text(new TextDecoder().decode(content));
 *       }),
 *     };
 *   }).pipe(Effect.provide(AWS.CloudExtensions.GetConfigurationHttp)),
 * );
 * ```
 */
export const GetConfigurationHttp = makeAppConfigExtensionBinding(
  GetConfiguration,
  appconfigcloudextension.getConfiguration,
);
