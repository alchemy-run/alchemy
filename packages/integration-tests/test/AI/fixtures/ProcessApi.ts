import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  NanocodeAgents,
  NanocodeSessions,
  OpenCodeAgents,
  OpenCodeSessions,
  PiAgents,
  PiSessions,
  type Ask,
} from "./Hosts.ts";

/**
 * Drives the processes on each harness over HTTP: `POST /<harness>/<process>/<key>/<action>`.
 * `/<harness>/live/<key>` reaches one Adder session as `ChatRpcs`.
 */
export default class ProcessApi extends Cloudflare.Worker<ProcessApi>()(
  "ProcessApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const hosts = {
      pi: { agents: yield* PiAgents, sessions: yield* PiSessions },
      opencode: { agents: yield* OpenCodeAgents, sessions: yield* OpenCodeSessions },
      nanocode: { agents: yield* NanocodeAgents, sessions: yield* NanocodeSessions },
    };
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, harness, name, key, action] = new URL(request.url, "http://api").pathname
          .split("/")
          .map(decodeURIComponent);
        if (!harness || !Object.hasOwn(hosts, harness))
          return HttpServerResponse.text("not found", { status: 404 });
        const host = hosts[harness as keyof typeof hosts];
        // `/<harness>/live/<key>`: the session's own object, over HTTP or a WebSocket.
        if (name === "live" && key !== undefined) {
          return yield* host.sessions.fetch(key, request);
        }
        // `/<harness>/tell/<key>`: another service sends to the same object, as a policy would.
        if (name === "tell" && key !== undefined) {
          const { text, requestId } = (yield* request.json) as Omit<Ask, "action">;
          const session = yield* host.sessions.getByName(key);
          yield* session.send({ text: text ?? "", requestId: requestId ?? "tell" });
          return yield* HttpServerResponse.json({ ok: true });
        }
        if (name === undefined || key === undefined || action === undefined) {
          return HttpServerResponse.text("not found", { status: 404 });
        }
        const body = (yield* request.json) as Omit<Ask, "action">;
        const agents = host.agents.getByName("main");
        const answer = yield* agents.ask(name, key, { ...body, action });
        return answer === undefined
          ? HttpServerResponse.text("not found", { status: 404 })
          : yield* HttpServerResponse.json(answer);
      }).pipe(
        // Answer with the failure, so a test can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }),
) {}
