import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";
import { ProgramRuntime } from "./runtime-program.ts";

/** The caller: a Function that invokes the runtime with its own role. */
export class ProgramCaller extends Lambda.Function<ProgramCaller>()("ProgramCaller") {}

export default ProgramCaller.make(
  { main: import.meta.filename, functionUrl: true, timeout: Duration.minutes(2) },
  Effect.gen(function* () {
    const invoke = yield* AgentCore.InvokeAgentRuntime(yield* ProgramRuntime);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        const response = yield* invoke({
          // A session id is at least 33 characters.
          runtimeSessionId: `alchemy-program-runtime-test-session-${url.searchParams.get("session") ?? "0"}`,
          payload: JSON.stringify({ note: url.searchParams.get("note") ?? "" }),
        });
        const body =
          response.response === undefined
            ? ""
            : yield* response.response.pipe(Stream.decodeText(), Stream.mkString);
        return yield* HttpServerResponse.json({ status: response.statusCode, body });
      }).pipe(
        Effect.catch((error) =>
          HttpServerResponse.json(
            { error: "_tag" in error ? error._tag : "Error", message: String(error.message ?? "") },
            { status: 502 },
          ),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(AgentCore.InvokeAgentRuntimeHttp)),
);
