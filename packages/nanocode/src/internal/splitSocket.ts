import type { HarnessError } from "@alchemy.run/ai/Harness";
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
import { Generation } from "./runnerClient.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SessionRequest));

export const serveSession = Effect.fn(function* (
  session: Session,
  request: HttpServerRequest,
  options: ServeOptions | undefined,
  generationOf: Effect.Effect<string | undefined, HarnessError, RuntimeContext>,
) {
  // A socket is for the session it was opened on. Its cursor and what it sends must
  // not reach another that takes the key, also while the follower is reconnecting.
  const held = yield* Effect.cached(generationOf);
  const after = yield* sessionUpgrade(request, options, (page) =>
    Effect.provideServiceEffect(session.history(page), Generation, held),
  );
  if (typeof after !== "number") return after;
  const [response, socket] = yield* acceptWebSocketPair({
    acceptWebSocket: ({ ws }) => Effect.sync(() => ws.accept()),
  });
  const server = socket.ws;
  const send = (frame: SessionFrame) => socket.send(JSON.stringify(frame));
  const commands = yield* Queue.bounded<SessionRequest>(32);
  const follow = Stream.runForEach(session.events({ after }), send);
  const respond = Effect.forever(
    Effect.gen(function* () {
      const message = yield* Queue.take(commands);
      const error = yield* performSessionRequest(session, options?.allow ?? [], message);
      yield* send({ type: "reply", id: message.id, error });
    }),
  );
  const run = Effect.runForkWith(yield* Effect.context<RuntimeContext>());
  const fiber = run(
    Effect.provideServiceEffect(Effect.raceFirst(follow, respond), Generation, held).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (server.readyState !== 1) return;
          if (error.cause instanceof AuthorizationError)
            server.close(1008, "Session access denied");
          else server.close(1011, "Session stream failed");
        }),
      ),
    ),
  );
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
