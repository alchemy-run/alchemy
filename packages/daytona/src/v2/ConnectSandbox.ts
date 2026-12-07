import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Sandbox } from "./Sandbox.ts";
import type { ConnectedSandbox } from "./SandboxClient.ts";

/**
 * Connect to a {@link Sandbox} declared at deploy time from any runtime host
 * (Cloudflare Workers, AWS Lambda, containers): run commands, read/write
 * files, watch directories, use git, open PTYs, expose previews, start, stop,
 * pause, resume, or fork. The stack owns the sandbox, so the handle can't
 * delete it; capture snapshots and images with {@link CreateSnapshot} and
 * {@link CreateImage}.
 *
 * Mints a {@link ProjectApiKey} for the host with `read:sandboxes` and
 * `write:sandboxes`. Daytona v2 keys are project-wide, not per sandbox, so the
 * host can also start, stop and exec in the project's other sandboxes.
 * Daytona v2 signs no workload identity a host could federate with, so a key
 * is the only way in; it is kept `Redacted` in the host's environment.
 *
 * ### Running Commands in a Deployed Sandbox
 * **Example:** A Worker that runs tests inside a persistent dev box
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const DevBox = DaytonaV2.Sandbox("DevBox", { image: Base, persistent: true });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const devBox = yield* DaytonaV2.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         yield* devBox.startSandbox();
 *         const result = yield* devBox.exec("pnpm test", { cwd: "/home/daytona/repo" });
 *         return yield* HttpServerResponse.json(result);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(DaytonaV2.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Waking a Stopped Sandbox
 * Starting a stopped sandbox takes about 0.6–0.85 s; resuming a paused one
 * about 2.5 s. Stop the box when it is idle unless its memory and running
 * processes must survive.
 *
 * **Example:** Stop after the work is done, start on the next request
 * ```typescript
 * import { DevBox } from "./sandboxes.ts";
 *
 * // init
 * const devBox = yield* DaytonaV2.ConnectSandbox(DevBox);
 * // runtime
 * yield* devBox.startSandbox();
 * const result = yield* devBox.exec("git pull && pnpm build", { cwd: "/home/daytona/repo" });
 * yield* devBox.stopSandbox();
 * ```
 *
 * ### Proxying a Preview Port
 * **Example:** Forward requests through a Worker to port 3000
 * ```typescript
 * import { DevBox } from "./sandboxes.ts";
 *
 * // init
 * const devBox = yield* DaytonaV2.ConnectSandbox(DevBox);
 * return {
 *   fetch: Effect.gen(function* () {
 *     const port = yield* devBox.getTcpPort(3000);
 *     const request = yield* HttpServerRequest;
 *     return yield* port.fetch(request);
 *   }),
 * };
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface ConnectSandbox extends Binding.Service<
  ConnectSandbox,
  "DaytonaV2.ConnectSandbox",
  (sandbox: Sandbox) => Effect.Effect<ConnectedSandbox>
> {}

export const ConnectSandbox = Binding.Service<ConnectSandbox>("DaytonaV2.ConnectSandbox");
