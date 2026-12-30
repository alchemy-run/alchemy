import * as Auth0 from "@alchemy.run/auth0";
import { Auth0Auth } from "@alchemy.run/auth0/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/auth0/Credentials";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import EventStreamBindingsAction, {
  BindingsEventStream,
  CLAIMS,
  TEST_CLIENT_MARKER,
} from "./fixtures/event-stream-bindings-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:eventstreambindings", "live"];
// The Action runs on every client-credentials token of the tenant, and its
// applications count against the tenant's limit: the fixture's whole life
// is one hook holding both (see `batchExclusive`).
const exclusive = batchExclusive;

/** The logical ids `Auth0Bindings` gives the Action's application and grant. */
const IDENTITY_ID = "EventStreamBindingsActionAuth0Identity";
const IDENTITY_GRANT_ID = "EventStreamBindingsActionAuth0IdentityGrant";

/**
 * The test's Machine to Machine application (marked so the Action runs the
 * bindings for its tokens only), an API to request a token for, the event
 * stream the bindings act on, and the Action hosting them.
 */
const app = Effect.gen(function* () {
  const client = yield* Auth0.Client("EventsMachine", {
    appType: "non_interactive",
    grantTypes: ["client_credentials"],
    metadata: { [TEST_CLIENT_MARKER]: "true" },
  });
  const api = yield* Auth0.ResourceServer("EventsApi", { scopes: [{ value: "read:greeting" }] });
  const grant = yield* Auth0.ClientGrant("EventsGrant", {
    clientId: client.clientId,
    audience: api.identifier,
    scope: ["read:greeting"],
  });
  const stream = yield* BindingsEventStream;
  const action = yield* EventStreamBindingsAction;
  return { client, api, grant, stream, action };
});

test.provider(
  "five event-stream bindings on one host plan one Management API application and one grant with their scopes",
  (stack) =>
    Effect.gen(function* () {
      const plan = yield* stack.plan(app);
      const resources = plan.resources as Record<
        string,
        {
          resource: { Type: string };
          bindings: ReadonlyArray<{ sid: string; data?: { scope?: string[] } }>;
        }
      >;
      const grant = resources[IDENTITY_GRANT_ID]!;
      expect(grant.bindings.map((binding) => binding.sid).sort()).toEqual(
        [
          "Allow(EventStreamBindingsAction, Auth0.GetEventDelivery(BindingsEventStream))",
          "Allow(EventStreamBindingsAction, Auth0.ListEventDeliveries(BindingsEventStream))",
          "Allow(EventStreamBindingsAction, Auth0.RedeliverEvent(BindingsEventStream))",
          "Allow(EventStreamBindingsAction, Auth0.RedeliverEvents(BindingsEventStream))",
          "Allow(EventStreamBindingsAction, Auth0.SendTestEvent(BindingsEventStream))",
        ].sort(),
      );
      expect(
        Array.from(new Set(grant.bindings.flatMap((binding) => binding.data?.scope ?? []))).sort(),
      ).toEqual([
        "read:event_deliveries",
        "read:event_streams",
        "update:event_deliveries",
        "update:event_streams",
      ]);
    }),
  { tags },
);

class TokenRequestFailed extends Data.TaggedError("TokenRequestFailed")<{
  readonly status: number;
}> {}

/**
 * The claims the Action set on a client-credentials token for the test's
 * application. Only those claims are returned, never the token, and the
 * tenant domain is masked out of an error claim.
 */
const tokenClaims = (input: {
  domain: string;
  clientId: string;
  clientSecret: Redacted.Redacted<string> | undefined;
  audience: string;
}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`https://${input.domain}/oauth/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          grant_type: "client_credentials",
          client_id: input.clientId,
          client_secret: input.clientSecret ? Redacted.value(input.clientSecret) : "",
          audience: input.audience,
        }),
      ),
    );
    if (response.status !== 200) {
      return yield* new TokenRequestFailed({ status: response.status });
    }
    const body = (yield* response.json) as { access_token: string };
    const claims = yield* Effect.sync(
      () =>
        JSON.parse(
          Buffer.from(body.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
        ) as Record<string, unknown>,
    );
    const error = claims[CLAIMS.error];
    return {
      testEventId: claims[CLAIMS.testEventId] as string | undefined,
      testEventStatus: claims[CLAIMS.testEventStatus],
      deliveryId: claims[CLAIMS.deliveryId],
      deliveryAttempts: claims[CLAIMS.deliveryAttempts],
      listed: claims[CLAIMS.listed],
      redelivered: claims[CLAIMS.redelivered],
      redeliveredAll: claims[CLAIMS.redeliveredAll],
      ...(typeof error === "string" ? { error: error.split(input.domain).join("<domain>") } : {}),
    };
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * Request tokens until the deployed Action reports its bindings (or an
 * error): a new deployment takes a few seconds to run on every token
 * request. Each attempt mints one token, so attempts stay few. Under load a
 * just-created stream, or the delivery of an event it accepted, can read as
 * missing for a few seconds (`EventStreamNotFound`), so that error alone
 * keeps polling.
 */
const claimsOnceDeployed = (input: Parameters<typeof tokenClaims>[0]) =>
  tokenClaims(input).pipe(
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 4 }),
    Effect.repeat({
      schedule: Schedule.spaced("4 seconds"),
      until: (claims) =>
        claims.error === undefined
          ? claims.testEventId !== undefined
          : !claims.error.startsWith("EventStreamNotFound"),
      times: 10,
    }),
  );

const clientGone = (clientId: string) =>
  auth0.getClient({ id: clientId, fields: "client_id", include_fields: true }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ClientNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const streamGone = (eventStreamId: string) =>
  auth0.getEventStream({ id: eventStreamId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("EventStreamNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/**
 * Out-of-band Management API calls, with the credentials the providers use.
 * The tenant's global rate limit answers 429 while other suites deploy:
 * those calls are retried (the providers' own retry policy is not exported).
 */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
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

const Stack = Alchemy.Stack(
  "Auth0EventStreamBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  app.pipe(
    Effect.map(({ client, api, stream, action }) => ({
      actionId: action.actionId,
      domain: client.domain,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      audience: api.identifier,
      eventStreamId: stream.eventStreamId,
    })),
  ),
);

/**
 * One deploy for every binding: the stream, the Action, the host
 * application and grant the bindings share, and the claims of one token
 * minted for the test's application (each binding reports one claim). The
 * delivery history is then read out of band.
 */
const fixture = beforeAll(
  Effect.gen(function* () {
    const out = yield* deploy(Stack);
    const claims = yield* claimsOnceDeployed({
      domain: out.domain,
      clientId: out.clientId,
      clientSecret: out.clientSecret,
      audience: out.audience,
    });
    const observed = yield* distilled(
      Effect.gen(function* () {
        const machine = yield* auth0.getClient({
          id: out.clientId,
          fields: "client_id,client_metadata",
          include_fields: true,
        });
        const identity = (yield* auth0.getClients
          .items({ per_page: 100, fields: "client_id,client_metadata", include_fields: true })
          .pipe(Stream.runCollect)) as Iterable<auth0.Client>;
        const identityClient = Array.from(identity).find(
          (client) =>
            client.client_metadata?.["alchemy::stack"] ===
              machine.client_metadata?.["alchemy::stack"] &&
            client.client_metadata?.["alchemy::stage"] ===
              machine.client_metadata?.["alchemy::stage"] &&
            client.client_metadata?.["alchemy::id"] === IDENTITY_ID,
        );
        // The redelivery of the test event adds a second attempt.
        const delivery =
          claims.testEventId === undefined
            ? undefined
            : yield* auth0
                .getDeliveriesByEventId({ id: out.eventStreamId, event_id: claims.testEventId })
                .pipe(
                  // Auth0 answers 404 "The requested stream does not exist"
                  // until it has recorded the event's first delivery.
                  Effect.catchTag("EventStreamNotFound", () =>
                    Effect.succeed({ attempts: [] as ReadonlyArray<unknown> }),
                  ),
                  Effect.repeat({
                    schedule: Schedule.spaced("2 seconds"),
                    until: (found) => found.attempts.length >= 2,
                    times: 10,
                  }),
                );
        return {
          identityClientId: identityClient?.client_id,
          attempts: delivery?.attempts.length ?? 0,
        };
      }),
    );
    yield* destroy(Stack);
    // The host application and the stream go with the stack.
    const clientId = observed.identityClientId;
    const gone = {
      client: clientId === undefined ? undefined : yield* distilled(clientGone(clientId)),
      stream: yield* distilled(streamGone(out.eventStreamId)),
    };
    return { out, claims, observed, gone };
  }),
  { exclusive, timeout: 240_000 },
);

// Cleanup when the hook failed half-way.
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { exclusive, timeout: 120_000 });

describe("Auth0 event stream bindings", { tags }, () => {
  test(
    "the host's application and the stream go with the stack",
    Effect.gen(function* () {
      const { gone } = yield* fixture;
      expect(gone).toEqual({ client: "gone", stream: "gone" });
    }),
  );

  describe("SendTestEvent", () => {
    test(
      "sends a test event through the bound stream",
      Effect.gen(function* () {
        const { claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.testEventId?.startsWith("evt_")).toBe(true);
        expect(claims.testEventStatus).toEqual("pending");
      }),
    );
  });

  describe("GetEventDelivery", () => {
    test(
      "reads the delivery of the test event",
      Effect.gen(function* () {
        const { claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.deliveryId).toEqual(claims.testEventId);
        expect(claims.deliveryAttempts).toBeGreaterThanOrEqual(1);
      }),
    );
  });

  describe("ListEventDeliveries", () => {
    test(
      "lists the test event among the stream's deliveries",
      Effect.gen(function* () {
        const { claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.listed).toEqual(true);
      }),
    );
  });

  describe("RedeliverEvent", () => {
    test(
      "redelivers the test event: Auth0 records another attempt",
      Effect.gen(function* () {
        const { claims, observed } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.redelivered).toEqual(true);
        expect(observed.attempts).toBeGreaterThanOrEqual(2);
      }),
    );
  });

  describe("RedeliverEvents", () => {
    test(
      "redelivers the stream's failed events",
      Effect.gen(function* () {
        const { claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.redeliveredAll).toEqual(true);
      }),
    );
  });
});
