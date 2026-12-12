import * as auth0 from "@distilled.cloud/auth0";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { isInputObject } from "./internal/Input.ts";
import type { Providers } from "./Providers.ts";

/** A language of the self-service SSO pages, e.g. `en`. */
export type SelfServiceProfileLanguage =
  | auth0.PutSelfServiceProfileCustomTextRequestLanguage
  | (string & {});

/** A page of the self-service SSO flow, e.g. `get-started`. */
export type SelfServiceProfilePage =
  | auth0.PutSelfServiceProfileCustomTextRequestPage
  | (string & {});

export interface SelfServiceProfileCustomTextProps {
  /**
   * ID of the self-service profile, e.g. a {@link SelfServiceProfile}'s
   * `profileId`. Changing it replaces the resource.
   */
  profileId: string;
  /** The language whose text is customized. Changing it replaces the resource. */
  language: SelfServiceProfileLanguage;
  /** The page whose text is customized. Changing it replaces the resource. */
  page: SelfServiceProfilePage;
  /**
   * The custom text, key → text, e.g. `{ introduction: "…" }`. Texts may
   * use variables such as `${companyName}`. It replaces the page's custom
   * text as a whole: a key left out shows Auth0's default text.
   */
  text: Record<string, string>;
}

export interface SelfServiceProfileCustomTextAttributes {
  /** ID of the self-service profile. */
  profileId: string;
  /** The language. */
  language: string;
  /** The page. */
  page: string;
  /** The custom text, as Auth0 holds it. */
  text: Record<string, string>;
  /**
   * The page's custom text before the stack first set it (`{}` when there
   * was none). `delete` writes it back.
   */
  captured: Record<string, string>;
}

export type SelfServiceProfileCustomText = Resource<
  "Auth0.SelfServiceProfileCustomText",
  SelfServiceProfileCustomTextProps,
  SelfServiceProfileCustomTextAttributes,
  never,
  Providers
>;

/**
 * The custom text of one page of a self-service SSO profile's setup flow
 * in one language, e.g. the introduction of the `get-started` page.
 *
 * Each (profile, language, page) always exists (with no custom text Auth0
 * shows its defaults), so the resource never creates or deletes it. The
 * first deploy records the current text, and destroying the stack writes
 * it back (nothing to do when the profile itself is gone). Changing the
 * profile, language or page replaces the resource.
 *
 * @see https://auth0.com/docs/authenticate/enterprise-connections/self-service-SSO
 *
 * ### Customizing the setup flow
 * **Example:** Introduction of the get-started page
 * ```typescript
 * const profile = yield* Auth0.SelfServiceProfile("CustomerSso", {});
 * yield* Auth0.SelfServiceProfileCustomText("GetStarted", {
 *   profileId: profile.profileId,
 *   language: "en",
 *   page: "get-started",
 *   text: {
 *     introduction: "Connect ${companyName} to your identity provider.",
 *   },
 * });
 * ```
 *
 * @resource
 * @product Organizations
 */
export const SelfServiceProfileCustomText = Resource<SelfServiceProfileCustomText>(
  "Auth0.SelfServiceProfileCustomText",
);

const plainText = (text: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(text).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );

const observe = (profileId: string, language: string, page: string) =>
  auth0
    .getSelfServiceProfileCustomText({ id: profileId, language, page })
    .pipe(Effect.map(plainText));

const put = (profileId: string, language: string, page: string, text: Record<string, string>) =>
  auth0.putSelfServiceProfileCustomText({ id: profileId, language, page, body: text });

export const SelfServiceProfileCustomTextProvider = () =>
  Provider.succeed(SelfServiceProfileCustomText, {
    stables: ["profileId", "language", "page"],
    // Every (profile, language, page) always exists: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // The triple is the identity. A profile keeps its ID across updates,
      // so an unresolved ID is a new profile.
      if (
        !isResolved(news.profileId) ||
        !isResolved(news.language) ||
        !isResolved(news.page) ||
        news.profileId !== olds.profileId ||
        news.language !== olds.language ||
        news.page !== olds.page
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const profileId = output?.profileId ?? olds?.profileId;
      const language = output?.language ?? olds?.language;
      const page = output?.page ?? olds?.page;
      if (profileId === undefined || language === undefined || page === undefined) {
        return undefined;
      }
      const text = yield* observe(profileId, language, page).pipe(
        Effect.catchTag("SelfServiceProfileNotFound", () => Effect.undefined),
      );
      if (text === undefined) return undefined;
      // A keyed singleton always exists and has no owner to check.
      return { profileId, language, page, text, captured: output?.captured ?? text };
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const { profileId, language, page } = news;
      // Observe, and capture the text the first time the stack sets it.
      const observed = yield* observe(profileId, language, page);
      const captured = output?.captured ?? observed;
      // Sync: the text is one document, PUT whole when it differs.
      if (!deepEqual(observed, news.text)) yield* put(profileId, language, page, news.text);
      return { profileId, language, page, text: { ...news.text }, captured };
    }),

    delete: Effect.fn(function* ({ output }) {
      const { profileId, language, page } = output;
      // Write back the text captured before the stack set it. A deleted
      // profile has no text left to restore.
      yield* Effect.gen(function* () {
        const observed = yield* observe(profileId, language, page);
        const captured = output.captured ?? {};
        if (!deepEqual(observed, captured)) yield* put(profileId, language, page, captured);
      }).pipe(Effect.catchTag("SelfServiceProfileNotFound", () => Effect.void));
    }),
  });
