/// <reference types="@cloudflare/workers-types" />

/**
 * A public Worker that hands each request to the private PdfPages converter. With `?bytes=` it
 * makes the body itself: a client's own upload can be reset when it is refused before it is read.
 */
export default {
  fetch: (request: Request, env: { PDF: Fetcher }) => {
    const bytes = new URL(request.url).searchParams.get("bytes");
    return bytes === null
      ? env.PDF.fetch(request)
      : env.PDF.fetch(request.url, { method: "POST", body: new Uint8Array(Number(bytes)) });
  },
};
