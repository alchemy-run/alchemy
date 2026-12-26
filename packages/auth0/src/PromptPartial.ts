import * as auth0 from "@distilled.cloud/auth0";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/**
 * A prompt that takes partials: `login`, `login-id`, `login-password`,
 * `login-passwordless`, `signup`, `signup-id`, `signup-password`,
 * `customized-consent`, `passkeys`, `confirmation`.
 */
export type PartialsPrompt = auth0.PutPartialsRequestPrompt | (string & {});

/**
 * HTML partials of a prompt: screen name → insertion point → HTML, e.g.
 * `{ login: { "form-content-start": "<p>Welcome</p>" } }`. Insertion
 * points are `form-content-start`, `form-content-end`,
 * `form-footer-start`, `form-footer-end`, `secondary-actions-start` and
 * `secondary-actions-end`. The HTML may use Liquid and must not exceed
 * Auth0's size limit per partial.
 */
export type PromptPartials = Record<string, Record<string, string>>;

export interface PromptPartialProps {
  /** The prompt whose partials are set. Changing it replaces the resource. */
  prompt: PartialsPrompt;
  /**
   * The partials, screen → insertion point → HTML. They replace the
   * prompt's partials as a whole: an insertion point left out shows
   * nothing.
   */
  partials: PromptPartials;
  /**
   * The `domain` of a {@link CustomDomain} in the same stack. Auth0 accepts
   * partials only on a tenant with a custom domain: passing it here makes
   * the partials wait for the domain on deploy, and makes destroy write
   * them back before the domain is deleted. It is not sent to Auth0.
   */
  customDomain?: string;
}

export interface PromptPartialAttributes {
  /** The prompt. */
  prompt: string;
  /** The partials, as Auth0 holds them. */
  partials: Record<string, unknown>;
  /**
   * The prompt's partials before the stack first set them (`{}` when there
   * were none). `delete` writes them back.
   */
  captured: Record<string, unknown>;
}

export type PromptPartial = Resource<
  "Auth0.PromptPartial",
  PromptPartialProps,
  PromptPartialAttributes,
  never,
  Providers
>;

/**
 * The HTML partials of one Universal Login prompt: custom HTML Auth0
 * inserts at fixed points of the prompt's screens (before and after the
 * form, the footer and the secondary actions), e.g. a terms checkbox on
 * the sign-up screen.
 *
 * Each prompt always has a set of partials (empty by default), so the
 * resource never creates or deletes it. The first deploy records the
 * current partials, and destroying the stack writes them back. Changing
 * `prompt` replaces the resource: the new prompt is set and the old one is
 * written back. Auth0 accepts partials only on a tenant with a
 * {@link CustomDomain} and a {@link UniversalLoginTemplate}; without a
 * custom domain it answers `CustomDomainRequired`.
 *
 * @see https://auth0.com/docs/customize/login-pages/universal-login/customize-signup-and-login-prompts
 *
 * ### Adding HTML to a prompt
 * **Example:** A terms notice on the sign-up screen
 * ```typescript
 * const login = yield* Auth0.CustomDomain("Login", { domain: "login.example.com" });
 * yield* Auth0.PromptPartial("SignupTerms", {
 *   prompt: "signup",
 *   customDomain: login.domain,
 *   partials: {
 *     signup: {
 *       "form-content-end": '<p>By signing up you accept the <a href="https://example.com/terms">terms</a>.</p>',
 *     },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const PromptPartial = Resource<PromptPartial>("Auth0.PromptPartial");

const observe = (prompt: string) =>
  auth0
    .getPartials({ prompt })
    .pipe(Effect.map((partials) => ({ ...partials }) as Record<string, unknown>));

const put = (prompt: string, partials: Record<string, unknown>) =>
  auth0.putPartials({ prompt, body: partials });

/** Write back the captured partials. */
const restore = Effect.fn(function* (prompt: string, captured: Record<string, unknown>) {
  const observed = yield* observe(prompt);
  if (!deepEqual(observed, captured)) yield* put(prompt, captured);
});

export const PromptPartialProvider = () =>
  Provider.succeed(PromptPartial, {
    stables: ["prompt"],
    // Every prompt always has partials: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      // The prompt is the identity.
      if (news.prompt !== olds.prompt) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const prompt = output?.prompt ?? olds?.prompt;
      if (prompt === undefined) return undefined;
      const partials = yield* observe(prompt);
      // A singleton always exists and has no owner to check.
      return { prompt, partials, captured: output?.captured ?? partials };
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const { prompt } = news;
      // Observe, and capture the partials the first time the stack sets them.
      const observed = yield* observe(prompt);
      const captured = output?.captured ?? observed;
      // Sync: the partials are one document, PUT whole when they differ.
      if (!deepEqual(observed, news.partials)) yield* put(prompt, news.partials);
      return { prompt, partials: news.partials, captured };
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* restore(output.prompt, output.captured ?? {}).pipe(
        // Once the tenant has no custom domain left, Auth0 refuses to write
        // partials and no longer renders them: there is nothing left to
        // write back.
        Effect.catchTag("CustomDomainRequired", () => Effect.void),
      );
    }),
  });
