import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import { Bucket, PutObject, PutObjectHttp } from "@alchemy.run/aws/S3";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** Where the hosted program writes, as the role Alchemy made for it. */
export const Notes = Bucket("ProgramNotes", { forceDestroy: true });

/**
 * A program a runtime hosts: each session runs it in a microVM of its own.
 * `PROGRAM_TEST_MARKER` is read at deploy, so a test changes the program's
 * environment between deploys.
 */
export class ProgramRuntime extends AgentCore.Runtime<ProgramRuntime>()("ProgramRuntime") {}

export default ProgramRuntime.make(
  Effect.gen(function* () {
    const marker = yield* Config.String("PROGRAM_TEST_MARKER").pipe(Config.withDefault("first"));
    return { main: import.meta.filename, env: { MARKER: marker } };
  }),
  Effect.gen(function* () {
    const putObject = yield* PutObject(yield* Notes);
    const marker = yield* Config.String("MARKER").pipe(Config.withDefault("unset"));
    return {
      // An invocation arrives as `POST /invocations`.
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { note } = (yield* request.json) as { note: string };
        // Written with the runtime's own role: no key is in the microVM.
        yield* putObject({ Key: `notes/${note}.txt`, Body: `${marker}:${note}` });
        return yield* HttpServerResponse.json({ wrote: note, marker });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(PutObjectHttp)),
);
