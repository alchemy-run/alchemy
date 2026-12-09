/**
 * Resources that are a name and nothing else. workerd has no control
 * plane: a KV namespace, a bucket, a database or a queue exists once a
 * Worker's configuration names it, and its data lives with the pool that
 * serves the Worker. The resource gives that name an owner, so it is
 * stable across deploys and the same for every Worker that binds it.
 *
 * @internal
 */
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Effect from "effect/Effect";

/**
 * The name a resource keeps: the one it was given, else the one it already
 * has, else a new one from its stack, stage and logical id.
 */
export const resolveName = (input: {
  readonly id: string;
  readonly given: string | undefined;
  readonly current: string | undefined;
}) =>
  input.given !== undefined
    ? Effect.succeed(input.given)
    : input.current !== undefined
      ? Effect.succeed(input.current)
      : createPhysicalName({ id: input.id, lowercase: true, maxLength: 63 });
