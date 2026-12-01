import * as IAM from "@alchemy.run/aws/IAM";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as S3 from "@alchemy.run/aws/S3";
import * as S3Files from "@alchemy.run/aws/S3Files";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "bindings-handler.ts");

export class S3FilesBindingsFunction extends Lambda.Function<Lambda.Function>()(
  "S3FilesBindingsFunction",
) {}

export default S3FilesBindingsFunction.make(
  {
    main,
    functionUrl: true,
  },
  Effect.gen(function* () {
    // S3 Files requires versioning on the source bucket.
    const bucket = yield* S3.Bucket("BindingsBucket", {
      forceDestroy: true,
      versioning: "Enabled",
    });
    // S3 Files runs on EFS infrastructure: the file system role is assumed by
    // the elasticfilesystem service principal.
    const role = yield* IAM.Role("BindingsFilesRole", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "elasticfilesystem.amazonaws.com" },
            Action: ["sts:AssumeRole"],
          },
        ],
      },
      inlinePolicies: {
        S3FilesBucketAccess: {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: ["s3:ListBucket", "s3:ListBucketVersions"],
              Resource: [bucket.bucketArn],
            },
            {
              Effect: "Allow",
              Action: [
                "s3:GetObject*",
                "s3:PutObject*",
                "s3:DeleteObject*",
                "s3:List*",
                "s3:AbortMultipartUpload",
              ],
              Resource: [Output.interpolate`${bucket.bucketArn}/*`],
            },
            {
              Effect: "Allow",
              Action: [
                "events:DeleteRule",
                "events:DisableRule",
                "events:EnableRule",
                "events:PutRule",
                "events:PutTargets",
                "events:RemoveTargets",
              ],
              Resource: ["arn:aws:events:*:*:rule/DO-NOT-DELETE-S3-Files*"],
            },
            {
              Effect: "Allow",
              Action: [
                "events:DescribeRule",
                "events:ListRuleNamesByTarget",
                "events:ListRules",
                "events:ListTargetsByRule",
              ],
              Resource: ["arn:aws:events:*:*:rule/*"],
            },
          ],
        },
      },
    });
    const files = yield* S3Files.FileSystem("BindingsFileSystem", {
      bucket: bucket.bucketArn,
      roleArn: role.roleArn,
    });

    const createMountSession = yield* S3Files.CreateMountSession(files);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;

        if (request.method === "GET" && pathname === "/ready") {
          return yield* HttpServerResponse.json({ ready: true });
        }

        if (request.method === "POST" && pathname === "/mount-session") {
          // The mount token is a credential: report only that one came back.
          const networkOrigin = url.searchParams.get("networkOrigin") ?? undefined;
          // A new file system answers the typed ConflictException ("still
          // being configured") for about five minutes after it is available.
          const session = yield* createMountSession({ networkOrigin }).pipe(
            Effect.catchTag("ConflictException", () => Effect.succeed(undefined)),
          );
          if (session === undefined) {
            return yield* HttpServerResponse.json({ configuring: true }, { status: 409 });
          }
          return yield* HttpServerResponse.json({
            fileSystemId: session.fileSystemId,
            endpoints: (session.endpoints ?? []).map((endpoint) => ({
              availabilityZoneId: endpoint.availabilityZoneId,
              ipv4Address: endpoint.ipv4Address,
              ipv6Address: endpoint.ipv6Address,
              port: endpoint.port,
              issuedAt: endpoint.issuedAt?.toISOString(),
              mountTokenLength:
                endpoint.mountToken === undefined
                  ? 0
                  : Redacted.isRedacted(endpoint.mountToken)
                    ? Redacted.value(endpoint.mountToken).length
                    : endpoint.mountToken.length,
            })),
          });
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname },
          { status: 404 },
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(S3Files.CreateMountSessionHttp)),
);
