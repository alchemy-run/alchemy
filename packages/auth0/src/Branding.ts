import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  type Captured,
  captureFields,
  changedFields,
  hasFields,
  mergeBodies,
  releaseFields,
  restoreBody,
} from "./internal/Singleton.ts";
import type { Providers } from "./Providers.ts";

/** A gradient page background. */
export interface BrandingGradient {
  /** Gradient type, e.g. `linear-gradient`. */
  type: string;
  /** Start color, a hex color such as `#FFFFFF`. */
  start: string;
  /** End color, a hex color such as `#000000`. */
  end: string;
  /** Angle of the gradient in degrees. */
  angle_deg: number;
}

/** Colors of the login pages. */
export interface BrandingColors {
  /** Accent color of buttons and links, a hex color such as `#0059D6`. */
  primary?: string;
  /** Page background: a hex color such as `#000000`, or a gradient. */
  pageBackground?: string | BrandingGradient;
}

/** A custom font of the login pages. */
export interface BrandingFont {
  /** HTTPS URL of a font file (not a stylesheet). */
  url: string;
}

/**
 * The Universal Login branding a stack manages. Only the settings given are
 * managed.
 */
export interface BrandingProps {
  /** Colors of the login pages. Only the colors given are managed. */
  colors?: BrandingColors;
  /** HTTPS URL of the favicon. */
  faviconUrl?: string;
  /**
   * HTTPS URL of the logo shown on the login pages. The same setting as
   * {@link Tenant}'s `pictureUrl`.
   */
  logoUrl?: string;
  /** Custom font of the login pages. */
  font?: BrandingFont;
}

export interface BrandingAttributes extends BrandingProps {
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API field name (`null` for a setting Auth0 did not
   * return). `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type Branding = Resource<
  "Auth0.Branding",
  BrandingProps,
  BrandingAttributes,
  never,
  Providers
>;

/**
 * The tenant's Universal Login branding: accent and background colors,
 * logo, favicon and font of the login pages. For the full theme (borders,
 * fonts per element, widget layout), see {@link BrandingTheme}.
 *
 * The branding always exists, so the resource never creates or deletes
 * it. It manages only the settings given in its props: on the first deploy
 * it records each one's current value, and destroying the stack writes
 * those values back (a setting Auth0 did not return is cleared). A setting
 * removed from the props is written back on the next deploy.
 *
 * `logoUrl` is the same setting as {@link Tenant}'s `pictureUrl`: set the
 * logo in one of the two resources only.
 *
 * @see https://auth0.com/docs/customize/login-pages/universal-login/customize-themes
 *
 * ### Branding the login pages
 * **Example:** Logo and accent color
 * ```typescript
 * yield* Auth0.Branding("Branding", {
 *   logoUrl: "https://acme.com/logo.png",
 *   faviconUrl: "https://acme.com/favicon.ico",
 *   colors: { primary: "#0059D6", pageBackground: "#F5F5F5" },
 * });
 * ```
 *
 * **Example:** Gradient background and a custom font
 * ```typescript
 * yield* Auth0.Branding("Branding", {
 *   colors: {
 *     pageBackground: {
 *       type: "linear-gradient",
 *       start: "#FFFFFF",
 *       end: "#0059D6",
 *       angle_deg: 35,
 *     },
 *   },
 *   font: { url: "https://acme.com/fonts/inter.woff2" },
 * });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const Branding = Resource<Branding>("Auth0.Branding");

const toWire = (props: BrandingProps | undefined): Record<string, unknown> => {
  const body: Record<string, unknown> = {};
  if (props?.colors !== undefined) {
    const colors: Record<string, unknown> = {};
    if (props.colors.primary !== undefined) colors.primary = props.colors.primary;
    if (props.colors.pageBackground !== undefined) {
      colors.page_background = props.colors.pageBackground;
    }
    body.colors = colors;
  }
  if (props?.faviconUrl !== undefined) body.favicon_url = props.faviconUrl;
  if (props?.logoUrl !== undefined) body.logo_url = props.logoUrl;
  if (props?.font !== undefined) body.font = { url: props.font.url };
  return body;
};

/** Every setting takes `null` to clear it. */
const unset = (): unknown => null;

/**
 * The body that writes the captured settings back. Auth0 rejects `""` for
 * its URL settings (they must be HTTPS URLs or `null`), so an empty URL is
 * written back as `null`.
 */
const restore = (captured: Captured): Record<string, unknown> => {
  const body = restoreBody(captured, unset);
  const empty = (value: unknown) => (value === "" ? null : value);
  if ("favicon_url" in body) body.favicon_url = empty(body.favicon_url);
  if ("logo_url" in body) body.logo_url = empty(body.logo_url);
  const font = body.font as Record<string, unknown> | null | undefined;
  if (font !== null && font !== undefined && "url" in font) {
    body.font = { ...font, url: empty(font.url) };
  }
  return body;
};

const toAttrs = (
  managed: Record<string, unknown>,
  observed: auth0.GetBrandingResponseContent,
  captured: Captured,
): BrandingAttributes => {
  const attrs: BrandingAttributes = { captured };
  const wantColors = managed.colors as Record<string, unknown> | undefined;
  if (wantColors !== undefined) {
    const colors: BrandingColors = {};
    if ("primary" in wantColors && observed.colors?.primary !== undefined) {
      colors.primary = observed.colors.primary;
    }
    if ("page_background" in wantColors && observed.colors?.page_background !== undefined) {
      colors.pageBackground = observed.colors.page_background as string | BrandingGradient;
    }
    attrs.colors = colors;
  }
  if ("favicon_url" in managed && observed.favicon_url !== undefined) {
    attrs.faviconUrl = observed.favicon_url;
  }
  if ("logo_url" in managed && observed.logo_url !== undefined) attrs.logoUrl = observed.logo_url;
  if ("font" in managed && observed.font?.url !== undefined)
    attrs.font = { url: observed.font.url };
  return attrs;
};

const observe = auth0.getBranding({});

/**
 * PATCH the branding. The colors are sent with the ones Auth0 holds merged
 * in, so changing one color never drops the other.
 */
const write = (observed: auth0.GetBrandingResponseContent, body: Record<string, unknown>) =>
  auth0.updateBranding({
    ...body,
    ...(body.colors !== null && typeof body.colors === "object"
      ? { colors: { ...observed.colors, ...(body.colors as Record<string, unknown>) } }
      : {}),
  } as auth0.UpdateBrandingRequest);

export const BrandingProvider = () =>
  Provider.succeed(Branding, {
    // The branding always exists: nuke never resets it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const managed = toWire(olds);
      const observed = yield* observe;
      // A singleton always exists and has no owner to check.
      return toAttrs(
        managed,
        observed,
        output?.captured ?? captureFields({}, managed, observed as Record<string, unknown>),
      );
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const desired = toWire(news);
      const observed = yield* observe;
      const { kept, released } = releaseFields(
        captureFields(output?.captured, desired, observed as Record<string, unknown>),
        desired,
      );
      const body = mergeBodies(
        changedFields(observed as Record<string, unknown>, restore(released)),
        changedFields(observed as Record<string, unknown>, desired),
      );
      const current = hasFields(body) ? yield* write(observed, body) : observed;
      return toAttrs(desired, current as auth0.GetBrandingResponseContent, kept);
    }),

    delete: Effect.fn(function* ({ output }) {
      const observed = yield* observe;
      const body = changedFields(
        observed as Record<string, unknown>,
        restore(output.captured ?? {}),
      );
      if (hasFields(body)) yield* write(observed, body);
    }),
  });
