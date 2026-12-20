/// <reference types="@cloudflare/workers-types" />

/** A public Worker that hands each request to the private PdfPages converter. */
export default {
  fetch: (request: Request, env: { PDF: Fetcher }) => env.PDF.fetch(request),
};
