// A middleware Edge Script: the default export holds the hooks it implements.
export default {
  async onOriginResponse(context: { request: Request; response: Response }): Promise<Response> {
    context.response.headers.set("x-alchemy-middleware", "on");
    return context.response;
  },
};
