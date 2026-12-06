/** A Worker whose outbound requests go to another Worker, and whose events go to a Tail Worker. */
export default {
  async fetch(): Promise<Response> {
    const response = await fetch("https://example.invalid/anything");
    return new Response(await response.text());
  },
};
