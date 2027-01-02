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

const tags = ["provider:auth0", "provider:auth0:logstream", "live"];

// Dummy values: the endpoints never receive anything that matters.
const FIRST_AUTHORIZATION = "Bearer alchemy-log-stream-test-1";
const SECOND_AUTHORIZATION = "Bearer alchemy-log-stream-test-2";

const waitUntilGone = (logStreamId: string) =>
  auth0.getLogStream({ id: logStreamId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("LogStreamNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** What Auth0 holds for the stream, with the authorization header reduced to a comparison. */
const observed = (logStreamId: string, authorization: string | undefined) =>
  auth0.getLogStream({ id: logStreamId }).pipe(
    Effect.map((stream) => {
      const s = stream as auth0.LogStreamHttpResponseSchema & auth0.LogStreamSumoResponseSchema;
      const held = s.sink?.httpAuthorization;
      const plain = Redacted.isRedacted(held) ? Redacted.value(held) : held;
      return {
        name: s.name,
        type: s.type,
        status: s.status,
        endpoint: (s.sink as { httpEndpoint?: string } | undefined)?.httpEndpoint,
        sourceAddress: (s.sink as { sumoSourceAddress?: string } | undefined)?.sumoSourceAddress,
        filters: (s.filters ?? []).map((filter) => filter.name).sort(),
        pii: s.pii_config?.log_fields,
        authorizationMatches: (plain ?? "") === (authorization ?? ""),
      };
    }),
  );

const httpStream = (props: Omit<Auth0.LogStreamProps, "sink"> & { sink: Auth0.LogStreamSink }) =>
  Effect.gen(function* () {
    const stream = yield* Auth0.LogStream("Stream", props);
    return { stream };
  });

test.provider(
  "create an http log stream, update it, replace it with a sumo stream, list and look it up",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Create: an http sink with an authorization header and one filter.
      const first = yield* stack.deploy(
        httpStream({
          sink: {
            type: "http",
            endpoint: "https://example.com/auth0-logs",
            authorization: Redacted.make(FIRST_AUTHORIZATION),
            contentFormat: "JSONARRAY",
          },
          filters: ["auth.login.fail"],
        }),
      );
      const { logStreamId } = first.stream;
      expect(logStreamId.startsWith("lst_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.stream.name)).toBe(true);
      expect(first.stream.type).toEqual("http");
      expect(first.stream.status).toEqual("active");
      expect(first.stream.filters).toEqual(["auth.login.fail"]);
      expect(first.stream.sink).toMatchObject({
        type: "http",
        endpoint: "https://example.com/auth0-logs",
        contentFormat: "JSONARRAY",
      });
      expect(first.stream.secretsHash).toBeDefined();
      // The secret is never kept in the attributes.
      expect(JSON.stringify(first.stream).includes(FIRST_AUTHORIZATION)).toBe(false);
      expect(yield* observed(logStreamId, FIRST_AUTHORIZATION)).toEqual({
        name: first.stream.name,
        type: "http",
        status: "active",
        endpoint: "https://example.com/auth0-logs",
        sourceAddress: undefined,
        filters: ["auth.login.fail"],
        pii: undefined,
        authorizationMatches: true,
      });

      // Update in place: endpoint, authorization, filters, PII config, paused.
      const second = yield* stack.deploy(
        httpStream({
          sink: {
            type: "http",
            endpoint: "https://example.com/auth0-logs-2",
            authorization: Redacted.make(SECOND_AUTHORIZATION),
            contentFormat: "JSONARRAY",
          },
          filters: ["auth.login.success", "management.fail"],
          piiConfig: { logFields: ["email"], method: "mask" },
          status: "paused",
        }),
      );
      expect(second.stream.logStreamId).toEqual(logStreamId);
      expect(second.stream.status).toEqual("paused");
      expect(second.stream.secretsHash).not.toEqual(first.stream.secretsHash);
      expect(yield* observed(logStreamId, SECOND_AUTHORIZATION)).toEqual({
        name: first.stream.name,
        type: "http",
        status: "paused",
        endpoint: "https://example.com/auth0-logs-2",
        sourceAddress: undefined,
        filters: ["auth.login.success", "management.fail"],
        pii: ["email"],
        authorizationMatches: true,
      });

      // Update again: the authorization header, filters and PII config are
      // removed from the props, so they are cleared; the stream is active.
      const third = yield* stack.deploy(
        httpStream({
          sink: { type: "http", endpoint: "https://example.com/auth0-logs-2" },
        }),
      );
      expect(third.stream.logStreamId).toEqual(logStreamId);
      expect(third.stream.status).toEqual("active");
      expect(third.stream.filters).toEqual([]);
      expect(yield* observed(logStreamId, undefined)).toEqual({
        name: first.stream.name,
        type: "http",
        status: "active",
        endpoint: "https://example.com/auth0-logs-2",
        sourceAddress: undefined,
        filters: [],
        pii: undefined,
        authorizationMatches: true,
      });

      // Redeploying unchanged props sends nothing.
      const unchanged = yield* stack.plan(
        httpStream({
          sink: { type: "http", endpoint: "https://example.com/auth0-logs-2" },
        }),
      );
      expect(unchanged.resources.Stream?.action).toEqual("noop");

      // `list` holds the streams with a generated name.
      const provider = yield* Provider.findProvider(Auth0.LogStream);
      const listed = yield* provider.list();
      expect(listed.some((stream) => stream.logStreamId === logStreamId)).toBe(true);
      expect(listed.every((stream) => Auth0.hasPhysicalNameShape(stream.name))).toBe(true);

      yield* expectFound(Auth0.LogStream.lookup({ logStreamId }), third.stream, {
        ignore: ["secretsHash"],
      });

      // Replace: another sink type makes a new stream and deletes the old one.
      const fourth = yield* stack.deploy(
        httpStream({
          sink: {
            type: "sumo",
            sourceAddress:
              "https://endpoint1.collection.us2.sumologic.com/receiver/v1/http/alchemy-test",
          },
        }),
      );
      expect(fourth.stream.logStreamId).not.toEqual(logStreamId);
      expect(fourth.stream.type).toEqual("sumo");
      expect(yield* waitUntilGone(logStreamId)).toEqual("gone");
      expect(yield* observed(fourth.stream.logStreamId, undefined)).toMatchObject({
        type: "sumo",
        sourceAddress:
          "https://endpoint1.collection.us2.sumologic.com/receiver/v1/http/alchemy-test",
      });

      // Under an explicit name kept across the change, the replacement must
      // not find the old stream by that name and take it.
      const name = `alchemy-log-stream-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`.slice(0, 60);
      const named = yield* stack.deploy(
        httpStream({
          name,
          sink: {
            type: "sumo",
            sourceAddress:
              "https://endpoint1.collection.us2.sumologic.com/receiver/v1/http/alchemy-test",
          },
        }),
      );
      expect(named.stream.logStreamId).toEqual(fourth.stream.logStreamId);
      const fifth = yield* stack.deploy(
        httpStream({ name, sink: { type: "http", endpoint: "https://example.com/auth0-logs" } }),
      );
      expect(fifth.stream.logStreamId).not.toEqual(named.stream.logStreamId);
      expect(yield* waitUntilGone(named.stream.logStreamId)).toEqual("gone");
      expect(yield* observed(fifth.stream.logStreamId, undefined)).toMatchObject({
        name,
        type: "http",
        endpoint: "https://example.com/auth0-logs",
      });

      yield* stack.destroy();
      expect(yield* waitUntilGone(fifth.stream.logStreamId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
