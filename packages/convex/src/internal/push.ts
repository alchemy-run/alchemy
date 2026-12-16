import * as Retry from "@distilled.cloud/convex/Retry";
import * as Push from "@distilled.cloud/convex/unstable/functions";
import * as ResponseValidation from "@distilled.cloud/core/response-validation";
import { collectRedactedSecrets, redactText } from "alchemy/Util/Redaction";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { fromDeployment } from "../Credentials.ts";
import type { PushRequest } from "./bundle/pushRequest.ts";
import { ConcurrentPush, type EnvSyncPlan, readEnv, restoreEnv, writeEnv } from "./env.ts";
import { createPolicy } from "./retry.ts";
import { checkSchema, hasValidIndexes } from "./schemaChecks.ts";

/** Where the push goes, and the key it is sent with. */
export interface PushTarget {
  readonly url: string;
  readonly token: Redacted.Redacted<string>;
}

/** A request of the push failed before the commit. The deployment still runs the earlier code. */
export class CodePushFailed extends Data.TaggedError("CodePushFailed")<{
  /** What the deployment answered, with every secret removed. */
  readonly message: string;
  readonly step: "evaluateSchema" | "startPush" | "waitForSchema" | "finishPush";
  /** The kind of failure, such as `InvalidConfig` or `BadAdminKey`. */
  readonly code: string;
}> {}

/** Documents in the deployment do not match the pushed schema. Nothing was committed. */
export class SchemaValidationFailed extends Data.TaggedError("SchemaValidationFailed")<{
  /** The backend may quote a private document, so omit its raw diagnostic. */
  readonly message: string;
  /** The table with the document that does not match, when the deployment names one. */
  readonly tableName: string | undefined;
  /** The component of the schema. Empty for the app. */
  readonly componentPath: string;
}> {}

/** The commit was sent and no clear answer came back, so the new code may be live. */
export class PushOutcomeUnknown extends Data.TaggedError("PushOutcomeUnknown")<{
  readonly message: string;
  readonly url: string;
}> {}

/** Answers of `finishPush` that say the deployment committed nothing. */
const REFUSALS: ReadonlySet<Push.FinishPushError["_tag"]> = new Set([
  "BadAdminKey",
  "MalformedAccessToken",
  "OperationNotPermitted",
  "BadJsonBody",
  "PushMessageTooLong",
  "BadRequest",
  "Unauthorized",
  "Forbidden",
  "NotFound",
  "Conflict",
  "UnprocessableEntity",
  "TooManyRequests",
  "Locked",
  // Raised before anything is sent.
  "ConfigError",
  "InvalidInput",
]);

/** The body of `startPush` and `evaluateSchema`. */
export const pushBody = (
  adminKey: Redacted.Redacted<string>,
  request: PushRequest,
): Push.StartPushRequest => ({
  adminKey,
  dryRun: request.dryRun,
  functions: request.functions,
  appDefinition: {
    ...request.appDefinition,
    dependencies: [...request.appDefinition.dependencies],
    changedModules: [...request.appDefinition.changedModules],
    unchangedModuleHashes: [],
  },
  componentDefinitions: request.componentDefinitions.map((component) => ({
    ...component,
    dependencies: [...component.dependencies],
    functions: [...component.functions],
  })),
  nodeDependencies: [...request.nodeDependencies],
  ...(request.nodeVersion === undefined ? {} : { nodeVersion: request.nodeVersion }),
  ...(request.nodeDefaultMemoryMb === undefined
    ? {}
    : { nodeDefaultMemoryMb: request.nodeDefaultMemoryMb }),
  forCodegen: request.forCodegen,
});

/** Write variables and push code under the same rollback rules. */
export const pushCode = (input: {
  readonly request: PushRequest;
  readonly target: PushTarget;
  readonly observed: Readonly<Record<string, string | undefined>>;
  readonly desired: Readonly<Record<string, string>>;
  readonly plan: EnvSyncPlan;
  readonly skipLargeIndexesCheck: boolean;
  readonly allowUnstagingSchema: boolean;
}) => {
  const { url, token: adminKey } = input.target;
  const { observed, desired, plan } = input;
  const key = Redacted.value(adminKey);
  const secrets = [
    key,
    key.slice(key.indexOf("|") + 1),
    ...collectRedactedSecrets(Redacted.make([observed, desired])),
  ].filter((secret) => secret.length > 0);
  const redact = (text: string) => redactText(text, secrets, "[REDACTED]");
  // The answer of startPush holds every variable of the deployment, so an
  // error keeps only the tag and the message of what failed.
  const failed =
    (step: CodePushFailed["step"]) =>
    (error: { readonly _tag: string; readonly message: string }) =>
      new CodePushFailed({
        step,
        code: error._tag,
        message: redact(`${step} failed on ${url} with ${error._tag}: ${error.message}`),
      });
  // No retry, as in the CLI: a repeat could commit this code with the
  // variable values of the other deploy.
  const concurrent = (answer: string) =>
    new ConcurrentPush({
      message: redact(
        `Another push or a change of a variable ran on ${url} at the same time (${answer}). This push did not commit. Environment variables were left in place to avoid overwriting another writer. Check them before deploying again.`,
      ),
    });

  // The key travels in each body, so the credentials hold only the address.
  const onTarget = Effect.provide(fromDeployment({ url }));

  const onEnv = Effect.provide(fromDeployment(input.target));
  const undo = onEnv(restoreEnv(plan.restore, desired)).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `Could not confirm environment rollback on ${url} (${error._tag}). Check the variables before retrying.`,
      ),
    ),
  );

  // No code is committed yet. Even a failed write may have reached Convex.
  const prepare = Effect.gen(function* () {
    if (plan.before.length) yield* onEnv(writeEnv(plan.before));
    const body = pushBody(adminKey, input.request);
    if (!input.skipLargeIndexesCheck || !input.allowUnstagingSchema) {
      const evaluation = yield* Push.evaluateSchema(body).pipe(
        Effect.provide(ResponseValidation.additionalProperties),
        onTarget,
        Effect.mapError(failed("evaluateSchema")),
      );
      if (!evaluation?.componentSchemaEvaluations?.[""]) {
        return yield* failed("evaluateSchema")({
          _tag: "MissingRootSchemaEvaluation",
          message: "Convex returned no schema evaluation for the root app.",
        });
      }
      if (!input.skipLargeIndexesCheck && !hasValidIndexes(evaluation)) {
        return yield* failed("evaluateSchema")({
          _tag: "InvalidIndexPrediction",
          message: "Convex returned incomplete or invalid index predictions.",
        });
      }
      yield* checkSchema(evaluation, {
        url,
        skipLargeIndexesCheck: input.skipLargeIndexesCheck,
        allowUnstagingSchema: input.allowUnstagingSchema,
      });
    }
    const started = yield* Push.startPush(body).pipe(
      Effect.provide(ResponseValidation.additionalProperties),
      onTarget,
      Effect.mapError(failed("startPush")),
    );
    // startPush returns opaque version strings. Read the actual values once
    // here. Convex checks for later changes when finishPush commits.
    if (Object.keys(desired).length || plan.after.length) {
      const live = yield* onEnv(readEnv());
      if (
        Object.entries(desired).some(([name, value]) => live[name] !== value) ||
        plan.after.some(({ name }) => live[name] !== observed[name])
      )
        return yield* concurrent("environment variables changed before startPush");
    }
    const wait = Push.waitForSchema({ adminKey, schemaChange: started.schemaChange }).pipe(
      onTarget,
      Effect.mapError(failed("waitForSchema")),
      // Distilled passes this response through as an unvalidated JSON value.
      Effect.filterOrFail(
        (result) => typeof result?.type === "string",
        () =>
          failed("waitForSchema")({
            _tag: "UnexpectedSchemaStatus",
            message: "Convex returned no schema status.",
          }),
      ),
    );
    // Bound the entire validation, including slow or stalled long polls.
    // Leave time to undo environment writes before the two-hour key expires.
    const schema = yield* wait.pipe(
      Effect.repeat({
        while: (result) => result.type === "inProgress",
        schedule: Schedule.spaced("1 second"),
      }),
      Effect.timeoutOrElse({
        duration: "90 minutes",
        orElse: () =>
          Effect.fail(
            failed("waitForSchema")({
              _tag: "SchemaTimeout",
              message: "Schema validation did not complete within 90 minutes.",
            }),
          ),
      }),
    );
    const status: string = schema.type;
    if (schema.type === "complete") return started;
    if (schema.type === "failed") {
      return yield* new SchemaValidationFailed({
        tableName: schema.tableName ?? undefined,
        componentPath: schema.componentPath,
        message: redact(
          `The documents${schema.tableName ? ` in table ${schema.tableName}` : ""} on ${url} do not match the new schema.\nChange the schema or the documents, then deploy again.`,
        ),
      });
    }
    if (schema.type === "raceDetected") {
      return yield* concurrent("the schema of this push was replaced by another push");
    }
    // The commit follows only an explicit `complete`.
    return yield* failed("waitForSchema")({
      _tag: "UnexpectedSchemaStatus",
      message: `the deployment gave the schema status ${status}, which is not complete`,
    });
  });

  const commit = (started: Push.StartPushResponse) =>
    Push.finishPush({ adminKey, startPush: started, dryRun: false }).pipe(
      // Repeated only when the deployment throttled the request, and a
      // throttled request did nothing. After a lost answer, a repeat could
      // be refused and hide a commit.
      Retry.policy(createPolicy),
      Effect.provide(ResponseValidation.additionalProperties),
      onTarget,
      Effect.mapError((error) =>
        error._tag === "SchemaAlreadyOverwritten" || error._tag === "RaceDetected"
          ? concurrent(error.message)
          : REFUSALS.has(error._tag)
            ? failed("finishPush")(error)
            : new PushOutcomeUnknown({
                url,
                message: redact(
                  `The push to ${url} may have been applied: finishPush gave no clear answer (${error._tag}: ${error.message}). The environment variables were not put back. Deploy again.`,
                ),
              }),
      ),
      Effect.tapError((error) => (error._tag === "CodePushFailed" ? undo : Effect.void)),
    );

  // The commit is not interrupted, so its outcome always decides the undo.
  return Effect.uninterruptibleMask((restore) =>
    restore(prepare).pipe(
      // Convex has no conditional environment write. Restoring a snapshot after
      // a race could overwrite a newer value or recreate a deleted variable.
      Effect.onError((cause) =>
        cause.reasons.some(
          (reason) => Cause.isFailReason(reason) && reason.error instanceof ConcurrentPush,
        )
          ? Effect.void
          : undo,
      ),
      Effect.flatMap(commit),
      Effect.asVoid,
    ),
  );
};
