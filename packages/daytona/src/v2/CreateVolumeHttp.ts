import * as volumes from "@distilled.cloud/daytona/v2/volumes";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  CreateVolume,
  NameOutsidePrefix,
  type CreateVolumeClient,
  type CreateVolumeOptions,
} from "./CreateVolume.ts";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import {
  deleteVolumeById,
  ensureVolume,
  getVolume,
  toBucketRequest,
  toVolumeAttributes,
} from "./internal/Volumes.ts";

/**
 * {@link CreateVolume} over Daytona v2's HTTP API; works on any host.
 *
 * Binds a key with `read:volumes`, `write:volumes` and `delete:volumes`.
 * Daytona v2 keys hold project permissions only, so the key reaches every
 * volume in the project; `prefix` narrows the client, not the key.
 */
export const CreateVolumeHttp = Layer.effect(
  CreateVolume,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* (options?: CreateVolumeOptions) {
      const prefix = options?.prefix;
      const key = yield* bind`Volumes`({
        permissions: ["read:volumes", "write:volumes", "delete:volumes"],
      });
      const authorize = withCredentials(key);

      const checkPrefix = (name: string) =>
        prefix !== undefined && !name.startsWith(prefix)
          ? Effect.fail(new NameOutsidePrefix({ objectName: name, prefix }))
          : Effect.void;

      const matchesPrefix = (name: string) => prefix === undefined || name.startsWith(prefix);

      const client: CreateVolumeClient = {
        getOrCreate: (input) =>
          Effect.gen(function* () {
            yield* checkPrefix(input.name);
            const vol = yield* authorize(
              ensureVolume({
                name: input.name,
                type: input.type,
                sizeGib: input.sizeGib,
                bucket: toBucketRequest(input.bucket),
              }),
            );
            return toVolumeAttributes(vol);
          }),
        get: (idOrName) =>
          authorize(getVolume(idOrName)).pipe(
            Effect.map((v) => (v && matchesPrefix(v.name) ? toVolumeAttributes(v) : undefined)),
          ),
        list: () =>
          authorize(
            volumes.searchVolumes.items({ name_prefix: prefix }).pipe(
              Stream.runCollect,
              Effect.map((all) =>
                Array.from(all)
                  .filter(
                    (v) =>
                      v.status !== "deleted" && v.status !== "deleting" && matchesPrefix(v.name),
                  )
                  .map(toVolumeAttributes),
              ),
            ),
          ),
        search: (input) =>
          Effect.gen(function* () {
            if (prefix !== undefined && input?.name_prefix !== undefined) {
              yield* checkPrefix(input.name_prefix);
            }
            const page = yield* authorize(
              volumes.searchVolumes({
                ...input,
                name_prefix: input?.name_prefix ?? prefix,
              }),
            );
            return prefix === undefined
              ? page
              : { ...page, volumes: page.volumes.filter((v) => matchesPrefix(v.name)) };
          }),
        delete: (idOrName) =>
          Effect.gen(function* () {
            if (prefix !== undefined) {
              const found = yield* authorize(getVolume(idOrName));
              if (found === undefined) return;
              yield* checkPrefix(found.name);
              yield* authorize(deleteVolumeById(found.id, { wait: false }));
              return;
            }
            // Resolve a name to its id: the delete itself matches ids only.
            const found = yield* authorize(getVolume(idOrName));
            if (found === undefined) return;
            yield* authorize(deleteVolumeById(found.id, { wait: false }));
          }),
      };
      return client;
    });
  }),
);
