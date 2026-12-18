export const denyNetwork = () =>
  Object.assign(async () => new Response("Workspace network access is disabled", { status: 403 }), {
    preconnect() {},
  });
