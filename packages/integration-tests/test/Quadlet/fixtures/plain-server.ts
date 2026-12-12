import * as Http from "node:http";

// A program with no Alchemy in it: a container declared without an implementation bundles it as it is.
// oxlint-disable-next-line effecttsgo/process-env-in-effect -- a plain program, not Effect code
const port = Number(process.env.PORT ?? 3000);

Http.createServer((_request, response) => {
  response.end("plain");
}).listen(port);
