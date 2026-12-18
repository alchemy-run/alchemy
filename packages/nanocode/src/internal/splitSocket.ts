import { performSessionRequest, type Session, type ServeOptions } from "@alchemy.run/ai/Process";
import { SessionRequest, type SessionFrame } from "@alchemy.run/ai/Session";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { RawWebSocket } from "alchemy/Workers/Workerd/WebSocket";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

declare const WebSocketPair: new () => { 0: RawWebSocket; 1: RawWebSocket };
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SessionRequest));

export const serveSession = Effect.fn(function* (
  session: Session,
  request: HttpServerRequest,
  options?: ServeOptions,
) {
  if (request.headers.upgrade?.toLowerCase() !== "websocket")
    return Response.empty({ status: 426, headers: { Upgrade: "websocket" } });
  const origin = request.headers.origin;
  if (origin !== undefined && options?.origins && !options.origins.includes(origin))
    return Response.empty({ status: 403 });
  const query = new URL(request.url, "http://session").searchParams;
  const asked = (name: string) => {
    const n = Number(query.get(name));
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  };
  let after = options?.after ?? asked("after");
  const tail = options?.tail ?? asked("tail");
  if (after === undefined && tail) {
    const page = yield* session.history({ order: "desc", take: tail });
    after = (page.items.at(-1)?.seq ?? 1) - 1;
  }
  const { 0: client, 1: server } = new WebSocketPair();
  const send = (frame: SessionFrame) => Effect.sync(() => server.send(JSON.stringify(frame)));
  const commands = yield* Queue.bounded<SessionRequest>(32);
  const follow = session.events({ after }).pipe(Stream.runForEach(send));
  const respond = Effect.forever(
    Effect.gen(function* () {
      const message = yield* Queue.take(commands);
      const error = yield* performSessionRequest(session, options?.allow ?? [], message);
      yield* send({ type: "reply", id: message.id, error });
    }),
  );
  const run = Effect.runForkWith(yield* Effect.context<RuntimeContext>());
  server.accept();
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
  const init = { status: 101, webSocket: client };
  return Response.setBody(
    Response.empty({ status: 101 }),
    HttpBody.raw(new globalThis.Response(null, init)),
  );
});
