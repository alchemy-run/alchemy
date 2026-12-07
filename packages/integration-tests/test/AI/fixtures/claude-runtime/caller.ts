import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";
import { ClaudeRuntime } from "./program.ts";

/** A Function that invokes the runtime with its own role: a session of its is a microVM. */
export class ClaudeRuntimeCaller extends Lambda.Function<ClaudeRuntimeCaller>()(
  "ClaudeRuntimeCaller",
) {}

export default ClaudeRuntimeCaller.make(
  {
    main: import.meta.filename,
    functionUrl: true,
    // One request waits for a whole turn of Claude Code.
    timeout: Duration.minutes(5),
  },
  Effect.gen(function* () {
    const invoke = yield* AgentCore.InvokeAgentRuntime(yield* ClaudeRuntime);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        const query = Object.fromEntries(url.searchParams);
        const response = yield* invoke({
          // A session id is at least 33 characters.
          runtimeSessionId: `alchemy-claude-runtime-${query.session ?? ""}-`.padEnd(33, "0"),
          payload: JSON.stringify({ path: url.pathname.slice(1), query }),
        });
        const body =
          response.response === undefined
            ? ""
            : yield* response.response.pipe(Stream.decodeText(), Stream.mkString);
        return HttpServerResponse.text(body, {
          status: response.statusCode ?? 200,
          contentType: "application/json",
        });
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
