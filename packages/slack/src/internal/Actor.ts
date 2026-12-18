import * as Auth from "@distilled.cloud/slack/auth";
import { Credentials } from "@distilled.cloud/slack/Credentials";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { tokenConfig } from "../Credentials.ts";

/**
 * The app a Slack resource acts as: a {@link App} declared in the stack, or
 * one found with `Slack.App.lookup` or `Slack.App.ref`. Only its bot token is
 * read.
 */
export interface AppReference {
  /** The app's bot token. `undefined` for an app that is not installed. */
  botToken: Redacted.Redacted<string> | undefined;
}

/** The prop every Slack resource takes to say which app it acts as. */
export interface ActorProps {
  /**
   * The app whose bot creates and manages this resource: a `Slack.App` from
   * the stack, or `Slack.App.lookup({ token })` for an app installed by hand.
   */
  app: AppReference;
}

/** The app a resource acts as has no bot token: it is not installed. */
export class MissingToken extends Data.TaggedError("Slack.MissingToken")<{
  readonly message: string;
}> {}

/** An org-wide token reaches several workspaces and the resource names none. */
export class AmbiguousWorkspace extends Data.TaggedError("Slack.AmbiguousWorkspace")<{
  readonly message: string;
  readonly teamIds: string[];
}> {}

/** Run Slack calls as the bot of `app`. */
export const actingAs =
  (app: AppReference | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const token = app?.botToken;
      if (token === undefined || Redacted.value(token) === "") {
        return yield* new MissingToken({
          message:
            "This Slack resource's app has no bot token, so there is nothing to call Slack with. Install the app (a `Slack.App` installs itself with a signed-in profile), or pass `Slack.App.lookup({ token })`.",
        });
      }
      const ambient = yield* yield* Credentials;
      return yield* effect.pipe(
        Effect.provideService(Credentials, Effect.succeed(tokenConfig(token, ambient.apiBaseUrl))),
      );
    });

/** For `reconcile`: act as the app in the new props. */
export const asNewActor = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  input: { readonly news: ActorProps },
) => actingAs(input.news.app)(effect);

/** For `read`: act as the app the resource was deployed with. */
export const asOldActor = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  input: { readonly olds?: Partial<ActorProps> | undefined },
) => actingAs(input.olds?.app)(effect);

/**
 * For `delete`: act as the app the resource was deployed with. When that app
 * has no token any more, or Slack no longer accepts it (the app was
 * uninstalled or deleted), nothing can be done to the resource, so the
 * delete succeeds rather than leave a stack that can never be destroyed.
 */
export const asOldActorDeleting = <E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<void, E, R>,
  input: { readonly olds?: Partial<ActorProps> | undefined },
) =>
  actingAs(input.olds?.app)(effect).pipe(
    Effect.catchIf(
      (error) => error._tag === "Unauthorized" || error._tag === "Slack.MissingToken",
      () => Effect.void,
    ),
  );

/** For `lookup`: act as the app in the lookup's props. */
export const asLookupActor = <A, E, R>(effect: Effect.Effect<A, E, R>, props: ActorProps) =>
  actingAs(props.app)(effect);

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
