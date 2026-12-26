import * as Dockerfile from "@alchemy.run/docker/Dockerfile";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { Runtime, type RuntimeProps } from "../BedrockAgentCore/Runtime.ts";
import { Image } from "../ECR/Image.ts";
import { AWSEnvironment } from "../Environment.ts";
import type { PolicyStatement } from "../IAM/Policy.ts";
import { Role } from "../IAM/Role.ts";

/** Where AWS publishes the tool runner for Claude Managed Agents. */
const BUNDLE =
  "https://docs.aws.amazon.com/bedrock/latest/userguide/samples/claude-managed-agents-tool-runner.zip";

export interface ToolRunnerProps {
  /**
   * What the commands the model runs may do in AWS. They are granted to the
   * role the container runs as, and any command can use them: a `bash` call
   * the model makes reads the role's credentials like any program there.
   * Grant only what the agent's commands need.
   *
   * @default nothing beyond what the tool runner itself needs
   */
  policyStatements?: PolicyStatement[];
  /**
   * Debian packages to install in the image, beside `bash` and the
   * coreutils it has: `["git", "ripgrep", "curl"]`. Installing runs in the
   * arm64 image, so the machine that deploys needs Docker's emulation
   * (Docker Desktop has it; a Linux runner needs QEMU's `binfmt`).
   */
  packages?: string[];
  /**
   * Commands run as root while the image is built, after `packages` are
   * installed: `["npm install -g @anthropic-ai/claude-code"]`. Like
   * `packages`, they run in the arm64 image.
   */
  setup?: string[];
  /**
   * Seconds a session's container stays after its last use before the
   * runtime replaces it. Files in the container go with it.
   * @default 900
   */
  idleTimeout?: number;
  /**
   * Seconds a session's container lives at most, busy or not. The service
   * replaces a container after 8 hours whatever this says.
   * @default 28800
   */
  maxLifetime?: number;
  /**
   * The runtime's network. In the default public mode a command can connect
   * to any host on the internet: use VPC mode, with egress you control, for
   * agents that read content you do not trust.
   * @default { networkMode: "PUBLIC" }
   */
  networkConfiguration?: RuntimeProps["networkConfiguration"];
  /**
   * The runtime's platform version. `"V2"` starts each container from a
   * snapshot, and is what mounting S3 folders needs.
   * @default "V2"
   */
  platformVersion?: string;
  /**
   * The ARN of an `AWS.IAM.WorkloadIdentityTemplate` that names the
   * runtime, or each of its sessions. With one, the AWS calls a session's
   * commands make with the runtime's role carry that identity, so a policy
   * can admit one agent, or one session, and not everything on the role.
   */
  workloadIdentityTemplateArn?: Input<string>;
  /**
   * File systems mounted in each session's container, as
   * `AWS.BedrockAgentCore.Runtime` takes them. A session's files live in
   * its container and go with it: `[{ sessionStorage: { mountPath:
   * "/mnt/workspace" } }]` keeps the working directory across a session's
   * containers.
   */
  filesystemConfigurations?: RuntimeProps["filesystemConfigurations"];
  /** Environment variables of the container, read by every command. */
  environmentVariables?: Record<string, string>;
  /** Tags on the runtime, the role and the image's repository. */
  tags?: Record<string, string>;
}

const accountOutput = <A>(
  map: (env: { accountId: string; region: string; partition: string }) => A,
) =>
  Output.fromEffect(
    Effect.suspend(() =>
      Effect.map(
        AWSEnvironment.current as unknown as Effect.Effect<{
          accountId: string;
          region: string;
          partition: string;
        }>,
        map,
      ),
    ),
  ) as Output.Output<A>;

/**
 * Where Claude Managed Agents for Amazon Bedrock runs a session's own
 * tools (`bash`, `read`, `edit`, …): an `AWS.BedrockAgentCore.Runtime` on
 * AWS's tool runner, with one container per session. It is what
 * `AWS.Bedrock.CreateAgentSession` and `AIAWS.ManagedAgentsHarness` are given.
 *
 * It declares three resources: the image, built from the tool runner bundle
 * AWS publishes and pushed to a repository of its own; the role the
 * container runs as; and the runtime. The role may pull the image, write
 * the runtime's logs and connect the tool runner to its sessions, and
 * nothing else unless you grant it.
 *
 * The tool runner runs every command the model asks for as its own user,
 * with no sandbox around the command. Treat what the role can do, and what
 * the network can reach, as within the model's reach, and within the reach
 * of any text the model reads. Keep credentials for other systems out of
 * the container: reach them from a tool of yours (`AI.Tool`), which runs in
 * your own program.
 *
 * The binary is AWS's, licensed for use with the service. It is downloaded
 * when the image is built, so a deploy needs Docker and a route to
 * `docs.aws.amazon.com`, and a rebuild takes the bundle AWS publishes then.
 *
 * ### Declaring a tool runner
 * **Example:** With nothing but the tools
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * export const Tools = AWS.Bedrock.ToolRunner("Tools");
 * ```
 *
 * **Example:** With git, and read access to one bucket
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * export const Tools = AWS.Bedrock.ToolRunner("Tools", {
 *   packages: ["git", "ripgrep"],
 *   policyStatements: [
 *     {
 *       Effect: "Allow",
 *       Action: ["s3:GetObject"],
 *       Resource: ["arn:aws:s3:::acme-reference-data/*"],
 *     },
 *   ],
 * });
 * ```
 *
 * ### Naming each session
 * **Example:** An identity per session, for policies and CloudTrail
 * ```typescript
 * const agents = yield* AWS.IAM.WorkloadIdentityProvider("Agents");
 * const perSession = yield* AWS.IAM.WorkloadIdentityTemplate("PerSession", {
 *   workloadIdentityProviderArn: agents.workloadIdentityProviderArn,
 *   definition: "bedrock-agentcore.amazonaws.com/runtime/account-provider-session:1",
 * });
 *
 * const tools = yield* AWS.Bedrock.ToolRunner("Tools", {
 *   workloadIdentityTemplateArn: perSession.workloadIdentityTemplateArn,
 * });
 * ```
 *
 * ### Running sessions on it
 * **Example:** From a Lambda Function
 * ```typescript
 * const sessions = yield* AWS.Bedrock.CreateAgentSession(yield* Tools);
 * ```
 *
 * @resource
 * @product Tool Runner
 */
export const ToolRunner = (id: string, props: ToolRunnerProps = {}) =>
  Effect.gen(function* () {
    const packages = props.packages ?? [];
    const setup = [
      ...(packages.length === 0
        ? []
        : [
            `apt-get update && apt-get install -y --no-install-recommends ${packages.join(" ")} && rm -rf /var/lib/apt/lists/*`,
          ]),
      ...(props.setup ?? []),
    ];
    const image = yield* Image(`${id}Image`, {
      // AgentCore runs Linux arm64 containers only.
      platform: "linux/arm64",
      dockerfile: Dockerfile.inline`FROM --platform=$BUILDPLATFORM public.ecr.aws/docker/library/alpine:3.22 AS bundle
ADD ${BUNDLE} /bundle.zip
RUN unzip -q /bundle.zip -d /bundle \\
 && chmod 755 /bundle/tool-runner/bin/cma-tool-runner-linux-arm64 \\
 && mkdir /bundle/workspace

FROM --platform=linux/arm64 public.ecr.aws/docker/library/debian:bookworm-slim
# The tool runner's connection to the service is TLS, and the slim image has no CA bundle.
COPY --from=public.ecr.aws/amazonlinux/amazonlinux:2023 /etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem /etc/ssl/certs/ca-certificates.crt
${setup.map((command) => `RUN ${command}`).join("\n")}
COPY --from=bundle --chown=65534:65534 /bundle/tool-runner/bin/cma-tool-runner-linux-arm64 /opt/cma/bin/cma-tool-runner
COPY --from=bundle /bundle/tool-runner/LICENSE /bundle/tool-runner/NOTICE /bundle/tool-runner/THIRD-PARTY-NOTICES /opt/cma/
# The working directory of a session that names none.
COPY --from=bundle --chown=65534:65534 /bundle/workspace/ /mnt/workspace/
COPY --from=bundle --chown=65534:65534 /bundle/workspace/ /workspace/

# AgentCore reaches the container on 0.0.0.0:8080.
ENV CMA_TOOL_RUNNER_BIND=0.0.0.0:8080
ENV HOME=/workspace
USER 65534:65534
WORKDIR /workspace
EXPOSE 8080
ENTRYPOINT ["/opt/cma/bin/cma-tool-runner", "agentcore"]
`,
    });

    const role = yield* Role(`${id}Role`, {
      assumeRolePolicyDocument: accountOutput(({ accountId, region, partition }) => ({
        Version: "2012-10-17" as const,
        Statement: [
          {
            Effect: "Allow" as const,
            Principal: { Service: "bedrock-agentcore.amazonaws.com" },
            Action: ["sts:AssumeRole"],
            // AgentCore may assume the role for this account's runtimes only.
            Condition: {
              StringEquals: { "aws:SourceAccount": accountId },
              ArnLike: {
                "aws:SourceArn": `arn:${partition}:bedrock-agentcore:${region}:${accountId}:*`,
              },
            },
          },
        ],
      })),
      inlinePolicies: {
        "tool-runner": accountOutput(({ accountId, region, partition }) => ({
          Version: "2012-10-17" as const,
          Statement: [
            {
              Effect: "Allow" as const,
              Action: ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"],
              Resource: [`arn:${partition}:ecr:${region}:${accountId}:repository/*`],
            },
            { Effect: "Allow" as const, Action: ["ecr:GetAuthorizationToken"], Resource: ["*"] },
            {
              Effect: "Allow" as const,
              Action: [
                "logs:CreateLogGroup",
                "logs:CreateLogStream",
                "logs:PutLogEvents",
                "logs:DescribeLogStreams",
              ],
              Resource: [
                `arn:${partition}:logs:${region}:${accountId}:log-group:/aws/bedrock-agentcore/runtimes/*`,
              ],
            },
            { Effect: "Allow" as const, Action: ["logs:DescribeLogGroups"], Resource: ["*"] },
            // Lets the tool runner connect to the service to run a session's tools.
            {
              Effect: "Allow" as const,
              Action: ["bedrock:CreateAnthropicSessionConnection"],
              Resource: [
                `arn:${partition}:bedrock:${region}:${accountId}:project/*/anthropic-session/*`,
              ],
            },
          ],
        })),
        ...(props.policyStatements === undefined || props.policyStatements.length === 0
          ? {}
          : { granted: { Version: "2012-10-17", Statement: props.policyStatements } }),
      },
      ...(props.tags === undefined ? {} : { tags: props.tags }),
    });

    return yield* Runtime(id, {
      agentRuntimeArtifact: { containerConfiguration: { containerUri: image.imageUri } },
      roleArn: role.roleArn,
      lifecycleConfiguration: {
        idleRuntimeSessionTimeout: props.idleTimeout ?? 900,
        maxLifetime: props.maxLifetime ?? 28_800,
      },
      platformVersion: props.platformVersion ?? "V2",
      ...(props.networkConfiguration === undefined
        ? {}
        : { networkConfiguration: props.networkConfiguration }),
      ...(props.environmentVariables === undefined
        ? {}
        : { environmentVariables: props.environmentVariables }),
      ...(props.filesystemConfigurations === undefined
        ? {}
        : { filesystemConfigurations: props.filesystemConfigurations }),
      ...(props.workloadIdentityTemplateArn === undefined
        ? {}
        : { workloadIdentityTemplateArn: props.workloadIdentityTemplateArn }),
      ...(props.tags === undefined ? {} : { tags: props.tags }),
    });
  });
