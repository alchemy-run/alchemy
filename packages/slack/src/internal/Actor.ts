import * as Auth from "@distilled.cloud/slack/auth";
import { Credentials } from "@distilled.cloud/slack/Credentials";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { tokenConfig } from "../Credentials.ts";

/** The prop every Slack resource takes to say which app it acts as. */
export interface ActorProps {
  /**
   * The token to call Slack with: usually an app's bot token
   * (`app.botToken`). Defaults to the bot token of the Slack profile.
   */
  token?: Redacted.Redacted<string>;
}

/** A resource has no token: none was passed and the profile holds no bot token. */
export class MissingToken extends Data.TaggedError("Slack.MissingToken")<{
  readonly message: string;
}> {}

/** An org-wide token reaches several workspaces and the resource names none. */
export class AmbiguousWorkspace extends Data.TaggedError("Slack.AmbiguousWorkspace")<{
  readonly message: string;
  readonly teamIds: string[];
}> {}

/** Run Slack calls as `token`, or as the profile's bot token when it is undefined. */
export const actingAs =
  (token: Redacted.Redacted<string> | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const ambient = yield* yield* Credentials;
      const chosen = token ?? ambient.token;
      if (Redacted.value(chosen) === "") {
        return yield* new MissingToken({
          message:
            "This Slack resource has no token to call Slack with. Pass `token: app.botToken` from a `Slack.App`, or store a bot token in the Slack profile.",
        });
      }
      return yield* effect.pipe(
        Effect.provideService(Credentials, Effect.succeed(tokenConfig(chosen, ambient.apiBaseUrl))),
      );
    });

/** For `reconcile`: act as the token in the new props. */
export const asNewActor = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  input: { readonly news: ActorProps },
) => actingAs(input.news.token)(effect);

/** For `read` and `delete`: act as the token the resource was deployed with. */
export const asOldActor = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  input: { readonly olds?: ActorProps | undefined },
) => actingAs(input.olds?.token)(effect);

/**
 * For `delete`: act as the token the resource was deployed with. When Slack
 * no longer accepts that token (its app was uninstalled or deleted), nothing
 * can be done to the resource any more, so the delete succeeds rather than
 * leave a stack that can never be destroyed.
 */
export const asOldActorDeleting = <E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<void, E, R>,
  input: { readonly olds?: ActorProps | undefined },
) =>
  actingAs(input.olds?.token)(effect).pipe(
    Effect.catchIf(
      (error) => error._tag === "Unauthorized",
      () => Effect.void,
    ),
  );

/** For `lookup`: act as the token in the lookup's props. */
export const asLookupActor = <A, E, R>(effect: Effect.Effect<A, E, R>, props: ActorProps) =>
  actingAs(props.token)(effect);

/**
 * The workspace a call must name, for the current token.
 *
 * A token installed to one workspace needs none (`undefined`). A token
 * installed to an Enterprise org reaches every workspace the app is granted
 * to, and Slack then requires `team_id` on calls that create or list things:
 * with exactly one granted workspace it is that one, otherwise the resource
 * has to say (`teamId`).
 */
export const workspaceFor = (teamId: string | undefined) =>
  Effect.gen(function* () {
    if (teamId !== undefined) return teamId;
    const identity = yield* Auth.testAuth({});
    if (identity.is_enterprise_install !== true) return undefined;
    const teams = yield* Auth.listTeams.items({ limit: 100 }).pipe(
      Stream.take(2),
      Stream.runCollect,
      Effect.map((found) =>
        Array.from(found).flatMap((team) => (team.id === undefined ? [] : [team.id])),
      ),
    );
    if (teams.length === 1) return teams[0];
    return yield* new AmbiguousWorkspace({
      teamIds: teams,
      message:
        teams.length === 0
          ? "The Slack app is installed to an Enterprise org but granted to no workspace. Grant it to one, or set `teamId`."
          : "The Slack app is installed to an Enterprise org with several workspaces. Set `teamId` to the workspace to use.",
    });
  });
