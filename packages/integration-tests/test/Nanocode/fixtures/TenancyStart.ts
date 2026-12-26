/** Forwards to the runner's private `SessionStart` entrypoint, as a process client does. */
export default {
  fetch: (request: Request, env: { START: { fetch: typeof fetch } }) => env.START.fetch(request),
};
