/** An outbound Worker: every `fetch` of the Workers that name it comes here. */
export default {
  async fetch(request: Request): Promise<Response> {
    return new Response(`egress saw ${new URL(request.url).host}`);
  },
};
