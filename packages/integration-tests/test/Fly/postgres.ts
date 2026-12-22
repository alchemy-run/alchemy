import * as machines from "@distilled.cloud/fly-io/machines";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/** Poll `GET /v1/postgres/{id}` until Fly reports `status === "deleted"` or `NotFound`. */
export const waitUntilClusterGone = (clusterId: string) =>
  machines.getPostgres({ postgres_cluster_id: clusterId }).pipe(
    Effect.map((res) =>
      res.data === undefined || res.data.status === "deleted"
        ? ("gone" as const)
        : ("found" as const),
    ),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("2 seconds")]),
      until: (status) => status === "gone",
      times: 10,
    }),
  );
