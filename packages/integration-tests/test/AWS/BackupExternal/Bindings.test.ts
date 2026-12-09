import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as external from "@distilled.cloud/aws/backup-external";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import BackupExternalTestFunctionLive, { BackupExternalTestFunction } from "./handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "BackupExternalBindings");

// Lambda function URL cold-start (DNS, IAM propagation, init) can take well
// over 60s on a fresh deploy under parallel-suite load.
const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

let baseUrl: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

// The handler turns an unexpected failure into a 500 (`Effect.orDie`), which
// is also what a freshly attached IAM policy that has not propagated looks
// like. Retry only 5xx; a typed outcome or an assertion surfaces at once.
const get = (route: string) =>
  HttpClient.execute(HttpClientRequest.get(`${baseUrl}${route}`)).pipe(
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
    Effect.flatMap((response) => response.json),
    Effect.map((body) => body as Record<string, any>),
  );

describe.sequential(
  "BackupExternal Bindings",
  {
    tags: [
      "provider:aws",
      "provider:aws:backup-external",
      "provider:aws:iam",
      "provider:aws:lambda",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* Effect.logInfo("BackupExternal test setup: destroying previous resources");
        yield* sharedStack.destroy();

        yield* Effect.logInfo("BackupExternal test setup: deploying fixture");
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* BackupExternalTestFunction;
          }).pipe(Effect.provide(BackupExternalTestFunctionLive)),
        );

        expect(functionUrl).toBeTruthy();
        baseUrl = functionUrl!.replace(/\/+$/, "");

        const readinessUrl = `${baseUrl}/bindings`;
        yield* Effect.logInfo(`BackupExternal test setup: probing readiness at ${readinessUrl}`);
        yield* HttpClient.get(readinessUrl).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.tapError((error) =>
            Effect.logWarning(
              `BackupExternal test setup: fixture not ready yet (${String(error)})`,
            ),
          ),
          Effect.retry({ schedule: readinessPolicy }),
        );
      }),
      { timeout: 240_000 },
    );

    afterAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
      }),
      { timeout: 120_000 },
    );

    describe("binding registration", () => {
      test.provider("all 15 capabilities initialize in the runtime", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/bindings");
          expect(response.bound).toHaveLength(15);
        }),
      );
    });

    describe("GetAppliance", () => {
      test.provider("reads the bound appliance", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/get-appliance");
          expect(response.managementStatus).toBe("PENDING");
          // Out-of-band: the binding read the appliance the stack registered.
          const observed = yield* external.getAppliance({ ApplianceArn: response.applianceArn });
          expect(observed.ApplianceName).toBe(response.applianceName);
        }),
      );
    });

    describe("ListAppliances", () => {
      test.provider("lists the account's appliances, the fixture among them", (_stack) =>
        Effect.gen(function* () {
          const { applianceArn } = yield* get("/get-appliance");
          const response = yield* get("/list-appliances");
          expect(response.applianceArns).toContain(applianceArn);
        }),
      );
    });

    describe("GetApplianceSizingRecommendation", () => {
      test.provider("projects node count and storage for a workload", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/sizing-recommendation");
          expect(response.projections.length).toBeGreaterThan(0);
          expect(response.projections[0].RequiredNodeCount).toBeGreaterThan(0);
        }),
      );
    });

    describe("ListResourceProviders", () => {
      test.provider("lists the resource providers of the appliance", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/list-resource-providers");
          // An appliance that is not activated has none.
          expect(response.count).toBe(0);
        }),
      );
    });

    describe("ListResourceTargets", () => {
      test.provider("lists the account's resource targets", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/list-resource-targets");
          expect(typeof response.count).toBe("number");
        }),
      );
    });

    describe("GetResourceTarget", () => {
      test.provider("refuses a resource target that does not exist", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/get-resource-target-missing");
          expect(response.tag).toBe("ValidationException");
        }),
      );
    });

    describe("UpdateResourceTarget", () => {
      test.provider("refuses to update a missing resource target", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/update-resource-target-missing");
          expect(response.tag).toBe("ValidationException");
        }),
      );
    });

    describe("DeleteResourceTarget", () => {
      test.provider("refuses to delete a missing resource target", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/delete-resource-target-missing");
          expect(response.tag).toBe("ValidationException");
        }),
      );
    });

    describe("GetActivationCredentials", () => {
      test.provider("issues an activation token for the pending appliance", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/activation-credentials");
          expect(response.hasToken).toBe(true);
          expect(Date.parse(response.expiresAt)).toBeGreaterThan(0);
        }),
      );
    });

    describe("GetAgentDownload", () => {
      test.provider("has no agent installer for an appliance that is not activated", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/agent-download");
          expect(response.tag).toBe("ResourceNotFoundException");
        }),
      );
    });

    describe("ListNodes", () => {
      test.provider("lists the nodes of the appliance", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/list-nodes");
          // No node has activated.
          expect(response.count).toBe(0);
        }),
      );
    });

    describe("GetNode", () => {
      test.provider("reports a missing node with a typed error", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/get-node-missing");
          expect(response.tag).toBe("ResourceNotFoundException");
        }),
      );
    });

    describe("VerifyNodes", () => {
      test.provider("refuses to verify a missing node", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/verify-nodes-missing");
          expect(response.tag).toBe("ResourceNotFoundException");
        }),
      );
    });

    describe("ListDisks", () => {
      test.provider("reports a missing node with a typed error", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/list-disks-missing");
          expect(response.tag).toBe("ResourceNotFoundException");
        }),
      );
    });

    describe("AssociateDisk", () => {
      test.provider("refuses to associate a disk while the appliance is pending", (_stack) =>
        Effect.gen(function* () {
          const response = yield* get("/associate-disk-missing");
          expect(response.tag).toBe("ConflictException");
        }),
      );
    });
  },
);
