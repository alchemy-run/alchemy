import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:brandingtheme", "live"];

/** The tenant's theme, or `undefined` when it has none. */
const defaultTheme = auth0
  .getDefaultBrandingTheme({})
  .pipe(Effect.catchTag("BrandingThemeNotFound", () => Effect.succeed(undefined)));

const props = (displayName: string, primaryButton: string): Auth0.BrandingThemeProps => ({
  displayName,
  borders: {
    button_border_radius: 3,
    button_border_weight: 1,
    buttons_style: "rounded",
    input_border_radius: 3,
    input_border_weight: 1,
    inputs_style: "rounded",
    show_widget_shadow: true,
    widget_border_weight: 0,
    widget_corner_radius: 5,
  },
  colors: {
    body_text: "#1e212a",
    error: "#d03c38",
    header: "#1e212a",
    icons: "#65676e",
    input_background: "#ffffff",
    input_border: "#c9cace",
    input_filled_text: "#000000",
    input_labels_placeholders: "#65676e",
    links_focused_components: "#635dff",
    primary_button: primaryButton,
    primary_button_label: "#ffffff",
    secondary_button_border: "#c9cace",
    secondary_button_label: "#1e212a",
    success: "#13a688",
    widget_background: "#ffffff",
    widget_border: "#c9cace",
  },
  fonts: {
    body_text: { bold: false, size: 87.5 },
    buttons_text: { bold: false, size: 100 },
    font_url: "",
    input_labels: { bold: false, size: 100 },
    links: { bold: true, size: 87.5 },
    links_style: "normal",
    reference_text_size: 16,
    subtitle: { bold: false, size: 87.5 },
    title: { bold: false, size: 150 },
  },
  pageBackground: {
    background_color: "#000000",
    background_image_url: "",
    page_layout: "center",
  },
  widget: {
    header_text_alignment: "center",
    logo_height: 52,
    logo_position: "center",
    logo_url: "",
    social_buttons_layout: "bottom",
  },
});

const asBody = (p: Auth0.BrandingThemeProps): auth0.CreateBrandingThemeRequest => ({
  displayName: p.displayName,
  borders: p.borders,
  colors: p.colors,
  fonts: p.fonts,
  page_background: p.pageBackground,
  widget: p.widget,
});

test.provider(
  "create the tenant's theme, update it, and delete it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      expect(yield* defaultTheme).toBeUndefined();

      const first = yield* stack.deploy(
        Auth0.BrandingTheme("Theme", props("Alchemy test", "#635dff")),
      );
      expect(first.created).toBe(true);
      expect(first.displayName).toEqual("Alchemy test");
      const fetched = yield* auth0.getBrandingTheme({ themeId: first.themeId });
      expect(fetched.displayName).toEqual("Alchemy test");
      expect(fetched.colors.primary_button).toEqual("#635dff");

      // Update in place.
      const second = yield* stack.deploy(
        Auth0.BrandingTheme("Theme", props("Alchemy test 2", "#ff5500")),
      );
      expect(second.themeId).toEqual(first.themeId);
      expect(second.colors.primary_button).toEqual("#ff5500");
      const refetched = yield* auth0.getBrandingTheme({ themeId: first.themeId });
      expect(refetched.displayName).toEqual("Alchemy test 2");
      expect(refetched.colors.primary_button).toEqual("#ff5500");

      const provider = yield* Provider.findProvider(Auth0.BrandingTheme);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* defaultTheme).toBeUndefined();
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider(
  "refuse a theme the stack didn't create, adopt it, and write it back on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      expect(yield* defaultTheme).toBeUndefined();
      // Someone else's theme, created out of band.
      const foreign = yield* auth0.createBrandingTheme(asBody(props("Foreign", "#123456")));

      const program = (allowAdoption: boolean) =>
        Auth0.BrandingTheme("Theme", props("Adopted", "#abcdef")).pipe(adopt(allowAdoption));

      const denied = yield* Effect.result(stack.deploy(program(false)));
      expect(Result.isFailure(denied)).toBe(true);
      if (Result.isFailure(denied)) expect(denied.failure).toBeInstanceOf(OwnedBySomeoneElse);
      expect((yield* auth0.getBrandingTheme({ themeId: foreign.themeId })).displayName).toEqual(
        "Foreign",
      );

      const adopted = yield* stack.deploy(program(true));
      expect(adopted.themeId).toEqual(foreign.themeId);
      expect(adopted.created).toBe(false);
      const changed = yield* auth0.getBrandingTheme({ themeId: foreign.themeId });
      expect(changed.displayName).toEqual("Adopted");
      expect(changed.colors.primary_button).toEqual("#abcdef");

      // Destroy writes the foreign theme back instead of deleting it.
      yield* stack.destroy();
      const restored = yield* auth0.getBrandingTheme({ themeId: foreign.themeId });
      expect(restored.displayName).toEqual("Foreign");
      expect(restored.colors.primary_button).toEqual("#123456");

      // The test's own out-of-band theme.
      yield* auth0.deleteBrandingTheme({ themeId: foreign.themeId });
      expect(yield* defaultTheme).toBeUndefined();
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
