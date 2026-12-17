/**
 * A process's sessions on an Amazon Bedrock AgentCore Runtime.
 *
 * @module
 */
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import type { Providers } from "@alchemy.run/aws/Providers";
import * as Layer from "effect/Layer";
import { ObjectSessions } from "../Host.ts";

/**
 * Host a process on an AgentCore Runtime: each session in a microVM of its
 * own, a session of the runtime `name`. `main` is this file, which every
 * microVM loads, and the rest is the runtime's props (its image, its
 * lifecycle). Give it the process's Layer with everything a session
 * needs (its harness, model and tools). It gives back the same process:
 * `get(key)` is a handle on the session that runs in that microVM.
 *
 * Export it as the file's default. Whatever serves the app (a Lambda
 * Function) imports it and provides it: a call to a session is an
 * `InvokeAgentRuntime`, as the caller's role. What the process's Layer binds
 * (a model's Bedrock grant) lands on the runtime's role, so the caller
 * holds none of it.
 *
 * With `AI.LocalSandboxes`, a harness's coding tools run in the session's
 * own microVM, beside the process: Claude Code is a process of it. Where
 * its files live is an `AI.Workspaces`: `AIAWS.AgentCoreWorkspaces` is a
 * disk of each session's own that a deploy resets, and
 * `AIAWS.EfsWorkspaces` keeps them across deploys. Either mounts itself on
 * the runtime.
 *
 * It is `AI.ObjectSessions` on `AgentCore.layerObjectHost`.
 *
 * ### Hosting a process on AgentCore Runtime
 * **Example:** Claude Code in each session's microVM
 * ```typescript
 * // src/Sessions.ts
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
 * import * as Layer from "effect/Layer";
 * import { CoderLive, Smart } from "./Coder.ts";
 *
 * const Harness = Layer.mergeAll(
 *   ClaudeCode.Harness(),
 *   ClaudeCode.CodingTools,
 *   AI.DefaultModel(Smart),
 * ).pipe(
 *   Layer.provideMerge(
 *     Layer.mergeAll(
 *       // Claude Code runs in the microVM, on a disk of the session's own.
 *       AI.LocalSandboxes().pipe(Layer.provide(AIAWS.AgentCoreWorkspaces())),
 *       AIAWS.Model(Smart, { model: "us.anthropic.claude-sonnet-5-5" }),
 *     ),
 *   ),
 * );
 *
 * export default AIAWS.AgentCoreSessions(
 *   "Sessions",
 *   {
 *     main: import.meta.url,
 *     docker: {
 *       base: "node:22-bookworm",
 *       setup: ["npm install -g bun @anthropic-ai/claude-code && npm cache clean --force"],
 *     },
 *   },
 *   CoderLive.pipe(Layer.provide(Harness)),
 * );
 * ```
 *
 * **Example:** A Lambda Function that calls the sessions
 * ```typescript
 * // src/Api.ts
 * import * as Lambda from "@alchemy.run/aws/Lambda";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import { Coder } from "./Coder.ts";
 * import Sessions from "./Sessions.ts";
 *
 * export default class Api extends Lambda.Function<Api>()(
 *   "Api",
 *   { main: import.meta.url, functionUrl: true },
 *   Effect.gen(function* () {
 *     const coder = yield* Coder;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.originalUrl);
 *         const session = coder.get(url.searchParams.get("session") ?? "default");
 *         return yield* HttpServerResponse.json(
 *           yield* session.prompt(url.searchParams.get("text") ?? ""),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Sessions)),
 * ) {}
 * ```
 *
 * @layer
 * @peer @alchemy.run/aws
 */
export const AgentCoreSessions = <A, E, R>(
  /** The runtime that holds the sessions. */
  name: string,
  props: AgentCore.ObjectHostOptions,
  layer: Layer.Layer<A, E, R>,
): Layer.Layer<A, E, Exclude<R, A> | Providers> =>
  ObjectSessions(layer).pipe(Layer.provide(AgentCore.layerObjectHost(name, props)));
