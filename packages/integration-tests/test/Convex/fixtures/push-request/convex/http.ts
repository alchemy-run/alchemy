import { httpActionGeneric, httpRouter } from "convex/server";
import { shout } from "./shared/text";

const http = httpRouter();

http.route({
  path: "/ping",
  method: "GET",
  handler: httpActionGeneric(async () => new Response(shout("pong"))),
});

export default http;
