import * as iam from "@distilled.cloud/aws/iam";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";
import { inRegion, regionOf } from "./internal.ts";

/**
 * Raised when Agentic WorkSpaces setup ends in a failed status, or is still
 * running after the wait.
 */
export class AgenticAccountSetupFailed extends Data.TaggedError("AgenticAccountSetupFailed")<{
  message: string;
  /** The setup status the account was left in. */
  status: workspaces.AgenticAccountSetupStatus;
  /** Why setup failed, when the service reports it. */
  errorCode: workspaces.AgenticAccountSetupErrorCode | undefined;
}> {}

export interface AgenticAccountSetupProps {
  /**
   * AWS region to set up. Defaults to the stack's region. Agentic WorkSpaces
   * is not available in every region. Changing the region sets up the new
   * region; the old one stays set up.
   */
  region?: string;
}

export interface AgenticAccountSetup extends Resource<
  "AWS.WorkSpaces.AgenticAccountSetup",
  AgenticAccountSetupProps,
  {
    /** The setup status, `READY` once the deploy returns. */
    status: workspaces.AgenticAccountSetupStatus;
    /** The region that is set up. */
    region: string;
    /**
     * ARN of `AgenticWorkspacesInferenceRole`, the IAM role Amazon WorkSpaces
     * assumes to call Amazon Bedrock for the account's agents.
     */
    inferenceRoleArn: string;
  },
  never,
  Providers
> {}

/**
 * The one-time setup of Agentic WorkSpaces for an account in a region. Models
 * and connectors can't be configured until it is `READY`.
 *
 * Setup needs the IAM role `AgenticWorkspacesInferenceRole`, which lets
 * Amazon WorkSpaces call Amazon Bedrock for the account's agents. AWS creates
 * it the first time an account is set up and never again, so this resource
 * keeps it in place: a deploy creates the role when it is missing. The
 * deploying identity needs `iam:CreateRole`, `iam:GetRole`,
 * `iam:PutRolePolicy` and `iam:TagRole`. Setup takes about 20 seconds.
 *
 * AWS has no operation to undo setup, so the account stays set up after a
 * destroy. A destroy does remove the role when this stack created it, which
 * stops the account's agents from reaching their models. A role that existed
 * before the stack is left alone.
 *
 * ### Setting Up an Account
 * **Example:** Set up the stack's region
 * ```typescript
 * import * as WorkSpaces from "@alchemy.run/aws/WorkSpaces";
 *
 * const setup = yield* WorkSpaces.AgenticAccountSetup("Agentic", {});
 * ```
 *
 * ### Configuring the Account After Setup
 * **Example:** Allow a model once setup is ready
 * ```typescript
 * const setup = yield* WorkSpaces.AgenticAccountSetup("Agentic", {
 *   region: "us-east-2",
 * });
 *
 * // Passing `setup.region` makes the model wait for setup.
 * const sonnet = yield* WorkSpaces.AccountModel("Sonnet", {
 *   modelId: "anthropic.claude-sonnet-5-5",
 *   region: setup.region,
 * });
 * ```
 *
 * @resource
 */
export const AgenticAccountSetup = Resource<AgenticAccountSetup>(
  "AWS.WorkSpaces.AgenticAccountSetup",
);

const inferenceRoleName = "AgenticWorkspacesInferenceRole";
const inferencePolicyName = "AgenticWorkspacesInferencePolicy";

// The trust and permissions AWS gives the role when it creates it.
const inferenceTrustPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { Service: "workspaces.amazonaws.com" },
      Action: "sts:AssumeRole",
      Condition: {
        StringEquals: { "sts:ExternalId": "agentic-workspaces-inference-credential" },
      },
    },
  ],
};
const inferencePolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Sid: "BedrockInference",
      Effect: "Allow",
      Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      Resource: "*",
    },
    {
      Sid: "BedrockApiKeyUsage",
      Effect: "Allow",
      Action: "bedrock:CallWithBearerToken",
      Resource: "*",
    },
    {
      Sid: "BedrockModelDiscovery",
      Effect: "Allow",
      Action: [
        "bedrock:ListFoundationModels",
        "bedrock:ListInferenceProfiles",
        "bedrock:ListProvisionedModelThroughputs",
        "bedrock:ListCustomModelDeployments",
        "bedrock:ListImportedModels",
        "bedrock:ListMarketplaceModelEndpoints",
        "bedrock:ListPromptRouters",
      ],
      Resource: "*",
    },
  ],
};

/** The ARN of the inference role, or `undefined` when the account has none. */
const readInferenceRoleArn = iam.getRole({ RoleName: inferenceRoleName }).pipe(
  Effect.map((r): string | undefined => r.Role.Arn),
  Effect.catchTag("NoSuchEntityException", () => Effect.succeed(undefined)),
);

/** Whether the inference role's inline policy is in place. */
const hasInferencePolicy = iam
  .getRolePolicy({ RoleName: inferenceRoleName, PolicyName: inferencePolicyName })
  .pipe(
    Effect.as(true),
    Effect.catchTag("NoSuchEntityException", () => Effect.succeed(false)),
  );

const readSetup = workspaces
  .getAgenticAccountSetup({})
  .pipe(Effect.map((r) => r.AgenticAccountSetup));

const inProgress = (status: workspaces.AgenticAccountSetupStatus) =>
  status === "SETTING_UP" || status === "UPDATING";

export const AgenticAccountSetupProvider = () =>
  Provider.effect(
    AgenticAccountSetup,
    Effect.gen(function* () {
      return AgenticAccountSetup.Provider.of({
        stables: ["region", "inferenceRoleArn"],

        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          const live = yield* readSetup;
          const inferenceRoleArn = yield* readInferenceRoleArn;
          return live.Status === "NOT_SET_UP" || inferenceRoleArn === undefined
            ? []
            : [{ status: live.Status, region, inferenceRoleArn }];
        }),

        // Setup belongs to the account, not to a stack: starting it again is
        // a no-op and nothing deletes it, so a set-up account is adopted.
        read: Effect.fn(function* ({ olds, output }) {
          const region = yield* regionOf(output?.region ?? olds?.region);
          const live = yield* readSetup.pipe(inRegion(region));
          const inferenceRoleArn = yield* readInferenceRoleArn;
          return live.Status === "NOT_SET_UP" || inferenceRoleArn === undefined
            ? undefined
            : { status: live.Status, region, inferenceRoleArn };
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if ((yield* regionOf(news.region)) !== (yield* regionOf(olds.region))) {
            return { action: "replace" } as const;
          }
          // AWS never puts a deleted inference role back, and the account
          // still reports READY without it, so look for it on every plan.
          if ((yield* readInferenceRoleArn) === undefined || !(yield* hasInferencePolicy)) {
            return { action: "update" } as const;
          }
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const ownershipTags = createTagsList(yield* createInternalTags(id));
          const region = yield* regionOf(output?.region ?? news.region);

          return yield* inRegion(region)(
            Effect.gen(function* () {
              // OBSERVE
              let live = yield* readSetup;
              let startedHere = false;

              // ENSURE — start setup unless it is ready or already running.
              // Starting it on a set-up account returns `READY` unchanged.
              if (live.Status !== "READY" && !inProgress(live.Status)) {
                live = (yield* workspaces.startAgenticAccountSetup({})).AgenticAccountSetup;
                startedHere = true;
                yield* session.note(`Started Agentic WorkSpaces setup in ${region}`);
              }

              // Setup is asynchronous and reports failure as a status.
              if (inProgress(live.Status)) {
                live = yield* readSetup.pipe(
                  Effect.repeat({
                    schedule: Schedule.spaced("5 seconds"),
                    until: (setup) => !inProgress(setup.Status),
                    times: 24,
                  }),
                );
              }
              if (live.Status !== "READY") {
                return yield* new AgenticAccountSetupFailed({
                  message: `Agentic WorkSpaces setup in ${region} is ${live.Status}${live.ErrorCode ? ` (${live.ErrorCode})` : ""}${live.ErrorMessage ? `: ${live.ErrorMessage}` : ""}`,
                  status: live.Status,
                  errorCode: live.ErrorCode,
                });
              }

              // SYNC the inference role. AWS creates it only when it first
              // sets the account up, so a role deleted since is created here.
              // A role AWS made for this deploy is this stack's too.
              let inferenceRoleArn = yield* readInferenceRoleArn;
              if (inferenceRoleArn === undefined) {
                inferenceRoleArn = yield* iam
                  .createRole({
                    RoleName: inferenceRoleName,
                    AssumeRolePolicyDocument: JSON.stringify(inferenceTrustPolicy),
                    Description:
                      "Allows Amazon WorkSpaces to access approved Amazon Bedrock models",
                    MaxSessionDuration: 43200,
                    Tags: ownershipTags,
                  })
                  .pipe(
                    Effect.map((r): string | undefined => r.Role.Arn),
                    Effect.catchTag("EntityAlreadyExistsException", () => readInferenceRoleArn),
                  );
                yield* session.note(`Created IAM role ${inferenceRoleName}`);
              } else if (startedHere) {
                yield* iam.tagRole({ RoleName: inferenceRoleName, Tags: ownershipTags });
              }
              if (!(yield* hasInferencePolicy)) {
                yield* iam.putRolePolicy({
                  RoleName: inferenceRoleName,
                  PolicyName: inferencePolicyName,
                  PolicyDocument: JSON.stringify(inferencePolicy),
                });
              }
              if (inferenceRoleArn === undefined) {
                return yield* new AgenticAccountSetupFailed({
                  message: `IAM role ${inferenceRoleName} was not found after it was created.`,
                  status: live.Status,
                  errorCode: undefined,
                });
              }

              return { status: live.Status, region, inferenceRoleArn };
            }),
          );
        }),

        // AWS has no operation that undoes setup. The inference role goes
        // only when this stack created it; anyone else's is left in place.
        delete: Effect.fn(function* ({ id }) {
          const tags = yield* iam.listRoleTags({ RoleName: inferenceRoleName }).pipe(
            Effect.map((r): Record<string, string> =>
              Object.fromEntries(r.Tags.map((tag) => [tag.Key, tag.Value])),
            ),
            Effect.catchTag("NoSuchEntityException", () => Effect.succeed(undefined)),
          );
          if (tags === undefined || !(yield* hasAlchemyTags(id, tags))) return;
          yield* iam
            .deleteRolePolicy({ RoleName: inferenceRoleName, PolicyName: inferencePolicyName })
            .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
          yield* iam
            .deleteRole({ RoleName: inferenceRoleName })
            .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
        }),
      });
    }),
  );
