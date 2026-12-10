import * as AWS from "@alchemy.run/aws";
import * as Azure from "@alchemy.run/azure";
import { runsAsAwsRole, runsAsGoogleServiceAccount } from "@alchemy.run/azure/AzureBindings";
import * as GCP from "@alchemy.run/gcp";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as iam from "@distilled.cloud/aws/iam";
import * as lambda from "@distilled.cloud/aws/lambda";
import * as cloudrun from "@distilled.cloud/gcp/run_v2";
import * as applications from "@distilled.cloud/microsoft-graph/applications";
import type { ResourceLike } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type { ProbeOutcome } from "../GCP/bindingHost.ts";
import FederatedLambdaLive, { AwsHostFiles, FederatedLambda } from "./fixtures/aws-host.ts";
import AzureFederatedHost, { GcpHostFiles } from "./fixtures/gcp-host.ts";

const host = (Type: string, Props?: object) =>
  ({ Type, LogicalId: "Host", FQN: "Host", Props }) as ResourceLike;

describe("AzureBindings.runsAsAwsRole", { tags: ["unit", "provider:azure", "local"] }, () => {
  it("accepts Lambda, ECS, EC2, App Runner, Batch and EKS workloads", () => {
    for (const type of [
      "AWS.Lambda.Function",
      "AWS.Lambda.WebFunction",
      "AWS.ECS.Task",
      "AWS.ECS.Service",
      "AWS.EC2.Instance",
      "AWS.AutoScaling.LaunchTemplate",
      "AWS.AppRunner.Service",
      "AWS.Batch.JobDefinition",
    ]) {
      expect(runsAsAwsRole(host(type))).toBe(true);
    }
    expect(
      runsAsAwsRole(host("Kubernetes.Deployment", { cluster: { auth: { kind: "aws-eks" } } })),
    ).toBe(true);
  });

  it("rejects other hosts", () => {
    expect(runsAsAwsRole(host("Cloudflare.Worker"))).toBe(false);
    expect(runsAsAwsRole(host("GCP.Run.Service"))).toBe(false);
    expect(
      runsAsAwsRole(host("Kubernetes.Deployment", { cluster: { auth: { kind: "gcp-gke" } } })),
    ).toBe(false);
  });
});

describe(
  "AzureBindings.runsAsGoogleServiceAccount",
  { tags: ["unit", "provider:azure", "local"] },
  () => {
    it("accepts Cloud Run and Cloud Functions", () => {
      for (const type of [
        "GCP.Run.Service",
        "GCP.Run.Job",
        "GCP.Run.WorkerPool",
        "GCP.CloudFunctions.Function",
      ]) {
        expect(runsAsGoogleServiceAccount(host(type))).toBe(true);
      }
    });

    it("rejects GKE pods, Fly and AWS hosts", () => {
      expect(
        runsAsGoogleServiceAccount(
          host("Kubernetes.Deployment", { cluster: { auth: { kind: "gcp-gke" } } }),
        ),
      ).toBe(false);
      expect(runsAsGoogleServiceAccount(host("Fly.Service"))).toBe(false);
      expect(runsAsGoogleServiceAccount(host("AWS.Lambda.Function"))).toBe(false);
    });
  },
);

class NotReady extends Data.TaggedError("NotReady")<{ reason: string }> {}

/**
 * The Entra application a federated host exchanges its token for, by client
 * ID. Graph replicates a new application and credential for a few seconds,
 * so it is read until both are visible.
 */
const entraApplication = (appId: string) =>
  Effect.gen(function* () {
    const page = yield* applications.listApplication({ filter: `appId eq '${appId}'` });
    const app = page.value[0];
    if (app === undefined) return undefined;
    const credentials = yield* applications.listFederatedIdentityCredentials({
      applicationId: app.id!,
    });
    return {
      objectId: app.id!,
      passwords: app.passwordCredentials ?? [],
      federated: credentials.value.map((credential) => ({
        issuer: credential.issuer,
        subject: credential.subject,
        audiences: credential.audiences,
      })),
    };
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (app) => app !== undefined && app.federated.length > 0,
      times: 20,
    }),
  );

/** Wait until the application is deleted. */
const applicationGone = (objectId: string) =>
  applications.getApplication({ applicationId: objectId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ResourceNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (status) => status === "gone",
      times: 40,
    }),
  );

const { test: awsTest } = Test.make({
  providers: Layer.mergeAll(Azure.providers(), AWS.providers()),
});

describe(
  "Azure bindings on an AWS IAM role host",
  { tags: ["provider:aws", "provider:azure", "provider:aws:lambda", "live"] },
  () => {
    awsTest.provider(
      "Lambda reaches Blob Storage with its role's outbound federation token",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const out = yield* stack.deploy(
            Effect.gen(function* () {
              const fn = yield* FederatedLambda;
              yield* AwsHostFiles;
              return {
                url: fn.functionUrl.as<string>(),
                functionName: fn.functionName,
                roleArn: fn.roleArn,
              };
            }).pipe(Effect.provide(FederatedLambdaLive)),
          );

          // The Lambda has no Azure secret, only the application it federates as.
          const config = yield* lambda.getFunctionConfiguration({
            FunctionName: out.functionName,
          });
          const env = Object.fromEntries(
            Object.entries(config.Environment?.Variables ?? {}).map(([name, value]) => [
              name,
              typeof value === "string" || value === undefined ? value : Redacted.value(value),
            ]),
          );
          expect(env.ALCHEMY_AZURE_CLIENT_SECRET).toBeUndefined();
          expect(env.ALCHEMY_AZURE_CLIENT_ID).toBeUndefined();
          const appId = env.ALCHEMY_AZURE_FEDERATED_CLIENT_ID!;
          expect(appId).toMatch(/^[0-9a-f-]{36}$/);

          // The application trusts this role's tokens from the account's issuer, and has no password.
          const { IssuerIdentifier } = yield* iam.getOutboundWebIdentityFederationInfo({});
          const app = yield* entraApplication(appId);
          expect(app?.passwords).toEqual([]);
          expect(app?.federated).toEqual([
            {
              issuer: IssuerIdentifier,
              subject: out.roleArn,
              audiences: ["api://AzureADTokenExchange"],
            },
          ]);

          // The role may get tokens for Entra only.
          const roleName = out.roleArn.split("/").pop()!;
          const policies = yield* iam.listRolePolicies({ RoleName: roleName });
          const documents = yield* Effect.forEach(policies.PolicyNames, (PolicyName) =>
            iam
              .getRolePolicy({ RoleName: roleName, PolicyName })
              .pipe(Effect.map((policy) => decodeURIComponent(policy.PolicyDocument))),
          );
          expect(documents.join("\n")).toContain("sts:GetWebIdentityToken");
          expect(documents.join("\n")).toContain("api://AzureADTokenExchange");

          // A new federated credential and role assignment take a while to
          // propagate.
          const body = yield* HttpClient.get(out.url).pipe(
            Effect.flatMap((response) =>
              response.text.pipe(
                Effect.flatMap((text) =>
                  response.status === 200
                    ? Effect.succeed(JSON.parse(text) as { text?: string })
                    : Effect.fail(new NotReady({ reason: `${response.status} ${text}` })),
                ),
              ),
            ),
            Effect.mapError((error) =>
              error._tag === "NotReady" ? error : new NotReady({ reason: String(error) }),
            ),
            Effect.tapError((error) => Effect.logInfo(`blob not ready: ${error.reason}`)),
            Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 30 }),
          );
          expect(body.text).toBe("hello from lambda");

          yield* stack.destroy();
          expect(yield* applicationGone(app!.objectId)).toBe("gone");
          // Outbound federation is an account setting other stacks share: it stays on.
          const after = yield* iam.getOutboundWebIdentityFederationInfo({});
          expect(after.IssuerIdentifier).toEqual(IssuerIdentifier);
        }),
      { timeout: 900_000 },
    );
  },
);

const { test: gcpTest } = Test.make({
  providers: Layer.mergeAll(Azure.providers(), GCP.providers()),
});

describe(
  "Azure bindings on a Google service account host",
  { tags: ["provider:gcp", "provider:azure", "provider:gcp:run", "live"] },
  () => {
    gcpTest.provider(
      "Cloud Run reaches Blob Storage with its Google ID token",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const out = yield* stack.deploy(
            Effect.gen(function* () {
              const host = yield* AzureFederatedHost;
              yield* GcpHostFiles;
              return {
                uri: host.uri,
                name: host.name,
                uniqueId: host.serviceAccountUniqueId,
              };
            }),
          );
          expect(out.uniqueId).toMatch(/^\d+$/);

          // The host has no Azure secret, only the application it federates as.
          const service = yield* cloudrun.getProjectsLocationsServices({ name: out.name });
          const env = Object.fromEntries(
            (service.template?.containers?.[0]?.env ?? []).map((entry) => [
              entry.name,
              entry.value,
            ]),
          );
          expect(env.ALCHEMY_AZURE_CLIENT_SECRET).toBeUndefined();
          const appId = env.ALCHEMY_AZURE_FEDERATED_CLIENT_ID!;
          expect(appId).toMatch(/^[0-9a-f-]{36}$/);

          const app = yield* entraApplication(appId);
          expect(app?.passwords).toEqual([]);
          expect(app?.federated).toEqual([
            {
              issuer: "https://accounts.google.com",
              subject: out.uniqueId,
              audiences: ["api://AzureADTokenExchange"],
            },
          ]);

          const roundtrip = yield* HttpClient.get(
            `${out.uri!.replace(/\/+$/, "")}/probe/roundtrip`,
          ).pipe(
            Effect.flatMap((response) =>
              response.status === 200
                ? (response.json as Effect.Effect<ProbeOutcome<{ text?: string }>>)
                : Effect.fail(new NotReady({ reason: `HTTP ${response.status}` })),
            ),
            Effect.flatMap((outcome) =>
              outcome.ok
                ? Effect.succeed(outcome.value)
                : Effect.fail(
                    new NotReady({
                      reason: `${outcome.error._tag}: ${outcome.error.message ?? ""}`,
                    }),
                  ),
            ),
            Effect.mapError((error) =>
              error._tag === "NotReady" ? error : new NotReady({ reason: String(error) }),
            ),
            Effect.tapError((error) => Effect.logInfo(`blob not ready: ${error.reason}`)),
            Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 30 }),
          );
          expect(roundtrip.text).toBe("hello from cloud run");

          yield* stack.destroy();
          expect(yield* applicationGone(app!.objectId)).toBe("gone");
        }),
      { timeout: 900_000 },
    );
  },
);
