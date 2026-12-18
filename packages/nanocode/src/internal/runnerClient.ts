import { HarnessError } from "@alchemy.run/ai/Harness";
import { WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Remote from "@distilled.cloud/nanocode";
import type * as RequestContext from "alchemy/RequestContext";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import type { App } from "nanocode-ts/cloudflare";
import { AuthorizationError, harnessError } from "../Errors.ts";
import type { Operation } from "./sessionState.ts";

export const refused = (status: number, text: string) =>
  status === 401 || status === 403
    ? harnessError(new AuthorizationError({ status, message: "Nanocode access denied" }))
    : new HarnessError({ message: `The Nanocode runner answered ${status}: ${text}` });

const unreadable = (cause: unknown) =>
  new HarnessError({ message: "Unable to read the Nanocode runner response", cause });

export function remoteFailure(cause: unknown) {
  if (cause instanceof HarnessError) return cause;
  if (cause instanceof Remote.Forbidden) return refused(403, cause.message);
  if (cause instanceof Remote.Unauthorized) return refused(401, cause.message);
  return cause instanceof Error
    ? new HarnessError({ message: cause.message, cause })
    : unreadable(cause);
}

type SessionStart = { actor: RequestContext.Json; model: string; check?: boolean };

export const runnerClient = Effect.fn(function* (
  binding: string,
  credential: Effect.Effect<Redacted.Redacted<string> | undefined, HarnessError, RuntimeContext>,
) {
  const env = yield* WorkerEnvironment;
  const baseUrl = "https://runner";
  const http = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
  const runnerFetch = (name: string) => async (input: RequestInfo | URL, init?: RequestInit) => {
    const runner: App.PrivateBinding | undefined = env[name];
    if (!runner) throw new Error("Missing service binding " + name);
    return runner.fetch(new Request(input, { ...init, redirect: "manual" }));
  };
  const fetchRunner = runnerFetch(binding);
  const fetchStart = runnerFetch(binding + "Start");
  const remote = <A, E>(call: Effect.Effect<A, E, Remote.Credentials | HttpClient.HttpClient>) =>
    Effect.flatMap(credential, (token) =>
      call.pipe(
        Effect.provideService(Remote.Credentials, Effect.succeed({ baseUrl, token })),
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(FetchHttpClient.Fetch, fetchRunner as typeof globalThis.fetch),
      ),
    );

  const request = (
    session: string,
    method: "GET" | "POST" | "DELETE",
    {
      query,
      body,
      send = fetchRunner,
    }: {
      query?: string;
      body?: Operation | SessionStart;
      send?: typeof fetchRunner;
    } = {},
  ) =>
    Effect.flatMap(credential, (token) =>
      Effect.tryPromise({
        try: async (signal) => {
          const url = new URL("/sessions/" + encodeURIComponent(session), baseUrl);
          if (method !== "DELETE") url.pathname += "/alchemy";
          if (query) url.search = query;
          const headers = new Headers({ accept: "application/json" });
          if (token) headers.set("authorization", "Bearer " + Redacted.value(token));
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
    read: (session: string, query?: string) => request(session, "GET", { query }),
    write: (session: string, body: Operation) => request(session, "POST", { body }),
    // Only the private SessionStart entrypoint may set or compare an actor.
    start: (session: string, body: SessionStart) =>
      request(session, "POST", { body, send: fetchStart }),
    remove: (session: string) => request(session, "DELETE"),
  };
});
