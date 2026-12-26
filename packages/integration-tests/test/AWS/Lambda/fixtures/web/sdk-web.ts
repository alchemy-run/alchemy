// A Web Function that imports the AWS SDK. Its runtime has no copy of the
// SDK, so the import only loads if the bundle carries it (#3753).
import * as http from "node:http";
import { SQSClient } from "@aws-sdk/client-sqs";

const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT ?? "localhost:3000").split(":");

http
  .createServer((_req, res) => {
    const client = new SQSClient({ region: process.env.AWS_REGION ?? "us-east-1" });
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`sdk=${typeof client.send}`);
  })
  .listen(Number(port), host);
