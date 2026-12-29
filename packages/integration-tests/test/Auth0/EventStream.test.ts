import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:eventstream", "live"];

// Dummy values: the endpoints never receive anything that matters.
const TOKEN = "alchemy-event-stream-test-token";
const PASSWORD = "alchemy-event-stream-test-password";

const waitUntilGone = (eventStreamId: string) =>
  auth0.getEventStream({ id: eventStreamId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("EventStreamNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** What Auth0 holds for the stream. */
const observed = (eventStreamId: string) =>
  auth0.getEventStream({ id: eventStreamId }).pipe(
    Effect.map((stream) => {
      const s = stream as auth0.EventStreamWebhookResponseContent;
      return {
        name: s.name,
        status: s.status,
        subscriptions: (s.subscriptions ?? []).map((sub) => sub.event_type).sort(),
        type: s.destination?.type,
        endpoint: s.destination?.configuration.webhook_endpoint,
        authorization: s.destination?.configuration.webhook_authorization,
      };
    }),
  );

const app = (props: Auth0.EventStreamProps) => Auth0.EventStream("Stream", props);

const bearer = (endpoint: string): Auth0.EventStreamProps => ({
  subscriptions: ["user.created"],
  destination: {
    type: "webhook",
    endpoint,
    authorization: { method: "bearer", token: Redacted.make(TOKEN) },
  },
});

test.provider(
  "create a webhook event stream, update it, plan a replacement, list and look it up",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Create: a webhook with a bearer token.
      const first = yield* stack.deploy(app(bearer("https://example.com/auth0-events")));
      const { eventStreamId } = first;
      expect(eventStreamId.startsWith("est_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.name)).toBe(true);
      expect(first.status).toEqual("enabled");
      expect(first.subscriptions).toEqual(["user.created"]);
      expect(first.destination).toEqual({
        type: "webhook",
        endpoint: "https://example.com/auth0-events",
        authorizationMethod: "bearer",
        username: undefined,
        headerKey: undefined,
      });
      expect(first.secretsHash).toBeDefined();
      // The secret is never kept in the attributes.
      expect(JSON.stringify(first).includes(TOKEN)).toBe(false);
      expect(yield* observed(eventStreamId)).toEqual({
        name: first.name,
        status: "enabled",
        subscriptions: ["user.created"],
        type: "webhook",
        endpoint: "https://example.com/auth0-events",
        authorization: { method: "bearer" },
      });

      // Redeploying unchanged props sends nothing.
      const unchanged = yield* stack.plan(app(bearer("https://example.com/auth0-events")));
      expect(unchanged.resources.Stream?.action).toEqual("noop");

      // Update in place: subscriptions, status, endpoint and authorization.
      const second = yield* stack.deploy(
        app({
          subscriptions: ["user.created", "user.deleted", "organization.created"],
          destination: {
            type: "webhook",
            endpoint: "https://example.com/auth0-events-2",
            authorization: {
              method: "basic",
              username: "alchemy",
              password: Redacted.make(PASSWORD),
            },
          },
          status: "disabled",
        }),
      );
      expect(second.eventStreamId).toEqual(eventStreamId);
      expect(second.status).toEqual("disabled");
      expect(second.secretsHash).not.toEqual(first.secretsHash);
      expect(JSON.stringify(second).includes(PASSWORD)).toBe(false);
      expect(yield* observed(eventStreamId)).toEqual({
        name: first.name,
        status: "disabled",
        subscriptions: ["organization.created", "user.created", "user.deleted"],
        type: "webhook",
        endpoint: "https://example.com/auth0-events-2",
        authorization: { method: "basic", username: "alchemy" },
      });

      // `list` holds the streams with a generated name.
      const provider = yield* Provider.findProvider(Auth0.EventStream);
      const listed = yield* provider.list();
      expect(listed.some((stream) => stream.eventStreamId === eventStreamId)).toBe(true);
      expect(listed.every((stream) => Auth0.hasPhysicalNameShape(stream.name))).toBe(true);

      yield* expectFound(Auth0.EventStream.lookup({ eventStreamId }), second, {
        ignore: ["secretsHash"],
      });

      // Switching to EventBridge can't be patched: it plans a replacement.
      // Only planned, so no partner event source is created in an AWS account.
      const toEventBridge = yield* stack.plan(
        app({
          subscriptions: ["user.created"],
          destination: {
            type: "eventbridge",
            awsAccountId: "123456789012",
            awsRegion: "us-east-1",
          },
        }),
      );
      expect(toEventBridge.resources.Stream).toMatchObject({
        action: "replace",
        deleteFirst: false,
      });

      // Under an explicit name kept across the change, the old stream goes
      // first: the replacement would find it by that name and take it.
      const name = `alchemy-event-stream-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`.slice(
        0,
        60,
      );
      const named = yield* stack.deploy(app({ ...bearer("https://example.com/named"), name }));
      expect(named.name).toEqual(name);
      const namedToEventBridge = yield* stack.plan(
        app({
          name,
          subscriptions: ["user.created"],
          destination: {
            type: "eventbridge",
            awsAccountId: "123456789012",
            awsRegion: "us-east-1",
          },
        }),
      );
      expect(namedToEventBridge.resources.Stream).toMatchObject({
        action: "replace",
        deleteFirst: true,
      });

      yield* stack.destroy();
      expect(yield* waitUntilGone(eventStreamId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
