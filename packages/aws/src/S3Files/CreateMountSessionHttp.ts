import * as s3files from "@distilled.cloud/aws/s3files";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AWSBindings from "../AWSBindings.ts";
import { CreateMountSession, type CreateMountSessionRequest } from "./CreateMountSession.ts";
import type { FileSystem } from "./FileSystem.ts";

export const CreateMountSessionHttp = Layer.effect(
  CreateMountSession,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const createMountSession = yield* AWSBindings.withCredentials(s3files.createMountSession);

    return Effect.fn(function* (fileSystem: FileSystem) {
      const fileSystemId = yield* fileSystem.fileSystemId;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`AWS.S3Files.CreateMountSession(${fileSystem})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["s3files:CreateMountSession"],
              Resource: [fileSystem.fileSystemArn],
            },
          ],
        });
      }
      return Effect.fn(`AWS.S3Files.CreateMountSession(${fileSystem.LogicalId})`)(function* (
        request?: CreateMountSessionRequest,
      ) {
        return yield* createMountSession({
          ...request,
          fileSystemId: yield* fileSystemId,
        });
      });
    });
  }),
);
