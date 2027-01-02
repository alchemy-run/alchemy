import type { Project } from "@alchemy.run/railway/Project";
import { Environment } from "@alchemy.run/railway/ProjectEnvironment";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { suiteProject } from "../suiteProjectRef.ts";

export interface SuitePartitionRef {
  readonly project: Project;
  readonly environment: { readonly projectId: string; readonly environmentId: string };
}

/**
 * Ambient file-scoped partition override for module-scope fixtures.
 * When provided by a test file, {@link Site} and {@link Partition} resolve to
 * that file's `filePartition`/`fileProject` instead of creating an extra
 * `Environment("Partition")` per test stack.
 */
export class SuitePartitionOverride extends Context.Service<
  SuitePartitionOverride,
  SuitePartitionRef
>()("RailwayTestSuitePartitionOverride") {}

/** Provide a file-scoped `sharedPartition` to module-scope fixtures during deploy/plan. */
export const withSuitePartition =
  <RPart>(partition: Effect.Effect<SuitePartitionRef, never, RPart>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | RPart> =>
    Effect.flatMap(partition, (ref) => Effect.provideService(effect, SuitePartitionOverride, ref));

const DefaultPartition = Environment("Partition", { project: suiteProject });

/**
 * Shared live-test project. Resolves to {@link SuitePartitionOverride}'s
 * project when provided, otherwise falls back to `suiteProject` (not a stack
 * Resource, so `stack.destroy()` cannot delete it).
 */
export const Site = Effect.serviceOption(SuitePartitionOverride).pipe(
  Effect.flatMap(
    Option.match({
      onSome: (override) => Effect.succeed(override.project),
      onNone: () => suiteProject,
    }),
  ),
);

/**
 * Empty extra environment on the suite project. Resolves to
 * {@link SuitePartitionOverride}'s environment when provided, otherwise falls
 * back to an inline `Environment("Partition")` on `suiteProject`.
 */
export const Partition = Effect.serviceOption(SuitePartitionOverride).pipe(
  Effect.flatMap(
    Option.match({
      onSome: (override) => Effect.succeed(override.environment as unknown as Environment),
      onNone: () => DefaultPartition,
    }),
  ),
);
