// A hand-written `http.ts`: the default export is Convex's `HttpRouter`.
import { httpActionGeneric, httpRouter, makeFunctionReference } from "convex/server";
import { servedHttp } from "./served.ts";

const list = makeFunctionReference<"query", { topic: string }, Array<string>>("notes:list");

const http = httpRouter();

http.route({
  pathPrefix: "/notes/",
  method: "GET",
  handler: httpActionGeneric(async (ctx, request) => {
    const topic = new URL(request.url).pathname.slice("/notes/".length);
    return Response.json(await ctx.runQuery(list, { topic }));
  }),
});

export default http;

export const NotesHttp = servedHttp(import.meta.url, http);
