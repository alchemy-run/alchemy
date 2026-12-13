/**
 * Serves the talk as a deck you step through with the arrow keys.
 *
 *   bun present.ts            # http://localhost:4173
 *   PORT=5000 bun present.ts
 *
 * Right, space or page down: the next step. Left or page up: the one before.
 * Up and down: a whole slide. F: full screen. N: speaker notes. Home, End.
 * The address keeps your place (#12.3 is slide 12, step 3), so a reload stays put.
 */
import path from "node:path";
import deck from "./present/index.html";

const publicDir = path.join(import.meta.dir, "public");

const server = Bun.serve({
  port: Number(process.env.PORT ?? 4173),
  routes: { "/": deck },
  development: process.env.NODE_ENV !== "production",
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/static/")) {
      const file = Bun.file(path.join(publicDir, pathname.slice("/static/".length)));
      if (file.name?.startsWith(publicDir) && (await file.exists())) return new Response(file);
    }
    return new Response("Not found", { status: 404 });
  },
});

console.log(`The deck is at ${server.url}`);
