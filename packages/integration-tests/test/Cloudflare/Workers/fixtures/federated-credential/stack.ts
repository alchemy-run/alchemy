import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as path from "pathe";

const providers = Layer.mergeAll(AWS.providers(), Cloudflare.providers());

/** The `aud` of the token Cloudflare exchanges with STS. */
const AUDIENCE = "sts.amazonaws.com";

export const Bucket = AWS.S3.Bucket("FederatedCredentialBucket", { forceDestroy: true });

// The role trusts the Worker's id and the Worker names the role's ARN. The
// role reaches the Worker with a ref, so the Worker can take the role itself.
export const Role = Effect.gen(function* () {
  const worker = yield* Cloudflare.Worker.ref("FederatedCredentialWorker");
  const bucket = yield* Bucket;
  const issuer = Output.interpolate`oidc.cloudflare.com/accounts/${worker.accountId}/federated`;
  // IAM keeps one provider per issuer URL per account, shared by every
  // stack: it is adopted when it exists and never deleted.
  const provider = yield* AWS.IAM.OpenIDConnectProvider("CloudflareFederatedOidcProvider", {
    url: Output.interpolate`https://${issuer}`,
    clientIDList: [AUDIENCE],
  }).pipe(RemovalPolicy.retain(), adopt(true));
  return yield* AWS.IAM.Role("FederatedCredentialRole", {
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Federated: provider.openIDConnectProviderArn },
          Action: ["sts:AssumeRoleWithWebIdentity"],
          // The subject names this Worker alone.
          Condition: Output.all(issuer, worker.workerId).pipe(
            Output.map(([issuer, workerId]) => ({
              StringEquals: {
                [`${issuer}:aud`]: AUDIENCE,
                [`${issuer}:sub`]: `worker:${workerId}`,
              },
              // Only a `federated_credential` binding's tokens name a role.
              Bool: { "sts:RoleAuthorizedByIdp": "true" },
            })),
          ),
        },
      ],
    },
    inlinePolicies: {
      objects: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["s3:GetObject", "s3:PutObject"],
            Resource: [Output.interpolate`${bucket.bucketArn}/*`],
          },
        ],
      },
    },
  });
});

export const Worker = Effect.gen(function* () {
  const role = yield* Role;
  const bucket = yield* Bucket;
  return yield* Cloudflare.Worker("FederatedCredentialWorker", {
    main: path.resolve(import.meta.dirname, "worker.ts"),
    workersDev: true,
    env: {
      AWS: Cloudflare.Workers.FederatedCredential("AWS", {
        provider: "aws",
        roleArn: role.roleArn,
        region: bucket.region,
      }),
    },
  });
});

export type FederatedCredentialEnv = Cloudflare.InferEnv<typeof Worker>;

/** The stack's program, for a test that deploys and plans it on its own stack. */
export const Program = Effect.gen(function* () {
  const worker = yield* Worker;
  const bucket = yield* Bucket;
  return {
    url: worker.url.as<string>(),
    workerName: worker.workerName,
    accountId: worker.accountId,
    bucketName: bucket.bucketName,
    bucketHost: bucket.bucketRegionalDomainName,
  };
});

export default Alchemy.Stack(
  "FederatedCredentialTestStack",
  { providers, state: Alchemy.localState() },
  Program,
);
