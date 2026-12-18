import * as images from "@distilled.cloud/daytona/v2/images";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { CreateImage, type CreateImageClient, type CreateImageOptions } from "./CreateImage.ts";
import { NameOutsidePrefix } from "./CreateVolume.ts";
import { Bind, makeOwnerLabels, withCredentials } from "./DaytonaBindings.ts";
import {
  buildImage,
  checkRuntimeDockerfile,
  deleteImageById,
  getImage,
  toImageAttributes,
  waitForImage,
} from "./internal/Images.ts";

/**
 * {@link CreateImage} over Daytona's HTTP API; works on any host.
 *
 * Binds a key with `read:images`, `write:images`, `delete:images`, and
 * `read:sandboxes`, `write:sandboxes`, `delete:sandboxes`: a build from a
 * Dockerfile runs in a temporary sandbox the binding creates and deletes, and
 * a capture reads its source sandbox. Daytona keys hold project
 * permissions only, so the key reaches every image and sandbox in the
 * project; `prefix` narrows the client, not the key.
 */
export const CreateImageHttp = Layer.effect(
  CreateImage,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* (options?: CreateImageOptions) {
      const prefix = options?.prefix;
      const key = yield* bind`Images`({
        permissions: [
          "read:images",
          "write:images",
          "delete:images",
          "read:sandboxes",
          "write:sandboxes",
          "delete:sandboxes",
        ],
      });
      const authorize = withCredentials(key);
      const ownerLabels = yield* makeOwnerLabels;

      const checkPrefix = (name: string) =>
        prefix !== undefined && !name.startsWith(prefix)
          ? Effect.fail(new NameOutsidePrefix({ objectName: name, prefix }))
          : Effect.void;

      const matchesPrefix = (name: string | null | undefined) =>
        prefix === undefined || (name !== null && name !== undefined && name.startsWith(prefix));

      const client: CreateImageClient = {
        capture: (input) =>
          Effect.gen(function* () {
            yield* checkPrefix(input.name);
            const ready = yield* authorize(
              images
                .createSandboxImage({ sandbox_id: input.sandboxId, name: input.name })
                .pipe(Effect.flatMap((op) => waitForImage(op.id))),
            );
            return toImageAttributes(ready, "");
          }),
        create: (input) =>
          Effect.gen(function* () {
            yield* checkPrefix(input.name);
            if (input.dockerfile !== undefined) {
              yield* checkRuntimeDockerfile(input.dockerfile);
            }
            const labels = yield* ownerLabels;
            const built = yield* authorize(
              buildImage({
                name: input.name,
                source: input,
                labels,
                note: () => Effect.void,
                // A runtime build must not hand back someone else's image.
                adoptOnConflict: false,
              }),
            );
            return toImageAttributes(built, "");
          }),
        get: (idOrName) =>
          authorize(getImage(idOrName)).pipe(
            Effect.map((img) =>
              img && matchesPrefix(img.name) ? toImageAttributes(img, "") : undefined,
            ),
          ),
        list: (input) =>
          Effect.gen(function* () {
            if (prefix !== undefined && input?.name_prefix !== undefined) {
              yield* checkPrefix(input.name_prefix);
            }
            // `GET /images` is not served (410 Gone); search lists the same images.
            const all = yield* authorize(
              images.searchImages
                .items({ ...input, name_prefix: input?.name_prefix ?? prefix })
                .pipe(Stream.runCollect),
            );
            return Array.from(all)
              .filter((img) => matchesPrefix(img.name))
              .map((img) => toImageAttributes(img, ""));
          }),
        search: (input) =>
          Effect.gen(function* () {
            if (prefix !== undefined && input?.name_prefix !== undefined) {
              yield* checkPrefix(input.name_prefix);
            }
            const page = yield* authorize(
              images.searchImages({
                ...input,
                name_prefix: input?.name_prefix ?? prefix,
              }),
            );
            return prefix === undefined
              ? page
              : { ...page, images: page.images.filter((img) => matchesPrefix(img.name)) };
          }),
        builds: (idOrName) =>
          Effect.gen(function* () {
            if (prefix !== undefined) {
              const found = yield* authorize(getImage(idOrName));
              yield* checkPrefix(found?.name ?? idOrName);
            }
            const all = yield* authorize(
              images.listImageBuilds.items({ id: idOrName }).pipe(Stream.runCollect),
            );
            return Array.from(all);
          }),
        buildLogsUrl: (idOrName) =>
          Effect.gen(function* () {
            if (prefix !== undefined) {
              const found = yield* authorize(getImage(idOrName));
              if (found !== undefined) {
                yield* checkPrefix(found.name ?? found.id);
              } else {
                yield* checkPrefix(idOrName);
              }
            }
            return yield* authorize(images.getImageBuildLogsUrl({ id: idOrName }));
          }),
        name: (imageId, name) =>
          Effect.gen(function* () {
            yield* checkPrefix(name);
            const named = yield* authorize(images.updateImage({ id: imageId, name }));
            return toImageAttributes(named, "");
          }),
        delete: (idOrName) =>
          Effect.gen(function* () {
            if (prefix !== undefined) {
              const found = yield* authorize(getImage(idOrName));
              if (found === undefined) return;
              yield* checkPrefix(found.name ?? found.id);
              yield* authorize(deleteImageById(found.id));
              return;
            }
            yield* authorize(deleteImageById(idOrName));
          }),
      };
      return client;
    });
  }),
);
