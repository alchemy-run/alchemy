import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { isInputObject } from "./internal/Input.ts";
import { planRestore, planSync } from "./internal/Settings.ts";
import type { Unset } from "./internal/Singleton.ts";
import type { Providers } from "./Providers.ts";

/** A Universal Login prompt with screens, e.g. `login-id`, `login-password`, `signup`. */
export type PromptRenderingPrompt = auth0.PatchRenderingRequestPrompt | (string & {});

/** A screen of a prompt, e.g. `login-id`. */
export type PromptRenderingScreen = auth0.PatchRenderingRequestScreen | (string & {});

/** A tag added to the `<head>` of the screen's page. */
export interface PromptRenderingHeadTag {
  /** The HTML element, e.g. `script` or `link`. */
  tag?: string;
  /** Attributes of the element, e.g. `{ src: "https://…/app.js", defer: true }`. */
  attributes?: Record<string, unknown>;
  /** Content of the element. */
  content?: string;
}

/** Which clients, organizations or domains the rendering applies to. */
export interface PromptRenderingFilters {
  /** Whether the lists include (`includes_any`) or exclude (`excludes_any`) their entities. */
  matchType?: auth0.AculMatchTypeEnum | (string & {});
  /** Clients, by `{ id }` or by `{ metadata }`. */
  clients?: auth0.AculClientFilter[];
  /** Organizations, by `{ id }` or by `{ metadata }`. */
  organizations?: auth0.AculOrganizationFilter[];
  /** Custom domains, by `{ id }` or by `{ metadata }`. */
  domains?: auth0.AculDomainFilter[];
}

export interface PromptRenderingProps {
  /** The prompt. Changing it replaces the resource. */
  prompt: PromptRenderingPrompt;
  /** The screen of the prompt. Changing it replaces the resource. */
  screen: PromptRenderingScreen;
  /**
   * `standard` renders Auth0's Universal Login screen; `advanced` renders
   * your own screen (Advanced Customizations for Universal Login, ACUL)
   * from the {@link headTags} you supply.
   */
  renderingMode: auth0.AculRenderingModeEnum | (string & {});
  /**
   * Context values your screen receives in `advanced` mode, e.g.
   * `["branding.settings", "screen.texts"]`.
   */
  contextConfiguration?: string[];
  /** Whether to leave out Universal Login's default head tags. */
  defaultHeadTagsDisabled?: boolean;
  /** Whether to render your screen inside the tenant's page template. */
  usePageTemplate?: boolean;
  /** Tags added to the page's `<head>`: the scripts and styles of your screen. */
  headTags?: PromptRenderingHeadTag[];
  /** Apply the rendering only to some clients, organizations or domains. */
  filters?: PromptRenderingFilters;
}

export interface PromptRenderingAttributes {
  /** The prompt. */
  prompt: string;
  /** The screen. */
  screen: string;
  /** The rendering settings, as Auth0 holds them (Management API field names). */
  settings: Record<string, unknown>;
  /**
   * The settings before the stack first set them, by Management API field
   * name (`null` for a field that was not set). `delete` writes them back.
   */
  captured: Record<string, unknown>;
}

export type PromptRendering = Resource<
  "Auth0.PromptRendering",
  PromptRenderingProps,
  PromptRenderingAttributes,
  never,
  Providers
>;

/**
 * How one screen of a Universal Login prompt renders: Auth0's standard
 * screen, or your own (Advanced Customizations for Universal Login, ACUL)
 * loaded from the scripts and styles you list in its head tags.
 *
 * Each (prompt, screen) always exists, so the resource never creates or
 * deletes it. The first deploy records the settings it changes, and
 * destroying the stack writes them back. Changing `prompt` or `screen`
 * replaces the resource. Auth0 accepts rendering changes only on a tenant
 * with a custom domain (otherwise 403 `CustomDomainRequired`).
 *
 * @see https://auth0.com/docs/customize/login-pages/advanced-customizations
 *
 * ### Rendering your own screen
 * **Example:** An ACUL login-id screen
 * ```typescript
 * yield* Auth0.PromptRendering("LoginId", {
 *   prompt: "login-id",
 *   screen: "login-id",
 *   renderingMode: "advanced",
 *   contextConfiguration: ["branding.settings", "screen.texts"],
 *   headTags: [
 *     { tag: "script", attributes: { src: "https://cdn.example.com/login.js", defer: true } },
 *     { tag: "link", attributes: { rel: "stylesheet", href: "https://cdn.example.com/login.css" } },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const PromptRendering = Resource<PromptRendering>("Auth0.PromptRendering");

/** The PATCH fields the props set. */
const wireOf = (props: PromptRenderingProps | undefined): Record<string, unknown> => {
  if (props === undefined) return {};
  const body: Record<string, unknown> = { rendering_mode: props.renderingMode };
  if (props.contextConfiguration !== undefined) {
    body.context_configuration = props.contextConfiguration;
  }
  if (props.defaultHeadTagsDisabled !== undefined) {
    body.default_head_tags_disabled = props.defaultHeadTagsDisabled;
  }
  if (props.usePageTemplate !== undefined) body.use_page_template = props.usePageTemplate;
  if (props.headTags !== undefined) body.head_tags = props.headTags;
  if (props.filters !== undefined) {
    const { matchType, ...lists } = props.filters;
    body.filters = {
      ...(matchType !== undefined ? { match_type: matchType } : {}),
      ...Object.fromEntries(Object.entries(lists).filter(([, value]) => value !== undefined)),
    };
  }
  return body;
};

/**
 * A field Auth0 did not return was never set: it is cleared with `null`,
 * and the rendering mode goes back to `standard`. A sub-field of `filters`
 * is left as it is.
 */
const unset: Unset = (path) =>
  path === "rendering_mode" ? "standard" : path.includes(".") ? undefined : null;

// A screen whose rendering was never set reads as `{}`: it renders in
// `standard` mode, so the mode is read as that.
const observe = (prompt: string, screen: string) =>
  auth0
    .getRendering({ prompt, screen })
    .pipe(
      Effect.map(
        (settings) => ({ rendering_mode: "standard", ...settings }) as Record<string, unknown>,
      ),
    );

const write = (prompt: string, screen: string, body: Record<string, unknown>) =>
  auth0
    .patchRendering({ prompt, screen, ...body } as auth0.PatchRenderingRequest)
    .pipe(Effect.map((settings) => ({ ...settings }) as Record<string, unknown>));

/** The settings without the read-only identity fields. */
const settingsOf = (observed: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(observed).filter(([key]) => !["tenant", "prompt", "screen"].includes(key)),
  );

export const PromptRenderingProvider = () =>
  Provider.succeed(PromptRendering, {
    stables: ["prompt", "screen"],
    // Every (prompt, screen) always exists: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // The pair is the identity.
      if (
        !isResolved(news.prompt) ||
        !isResolved(news.screen) ||
        news.prompt !== olds.prompt ||
        news.screen !== olds.screen
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const prompt = output?.prompt ?? olds?.prompt;
      const screen = output?.screen ?? olds?.screen;
      if (prompt === undefined || screen === undefined) return undefined;
      const observed = yield* observe(prompt, screen);
      // A singleton always exists and has no owner to check.
      return {
        prompt,
        screen,
        settings: settingsOf(observed),
        captured: output?.captured ?? planSync(wireOf(olds), observed, undefined, unset).captured,
      };
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const { prompt, screen } = news;
      const observed = yield* observe(prompt, screen);
      const plan = planSync(wireOf(news), observed, output?.captured, unset);
      const current = plan.body === undefined ? observed : yield* write(prompt, screen, plan.body);
      return { prompt, screen, settings: settingsOf(current), captured: plan.captured };
    }),

    delete: Effect.fn(function* ({ output }) {
      const body = planRestore(
        yield* observe(output.prompt, output.screen),
        output.captured,
        unset,
      );
      if (body !== undefined) yield* write(output.prompt, output.screen, body);
    }),
  });
