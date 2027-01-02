import * as Daytona from "@alchemy.run/daytona";
import * as Gateway from "alchemy/Gateway";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { fxName } from "../bindings/resources.ts";
import { MOUNT_PATH, NodeWithCaImage, SharedBucket } from "./resources.ts";

/**
 * A deployed host exercising the volume bindings, one route per behavior:
 * `MountVolume` (on the host itself and on a sandbox it creates),
 * `CreateVolume`, and `CreateSnapshot`'s listing. Every volume or sandbox a
 * route creates is deleted in that route, pass or fail.
 */
export default class VolumesHost extends Daytona.Sandbox<VolumesHost>()(
  "VolumesHost",
  { image: NodeWithCaImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const fs = yield* FileSystem.FileSystem;
    const data = yield* Daytona.MountVolume(SharedBucket, { path: MOUNT_PATH });
    const volumes = yield* Daytona.CreateVolume({ prefix: "alchemy-fx-" });
    const snapshots = yield* Daytona.CreateSnapshot({ prefix: "alchemy-fx-" });
    const boxes = yield* Daytona.CreateSandbox(undefined, { prefix: "alchemy-fx-" });
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://host");

        if (url.pathname === "/volumes") {
          const name = fxName(stage, "vol");
          const run = Effect.gen(function* () {
            const created = yield* volumes.getOrCreate({ name, type: "bucket" });
            const again = yield* volumes.getOrCreate({ name, type: "bucket" });
            const got = yield* volumes.get(name);
            // `list` is backed by volume search, which can lag a create briefly.
            const listed = yield* volumes.list().pipe(
              Effect.repeat({
                schedule: Schedule.spaced("2 seconds"),
                until: (all) => all.some((v) => v.volumeId === created.volumeId),
                times: 15,
              }),
            );
            // Search by name lags a create too, apart from `list`.
            const searched = yield* volumes.search({ name }).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("2 seconds"),
                until: (page) => page.volumes.some((v) => v.id === created.volumeId),
                times: 15,
              }),
            );
            const outsidePrefix = yield* volumes
              .getOrCreate({ name: "outside-prefix", type: "bucket" })
              .pipe(
                Effect.as(false),
                Effect.catchTag("Daytona.NameOutsidePrefix", () => Effect.succeed(true)),
              );
            yield* volumes.delete(name);
            const after = yield* volumes.get(name);
            return {
              name: created.name,
              type: created.type,
              status: created.status,
              reused: again.volumeId === created.volumeId,
              got: got?.volumeId === created.volumeId,
              listed: listed.some((v) => v.volumeId === created.volumeId),
              searched: searched.volumes.map((v) => v.id).includes(created.volumeId),
              outsidePrefix,
              gone: after === undefined,
            };
          });
          return yield* HttpServerResponse.json(
            yield* run.pipe(Effect.ensuring(volumes.delete(name).pipe(Effect.ignore))),
          );
        }

        if (url.pathname === "/disk") {
          // Disk volumes need the `disk_volumes` feature; without it the
          // create is refused with a typed `FeatureNotEnabled`.
          const name = fxName(stage, "disk");
          const outcome = yield* volumes.getOrCreate({ name, type: "disk", sizeGib: 10 }).pipe(
            Effect.map((v) => ({ created: true, type: v.type, sizeGib: v.sizeGib })),
            Effect.catchTag("FeatureNotEnabled", (e) =>
              Effect.succeed({ refused: e._tag, feature: e.feature }),
            ),
            Effect.ensuring(volumes.delete(name).pipe(Effect.ignore)),
          );
          return yield* HttpServerResponse.json(outcome);
        }

        if (url.pathname === "/mount") {
          // The host's own mount: write and read a file through it.
          const file = `${data.path}/${fxName(stage, "host")}.txt`;
          yield* fs.writeFileString(file, "written by the host");
          const text = yield* fs.readFileString(file);
          yield* fs.remove(file);
          // The same mount entry attached to a sandbox the host creates.
          const created = yield* boxes.create({
            name: fxName(stage, "mounted"),
            mounts: [data],
            // A safety net: the platform deletes it even if the finalizer never runs.
            lifecyclePolicy: { timeout: "15 minutes", onTimeout: "delete" },
          });
          const inBox = yield* created
            .exec(
              `echo from-box > ${data.path}/box.txt && cat ${data.path}/box.txt && rm ${data.path}/box.txt`,
            )
            .pipe(Effect.ensuring(boxes.delete(created.sandboxId).pipe(Effect.ignore)));
          return yield* HttpServerResponse.json({
            // A stack volume's ID is resolved from the host's environment at runtime.
            volumeId:
              typeof data.volume.volumeId === "string"
                ? data.volume.volumeId
                : yield* data.volume.volumeId,
            path: data.path,
            text,
            inBox: inBox.stdout.trim(),
          });
        }

        if (url.pathname === "/snapshots") {
          // Capture a snapshot (of a persistent sandbox with no volume mounted),
          // so the listing has one it must find. Both are deleted when the route
          // ends, pass or fail.
          const name = fxName(stage, "listed");
          const observed = yield* Effect.gen(function* () {
            const source = yield* Effect.acquireRelease(
              boxes.create({
                name: fxName(stage, "snap-src"),
                persistent: true,
                // A safety net: the platform deletes it even if the finalizer never runs.
                lifecyclePolicy: { timeout: "15 minutes", onTimeout: "delete" },
              }),
              (box) => boxes.delete(box.sandboxId).pipe(Effect.ignore),
            );
            const snap = yield* Effect.acquireRelease(
              snapshots.capture({ sandboxId: source.sandboxId, name }),
              (s) => snapshots.delete(s.snapshotId).pipe(Effect.ignore),
            );
            // `list` is backed by snapshot search (`GET /snapshots` is gone), which
            // can lag a fresh capture.
            const byName = yield* snapshots.list({ name }).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("2 seconds"),
                until: (found) => found.some((s) => s.snapshotId === snap.snapshotId),
                times: 15,
              }),
            );
            const all = yield* snapshots.list();
            const absent = yield* snapshots.list({ name: fxName(stage, "absent") });
            return {
              found: byName.some((s) => s.snapshotId === snap.snapshotId),
              inAll: all.some((s) => s.snapshotId === snap.snapshotId),
              allInPrefix: all.every((s) => s.name.startsWith("alchemy-fx-")),
              absent: absent.length,
            };
          }).pipe(Effect.scoped);
          return yield* HttpServerResponse.json(observed);
        }

        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Daytona.MountVolumeLive,
        Daytona.CreateVolumeHttp,
        Daytona.CreateSnapshotHttp,
        Daytona.CreateSandboxHttp,
        // The host runs this suite's own code, so its keys may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
