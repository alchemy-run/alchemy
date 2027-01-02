import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { sameValue } from "./internal/Compare.ts";
import type { Providers } from "./Providers.ts";

/** Borders and corner radii of the login widget, inputs and buttons. */
export type BrandingThemeBorders = auth0.BrandingThemeBorders;
/** Colors of the login widget's elements, as hex colors such as `#635DFF`. */
export type BrandingThemeColors = auth0.BrandingThemeColors;
/** Font URL, reference size and per-element font sizes (percent) and weights. */
export type BrandingThemeFonts = auth0.BrandingThemeFonts;
/** Background color, image and widget position of the login page. */
export type BrandingThemePageBackground = auth0.BrandingThemePageBackground;
/** Logo and layout of the login widget. */
export type BrandingThemeWidget = auth0.BrandingThemeWidget;
/** How identifier fields (email, phone, username) are displayed. */
export type BrandingThemeIdentifiers = auth0.BrandingThemeIdentifiers;

export interface BrandingThemeProps {
  /** Name of the theme, shown in the dashboard. */
  displayName?: string;
  /** Borders and corner radii of the widget, inputs and buttons. */
  borders: BrandingThemeBorders;
  /** Colors of the widget's elements. */
  colors: BrandingThemeColors;
  /** Fonts of the widget's elements. */
  fonts: BrandingThemeFonts;
  /** Background and layout of the login page. */
  pageBackground: BrandingThemePageBackground;
  /** Logo and layout of the widget. */
  widget: BrandingThemeWidget;
  /** How identifier fields are displayed. */
  identifiers?: BrandingThemeIdentifiers;
}

/** A theme's settings, as the Management API takes them. */
type ThemeBody = auth0.CreateBrandingThemeRequest;

export interface BrandingThemeAttributes {
  /** ID of the theme. */
  themeId: string;
  /** Name of the theme. */
  displayName: string | undefined;
  /** Borders and corner radii. */
  borders: BrandingThemeBorders;
  /** Colors. */
  colors: BrandingThemeColors;
  /** Fonts. */
  fonts: BrandingThemeFonts;
  /** Background and layout of the login page. */
  pageBackground: BrandingThemePageBackground;
  /** Logo and layout of the widget. */
  widget: BrandingThemeWidget;
  /** How identifier fields are displayed. */
  identifiers: BrandingThemeIdentifiers | undefined;
  /**
   * Whether this stack created the theme. A theme it adopted is written
   * back to {@link captured} on delete instead of being deleted.
   */
  created: boolean;
  /** The adopted theme's settings before this stack changed them. */
  captured: Record<string, unknown> | undefined;
}

export type BrandingTheme = Resource<
  "Auth0.BrandingTheme",
  BrandingThemeProps,
  BrandingThemeAttributes,
  never,
  Providers
>;

/**
 * The tenant's Universal Login theme: colors, fonts, borders, page
 * background and widget layout of the login pages. For the logo, favicon
 * and accent color alone, see {@link Branding}.
 *
 * A tenant holds at most one theme. When the tenant has none, the stack
 * creates it and destroying the stack deletes it. A theme that already
 * exists is not the stack's: deploying refuses it unless you pass
 * `--adopt`, and an adopted theme is written back to its settings before
 * the stack changed them when the stack is destroyed, never deleted.
 * Every setting updates in place.
 *
 * @see https://auth0.com/docs/customize/login-pages/universal-login/customize-themes
 *
 * ### Theming the login pages
 * **Example:** A dark theme
 * ```typescript
 * yield* Auth0.BrandingTheme("Theme", {
 *   displayName: "Acme dark",
 *   borders: {
 *     button_border_radius: 8,
 *     button_border_weight: 1,
 *     buttons_style: "rounded",
 *     input_border_radius: 8,
 *     input_border_weight: 1,
 *     inputs_style: "rounded",
 *     show_widget_shadow: true,
 *     widget_border_weight: 0,
 *     widget_corner_radius: 12,
 *   },
 *   colors: {
 *     body_text: "#E6E6E6",
 *     error: "#FF6B6B",
 *     header: "#FFFFFF",
 *     icons: "#A0A0A0",
 *     input_background: "#1E1E1E",
 *     input_border: "#3A3A3A",
 *     input_filled_text: "#FFFFFF",
 *     input_labels_placeholders: "#A0A0A0",
 *     links_focused_components: "#7AA2FF",
 *     primary_button: "#4F7DFF",
 *     primary_button_label: "#FFFFFF",
 *     secondary_button_border: "#3A3A3A",
 *     secondary_button_label: "#E6E6E6",
 *     success: "#3DD68C",
 *     widget_background: "#121212",
 *     widget_border: "#3A3A3A",
 *   },
 *   fonts: {
 *     font_url: "",
 *     reference_text_size: 16,
 *     links_style: "normal",
 *     title: { bold: true, size: 150 },
 *     subtitle: { bold: false, size: 87.5 },
 *     body_text: { bold: false, size: 87.5 },
 *     buttons_text: { bold: false, size: 100 },
 *     input_labels: { bold: false, size: 100 },
 *     links: { bold: true, size: 87.5 },
 *   },
 *   pageBackground: {
 *     background_color: "#000000",
 *     background_image_url: "",
 *     page_layout: "center",
 *   },
 *   widget: {
 *     header_text_alignment: "center",
 *     logo_height: 52,
 *     logo_position: "center",
 *     logo_url: "https://acme.com/logo.png",
 *     social_buttons_layout: "bottom",
 *   },
 * });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const BrandingTheme = Resource<BrandingTheme>("Auth0.BrandingTheme");

type ObservedTheme =
  | auth0.GetBrandingThemeResponseContent
  | auth0.GetBrandingDefaultThemeResponseContent
  | auth0.CreateBrandingThemeResponseContent
  | auth0.UpdateBrandingThemeResponseContent;

const toBody = (props: BrandingThemeProps): ThemeBody => ({
  ...(props.displayName !== undefined ? { displayName: props.displayName } : {}),
  borders: props.borders,
  colors: props.colors,
  fonts: props.fonts,
  page_background: props.pageBackground,
  widget: props.widget,
  ...(props.identifiers !== undefined ? { identifiers: props.identifiers } : {}),
});

/** A theme's settings, without its ID, to write it back later. */
const bodyOf = (theme: ObservedTheme): Record<string, unknown> => {
  const { themeId: _themeId, ...body } = theme as ObservedTheme & Record<string, unknown>;
  return body;
};

const toAttrs = (
  theme: ObservedTheme,
  created: boolean,
  captured: Record<string, unknown> | undefined,
): BrandingThemeAttributes => ({
  themeId: theme.themeId,
  displayName: theme.displayName,
  borders: theme.borders,
  colors: theme.colors,
  fonts: theme.fonts,
  pageBackground: theme.page_background,
  widget: theme.widget,
  identifiers: theme.identifiers,
  created,
  captured,
});

/** The theme with this ID; `undefined` when missing. */
const getTheme = (themeId: string) =>
  auth0
    .getBrandingTheme({ themeId })
    .pipe(
      Effect.catchTag("BrandingThemeNotFound", () =>
        Effect.succeed(undefined as ObservedTheme | undefined),
      ),
    );

/** The tenant's theme; `undefined` when it has none. */
const getDefaultTheme = auth0
  .getDefaultBrandingTheme({})
  .pipe(
    Effect.catchTag("BrandingThemeNotFound", () =>
      Effect.succeed(undefined as ObservedTheme | undefined),
    ),
  );

/** By the ID in state, else the tenant's theme. */
const observe = Effect.fn(function* (themeId: string | undefined) {
  if (themeId !== undefined) {
    const byId = yield* getTheme(themeId);
    if (byId !== undefined) return { theme: byId, byId: true };
  }
  const theme = yield* getDefaultTheme;
  return theme === undefined ? undefined : { theme, byId: false };
});

export const BrandingThemeProvider = () =>
  Provider.succeed(BrandingTheme, {
    stables: ["themeId"],
    // One theme per tenant, and no marker to tell whose it is: nuke never
    // deletes it.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      const found = yield* observe(output?.themeId);
      if (found === undefined) return undefined;
      if (output !== undefined && (found.byId || output.themeId === found.theme.themeId)) {
        return toAttrs(found.theme, output.created, output.captured);
      }
      // A theme the stack has no state for: someone else's, refused unless
      // adopted. Adopting it captures its settings to write back on delete.
      return Unowned(toAttrs(found.theme, false, bodyOf(found.theme)));
    }),

    // Singletons are never listed: nuke never deletes the theme.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const desired = toBody(news);

      // Observe: by the ID in state, else the tenant's theme.
      let theme = (yield* observe(output?.themeId))?.theme;
      let created = output?.created ?? false;
      let captured = output?.captured;

      // Ensure: create when the tenant has none. A tenant holds one theme:
      // a concurrent create answers 409, take the theme that won.
      if (theme === undefined) {
        const made = yield* auth0.createBrandingTheme(desired).pipe(
          Effect.map((createdTheme) => ({ theme: createdTheme as ObservedTheme, fresh: true })),
          Effect.catchTag("BrandingThemeAlreadyExists", (conflict) =>
            getDefaultTheme.pipe(
              Effect.flatMap((found) =>
                found === undefined
                  ? Effect.fail(conflict)
                  : Effect.succeed({ theme: found, fresh: false }),
              ),
            ),
          ),
        );
        theme = made.theme;
        if (made.fresh) {
          created = true;
          captured = undefined;
        } else {
          created = false;
          captured ??= bodyOf(made.theme);
        }
      } else if (output === undefined) {
        // A theme found without state is a pre-existing one: write it back
        // on delete.
        captured ??= bodyOf(theme);
      }

      // Sync: PATCH takes the whole theme; send it when anything differs.
      if (!sameValue(theme, desired)) {
        theme = yield* auth0.updateBrandingTheme({ themeId: theme.themeId, ...desired });
      }
      return toAttrs(theme, created, captured);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.created) {
        // Auth0 answers 404 for a theme that is already gone.
        yield* auth0
          .deleteBrandingTheme({ themeId: output.themeId })
          .pipe(Effect.catchTag("BrandingThemeNotFound", () => Effect.void));
        return;
      }
      // An adopted theme is never deleted: write back its settings from
      // before the stack.
      if (output.captured === undefined) return;
      yield* auth0
        .updateBrandingTheme({
          themeId: output.themeId,
          ...(output.captured as unknown as ThemeBody),
        })
        .pipe(Effect.catchTag("BrandingThemeNotFound", () => Effect.void));
    }),
  });
