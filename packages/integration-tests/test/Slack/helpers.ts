import * as Slack from "@alchemy.run/slack";
import { Credentials } from "@distilled.cloud/slack/Credentials";
import * as Users from "@distilled.cloud/slack/users";
import * as Alchemy from "alchemy";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

export class NoHumanMember extends Data.TaggedError("NoHumanMember")<{ message: string }> {}

/**
 * The ID of a real (non-bot, active) member of the test workspace — the
 * person a membership or user-group test adds. Read only; it never creates
 * a user.
 */
export const aHuman = Users.listUsers.items({ limit: 200 }).pipe(
  Stream.filter(
    (member) =>
      member.is_bot !== true &&
      member.deleted !== true &&
      member.id !== "USLACKBOT" &&
      member.is_restricted !== true,
  ),
  Stream.runHead,
  Effect.flatMap((found) =>
    found._tag === "Some"
      ? Effect.succeed(found.value.id)
      : Effect.fail(
          new NoHumanMember({ message: "The test workspace has no active human member." }),
        ),
  ),
);

/**
 * Run distilled Slack calls with the profile's credentials, outside a
 * provider test (out-of-band verification).
 */
export const slack = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(SlackClient));

const SlackClient = Layer.mergeAll(Slack.fromAuthProvider(), FetchHttpClient.layer).pipe(
  Layer.provideMerge(Slack.SlackAuth),
  Layer.provideMerge(ProfileStoreLive),
  Layer.provideMerge(CredentialsStoreLive),
);

/**
 * The app a suite's resources act as, with the bot `scopes` they need.
 * Declare it in a stack the suite deploys in `beforeAll` and destroys in
 * `afterAll`: it has to outlive each test's own stack, because destroying an
 * app revokes its token, and the tests read Slack as the bot after their
 * stack is gone.
 */
export const TestBot = (scopes: string[]) =>
  Slack.App("Bot", {
    manifest: {
      features: { bot_user: { display_name: "alchemy-test", always_online: false } },
      oauth_config: { scopes: { bot: scopes } },
    },
  });

/** A stack holding only {@link TestBot}. */
export const BotStack = (name: string, scopes: string[]) =>
  Alchemy.Stack(
    name,
    { providers: Slack.providers(), state: Alchemy.localState() },
    Effect.gen(function* () {
      const app = yield* TestBot(scopes);
      return {
        token: app.botToken.as<Redacted.Redacted<string>>(),
        botUserId: app.botUserId.as<string>(),
      };
    }),
  );

/** Run distilled Slack calls as a bot (out-of-band verification). */
export const asBot =
  (token: Redacted.Redacted<string>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        Credentials,
        Effect.succeed({ token, apiBaseUrl: "https://slack.com/api" }),
      ),
    );
