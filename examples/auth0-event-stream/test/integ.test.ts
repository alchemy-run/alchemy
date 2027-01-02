import { expect } from "bun:test";
import * as Auth0 from "@alchemy.run/auth0";
import { Auth0Auth } from "@alchemy.run/auth0/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/auth0/Credentials";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";
import type { ReceivedEvent } from "../src/Inbox.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
  state: Alchemy.localState(),
});

/**
 * Out-of-band Management API calls, with the same credentials the deploy
 * uses. A throttled call (429) is retried.
 */
const management = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
    Effect.provide(
      fromAuthProvider().pipe(
        Layer.provide(Auth0Auth),
        Layer.provide(ProfileStoreLive),
        Layer.provide(CredentialsStoreLive),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  );

/** The events the Worker has received, read with the bearer token. */
const receivedEvents = (baseUrl: string, token: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    // A new workers.dev URL can still answer 404 from some edges.
    const response = yield* Test.executeWhenReady(
      HttpClientRequest.get(`${baseUrl}/events`).pipe(
        HttpClientRequest.bearerToken(Redacted.value(token)),
      ),
    );
    return ((yield* response.json) as unknown as { events: ReceivedEvent[] }).events;
  });

const stack = beforeAll(destroy(Stack).pipe(Effect.andThen(deploy(Stack))), {
  timeout: 240_000,
});

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 180_000 });

test(
  "the Worker refuses a caller without the bearer token",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const baseUrl = url.replace(/\/+$/, "");
    const anonymous = yield* Test.getWhenReady(`${baseUrl}/events`);
    expect(anonymous.status).toBe(401);
    const forged = yield* Test.executeWhenReady(
      HttpClientRequest.post(`${baseUrl}/events`).pipe(
        HttpClientRequest.bearerToken("not-the-token"),
        HttpClientRequest.bodyJsonUnsafe({ id: "evt_forged", type: "user.deleted" }),
      ),
    );
    expect(forged.status).toBe(401);
  }).pipe(Effect.provide(FetchHttpClient.layer)),
  { timeout: 120_000 },
);

test(
  "an event Auth0 sends through the stream reaches the Worker",
  Effect.gen(function* () {
    const { url, eventStreamId, token } = yield* stack;
    const baseUrl = url.replace(/\/+$/, "");
    yield* Test.getWhenReady(`${baseUrl}/events`);

    // Auth0 delivers a sample `user.created` CloudEvent to the stream's
    // webhook, as it would when a user signs up.
    const accepted = yield* management(
      auth0.postTestEvent({ id: eventStreamId, event_type: "user.created" }),
    );
    expect(accepted.id?.startsWith("evt_")).toBe(true);

    // Delivery is asynchronous: poll the Worker until the event is there.
    const events = yield* receivedEvents(baseUrl, token).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("3 seconds"),
        until: (events) => events.some((event) => event.id === accepted.id),
        times: 40,
      }),
    );
    expect(events.find((event) => event.id === accepted.id)?.type).toEqual("user.created");
  }).pipe(Effect.provide(FetchHttpClient.layer)),
  { timeout: 180_000 },
);
