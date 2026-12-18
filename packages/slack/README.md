# @alchemy.run/slack

[Slack](https://slack.com) for [Alchemy](https://alchemy.run). Declare a workspace's channels, user groups, canvases and apps next to the Workers that post to them and receive their events.

```sh
npm install alchemy @alchemy.run/slack @alchemy.run/cloudflare effect
```

An app, a channel it owns, and a Worker that posts to the channel as the app's bot:

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Slack from "@alchemy.run/slack";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const Alerts = Effect.gen(function* () {
  // Created and installed on deploy: nobody opens a consent screen.
  const app = yield* Slack.App("AlertsBot", {
    manifest: {
      features: { bot_user: { display_name: "alerts-bot" } },
      oauth_config: { scopes: { bot: ["channels:manage", "channels:read", "chat:write"] } },
    },
  });
  return yield* Slack.Channel("Alerts", { app, topic: "Production alerts" });
});

class Bot extends Cloudflare.Worker<Bot>()(
  "Bot",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Runs as the channel's app: its bot token is bound into the Worker.
    const post = yield* Slack.PostMessage(yield* Alerts);
    return {
      fetch: Effect.gen(function* () {
        yield* post({ text: "Deploy finished :rocket:" }).pipe(Effect.orDie);
        return new Response("posted");
      }),
    };
  }).pipe(Effect.provide(Slack.PostMessageHttp)),
) {}

export default Alchemy.Stack(
  "SlackBot",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Slack.providers()),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const bot = yield* Bot;
    return { url: bot.url };
  }),
);
```

To act as an app you installed by hand, pass `Slack.App.lookup({ token })` as `app`.

`Slack.App` creates and installs apps with a service token: run `slack auth token` with Slack's CLI and set `SLACK_SERVICE_TOKEN`. There is no Slack profile. See [Setup](https://alchemy.run/slack/setup) and the [reference](https://alchemy.run/providers/slack/).
