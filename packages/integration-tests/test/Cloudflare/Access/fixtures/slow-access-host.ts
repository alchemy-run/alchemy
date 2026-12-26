/// <reference types="@cloudflare/workers-types" />

// Answers like a Cloudflare Access application that admits only service
// tokens (403 naming the application in `cf-access-aud`), but only after a
// delay, like an edge reached over a slow network. `/ready` answers at once so
// the test can wait for the deploy without spending the delay.
export default {
  fetch: async (request: Request) => {
    if (new URL(request.url).pathname === "/ready") return new Response("ready");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return new Response("Forbidden", {
      status: 403,
      headers: { "cf-access-aud": "alchemy-test-slow-access-host" },
    });
  },
};
