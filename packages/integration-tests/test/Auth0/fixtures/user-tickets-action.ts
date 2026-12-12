import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, freshUser, outcome } from "./user-batch.ts";

/** The application the verification email is sent for; the connection is enabled for it. */
export const TicketsApp = Auth0.Client("UserTicketsApp", {
  appType: "regular_web",
  callbacks: ["https://example.com/callback"],
});

/** The database connection the scenario creates its user in. */
export const TicketsConnection = Auth0.Connection(
  "UserTicketsConnection",
  Effect.gen(function* () {
    const app = yield* TicketsApp;
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The ticket and user-block bindings on one Action: `tickets` creates an
 * email verification ticket and a password change ticket for a new user,
 * sends it a verification email (to `example.com`, which never receives
 * mail), and reads and clears its blocks.
 */
export default class UserTicketsAction extends Auth0.Action<UserTicketsAction>()(
  "UserTicketsBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(TicketsConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const createEmailVerificationTicket = yield* Auth0.CreateEmailVerificationTicket();
    const createPasswordChangeTicket = yield* Auth0.CreatePasswordChangeTicket();
    const sendVerificationEmail = yield* Auth0.SendVerificationEmail(TicketsApp);
    const getUserBlocks = yield* Auth0.GetUserBlocks();
    const unblockUser = yield* Auth0.UnblockUser();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-tickets": (event) =>
          Effect.gen(function* () {
            const id = yield* freshUser(users, "tickets", event);
            const verification = yield* Effect.result(
              createEmailVerificationTicket({ user_id: id, ttl_sec: 300 }),
            );
            const passwordChange = yield* Effect.result(
              createPasswordChangeTicket({ user_id: id, ttl_sec: 300 }),
            );
            const sent = yield* Effect.result(sendVerificationEmail({ user_id: id }));
            const blocks = yield* Effect.result(getUserBlocks({ id }));
            const unblocked = yield* outcome(unblockUser({ id }));
            yield* deleteUser({ id });
            return {
              CreateEmailVerificationTicket: Result.isSuccess(verification)
                ? verification.success.ticket.startsWith("https://")
                  ? "ok"
                  : "no ticket"
                : failure(verification.failure),
              CreatePasswordChangeTicket: Result.isSuccess(passwordChange)
                ? passwordChange.success.ticket.startsWith("https://")
                  ? "ok"
                  : "no ticket"
                : failure(passwordChange.failure),
              SendVerificationEmail: Result.isSuccess(sent)
                ? sent.success.type
                : failure(sent.failure),
              GetUserBlocks: Result.isSuccess(blocks)
                ? Array.isArray(blocks.success.blocked_for)
                  ? "ok"
                  : "no blocks"
                : failure(blocks.failure),
              UnblockUser: unblocked,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.CreateEmailVerificationTicketHttp,
        Auth0.CreatePasswordChangeTicketHttp,
        Auth0.SendVerificationEmailHttp,
        Auth0.GetUserBlocksHttp,
        Auth0.UnblockUserHttp,
      ),
    ),
  ),
) {}
