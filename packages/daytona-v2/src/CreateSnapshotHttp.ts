import * as snapshots from "@distilled.cloud/daytona-v2/snapshots";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  CreateSnapshot,
  type CreateSnapshotClient,
  type CreateSnapshotOptions,
} from "./CreateSnapshot.ts";
import { NameOutsidePrefix } from "./CreateVolume.ts";
import { makeProjectAccess } from "./DaytonaBindings.ts";
import {
  deleteSnapshotById,
  getSnapshot,
  toSnapshotAttributes,
  waitForSnapshot,
} from "./Snapshot.ts";

/** {@link CreateSnapshot} over Daytona v2's HTTP API; works on any host. */
export const CreateSnapshotHttp = Layer.effect(
  CreateSnapshot,
  Effect.gen(function* () {
    const access = yield* makeProjectAccess;
    return Effect.fn(function* (options?: CreateSnapshotOptions) {
      const prefix = options?.prefix;
      const { authorize } = yield* access("Snapshots", [
        "read:snapshots",
        "write:snapshots",
        "delete:snapshots",
        "write:sandboxes",
      ]);

      const checkPrefix = (name: string) =>
        prefix !== undefined && !name.startsWith(prefix)
          ? Effect.fail(new NameOutsidePrefix({ objectName: name, prefix }))
          : Effect.void;

      const matchesPrefix = (name: string) => prefix === undefined || name.startsWith(prefix);

      const client: CreateSnapshotClient = {
        capture: (input) =>
          Effect.gen(function* () {
            yield* checkPrefix(input.name);
            const ready = yield* authorize(
              Effect.gen(function* () {
                const op = yield* snapshots
                  .createSandboxSnapshot({
                    sandbox_id: input.sandboxId,
                    name: input.name,
                  })
                  .pipe(
                    Effect.map((created) => created.id),
                    Effect.catchTag("Conflict", (err) =>
                      getSnapshot(input.name).pipe(
                        Effect.flatMap((existing) =>
                          existing !== undefined ? Effect.succeed(existing.id) : Effect.fail(err),
                        ),
                      ),
                    ),
                  );
                return yield* waitForSnapshot(op);
              }),
            );
            return toSnapshotAttributes(ready);
          }),
        get: (idOrName) =>
          authorize(getSnapshot(idOrName)).pipe(
            Effect.map((s) => (s && matchesPrefix(s.name) ? toSnapshotAttributes(s) : undefined)),
          ),
        list: (input) =>
          authorize(
            snapshots.listSnapshots.items(input ?? {}).pipe(
              Stream.catchTag("Gone", () =>
                snapshots.searchSnapshots.items({
                  ...input,
                  ...(prefix !== undefined ? { name_prefix: prefix } : {}),
                }),
              ),
              Stream.runCollect,
              Effect.map((all) =>
                Array.from(all)
                  .filter((s) => matchesPrefix(s.name))
                  .map(toSnapshotAttributes),
              ),
            ),
          ),
        search: (input) =>
          Effect.gen(function* () {
            if (prefix !== undefined && input?.name_prefix !== undefined) {
              yield* checkPrefix(input.name_prefix);
            }
            const page = yield* authorize(
              snapshots.searchSnapshots({
                ...input,
                name_prefix: input?.name_prefix ?? prefix,
              }),
            );
            return prefix === undefined
              ? page
              : { ...page, snapshots: page.snapshots.filter((s) => matchesPrefix(s.name)) };
          }),
        delete: (idOrName) =>
          Effect.gen(function* () {
            if (prefix !== undefined) {
              const found = yield* authorize(getSnapshot(idOrName));
              if (found === undefined) return;
              yield* checkPrefix(found.name);
              yield* authorize(deleteSnapshotById(found.id));
              return;
            }
            yield* authorize(deleteSnapshotById(idOrName));
          }),
      };
      return client;
    });
  }),
);
