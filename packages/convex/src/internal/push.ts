import * as Retry from "@distilled.cloud/convex/Retry";
import * as Push from "@distilled.cloud/convex/unstable/functions";
import { redactText } from "alchemy/Util/Redaction";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { fromDeployment } from "../Credentials.ts";
import { buildPushRequest, type PushRequest } from "./bundle/pushRequest.ts";
import { createPolicy } from "./retry.ts";
import { checkRemovedIndexes, checkSchema } from "./schemaChecks.ts";

/** Where the push goes, and the key it is sent with. */
export type PushTarget =
  | { readonly kind: "cloud"; readonly url: string; readonly deployKey: Redacted.Redacted<string> }
  | {
      readonly kind: "selfHosted";
      readonly url: string;
      readonly adminKey: Redacted.Redacted<string>;
    };

/** A request of the push failed before the commit. The deployment still runs the earlier code. */
export class CodePushFailed extends Data.TaggedError("CodePushFailed")<{
  /** What the deployment answered, with every secret removed. */
  readonly message: string;
  readonly step: "evaluatePush" | "startPush" | "waitForSchema" | "finishPush";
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

/** Another push or a change of a variable ran at the same time. Nothing was committed. */
export class ConcurrentPush extends Data.TaggedError("ConcurrentPush")<{
  readonly message: string;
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

/** The body of `startPush`, `evaluateSchema` and `evaluatePush`. */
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

/**
 * Bundles the app in `rootDir` and pushes it to `target`. `undo` runs when
 * the push fails and the deployment still runs the earlier code. It does not
 * run after a race or an uncertain commit. Either can leave another version live.
 */
export const pushCode = <R, E2 = never, R2 = never>(input: {
  readonly rootDir: string;
  /** A request built by other means than the bundler of `rootDir`, for an app without a `convex/` folder. */
  readonly request?: Effect.Effect<PushRequest, E2, R2>;
  readonly target: PushTarget;
  /** More values to keep out of the error text, such as secret variables. */
  readonly secrets: ReadonlyArray<string>;
  readonly skipLargeIndexesCheck: boolean;
  readonly allowUnstagingSchema: boolean;
  readonly undo: Effect.Effect<void, never, R>;
}) => {
  const { url } = input.target;
  const adminKey = input.target.kind === "cloud" ? input.target.deployKey : input.target.adminKey;
  const key = Redacted.value(adminKey);
  const secrets = [key, key.slice(key.indexOf("|") + 1), ...input.secrets].filter(
    (secret) => secret.length > 0,
  );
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

  // Nothing here is committed: startPush saves the schemas as pending.
  const prepare = Effect.gen(function* () {
    const body = pushBody(
      adminKey,
      yield* input.request ?? buildPushRequest({ appDir: input.rootDir }),
    );
    if (!input.skipLargeIndexesCheck || !input.allowUnstagingSchema) {
      // As in the CLI, a failed evaluation skips the backfill check and the
      // staged validator check. The deletion check then reads evaluatePush.
      const evaluation = yield* Push.evaluateSchema(body).pipe(
        onTarget,
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning(
              `Skipped the backfill and staged validator checks of the push to ${url}: evaluateSchema failed with ${error._tag}.`,
            ),
            undefined,
          ),
        ),
      );
      if (evaluation !== undefined) {
        yield* checkSchema(evaluation, {
          url,
          skipLargeIndexesCheck: input.skipLargeIndexesCheck,
          allowUnstagingSchema: input.allowUnstagingSchema,
        });
      } else if (!input.skipLargeIndexesCheck) {
        const predicted = yield* Push.evaluatePush(body).pipe(
          onTarget,
          Effect.mapError(failed("evaluatePush")),
        );
        yield* checkRemovedIndexes(predicted, { url });
      }
    }
    const started = yield* Push.startPush(body).pipe(
      onTarget,
      Effect.mapError(failed("startPush")),
    );
    const wait = Push.waitForSchema({ adminKey, schemaChange: started.schemaChange }).pipe(
      onTarget,
      Effect.mapError(failed("waitForSchema")),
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
      Effect.tapError((error) => (error._tag === "CodePushFailed" ? input.undo : Effect.void)),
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
          : input.undo,
      ),
      Effect.flatMap(commit),
      Effect.asVoid,
    ),
  );
};
