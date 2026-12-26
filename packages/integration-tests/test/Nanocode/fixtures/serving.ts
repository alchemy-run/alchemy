import { Api } from "@alchemy.run/nanocode";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { requestWorker, waitUntilStable } from "../../Cloudflare/Utils/WorkerRequest.ts";

/**
 * Wait until new `workers.dev` URLs answer from their Workers on every edge
 * host asked. A socket or an SDK call can't tell another host's placeholder
 * from a refusal. A kept-alive connection only asks one host, so each probe
 * opens its own. A 5xx is not serving yet: a call to a Durable Object fails with
 * Cloudflare's "internal error; reference = …" while its script propagates.
 */
export const serving = (...urls: readonly string[]) =>
  Effect.forEach(
    urls,
    (url) => {
      const probe = requestWorker(
        HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("connection", "close")),
        { times: 0 },
      ).pipe(
        Effect.map(({ status }) => status < 500),
        Effect.catchTag("WorkerNotPropagated", () => Effect.succeed(false)),
      );
      return waitUntilStable(
        url,
        Effect.all(Array(6).fill(probe) as Array<typeof probe>, { concurrency: "unbounded" }).pipe(
          Effect.map((answers) => answers.every(Boolean)),
        ),
        { consecutive: 5, timeout: "90 seconds" },
      );
    },
    { concurrency: "unbounded", discard: true },
  );

/**
 * An edge host can still serve the placeholder after {@link serving}. This client
 * sends each request through `requestWorker`, which retries that page only: a 404
 * from the Worker itself still fails.
 */
export const edgeClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    HttpClient.make((request) =>
      requestWorker(request).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.catchTag("WorkerNotPropagated", Effect.die),
      ),
    ),
  ),
);

/** The typed API of a deployed runner, over {@link edgeClient}. */
export const deployedApi = (options: Parameters<typeof Api.fromToken>[0]) =>
  Layer.merge(Api.fromToken(options), edgeClient);

/** Provides {@link deployedApi} for one runner. */
export const api = (baseUrl: string, bearer: Redacted.Redacted<string>) =>
  Effect.provide(deployedApi({ baseUrl, token: bearer }));

/** Runs a turn through the runner's own API and returns its report once it settles. */
export const nativeTurn = Effect.fn(function* (
  baseUrl: string,
  bearer: Redacted.Redacted<string>,
  session: string,
  model: string | undefined,
  settings: { claude_orchestration?: "direct" } = { claude_orchestration: "direct" },
) {
  yield* Api.createTurn({
    session,
    provider: "claude",
    model,
    request_id: "one",
    prompt: "one",
    ...settings,
  }).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 8 }), api(baseUrl, bearer));
  return yield* Api.getTurn({ session, request_id: "one" }).pipe(
    Effect.repeat({
      until: ({ status }) => status === "completed",
      schedule: Schedule.spaced("1 second"),
      times: 8,
    }),
    api(baseUrl, bearer),
  );
});
