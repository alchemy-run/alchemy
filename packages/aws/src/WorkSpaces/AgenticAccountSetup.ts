import * as workspaces from "@distilled.cloud/aws/workspaces";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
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
  },
  never,
  Providers
> {}

/**
 * The one-time setup of Agentic WorkSpaces for an account in a region. Models
 * and connectors can't be configured until it is `READY`.
 *
 * Setup creates the IAM role `AgenticWorkspacesInferenceRole`, which lets
 * Amazon WorkSpaces call Amazon Bedrock, so the deploying identity needs
 * `iam:CreateRole`, `iam:GetRole` and `iam:PutRolePolicy`. It takes about 20
 * seconds.
 *
 * AWS has no operation to undo setup. Destroying this resource removes it
 * from the stack and leaves the account set up, with its IAM role in place.
 * AWS does not create the role again if you delete it: the account still
 * reports `READY`, and starting setup again changes nothing.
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
        stables: ["region"],

        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          const live = yield* readSetup;
          return live.Status === "NOT_SET_UP" ? [] : [{ status: live.Status, region }];
        }),

        // Setup belongs to the account, not to a stack: starting it again is
        // a no-op and nothing deletes it, so a set-up account is adopted.
        read: Effect.fn(function* ({ olds, output }) {
          const region = yield* regionOf(output?.region ?? olds?.region);
          const live = yield* readSetup.pipe(inRegion(region));
          return live.Status === "NOT_SET_UP" ? undefined : { status: live.Status, region };
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if ((yield* regionOf(news.region)) !== (yield* regionOf(olds.region))) {
            return { action: "replace" } as const;
          }
        }),

        reconcile: Effect.fn(function* ({ news, output, session }) {
          const region = yield* regionOf(output?.region ?? news.region);

          return yield* inRegion(region)(
            Effect.gen(function* () {
              // OBSERVE
              let live = yield* readSetup;

              // ENSURE — start setup unless it is ready or already running.
              // Starting it on a set-up account returns `READY` unchanged.
              if (live.Status !== "READY" && !inProgress(live.Status)) {
                live = (yield* workspaces.startAgenticAccountSetup({})).AgenticAccountSetup;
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

              return { status: live.Status, region };
            }),
          );
        }),

        // AWS has no operation that undoes setup.
        delete: Effect.fn(function* () {}),
      });
    }),
  );
