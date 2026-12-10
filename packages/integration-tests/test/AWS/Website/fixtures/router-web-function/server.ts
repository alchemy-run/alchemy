// A Web Function behind a Router: a plain Node server that answers every
// path with its greeting and the path it was asked for.
import * as http from "node:http";

const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT ?? "localhost:3000").split(":");

http
  .createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`greeting=${process.env.GREETING ?? "missing"} path=${req.url ?? "/"}`);
  })
  .listen(Number(port), host);
