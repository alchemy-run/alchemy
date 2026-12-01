/**
 * Scaffolding shared by the EC2 virtual edge network resources.
 */
import * as ec2 from "@distilled.cloud/aws/ec2";
import { diffTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/**
 * A virtual edge network resource ended in a `*-failed` state.
 */
export class VirtualEdgeNetworkOperationFailed extends Data.TaggedError(
  "VirtualEdgeNetworkOperationFailed",
)<{
  readonly message: string;
  /** The resource that failed. */
  readonly resource: string;
  /** The state it ended in, e.g. `create-failed`. */
  readonly state: string;
}> {}

/**
 * A virtual edge network resource is still moving between states.
 */
export class VirtualEdgeNetworkNotSettled extends Data.TaggedError("VirtualEdgeNetworkNotSettled")<{
  readonly message: string;
  readonly resource: string;
  readonly state: string | undefined;
}> {}

/**
 * The two rejections EC2 returns where virtual edge networks aren't offered:
 * `InvalidAction` in a Region whose endpoint doesn't carry the API yet, and
 * `UnsupportedOperation` in a Region that has no edge location. Enumerations
 * treat both as "nothing here".
 */
export const VIRTUAL_EDGE_UNAVAILABLE = ["InvalidAction", "UnsupportedOperation"] as const;

/** States a resource settles in once a create or update finishes. */
const isReady = (state: string | undefined) =>
  state === "create-complete" || state === "update-complete";

/** States a resource has once it is gone or on its way out. */
export const isDeleted = (state: string | undefined) =>
  state === "delete-complete" || state === "delete-in-progress";

const settle = { schedule: Schedule.spaced("3 seconds"), times: 20 } as const;

/**
 * Re-observe a resource until its create or update completes. Fails with
 * {@link VirtualEdgeNetworkOperationFailed} on a `*-failed` state.
 */
export const waitUntilReady = <
  A extends { State?: string; StateReason?: string },
  E extends { readonly _tag: string },
  R,
>(
  resource: string,
  observe: Effect.Effect<A | undefined, E, R>,
) =>
  observe.pipe(
    Effect.flatMap(
      (
        found,
      ): Effect.Effect<A, VirtualEdgeNetworkOperationFailed | VirtualEdgeNetworkNotSettled> => {
        if (found !== undefined && isReady(found.State)) return Effect.succeed(found);
        if (found?.State?.endsWith("-failed")) {
          return Effect.fail(
            new VirtualEdgeNetworkOperationFailed({
              message: `${resource} is ${found.State}${found.StateReason ? `: ${found.StateReason}` : ""}`,
              resource,
              state: found.State,
            }),
          );
        }
        return Effect.fail(
          new VirtualEdgeNetworkNotSettled({
            message: `${resource} is ${found?.State ?? "not visible yet"}`,
            resource,
            state: found?.State,
          }),
        );
      },
    ),
    Effect.retry({ while: (e) => e._tag === "VirtualEdgeNetworkNotSettled", ...settle }),
  );

/**
 * Re-observe a resource until it is gone (no longer listed, or
 * `delete-complete`). Fails with {@link VirtualEdgeNetworkOperationFailed} on
 * `delete-failed`.
 */
export const waitUntilGone = <
  A extends { State?: string; StateReason?: string },
  E extends { readonly _tag: string },
  R,
>(
  resource: string,
  observe: Effect.Effect<A | undefined, E, R>,
) =>
  observe.pipe(
    Effect.flatMap(
      (
        found,
      ): Effect.Effect<void, VirtualEdgeNetworkOperationFailed | VirtualEdgeNetworkNotSettled> => {
        if (found === undefined || found.State === "delete-complete") return Effect.void;
        if (found.State === "delete-failed") {
          return Effect.fail(
            new VirtualEdgeNetworkOperationFailed({
              message: `${resource} is delete-failed${found.StateReason ? `: ${found.StateReason}` : ""}`,
              resource,
              state: found.State,
            }),
          );
        }
        return Effect.fail(
          new VirtualEdgeNetworkNotSettled({
            message: `${resource} is ${found.State ?? "still present"}`,
            resource,
            state: found.State,
          }),
        );
      },
    ),
    Effect.retry({ while: (e) => e._tag === "VirtualEdgeNetworkNotSettled", ...settle }),
  );

/**
 * Converge a resource's tags: diff the OBSERVED tags against the desired ones
 * and apply only the delta.
 */
export const syncEc2Tags = Effect.fn(function* (
  resourceId: string,
  observed: Record<string, string>,
  desired: Record<string, string>,
) {
  const { removed, upsert } = diffTags(observed, desired);
  if (removed.length > 0) {
    yield* ec2.deleteTags({
      Resources: [resourceId],
      Tags: removed.map((Key) => ({ Key })),
    });
  }
  if (upsert.length > 0) {
    yield* ec2.createTags({ Resources: [resourceId], Tags: upsert });
  }
});
