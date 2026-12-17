import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as EFS from "@alchemy.run/aws/EFS";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/** A file system that outlives every session and every version. */
export const Durable = Effect.gen(function* () {
  const fileSystem = yield* EFS.FileSystem("MountsFiles", {});
  // Every operation runs as the access point's user, whoever the program is.
  return yield* EFS.AccessPoint("MountsRoot", {
    fileSystemId: fileSystem.fileSystemId,
    posixUser: { uid: 1000, gid: 1000 },
    rootDirectory: {
      path: "/sessions",
      creationInfo: { ownerUid: 1000, ownerGid: 1000, permissions: "755" },
    },
  });
});

/**
 * A program whose bindings mount two file systems: EFS, which lasts, and
 * the session's own storage, which a new version resets. `MOUNTS_TEST_MARKER`
 * is read at deploy, so a test makes a new version by changing it.
 */
export class MountsRuntime extends AgentCore.Runtime<MountsRuntime>()("MountsRuntime") {}

export default MountsRuntime.make(
  Effect.gen(function* () {
    const marker = yield* Config.String("MOUNTS_TEST_MARKER").pipe(Config.withDefault("first"));
    return { main: import.meta.filename, env: { MARKER: marker } };
  }),
  Effect.gen(function* () {
    const durable = yield* EFS.Mount(yield* Durable, { path: "/mnt/durable" });
    const scratch = yield* AgentCore.MountSessionStorage({ path: "/mnt/scratch" });
    const marker = yield* Config.String("MARKER").pipe(Config.withDefault("unset"));
    return {
      // `{ write: "name" }` writes the marker to both; `{ read: "name" }` reads both.
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const body = (yield* request.json) as { write?: string; read?: string };
        const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
        if (fs === undefined) return yield* Effect.die(new Error("no file system service"));
        const paths = [durable.path, scratch.path];
        if (body.write !== undefined) {
          for (const path of paths) yield* fs.writeFileString(`${path}/${body.write}`, marker);
          return yield* HttpServerResponse.json({ wrote: body.write, marker });
        }
        const [kept, reset] = yield* Effect.forEach(paths, (path) =>
          fs
            .readFileString(`${path}/${body.read}`)
            .pipe(Effect.catch(() => Effect.succeed(null as string | null))),
        );
        return yield* HttpServerResponse.json({ marker, durable: kept, scratch: reset });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(EFS.MountLive, AgentCore.MountSessionStorageLive))),
);
