import type {
  ExecAppError,
  ExecAppRequest,
  ExecSessionResponse,
} from "@distilled.cloud/bunny/containers";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Application } from "./Application.ts";

/**
 * Binding that lets runtime code open an exec session in a running container
 * of one bunny.net Magic Containers application.
 *
 * The call names a pod (a pod's `name` from {@link GetOverview}) and a
 * container by its id (`application.containers.app` for the main container;
 * its name is refused with `PodContainerNotFound`), and answers a WebSocket
 * `url` and a `token`: open the socket and send the token as the first text
 * message, then the session is the container's terminal. The host's scoped API key gets
 * `MagicContainers.Update` on the bound application; bunny.net has no
 * narrower permission. Works on any host that can open a WebSocket. Provide
 * {@link ExecHttp} on the host.
 *
 * ### Opening an exec session
 * **Example:** Hand a session for another application to an operator
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Redacted from "effect/Redacted";
 *
 * export const Api = Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.0",
 *   endpoints: { web: { port: 8080 } },
 * });
 *
 * export default class Ops extends Bunny.Scripting.EdgeScript<Ops>()(
 *   "Ops",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const exec = yield* Bunny.Containers.Exec(api);
 *     const mainContainer = yield* api.containers.app;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const containerName = yield* mainContainer;
 *         const session = yield* exec({ podName: "K6qnWEBo33yiM0", containerName });
 *         return yield* HttpServerResponse.json({
 *           url: session.url,
 *           token: session.token && Redacted.value(session.token),
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Containers.ExecHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Magic Containers
 */
export interface Exec extends Binding.Service<
  Exec,
  "Bunny.Containers.Exec",
  (
    application: Application,
  ) => Effect.Effect<
    (
      request: Omit<ExecAppRequest, "appId">,
    ) => Effect.Effect<ExecSessionResponse, ExecAppError, RuntimeContext>
  >
> {}

export const Exec = Binding.Service<Exec>("Bunny.Containers.Exec");
