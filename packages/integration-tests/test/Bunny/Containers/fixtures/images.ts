import { createHash } from "node:crypto";
import * as Bunny from "@alchemy.run/bunny";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/**
 * ttl.sh is an anonymous registry that keeps an image for a day and answers
 * any credentials, so the suite can push images and bunny.net can pull them
 * without a secret. It has no delete API: the images expire on their own.
 */
export const Images = Bunny.Containers.Registry("Images", {
  type: "oci",
  hostName: "ttl.sh",
  userName: "alchemy",
  password: Redacted.make("anonymous"),
});

/**
 * The ttl.sh repository an application's builds are pushed to. Anyone can
 * push to ttl.sh, so the namespace is a hash of the stage: the same on every
 * run of a checkout, and not a name someone else pushes to by accident.
 */
export const repository = (name: string) =>
  Effect.gen(function* () {
    const stack = yield* Stack;
    const namespace = yield* Effect.sync(() =>
      createHash("sha256").update(`alchemy-bunny:${stack.stage}`).digest("hex").slice(0, 24),
    );
    return `ttl.sh/alchemy-${namespace}/${name}`;
  });
