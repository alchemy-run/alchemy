/**
 * `AI.Workspaces` on AgentCore session storage.
 *
 * @module
 */
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Layer from "effect/Layer";
import { workspacesFromMount } from "../internal/workspaces.ts";
import type { Workspaces } from "../Workspaces.ts";
import { DEFAULT_WORKSPACES_PATH } from "./internal/workspaces.ts";
import type { WorkspacesOptions } from "./WorkspacesOptions.ts";

/**
 * Keep each session's files on AgentCore's session storage (in Preview): a
 * disk of the session's own, which nothing else sees. It keeps the files
 * while the session's microVM stops and resumes, and AgentCore resets it on
 * every new runtime version, so a deploy that changes the program, its
 * bindings or the runtime's settings starts every session's disk empty. It
 * is reset too after 14 days without a call.
 *
 * Use it for scratch that is cheap to rebuild. For files that outlive a
 * deploy, use {@link EfsWorkspaces}.
 *
 * **Example:** A disk for each session
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as Layer from "effect/Layer";
 *
 * export const Sandboxes = AI.LocalSandboxes().pipe(
 *   Layer.provide(AIAWS.AgentCoreWorkspaces()),
 * );
 * ```
 *
 * @layer
 * @provides AI.Workspaces
 * @peer @alchemy.run/aws
 */
export const AgentCoreWorkspaces = (options: WorkspacesOptions = {}): Layer.Layer<Workspaces> =>
  workspacesFromMount(
    AgentCore.MountSessionStorage({ path: options.path ?? DEFAULT_WORKSPACES_PATH }),
  ).pipe(Layer.provide(AgentCore.MountSessionStorageLive));
