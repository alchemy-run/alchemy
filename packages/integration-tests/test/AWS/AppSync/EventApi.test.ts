import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as appsync from "@distilled.cloud/aws/appsync";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

class ApiStillExists extends Data.TaggedError("ApiStillExists")<{
  readonly apiId: string;
}> {}

/** Poll until `getApi` returns the typed NotFoundException. */
const assertApiDeleted = (apiId: string) =>
  appsync.getApi({ apiId }).pipe(
    Effect.flatMap(() => Effect.fail(new ApiStillExists({ apiId }))),
    Effect.retry({
      while: (e) => e._tag === "ApiStillExists",
      schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
    }),
    Effect.catchTag("NotFoundException", () => Effect.void),
  );

class EndpointNotReady extends Data.TaggedError("EndpointNotReady")<{
  readonly status: number;
}> {}

/**
 * Publish one event over HTTP. A fresh API's endpoint answers 404 for a few
 * seconds after creation, so retry (bounded, ~30s) until it accepts.
 */
const publish = (httpEndpoint: string, apiKey: string) =>
  HttpClient.execute(
    HttpClientRequest.post(httpEndpoint).pipe(
      HttpClientRequest.setHeader("x-api-key", apiKey),
      HttpClientRequest.bodyJsonUnsafe({
        channel: "/updates/test",
        events: [JSON.stringify({ hello: "world" })],
      }),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<{ successful?: unknown[] }, unknown>)
        : Effect.fail(new EndpointNotReady({ status: response.status })),
    ),
    Effect.retry({
      while: (e) => e instanceof EndpointNotReady,
      schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(15)]),
    }),
  );

const authTypes = (modes: appsync.AuthMode[] | undefined) =>
  (modes ?? []).map((mode) => mode.authType).sort();

test.provider(
  "create, update, delete Event API with a channel namespace and api key",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployApi = (updated: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            const api = yield* AWS.AppSync.EventApi("LifecycleEvents", {
              authProviders: [{ authType: "API_KEY" }, { authType: "AWS_IAM" }],
              defaultSubscribeAuthModes: updated ? ["API_KEY", "AWS_IAM"] : ["API_KEY"],
              tags: updated ? { purpose: "test" } : undefined,
            });
            const ns = yield* AWS.AppSync.ChannelNamespace("Updates", {
              api,
              name: updated ? "renamed" : "updates",
              publishAuthModes: ["API_KEY", "AWS_IAM"],
              codeHandlers: updated
                ? "export function onPublish(ctx) { return ctx.events; }"
                : undefined,
            });
            const key = yield* AWS.AppSync.ApiKey("Key", { api });
            return {
              apiId: api.apiId,
              name: api.name,
              httpDns: api.httpDns,
              httpEndpoint: api.httpEndpoint,
              realtimeEndpoint: api.realtimeEndpoint,
              namespace: ns.name,
              keyId: key.id,
            };
          }),
        );

      const out = yield* deployApi(false);

      expect(out.httpEndpoint).toBe(`https://${out.httpDns}/event`);
      expect(out.realtimeEndpoint).toMatch(/^wss:\/\/.+appsync-realtime-api.+\/event\/realtime$/);
      expect(Redacted.value(out.keyId)).toMatch(/^da2-/);

      // Out-of-band verification via distilled.
      const remote = yield* appsync.getApi({ apiId: out.apiId });
      expect(remote.api?.name).toBe(out.name);
      expect(authTypes(remote.api?.eventConfig?.connectionAuthModes)).toEqual([
        "API_KEY",
        "AWS_IAM",
      ]);
      expect(authTypes(remote.api?.eventConfig?.defaultSubscribeAuthModes)).toEqual(["API_KEY"]);
      // Internal Alchemy tags brand the API.
      expect(Object.keys(remote.api?.tags ?? {}).length).toBeGreaterThan(0);

      const namespace = yield* appsync.getChannelNamespace({
        apiId: out.apiId,
        name: "updates",
      });
      expect(authTypes(namespace.channelNamespace?.publishAuthModes)).toEqual([
        "API_KEY",
        "AWS_IAM",
      ]);

      // Publishing with the API key reaches the namespace.
      const published = yield* publish(out.httpEndpoint, Redacted.value(out.keyId));
      expect(published.successful).toHaveLength(1);

      // Update the API in place; renaming the namespace replaces it.
      const updated = yield* deployApi(true);
      expect(updated.apiId).toBe(out.apiId);
      expect(updated.namespace).toBe("renamed");

      const afterUpdate = yield* appsync.getApi({ apiId: out.apiId });
      expect(authTypes(afterUpdate.api?.eventConfig?.defaultSubscribeAuthModes)).toEqual([
        "API_KEY",
        "AWS_IAM",
      ]);
      expect(afterUpdate.api?.tags?.purpose).toBe("test");

      const renamed = yield* appsync.getChannelNamespace({
        apiId: out.apiId,
        name: "renamed",
      });
      expect(renamed.channelNamespace?.codeHandlers).toContain("onPublish");
      const old = yield* appsync.getChannelNamespace({ apiId: out.apiId, name: "updates" }).pipe(
        Effect.map(() => "found" as const),
        Effect.catchTag("NotFoundException", () => Effect.succeed("gone" as const)),
      );
      expect(old).toBe("gone");

      yield* stack.destroy();
      yield* assertApiDeleted(out.apiId);
    }),
  { tags: ["provider:aws", "provider:aws:appsync", "live"], timeout: 120_000 },
);
