/**
 * The entry module of a pool Worker on Durable Objects.
 *
 * @internal
 */
import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { Pool as PoolResource, PoolEntity } from "../Pool.ts";
import { stackDnsLabel } from "./Naming.ts";

/**
 * Write the Worker's entry module: it imports every class the pool hosts
 * and default-exports the pool Worker with them, so the Worker's own
 * bundler bundles them all.
 */
export const writePoolEntry = Effect.fn(function* (
  /** The module the entry imports `poolWorker` from: the host's. */
  specifier: string,
  id: string,
  workerId: string,
  pool: PoolResource,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.resolve(yield* dotAlchemyDirectory, "cluster", yield* stackDnsLabel(id));
  return Output.mapEffect((entities: PoolEntity[]) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(dir, { recursive: true });
      const file = path.join(dir, "worker.ts");
      const source = [
        `import { poolWorker } from ${JSON.stringify(specifier)};`,
        ...entities.map(
          (entity, i) =>
            `import { ${entity.handler} as e${i} } from ${JSON.stringify(
              entity.module.startsWith("file:") ? new URL(entity.module).pathname : entity.module,
            )};`,
        ),
        `export default poolWorker(${JSON.stringify(workerId)}, undefined, [${entities
          .map((entity, i) => `{ name: ${JSON.stringify(entity.name)}, value: e${i} }`)
          .join(", ")}]);`,
        "",
      ].join("\n");
      yield* fs.writeFileString(file, source);
      return file;
    }).pipe(Effect.orDie),
  )(pool.entities);
});
