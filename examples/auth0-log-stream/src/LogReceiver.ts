import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import LogBook, { type LogEntry } from "./LogBook.ts";
import { WebhookToken } from "./WebhookToken.ts";

/** A tenant log entry as an HTTP log stream delivers it: `{ log_id, data }`. */
interface StreamedLog {
  log_id?: unknown;
  data?: Record<string, unknown>;
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

const toEntry = (log: StreamedLog): LogEntry | undefined => {
  const data = log.data ?? {};
  const logId = str(log.log_id) ?? str(data.log_id);
  const type = str(data.type);
  return logId === undefined || type === undefined
    ? undefined
    : {
        logId,
        type,
        date: str(data.date),
        description: str(data.description),
        clientId: str(data.client_id),
      };
};

/**
 * The HTTP endpoint an Auth0 log stream delivers to.
 *
 * - `POST /logs` — Auth0 POSTs batches of tenant log entries (a JSON array)
 *   with the configured `Authorization` header. The Worker refuses any
 *   other caller, then keeps the entries in the {@link LogBook} Durable
 *   Object.
 * - `GET /logs` — the entries received, newest first. It takes the same
 *   header: logs are about your users.
 */
export default class LogReceiver extends Cloudflare.Worker<LogReceiver>()(
  "LogReceiver",
  { main: import.meta.url },
  Effect.gen(function* () {
    const book = yield* LogBook;
    // Binds the token to the Worker as a secret; read it per request.
    const token = yield* (yield* WebhookToken).text;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = request.url.split("?")[0];
        if (path !== "/logs") {
          return yield* HttpServerResponse.json({ error: "Not found" }, { status: 404 });
        }

        const secret = yield* token;
        const expected = `Bearer ${Redacted.isRedacted(secret) ? Redacted.value(secret) : secret}`;
        if (request.headers.authorization !== expected) {
          return yield* HttpServerResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const logs = book.getByName("tenant");
        if (request.method === "GET") {
          return yield* HttpServerResponse.json({ entries: yield* logs.list() });
        }
        if (request.method === "POST") {
          const body = yield* request.json.pipe(Effect.catch(() => Effect.succeed(undefined)));
          const batch = (Array.isArray(body) ? body : [body]).flatMap((log) => {
            const entry = toEntry((log ?? {}) as StreamedLog);
            return entry === undefined ? [] : [entry];
          });
          if (batch.length > 0) yield* logs.record(batch);
          // Any 2xx tells Auth0 the batch was delivered.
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
