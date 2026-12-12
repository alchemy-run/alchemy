import { expect } from "bun:test";
import * as Auth0 from "@alchemy.run/auth0";
import { Auth0Auth } from "@alchemy.run/auth0/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/auth0/Credentials";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { Credentials } from "@distilled.cloud/auth0/Credentials";
import * as Alchemy from "alchemy";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";
import type { LogEntry } from "../src/LogBook.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Auth0.providers()),
  state: Alchemy.localState(),
});

/** The tenant's domain, from the same credentials the deploy uses. */
const tenantDomain = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const { domain } = yield* credentials;
  return domain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}).pipe(
  Effect.provide(
    fromAuthProvider().pipe(
      Layer.provide(Auth0Auth),
      Layer.provide(ProfileStoreLive),
      Layer.provide(CredentialsStoreLive),
      Layer.provide(FetchHttpClient.layer),
    ),
  ),
);

/** The log entries the Worker has received, read with the token. */
const receivedLogs = (baseUrl: string, token: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    // A new workers.dev URL can still answer 404 from some edges.
    const response = yield* Test.executeWhenReady(
      HttpClientRequest.get(`${baseUrl}/logs`).pipe(
        HttpClientRequest.bearerToken(Redacted.value(token)),
      ),
    );
    return ((yield* response.json) as unknown as { entries: LogEntry[] }).entries;
  });

const stack = beforeAll(destroy(Stack).pipe(Effect.andThen(deploy(Stack))), {
  timeout: 240_000,
});

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 180_000 });

test(
  "the Worker refuses a caller without the token",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const baseUrl = url.replace(/\/+$/, "");
    const anonymous = yield* Test.getWhenReady(`${baseUrl}/logs`);
    expect(anonymous.status).toBe(401);
    const forged = yield* Test.executeWhenReady(
      HttpClientRequest.post(`${baseUrl}/logs`).pipe(
        HttpClientRequest.bearerToken("not-the-token"),
        HttpClientRequest.bodyJsonUnsafe([{ log_id: "forged", data: { type: "s" } }]),
      ),
    );
    expect(forged.status).toBe(401);
  }).pipe(Effect.provide(FetchHttpClient.layer)),
  { timeout: 120_000 },
);

test(
  "a failed token request reaches the Worker as a log entry",
  Effect.gen(function* () {
    const { url, token } = yield* stack;
    const baseUrl = url.replace(/\/+$/, "");
    yield* Test.getWhenReady(`${baseUrl}/logs`);

    // Ask for a token as an application that doesn't exist: Auth0 refuses
    // it (401) and logs a failed client credentials exchange (`feccft`)
    // naming the client ID it was given.
    const domain = yield* tenantDomain;
    const clientId = `auth0-log-stream-example-${crypto.randomUUID()}`;
    const refused = yield* HttpClient.execute(
      HttpClientRequest.post(`https://${domain}/oauth/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: "not-a-secret",
          audience: "https://api.example.com",
        }),
      ),
    );
    expect(refused.status).toBe(401);

    // Auth0 streams logs in batches: poll the Worker for up to 3 minutes.
    const entries = yield* receivedLogs(baseUrl, token).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("5 seconds"),
        until: (entries) => entries.some((entry) => entry.clientId === clientId),
        times: 36,
      }),
    );
    expect(entries.find((entry) => entry.clientId === clientId)?.type).toEqual("feccft");
  }).pipe(Effect.provide(FetchHttpClient.layer)),
  { timeout: 240_000 },
);
