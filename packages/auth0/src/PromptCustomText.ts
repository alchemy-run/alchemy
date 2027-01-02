import * as auth0 from "@distilled.cloud/auth0";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/**
 * A Universal Login prompt, e.g. `login`, `login-id`, `signup`,
 * `reset-password`, `mfa`, `consent`.
 */
export type PromptName = auth0.PutCustomTextByLanguageRequestPrompt | (string & {});

/** A language of the login pages, e.g. `en`, `fr`, `pt-BR`. */
export type PromptLanguage = auth0.PutCustomTextByLanguageRequestLanguage | (string & {});

/**
 * Custom text of a prompt: screen name → text key → text, e.g.
 * `{ login: { title: "Welcome", description: "Log in to Acme" } }`. Texts
 * may use variables such as `${companyName}` and `${clientName}`.
 */
export type PromptText = Record<string, Record<string, string>>;

export interface PromptCustomTextProps {
  /** The prompt whose text is customized. Changing it replaces the resource. */
  prompt: PromptName;
  /** The language whose text is customized. Changing it replaces the resource. */
  language: PromptLanguage;
  /**
   * The custom text, screen → key → text. It replaces the prompt's custom
   * text in this language as a whole: a key left out shows Auth0's default
   * text.
   */
  text: PromptText;
}

export interface PromptCustomTextAttributes {
  /** The prompt. */
  prompt: string;
  /** The language. */
  language: string;
  /** The custom text, as Auth0 holds it. */
  text: Record<string, unknown>;
  /**
   * The prompt's custom text in this language before the stack first set
   * it (`{}` when there was none). `delete` writes it back.
   */
  captured: Record<string, unknown>;
}

export type PromptCustomText = Resource<
  "Auth0.PromptCustomText",
  PromptCustomTextProps,
  PromptCustomTextAttributes,
  never,
  Providers
>;

/**
 * The custom text of one Universal Login prompt in one language: titles,
 * descriptions, button labels and error messages of its screens.
 *
 * Each (prompt, language) pair always exists (with no custom text Auth0
 * shows its defaults), so the resource never creates or deletes it. The
 * first deploy records the current text, and destroying the stack writes
 * it back. Changing `prompt` or `language` replaces the resource: the new
 * pair is set and the old one is written back.
 *
 * @see https://auth0.com/docs/customize/login-pages/universal-login/customize-text-elements
 *
 * ### Customizing a prompt
 * **Example:** Login page title and description
 * ```typescript
 * yield* Auth0.PromptCustomText("LoginText", {
 *   prompt: "login",
 *   language: "en",
 *   text: {
 *     login: {
 *       title: "Welcome to Acme",
 *       description: "Log in to continue to ${clientName}",
 *     },
 *   },
 * });
 * ```
 *
 * **Example:** The same prompt in two languages
 * ```typescript
 * for (const [language, title] of [["en", "Sign up"], ["fr", "Inscription"]]) {
 *   yield* Auth0.PromptCustomText(`Signup-${language}`, {
 *     prompt: "signup",
 *     language,
 *     text: { signup: { title } },
 *   });
 * }
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const PromptCustomText = Resource<PromptCustomText>("Auth0.PromptCustomText");

const observe = (prompt: string, language: string) =>
  auth0
    .getCustomTextByLanguage({ prompt, language })
    .pipe(Effect.map((text) => ({ ...text }) as Record<string, unknown>));

const put = (prompt: string, language: string, text: Record<string, unknown>) =>
  auth0.putCustomTextByLanguage({ prompt, language, body: text });

export const PromptCustomTextProvider = () =>
  Provider.succeed(PromptCustomText, {
    stables: ["prompt", "language"],
    // Every (prompt, language) pair always exists: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      // The pair is the identity.
      if (news.prompt !== olds.prompt || news.language !== olds.language) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const prompt = output?.prompt ?? olds?.prompt;
      const language = output?.language ?? olds?.language;
      if (prompt === undefined || language === undefined) return undefined;
      const text = yield* observe(prompt, language);
      // A singleton always exists and has no owner to check.
      return { prompt, language, text, captured: output?.captured ?? text };
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const { prompt, language } = news;
      // Observe, and capture the text the first time the stack sets it.
      const observed = yield* observe(prompt, language);
      const captured = output?.captured ?? observed;
      // Sync: the text is one document, PUT whole when it differs.
      if (!deepEqual(observed, news.text)) yield* put(prompt, language, news.text);
      return { prompt, language, text: news.text, captured };
    }),

    delete: Effect.fn(function* ({ output }) {
      // Write back the text captured before the stack set it.
      const observed = yield* observe(output.prompt, output.language);
      const captured = output.captured ?? {};
      if (!deepEqual(observed, captured)) yield* put(output.prompt, output.language, captured);
    }),
  });
