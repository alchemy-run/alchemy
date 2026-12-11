import type { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import { makeTempCredentialsClient } from "@alchemy.run/cloudflare/R2/internal/TempCredentials";
import { s3CredentialsPolicy } from "@alchemy.run/cloudflare/R2/S3CredentialsBinding";
import { tempCredentialsPolicy } from "@alchemy.run/cloudflare/R2/TempCredentialsHttp";
import { expect, it } from "@alchemy.run/test";
import { fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import * as Retry from "@distilled.cloud/cloudflare/Retry";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

const unitTags = ["unit", "provider:cloudflare", "provider:cloudflare:r2", "local"];

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

const makeClientWithMockApi = (options: {
  readonly accountId?: string;
  readonly bucketName?: string;
  readonly jurisdiction?: Bucket.Jurisdiction;
  readonly parentAccessKeyId?: string;
  readonly defaultAccess?: "read" | "write" | "read-write";
  readonly apiResult?: Record<string, unknown>;
}) => {
  const captured: CapturedRequest[] = [];
  const mockHttp = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      let body: unknown;
      if (request.body._tag === "Uint8Array") {
        body = JSON.parse(new TextDecoder().decode(request.body.body));
      } else if (HttpBody.isHttpBody(request.body) && request.body._tag === "Empty") {
        body = undefined;
      }
      captured.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body,
      });
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          success: true,
          errors: [],
          messages: [],
          result: options.apiResult ?? {
            accessKeyId: "temp-access-key",
            secretAccessKey: "temp-secret-key",
            sessionToken: "temp-session-token",
          },
        }),
      );
    }),
  );

  const client = makeTempCredentialsClient({
    authorize: (eff) =>
      eff.pipe(
        Retry.none,
        Effect.provide(fromApiToken({ apiToken: Redacted.make("parent-bearer-token") })),
        Effect.provideService(HttpClient.HttpClient, mockHttp),
      ),
    accountId: Effect.succeed(options.accountId ?? "acct123"),
    parentAccessKeyId: Effect.succeed(options.parentAccessKeyId ?? "parent-key-id"),
    bucketName: Effect.succeed(options.bucketName ?? "test-bucket"),
    jurisdiction: Effect.succeed(options.jurisdiction ?? "default"),
    defaultAccess: options.defaultAccess ?? "read",
  });

  const runtimeLayer = Layer.succeed(
    RuntimeContext,
    createHostRuntimeContext("Cloudflare.Worker")("Api"),
  );

  return { client, captured, runtimeLayer };
};

it.effect(
  "TempCredentials defaults to object-read-only, 3600s TTL, and redacts secrets",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-01T10:00:00.000Z"));
      const { client, captured, runtimeLayer } = makeClientWithMockApi({});

      const creds = yield* client.create().pipe(Effect.provide(runtimeLayer));

      expect(captured).toHaveLength(1);
      expect(captured[0]!.method).toBe("POST");
      expect(captured[0]!.url).toBe(
        "https://api.cloudflare.com/client/v4/accounts/acct123/r2/temp-access-credentials",
      );
      expect(captured[0]!.authorization).toBe("Bearer parent-bearer-token");
      expect(captured[0]!.body).toEqual({
        bucket: "test-bucket",
        parentAccessKeyId: "parent-key-id",
        ttlSeconds: 3600,
        permission: "object-read-only",
      });

      expect(creds.endpoint).toBe("https://acct123.r2.cloudflarestorage.com");
      expect(creds.bucketName).toBe("test-bucket");
      expect(creds.jurisdiction).toBe("default");
      expect(creds.region).toBe("auto");
      expect(creds.accessKeyId).toBe("temp-access-key");
      expect(Redacted.isRedacted(creds.secretAccessKey)).toBe(true);
      expect(Redacted.value(creds.secretAccessKey)).toBe("temp-secret-key");
      expect(Redacted.isRedacted(creds.sessionToken)).toBe(true);
      expect(Redacted.value(creds.sessionToken)).toBe("temp-session-token");
      expect(creds.expiresAt).toBe("2026-12-01T11:00:00.000Z");
    }),
  { tags: unitTags },
);

it.effect(
  "TempCredentials resolves jurisdictional endpoints and forwards prefixes, objects, and explicit actions",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-01T12:00:00.000Z"));
      const { client, captured, runtimeLayer } = makeClientWithMockApi({
        jurisdiction: "eu",
        defaultAccess: "read-write",
      });

      const creds = yield* client
        .create({
          prefixes: ["projects/acme/"],
          objects: ["projects/acme/readme.md"],
          actions: ["GetObject", "HeadObject", "PutObject"],
          ttlSeconds: 604_800,
        })
        .pipe(Effect.provide(runtimeLayer));

      expect(captured).toHaveLength(1);
      expect(captured[0]!.body).toEqual({
        bucket: "test-bucket",
        parentAccessKeyId: "parent-key-id",
        ttlSeconds: 604_800,
        actions: ["GetObject", "HeadObject", "PutObject"],
        prefixes: ["projects/acme/"],
        objects: ["projects/acme/readme.md"],
      });
      expect(creds.endpoint).toBe("https://acct123.eu.r2.cloudflarestorage.com");
      expect(creds.jurisdiction).toBe("eu");
      expect(creds.expiresAt).toBe("2026-12-08T12:00:00.000Z");
    }),
  { tags: unitTags },
);

it.effect(
  "TempCredentials rejects invalid TTLs, empty actions, and privilege escalation before calling the API",
  () =>
    Effect.gen(function* () {
      const { client, captured, runtimeLayer } = makeClientWithMockApi({
        defaultAccess: "read",
      });

      const badRequests = [
        { ttlSeconds: 0 },
        { ttlSeconds: 604_801 },
        { ttlSeconds: 12.5 },
        { actions: [] },
        { permission: "object-read-write" as const },
        { permission: "admin-read-write" as const },
        { actions: ["GetObject", "PutObject"] as const },
        // Type error if supplied via normal TS; verify runtime guard as well
        { permission: "object-read-only", actions: ["GetObject"] } as unknown as Parameters<
          typeof client.create
        >[0],
      ];

      for (const req of badRequests) {
        const result = yield* Effect.result(client.create(req).pipe(Effect.provide(runtimeLayer)));
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("Cloudflare.R2.InvalidTempCredentialsRequest");
        }
      }

      expect(captured).toHaveLength(0);
    }),
  { tags: unitTags },
);

it.effect(
  "TempCredentials fails with TempCredentialsResponseIncomplete when sessionToken is missing",
  () =>
    Effect.gen(function* () {
      const { client, runtimeLayer } = makeClientWithMockApi({
        apiResult: {
          accessKeyId: "temp-access-key",
          secretAccessKey: "temp-secret-key",
          sessionToken: null,
        },
      });

      const result = yield* Effect.result(client.create().pipe(Effect.provide(runtimeLayer)));
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure._tag).toBe("Cloudflare.R2.TempCredentialsResponseIncomplete");
      }
    }),
  { tags: unitTags },
);

it.effect(
  "s3CredentialsPolicy scopes grants strictly to the target bucket resource",
  () =>
    Effect.sync(() => {
      expect(s3CredentialsPolicy("acct123", "my-bucket", "eu", "read")).toEqual({
        effect: "allow",
        permissionGroups: ["Workers R2 Storage Bucket Item Read"],
        resources: { "com.cloudflare.edge.r2.bucket.acct123_eu_my-bucket": "*" },
      });
      expect(s3CredentialsPolicy("acct123", "my-bucket", "default", "read-write")).toEqual({
        effect: "allow",
        permissionGroups: [
          "Workers R2 Storage Bucket Item Read",
          "Workers R2 Storage Bucket Item Write",
        ],
        resources: { "com.cloudflare.edge.r2.bucket.acct123_default_my-bucket": "*" },
      });
    }),
  { tags: unitTags },
);

it.effect(
  "tempCredentialsPolicy grants account-level Workers R2 Storage Write required by /r2/temp-access-credentials",
  () =>
    Effect.sync(() => {
      expect(tempCredentialsPolicy("acct123")).toEqual({
        effect: "allow",
        permissionGroups: ["Workers R2 Storage Write"],
        resources: { "com.cloudflare.api.account.acct123": "*" },
      });
    }),
  { tags: unitTags },
);
