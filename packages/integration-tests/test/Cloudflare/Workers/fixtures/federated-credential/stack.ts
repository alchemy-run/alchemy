import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as path from "pathe";

const providers = Layer.mergeAll(AWS.providers(), Cloudflare.providers());

/** The `aud` of the token Cloudflare exchanges with STS. */
const AUDIENCE = "sts.amazonaws.com";

export const Bucket = AWS.S3.Bucket("FederatedCredentialBucket", { forceDestroy: true });

// The role trusts the Worker's id and the Worker names the role: the role's
// name is derived from the stage up front, so the Worker is given its ARN
// without depending on the Role.
const roleName = Effect.map(Stack, (stack) =>
  `federated-credential-${stack.stage}`.replaceAll(/[^a-zA-Z0-9-]/g, "-").slice(0, 64),
);

export const Worker = Cloudflare.Worker("FederatedCredentialWorker", {
  main: path.resolve(import.meta.dirname, "worker.ts"),
  workersDev: true,
  env: {
    AWS: Cloudflare.Workers.FederatedCredential("AWS", {
      provider: "aws",
      roleArn: Output.fromEffect(
        Effect.gen(function* () {
          const { accountId, partition } = yield* AWS.AWSEnvironment.current;
          return `arn:${partition}:iam::${accountId}:role/${yield* roleName}`;
        }),
      ),
      region: Output.fromEffect(Effect.map(AWS.AWSEnvironment.current, (env) => env.region)),
    }),
  },
});

export type FederatedCredentialEnv = Cloudflare.InferEnv<typeof Worker>;

export default Alchemy.Stack(
  "FederatedCredentialTestStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* Worker;
    const bucket = yield* Bucket;
    const issuer = Output.interpolate`oidc.cloudflare.com/accounts/${worker.accountId}/federated`;
    // IAM keeps one provider per issuer URL per account, shared by every
    // stack: it is adopted when it exists and never deleted.
    const provider = yield* AWS.IAM.OpenIDConnectProvider("CloudflareFederatedOidcProvider", {
      url: Output.interpolate`https://${issuer}`,
      clientIDList: [AUDIENCE],
    }).pipe(RemovalPolicy.retain());
    yield* AWS.IAM.Role("FederatedCredentialRole", {
      roleName: yield* roleName,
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
    return {
      url: worker.url.as<string>(),
      workerName: worker.workerName,
      accountId: worker.accountId,
      bucketName: bucket.bucketName,
      bucketHost: bucket.bucketRegionalDomainName,
    };
  }),
);
