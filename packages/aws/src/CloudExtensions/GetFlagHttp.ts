import * as appconfigcloudextension from "@distilled.cloud/aws/appconfigcloudextension";
import { makeAppConfigExtensionBinding } from "./BindingHttp.ts";
import { GetFlag } from "./GetFlag.ts";

/**
 * Implementation of the {@link GetFlag} binding. Calls the AWS AppConfig
 * extension on the Cloud Extensions runtime's local endpoint
 * (`http://localhost:5333/appconfig`), signing each request with the
 * function's own credentials.
 *
 * @example
 * ```typescript
 * export default MyFunction.make(
 *   { main: import.meta.url, layers: [AWS.CloudExtensions.LambdaLayer("arm64")] },
 *   Effect.gen(function* () {
 *     const getFlag = yield* AWS.CloudExtensions.GetFlag(profile, app, env, flags);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const { enabled } = yield* getFlag({ flag: "banner" }).pipe(Effect.orDie);
 *         return HttpServerResponse.text(enabled ? "on" : "off");
 *       }),
 *     };
 *   }).pipe(Effect.provide(AWS.CloudExtensions.GetFlagHttp)),
 * );
 * ```
 */
export const GetFlagHttp = makeAppConfigExtensionBinding(GetFlag, appconfigcloudextension.getFlag);
