import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import { Unowned } from "alchemy/AdoptPolicy";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { inAppMonetizationRegion, observeTags, publishDraft, syncTags } from "./internal.ts";

export interface AppProps {
  /**
   * Display name of the app (1-128 characters). If omitted, a unique name is
   * generated from the app, stage, and logical ID. The name can be updated in
   * place.
   */
  name?: string;
  /**
   * A longer description of what the app does (up to 1024 characters).
   */
  description?: string;
  /**
   * Tags to apply to the app. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface App extends Resource<
  "AWS.AppMonetization.App",
  AppProps,
  {
    /** The service-assigned identifier of the app. */
    appId: string;
    /** The ARN of the app. */
    appArn: string;
    /** The display name of the app. */
    appName: string;
  },
  never,
  Providers,
  AppLookup
> {}

/**
 * Props for {@link App.lookup}: find an app this stack doesn't manage, in the
 * ambient account and region.
 */
export type AppLookup =
  | {
      /** The identifier of the existing app. */
      appId: string;
    }
  | {
      /** The display name of the existing app. */
      name: string;
    };

/**
 * An AWS App Monetization app: the top-level resource that owns the plans,
 * metrics, one-time prices, subscriptions and usage data of one application
 * you charge for.
 *
 * An app starts with an empty draft offering. `Plan`s and `Metric`s are
 * authored on the draft, which is what the app's sandbox runs, and an
 * `Offering` publishes the draft to put the plans on sale.
 *
 * AWS App Monetization runs only in US East (Ohio), `us-east-2`. Alchemy
 * calls it there whatever region the stack deploys to, so the rest of the
 * stack can live in any region.
 *
 * ### Creating an App
 * **Example:** Basic App
 * ```typescript
 * import * as AppMonetization from "@alchemy.run/aws/AppMonetization";
 *
 * const app = yield* AppMonetization.App("Riddles");
 * ```
 *
 * **Example:** App with a Name, Description and Tags
 * ```typescript
 * const app = yield* AppMonetization.App("Riddles", {
 *   name: "Riddles",
 *   description: "Solve a riddle a day",
 *   tags: { team: "growth" },
 * });
 * ```
 *
 * ### Looking up an existing app
 * `App.lookup` references an app Alchemy doesn't manage (created in the
 * console or by another stack), found by `appId` or `name`. It is read during
 * plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing app
 * ```typescript
 * const app = AWS.AppMonetization.App.lookup({ name: "Riddles" });
 * ```
 *
 * @resource
 */
export const App = Resource<App>("AWS.AppMonetization.App");

/**
 * Raised when the App Monetization API returns an app without the fields
 * required to build the resource attributes.
 */
export class AppIncomplete extends Data.TaggedError("AppMonetizationAppIncomplete")<{
  message: string;
}> {}

export const AppProvider = () =>
  Provider.effect(
    App,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: { name?: string }) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 128 }));
      });

      /** Get one live app by id; undefined if absent or deleted. */
      const observe = (appId: string) =>
        appmonetization.getApp({ appId }).pipe(
          Effect.map((response) => (response.app.status === "DELETED" ? undefined : response.app)),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );

      /** The first active app with this display name. */
      const findByName = (name: string) =>
        appmonetization.listApps.items({}).pipe(
          Stream.filter((app) => app.name === name && app.status !== "DELETED"),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
        );

      const toAttrs = Effect.fn(function* (app: appmonetization.App) {
        if (app.arn === undefined) {
          return yield* new AppIncomplete({
            message: `app '${app.appId}' was returned without an ARN`,
          });
        }
        return { appId: app.appId, appArn: app.arn, appName: app.name };
      });

      return App.Provider.of({
        stables: ["appId", "appArn"],

        list: () =>
          appmonetization.listApps.items({}).pipe(
            Stream.runCollect,
            inAppMonetizationRegion,
            Effect.map((chunk) =>
              Array.from(chunk).flatMap((app) =>
                app.arn !== undefined && app.status !== "DELETED"
                  ? [{ appId: app.appId, appArn: app.arn, appName: app.name }]
                  : [],
              ),
            ),
          ),

        lookup: Effect.fn(function* (props) {
          const app =
            "appId" in props ? yield* observe(props.appId) : yield* findByName(props.name);
          return app === undefined ? undefined : yield* toAttrs(app);
        }, inAppMonetizationRegion),

        read: Effect.fn(function* ({ id, olds, output }) {
          const app =
            output !== undefined
              ? yield* observe(output.appId)
              : yield* findByName(yield* createName(id, olds ?? {}));
          if (app === undefined) return undefined;
          const attrs = yield* toAttrs(app);
          const tags = yield* observeTags(attrs.appArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }, inAppMonetizationRegion),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* createName(id, news);
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };

          // 1. Observe — the cached id first, then the display name, so a run
          //    that lost its state finds the app it already created.
          let app = output === undefined ? undefined : yield* observe(output.appId);
          if (app === undefined) {
            app = yield* findByName(name);
          }

          // 2. Ensure — create if missing.
          if (app === undefined) {
            const created = yield* appmonetization.createApp({
              name,
              description: news.description,
              tags: desiredTags,
            });
            app = created.app;
          }
          const attrs = yield* toAttrs(app);

          // 3. Sync the name and description against what the cloud holds.
          //    An empty description clears it.
          const description = news.description ?? "";
          if (app.name !== name || (app.description ?? "") !== description) {
            yield* appmonetization.updateApp({ appId: attrs.appId, name, description });
          }

          // 4. Sync tags against the observed cloud tags.
          yield* syncTags(attrs.appArn, desiredTags);

          yield* session.note(attrs.appId);
          return { ...attrs, appName: name };
        }, inAppMonetizationRegion),

        delete: Effect.fn(function* ({ output }) {
          const deleteApp = appmonetization
            .deleteApp({ appId: output.appId })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
          // An app whose published offering still has plans or metrics can't
          // be deleted. By now the stack has archived its own, which only
          // empties the draft, so publish the draft and delete again.
          yield* deleteApp.pipe(
            Effect.catchTag("ConflictException", () =>
              publishDraft(output.appId).pipe(
                Effect.catchTag("ResourceNotFoundException", () => Effect.void),
                Effect.andThen(deleteApp),
              ),
            ),
          );
        }, inAppMonetizationRegion),
      });
    }),
  );
