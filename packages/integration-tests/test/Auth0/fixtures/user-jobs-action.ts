import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { dispatch } from "./scenario.ts";
import { failure, isList, outcome, userEmail } from "./user-batch.ts";

/** The database connection the scenario exports from and imports into. */
export const JobsConnection = Auth0.Connection(
  "UserJobsConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserJobsConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The job bindings and the identifier-based user-block bindings on one
 * Action: `jobs` imports one user into the connection, exports the
 * connection's users, reads both jobs and the import's errors, deletes the
 * imported user, and reads and clears the blocks of its address.
 */
export default class UserJobsAction extends Auth0.Action<UserJobsAction>()(
  "UserJobsBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const importUsers = yield* Auth0.ImportUsers(JobsConnection);
    const exportUsers = yield* Auth0.ExportUsers(JobsConnection);
    const getJob = yield* Auth0.GetJob();
    const getJobErrors = yield* Auth0.GetJobErrors();
    const deleteUser = yield* Auth0.DeleteUser();
    const getUserBlocksByIdentifier = yield* Auth0.GetUserBlocksByIdentifier();
    const unblockUserByIdentifier = yield* Auth0.UnblockUserByIdentifier();

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-jobs": (event) =>
          Effect.gen(function* () {
            const raw = `import-${event.client.client_id.toLowerCase()}`;
            const email = userEmail("import", event);
            yield* deleteUser({ id: `auth0|${raw}` });
            const imported = yield* Effect.result(
              importUsers({
                // Auth0 reads the users only as a file part.
                users: new Blob([JSON.stringify([{ user_id: raw, email, email_verified: true }])], {
                  type: "application/json",
                }),
                upsert: true,
              }),
            );
            const importJobId = Result.isSuccess(imported) ? imported.success.id : undefined;
            const exported = yield* Effect.result(exportUsers({ format: "json", limit: 5 }));
            const exportJobId = Result.isSuccess(exported) ? exported.success.id : undefined;
            const exportJob = yield* outcome(getJob({ id: exportJobId ?? "job_0000000000000000" }));
            // The import runs in the background: wait (bounded) for it to finish.
            const importJob =
              importJobId === undefined
                ? undefined
                : yield* Effect.result(
                    getJob({ id: importJobId }).pipe(
                      Effect.repeat({
                        schedule: Schedule.spaced("1500 millis"),
                        until: (job) => job.status !== "pending" && job.status !== "processing",
                        times: 10,
                      }),
                    ),
                  );
            const errors = yield* Effect.result(
              getJobErrors({ id: importJobId ?? "job_0000000000000000" }),
            );
            yield* deleteUser({ id: `auth0|${raw}` });
            const blocks = yield* Effect.result(getUserBlocksByIdentifier({ identifier: email }));
            const unblocked = yield* outcome(unblockUserByIdentifier({ identifier: email }));
            return {
              ImportUsers: Result.isSuccess(imported)
                ? importJobId === undefined
                  ? "no job id"
                  : "ok"
                : failure(imported.failure),
              ExportUsers: Result.isSuccess(exported)
                ? exportJobId === undefined
                  ? "no job id"
                  : "ok"
                : failure(exported.failure),
              GetJob: exportJob,
              importStatus:
                importJob === undefined
                  ? "not started"
                  : Result.isSuccess(importJob)
                    ? importJob.success.status
                    : failure(importJob.failure),
              GetJobErrors: Result.isSuccess(errors)
                ? isList(errors.success) || "status" in errors.success
                  ? "ok"
                  : "unexpected"
                : failure(errors.failure),
              GetUserBlocksByIdentifier: Result.isSuccess(blocks)
                ? Array.isArray(blocks.success.blocked_for)
                  ? "ok"
                  : "no blocks"
                : failure(blocks.failure),
              UnblockUserByIdentifier: unblocked,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.ImportUsersHttp,
        Auth0.ExportUsersHttp,
        Auth0.GetJobHttp,
        Auth0.GetJobErrorsHttp,
        Auth0.DeleteUserHttp,
        Auth0.GetUserBlocksByIdentifierHttp,
        Auth0.UnblockUserByIdentifierHttp,
      ),
    ),
  ),
) {}
