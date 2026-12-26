import { HarnessError } from "@alchemy.run/ai/Harness";
import { WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Remote from "@distilled.cloud/nanocode";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import { AuthorizationError, SessionDeleted, harnessError } from "../Errors.ts";
import { liveQuery } from "./feed.ts";
import { generationHeader } from "./generation.ts";
import { bindingFetch, connect, http } from "./sessionsClient.ts";
import type { Operation, SessionStart } from "./sessionState.ts";

/** How the SDK and the runner answer for a session that was deleted. */
const deleted = 410;

export const refused = (status: number, text: string) =>
  status === 401 || status === 403
    ? harnessError(new AuthorizationError({ status, message: "Nanocode access denied" }))
    : status === deleted
      ? harnessError(new SessionDeleted())
      : new HarnessError({ message: `The Nanocode runner answered ${status}: ${text}` });

const unreadable = (cause: unknown) =>
  new HarnessError({ message: "Unable to read the Nanocode runner response", cause });

export function remoteFailure(cause: unknown) {
  if (cause instanceof HarnessError) return cause;
  if (cause instanceof Remote.Forbidden) return refused(403, cause.message);
  if (cause instanceof Remote.Unauthorized) return refused(401, cause.message);
  if (HttpClientError.isHttpClientError(cause) && cause.response?.status === deleted)
    return refused(deleted, cause.message);
  return cause instanceof Error
    ? new HarnessError({ message: cause.message, cause })
    : unreadable(cause);
}

/** The generation of the session that calls are meant for. The runner refuses any other. */
export const Generation = Context.Reference<string | undefined>("Alchemy.Nanocode.Generation", {
  defaultValue: () => undefined,
});

const held = Effect.map(http, (client) =>
  client.pipe(
    HttpClient.mapRequestEffect((request) =>
      Effect.map(Generation, (generation) =>
        generation === undefined
          ? request
          : HttpClientRequest.setHeader(request, generationHeader, generation),
      ),
    ),
    HttpClient.filterStatus((status) => status !== deleted),
  ),
);

export const runnerClient = Effect.fn(function* (
  binding: string,
  credential: Effect.Effect<Redacted.Redacted<string> | undefined, HarnessError, RuntimeContext>,
) {
  const env = yield* WorkerEnvironment;
  const baseUrl = "https://runner";
  const fetchRunner = bindingFetch(env, binding);
  const fetchStart = bindingFetch(env, binding + "Start");
  const { call: remote, stream } = yield* connect(
    { baseUrl: Effect.succeed(baseUrl), fetch: fetchRunner },
    credential,
    held,
  );

  const request = (
    session: string,
    method: "GET" | "POST" | "DELETE",
    {
      route = method === "DELETE" ? "" : "/alchemy",
      query,
      body,
      send = fetchRunner,
    }: {
      route?: string;
      query?: string;
      body?: Operation | SessionStart;
      send?: typeof fetchRunner;
    } = {},
  ) =>
    Effect.flatMap(Effect.all([credential, Generation]), ([token, generation]) =>
      Effect.tryPromise({
        try: async (signal) => {
          const url = new URL("/sessions/" + encodeURIComponent(session) + route, baseUrl);
          if (query) url.search = query;
          const headers = new Headers({ accept: "application/json" });
          if (token) headers.set("authorization", "Bearer " + Redacted.value(token));
          if (generation) headers.set(generationHeader, generation);
          if (body) headers.set("content-type", "application/json");
          const response = await send(url, {
            method,
            signal,
            headers,
            body: JSON.stringify(body),
          });
          const text = await response.text();
          return {
            status: response.status,
            text,
            json: response.ok && text ? JSON.parse(text) : undefined,
          };
        },
        catch: unreadable,
      }),
    );

  return {
    remote,
    stream,
    read: (session: string, query?: string) => request(session, "GET", { query }),
    live: (session: string) => request(session, "GET", { route: "/metrics", query: liveQuery }),
    write: (session: string, body: Operation) => request(session, "POST", { body }),
    // Only the private SessionStart entrypoint may set or compare an actor.
    start: (session: string, body: SessionStart) =>
      request(session, "POST", { body, send: fetchStart }),
    // A process key is usable again after its delete. The runner's own DELETE answers 410 from then on.
    remove: (session: string) => request(session, "DELETE", { query: "reuse=1" }),
  };
});
