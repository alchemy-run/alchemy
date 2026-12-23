import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import S3FilesBindingsFunctionLive, { S3FilesBindingsFunction } from "./fixtures/bindings-handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "S3FilesBindings");

// Lambda function URL cold-start (DNS, IAM propagation, init) can take well
// over 60s on a fresh deploy under parallel-suite load.
const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

let baseUrl: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

// The handler's `Effect.orDie` surfaces IAM propagation on the freshly
// attached policy as a 500. Retry only 5xx; a 4xx surfaces immediately.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status >= 500
        ? response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(new TransientUpstream({ status: response.status, body })),
            ),
          )
        : Effect.succeed(response),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(6)]),
    }),
  );

interface MountSession {
  configuring?: boolean;
  fileSystemId: string;
  endpoints: {
    availabilityZoneId?: string;
    ipv4Address?: string;
    ipv6Address?: string;
    port?: number;
    issuedAt?: string;
    mountTokenLength: number;
  }[];
}

// Skipped under `--fast`: S3 Files keeps configuring a new file system for
// about five minutes after it reports `available`, and a mount session can't
// be created until it finishes.
describe.skipIf(!!process.env.FAST).sequential(
  "S3Files Bindings",
  {
    tags: [
      "provider:aws",
      "provider:aws:iam",
      "provider:aws:s3",
      "provider:aws:s3files",
      "provider:aws:lambda",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();

        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* S3FilesBindingsFunction;
          }).pipe(Effect.provide(S3FilesBindingsFunctionLive)),
        );

        expect(functionUrl).toBeTruthy();
        baseUrl = functionUrl!.replace(/\/+$/, "");

        yield* HttpClient.get(`${baseUrl}/ready`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.retry({ schedule: readinessPolicy }),
        );
      }),
      { timeout: 420_000 },
    );

    afterAll(sharedStack.destroy(), { timeout: 420_000 });

    describe("CreateMountSession", () => {
      test.provider(
        "returns endpoints with a mount token for the bound file system",
        (_stack) =>
          Effect.gen(function* () {
            // The fixture answers 409 while the typed ConflictException says
            // the file system is still being configured (~5 minutes).
            const session = yield* send(HttpClientRequest.post(`${baseUrl}/mount-session`)).pipe(
              Effect.flatMap((r) => r.json),
              Effect.map((body) => body as unknown as MountSession),
              Effect.repeat({
                schedule: Schedule.spaced("15 seconds"),
                until: (body) => body.configuring !== true,
                times: 32,
              }),
            );
            expect(session.fileSystemId).toContain("fs-");
            expect(session.endpoints.length).toBeGreaterThan(0);
            for (const endpoint of session.endpoints) {
              expect(endpoint.ipv4Address ?? endpoint.ipv6Address).toBeTruthy();
              expect(endpoint.port).toBeGreaterThan(0);
              expect(endpoint.mountTokenLength).toBeGreaterThan(0);
            }
          }),
        { timeout: 600_000 },
      );
    });
  },
);
