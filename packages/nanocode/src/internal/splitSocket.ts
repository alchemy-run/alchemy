import {
  sessionUpgrade,
  performSessionRequest,
  type Session,
  type ServeOptions,
} from "@alchemy.run/ai/Process";
import { SessionRequest, type SessionFrame } from "@alchemy.run/ai/Session";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { acceptWebSocketPair } from "alchemy/Workers/Workerd/WebSocket";
import * as Effect from "effect/Effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AuthorizationError } from "../Errors.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SessionRequest));

export const serveSession = Effect.fn(function* (
  session: Session,
  request: HttpServerRequest,
  options?: ServeOptions,
) {
  const after = yield* sessionUpgrade(request, options, session.history);
  if (typeof after !== "number") return after;
  const [response, socket] = yield* acceptWebSocketPair({
    acceptWebSocket: ({ ws }) => Effect.sync(() => ws.accept()),
  });
  const server = socket.ws;
  const send = (frame: SessionFrame) => socket.send(JSON.stringify(frame));
  const commands = yield* Queue.bounded<SessionRequest>(32);
  const follow = session.events({ after }).pipe(
    Stream.runForEach(send),
    Effect.tapError((error) =>
      Effect.sync(() => {
        if (server.readyState !== 1) return;
        if (error.cause instanceof AuthorizationError) server.close(1008, "Session access denied");
        else server.close(1011, "Session stream failed");
      }),
    ),
  );
  const respond = Effect.forever(
    Effect.gen(function* () {
      const message = yield* Queue.take(commands);
      const error = yield* performSessionRequest(session, options?.allow ?? [], message);
      yield* send({ type: "reply", id: message.id, error });
    }),
  );
  const run = Effect.runForkWith(yield* Effect.context<RuntimeContext>());
  const fiber = run(Effect.raceFirst(follow, respond));
  const close = () => fiber.interruptUnsafe();
  fiber.addObserver(() => {
    if (server.readyState === 1) server.close(1011, "Session stream ended");
  });
  server.addEventListener("close", close);
  server.addEventListener("error", close);
  server.addEventListener("message", ({ data }) => {
    const message = decode(data);
    if (Option.isNone(message) || !Queue.offerUnsafe(commands, message.value)) {
      server.close(1008, "Invalid or excessive commands");
      close();
    }
  });
  return response;
});
