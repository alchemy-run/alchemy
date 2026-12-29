import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
/**
 * Renders one PNG per slide to out/stills/, and writes out/TALK.md (the
 * slide titles and speaker notes, in order) and out/index.html (a contact
 * sheet with the notes under each slide).
 *
 *   node render-stills.ts            # every slide
 *   node render-stills.ts leak hook  # only slides whose id contains one of these
 */
import { bundle } from "@remotion/bundler";
import { getCompositions, renderStill } from "@remotion/renderer";

const root = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(root, "out");
const stills = path.join(out, "stills");
mkdirSync(stills, { recursive: true });

// Headings and notes travel as each composition's props, so slides.tsx stays the one source.
const serveUrl = await bundle({
  entryPoint: path.join(root, "src/index.ts"),
  publicDir: path.join(root, "public"),
});
const filters = process.argv.slice(2);
const compositions = await getCompositions(serveUrl);
const ids = compositions.map((composition) => ({
  composition,
  id: composition.id,
  s: composition.props as { heading: string; notes: string; build: string },
}));
for (const { id, composition } of ids) {
  if (filters.length && !filters.some((f) => id.includes(f))) continue;
  // Google Fonts sometimes stalls on the first frame; give it time and one more go.
  for (let attempt = 1; ; attempt++) {
    try {
      await renderStill({
        composition,
        serveUrl,
        output: path.join(stills, `${id}.png`),
        timeoutInMilliseconds: 90_000,
      });
      break;
    } catch (error) {
      if (attempt === 3) throw error;
      console.log(`retrying ${id}`);
    }
  }
  console.log(`rendered ${id}`);
}

const md = [
  "# Declare it. Verify it. Deploy it.: slides and speaker notes",
  "",
  ...ids.flatMap(({ s, id }) => [
    `## ${id.slice(1, 3)}. ${s.heading}`,
    "",
    `![](stills/${id}.png)`,
    "",
    s.notes,
    "",
    ...(s.build ? [`> **Build:** ${s.build}`, ""] : []),
  ]),
].join("\n");
writeFileSync(path.join(out, "TALK.md"), md);

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Declare it. Verify it. Deploy it. slides</title>
<style>body{background:#14110d;color:#faf6ec;font:16px/1.5 Inter,system-ui,sans-serif;margin:0;padding:24px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(560px,1fr));gap:28px}
figure{margin:0}img{width:100%;border:1px solid #3a3327;border-radius:8px;display:block}
h3{margin:10px 0 4px;font-size:16px}p{margin:0;color:#a89572;font-size:14px}</style></head><body>
<div class="grid">${ids
  .map(
    ({ s, id }) =>
      `<figure><img src="stills/${id}.png"><h3>${id.slice(1, 3)}. ${esc(s.heading)}</h3><p>${esc(s.notes)}</p></figure>`,
  )
  .join("")}</div></body></html>`;
writeFileSync(path.join(out, "index.html"), html);
console.log(`wrote ${path.join(out, "TALK.md")}`);
