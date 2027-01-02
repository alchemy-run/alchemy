import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import Inbox, { type ReceivedEvent } from "./Inbox.ts";
import { WebhookToken } from "./WebhookToken.ts";

/** A CloudEvent as Auth0 delivers it: only the fields the Worker reads. */
interface CloudEvent {
  id?: unknown;
  type?: unknown;
  time?: unknown;
  data?: { object?: { user_id?: unknown } };
}

const toReceived = (event: CloudEvent): ReceivedEvent | undefined =>
  typeof event.id === "string" && typeof event.type === "string"
    ? {
        id: event.id,
        type: event.type,
        time: typeof event.time === "string" ? event.time : undefined,
        userId:
          typeof event.data?.object?.user_id === "string" ? event.data.object.user_id : undefined,
      }
    : undefined;

/**
 * The webhook an Auth0 event stream delivers to.
 *
 * - `POST /events` — Auth0 POSTs each event (a CloudEvent) with
 *   `Authorization: Bearer <token>`. The Worker refuses any other caller,
 *   then keeps the event in the {@link Inbox} Durable Object.
 * - `GET /events` — the events received, newest first. It takes the same
 *   bearer token: events are about your users.
 */
export default class Receiver extends Cloudflare.Worker<Receiver>()(
  "Receiver",
  { main: import.meta.url },
  Effect.gen(function* () {
    const inbox = yield* Inbox;
    // Binds the token to the Worker as a secret; read it per request.
    const token = yield* (yield* WebhookToken).text;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = request.url.split("?")[0];
        if (path !== "/events") {
          return yield* HttpServerResponse.json({ error: "Not found" }, { status: 404 });
        }

        const secret = yield* token;
        const expected = `Bearer ${Redacted.isRedacted(secret) ? Redacted.value(secret) : secret}`;
        if (request.headers.authorization !== expected) {
          return yield* HttpServerResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const events = inbox.getByName("events");
        if (request.method === "GET") {
          return yield* HttpServerResponse.json({ events: yield* events.list() });
        }
        if (request.method === "POST") {
          const body = yield* request.json.pipe(Effect.catch(() => Effect.succeed(undefined)));
          const received = (Array.isArray(body) ? body : [body]).map((event) =>
            toReceived((event ?? {}) as CloudEvent),
          );
          if (received.length === 0 || received.some((event) => event === undefined)) {
            return yield* HttpServerResponse.json(
              { error: "Expected a CloudEvent" },
              { status: 400 },
            );
          }
          for (const event of received) yield* events.record(event!);
          // Any 2xx tells Auth0 the event was delivered.
          return HttpServerResponse.empty({ status: 204 });
        }
        return yield* HttpServerResponse.json(
          { error: "Method not allowed" },
          { status: 405, headers: { allow: "GET, POST" } },
        );
      }),
    };
  }),
) {}
