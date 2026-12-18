import type { SlackOpContext } from "@distilled.cloud/slack";
import { Credentials } from "@distilled.cloud/slack/Credentials";
import type { Input } from "alchemy/Input";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import type { App } from "./App.ts";
import { BotToken } from "./BotToken.ts";
import type { Channel } from "./Channel.ts";
import { tokenConfig } from "./Credentials.ts";

/**
 * Shared scaffolding for the `Slack.*Http` binding layers.
 *
 * Slack issues no workload identity and has no API to mint a scoped token:
 * a bot token exists only once an app is installed, and it carries all of the
 * app's scopes. So a binding runs as an app: the app of the channel it is
 * bound to, or the app it is given. The host captures that app's bot token
 * once, shared by every binding of the app on it, and binds it into the host
 * as a secret. A binding can only narrow what it *calls* (a channel binding
 * always targets its channel), not what the token may do.
 *
 * NOT exported from `index.ts`.
 */

/** Where a client's calls authenticate. */
interface TokenSource {
  readonly token: Effect.Effect<Redacted.Redacted<string>>;
  readonly apiBaseUrl: Effect.Effect<string>;
}

/** An app as a binding sees it: a declared {@link App}, a lookup, or its bare token. */
type BoundApp = {
  readonly botToken: Input<Redacted.Redacted<string> | undefined>;
  readonly LogicalId?: string;
};

/**
 * The app a channel acts as. A declared channel carries it in its props; a
 * looked-up one in the lookup's props.
 */
const appOf = (channel: Channel): BoundApp => {
  const source = channel as unknown as {
    readonly Props?: { readonly app?: BoundApp };
    readonly expr?: { readonly app?: BoundApp };
  };
  // SAFETY: `app` is a required prop of both `Slack.Channel` and its lookup.
  return (source.Props?.app ?? source.expr?.app)!;
};

/**
 * Capture an app's bot token and bind it (and its API URL) into the host.
 * The token resource is named after the host and the app, so every binding
 * of one app on a host shares it.
 */
const captureToken = Effect.gen(function* () {
  const Token = yield* BotToken;
  const self = yield* Self;
  return Effect.fn(function* (app: BoundApp, fallbackId: string) {
    const token = yield* Token(`${self.LogicalId}${app.LogicalId ?? fallbackId}SlackBotToken`, {
      token: app.botToken,
    });
    return {
      token: yield* token.value,
      apiBaseUrl: yield* token.apiBaseUrl,
    } satisfies TokenSource;
  });
});

/** Provide the bound token to a distilled call. Credentials resolve per request. */
const authorize =
  (source: TokenSource) =>
  <A, E>(effect: Effect.Effect<A, E, SlackOpContext>): Effect.Effect<A, E> =>
    effect.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            Credentials,
            Effect.all([source.token, source.apiBaseUrl]).pipe(
              Effect.map(([token, apiBaseUrl]) => tokenConfig(token, apiBaseUrl)),
            ),
          ),
          FetchHttpClient.layer,
        ),
      ),
    );

/**
 * A binding to one channel: every call targets the bound channel's ID, read
 * from the host's environment at runtime, and runs as the channel's app.
 */
export const makeChannelBinding = <In extends { channel?: string | undefined }, Out, E>(options: {
  readonly name: string;
  readonly operation: (request: In) => Effect.Effect<Out, E, SlackOpContext>;
}) =>
  Effect.gen(function* () {
    const authorized = yield* makeAuthorizedCaller;
    return Effect.fn(function* (channel: Channel) {
      const call = yield* authorized(channel);
      const channelId = yield* channel.channelId;
      return Effect.fn(`Slack.${options.name}(${channel.LogicalId})`)(function* (
        request: Omit<In, "channel">,
      ) {
        return yield* call(options.operation({ ...request, channel: yield* channelId } as In));
      });
    });
  });

/** A workspace-wide binding: the call takes its whole request and runs as the given app. */
export const makeWorkspaceBinding = <In, Out, E>(options: {
  readonly name: string;
  readonly operation: (request: In) => Effect.Effect<Out, E, SlackOpContext>;
}) =>
  Effect.gen(function* () {
    // Yielding the class erases its `Slack.Providers` requirement; the stack
    // provides it at plan time.
    const capture = yield* captureToken;
    return Effect.fn(function* (app: App) {
      const call = authorize(yield* capture(app, "App"));
      return Effect.fn(`Slack.${options.name}`)(function* (request: In) {
        return yield* call(options.operation(request));
      });
    });
  });

/** The raw authorized caller for a channel's app, for bindings with their own flow. */
export const makeAuthorizedCaller = Effect.gen(function* () {
  const capture = yield* captureToken;
  return Effect.fn(function* (channel: Channel) {
    return authorize(yield* capture(appOf(channel), channel.LogicalId));
  });
});
