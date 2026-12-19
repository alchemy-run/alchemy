import { defineConfig } from "vocs/config";

export default defineConfig({
  title: "Alchemy with Vocs",
  description: "A Vocs documentation site deployed to bunny.net",
  // bunny.net serves the site as static files: every page is prerendered.
  renderStrategy: "full-static",
  sidebar: [
    { text: "Home", link: "/" },
    { text: "Guide", link: "/guide" },
    { text: "Counter", link: "/counter" },
  ],
});
