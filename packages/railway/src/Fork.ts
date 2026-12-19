import { ResourceContext } from "alchemy/ResourceContext";
import { Stack } from "alchemy/Stack";
import type { ResourceState } from "alchemy/State/ResourceState";
import { isResourceState, State } from "alchemy/State/State";
import * as Effect from "effect/Effect";

/**
 * How a {@link Project} in fork mode records its fork: the stage it was
 * forked from, and the environment of that stage the fork copied.
 */
export interface ProjectFork {
  /** The stage whose Railway project and environment this stage forks. */
  readonly stage: string;
  /** The environment of `stage` that Railway copied into this fork. */
  readonly sourceEnvironmentId: string;
}

/**
 * The fork a resource's `project` prop carries, when that project is a fork.
 * Accepts the resolved `project` prop of any Railway resource.
 */
export const forkOf = (project: unknown): ProjectFork | undefined => {
  if (project === null || typeof project !== "object") return undefined;
  const fork = (project as { fork?: unknown }).fork;
  if (fork === null || typeof fork !== "object") return undefined;
  const { stage, sourceEnvironmentId } = fork as {
    stage?: unknown;
    sourceEnvironmentId?: unknown;
  };
  return typeof stage === "string" && typeof sourceEnvironmentId === "string"
    ? { stage, sourceEnvironmentId }
    : undefined;
};

/**
 * The state row `stage` holds for the resource whose lifecycle is running:
 * the same stack and logical path, another stage. A fork reads it to find
 * the source's copy of each resource, which Railway carried into the fork
 * under the same service and volume ids.
 */
export const sourceRowOf = Effect.fn(function* (stage: string) {
  const state = yield* yield* State;
  const stack = yield* Stack;
  const resource = yield* ResourceContext;
  const row = yield* state.get({ stack: stack.name, stage, fqn: resource.fqn });
  if (!isResourceState(row) || row.attr === undefined) return undefined;
  return row as ResourceState & { attr: Record<string, unknown> };
});
