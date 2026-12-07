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
 *
 * ### Running Commands in a Deployed Sandbox
 * **Example:** Execute tests inside a persistent dev box
 * ```typescript
 * const devBox = yield* DaytonaV2.ConnectSandbox(DevBox);
 * return {
 *   fetch: Effect.gen(function* () {
 *     yield* devBox.startSandbox();
 *     const result = yield* devBox.exec("pnpm test", { cwd: "/home/daytona/repo" });
 *     return yield* HttpServerResponse.json(result);
 *   }),
 * };
 * ```
 *
 * ### Proxying a Preview Port
 * **Example:** Forward requests through a Worker to port 3000
 * ```typescript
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
