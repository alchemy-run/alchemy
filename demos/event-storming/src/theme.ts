import { continueRender, delayRender, staticFile } from "remotion";
import { FONTS } from "./fonts.ts";

export const VIDEO = { width: 1920, height: 1080, fps: 30 } as const;

/** Alchemy brand colours (website/src/styles/tokens.css, dark mode). */
export const brand = {
  bg: "#14110d",
  bgElevated: "#1d1914",
  panel: "#221e18",
  border: "#3a3327",
  fg: "#faf6ec",
  fgMuted: "#a89572",
  fgDim: "#6f6350",
  moss: "#a3c473",
  ember: "#d8835a",
  gold: "#e3c06a",
  sky: "#8fb8d8",
  red: "#ff7b72",
  violet: "#c3a6e8",
} as const;

/**
 * What each colour means across the whole talk. Construction (the
 * constructor body) is always gold and runtime (the returned methods) is
 * always sky, so the audience learns the two phases by colour.
 */
export type Tone = "construct" | "runtime" | "bad" | "good" | "muted" | "ai" | "domain" | "iac";

export const tone: Record<Tone, string> = {
  construct: brand.gold,
  runtime: brand.sky,
  bad: brand.red,
  good: brand.moss,
  muted: brand.fgMuted,
  ai: brand.violet,
  domain: brand.ember,
  iac: brand.moss,
};

// Fonts are read from public/fonts (see fetch-fonts.ts), never the network.
if (typeof document !== "undefined") {
  for (const font of FONTS) {
    for (const weight of font.weights) {
      const handle = delayRender(`font ${font.module}-${weight}`);
      const face = new FontFace(
        font.family,
        `url(${staticFile(`fonts/${font.module}-${weight}.woff2`)}) format("woff2")`,
        { weight },
      );
      face.load().then((loaded) => {
        document.fonts.add(loaded);
        continueRender(handle);
      });
    }
  }
}

export const sans = "Inter";
export const mono = "JetBrains Mono";
// Quoted: an unquoted family name can't contain a token that starts with a digit.
export const serif = '"Source Serif 4"';
/** Hand-drawn annotations on code. */
export const hand = "Caveat";

/** JetBrains Mono's advance width is 600/1000 em. */
export const CHAR = 0.6;
