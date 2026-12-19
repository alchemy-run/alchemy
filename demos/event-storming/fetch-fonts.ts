/**
 * Downloads the deck's fonts into public/fonts once, so rendering never
 * touches the network. Run again only when FONTS in src/theme.ts changes.
 *
 *   node fetch-fonts.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FONTS } from "./src/fonts.ts";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "public/fonts");
mkdirSync(dir, { recursive: true });

for (const font of FONTS) {
  const { getInfo } = await import(`@remotion/google-fonts/${font.module}`);
  const urls = getInfo().fonts.normal;
  for (const weight of font.weights) {
    const response = await fetch(urls[weight].latin);
    if (!response.ok) throw new Error(`${font.family} ${weight}: ${response.status}`);
    writeFileSync(
      path.join(dir, `${font.module}-${weight}.woff2`),
      Buffer.from(await response.arrayBuffer()),
    );
    console.log(`saved ${font.module}-${weight}.woff2`);
  }
}
