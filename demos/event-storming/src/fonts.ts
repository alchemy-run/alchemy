/** The fonts the deck uses. fetch-fonts.ts saves each weight to public/fonts. */
export const FONTS = [
  { family: "Inter", module: "Inter", weights: ["400", "500", "600", "700"] },
  { family: "JetBrains Mono", module: "JetBrainsMono", weights: ["400", "500", "700"] },
  { family: "Source Serif 4", module: "SourceSerif4", weights: ["400", "600"] },
  { family: "Caveat", module: "Caveat", weights: ["600", "700"] },
] as const;
