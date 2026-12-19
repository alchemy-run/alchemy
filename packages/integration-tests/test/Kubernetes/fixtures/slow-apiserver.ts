import type { RequestListener } from "node:http";
import { createServer } from "node:https";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Ref from "effect/Ref";

/**
 * Self-signed P-256 certificate for `127.0.0.1`, generated once with
 * openssl (10-year validity) and checked in:
 *
 * ```sh
 * openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
 *   -pkeyopt ec_param_enc:named_curve -nodes -keyout key.pem -out cert.pem \
 *   -days 3650 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1"
 * ```
 */
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgd0zaQtgqGnkPyikt
3S80B1w9QcVn6ox8Ys2TokhD6amhRANCAASfOK7Dw8wfwBTyMC3MN0tE1/Nkp+p5
h8lQxiC9lqQF+NSFXxXY5jgfjuPRmkinxDUkEU3jwiZJ3/5jyENjUhmL
-----END PRIVATE KEY-----
`;

const CERT = `-----BEGIN CERTIFICATE-----
MIIBMjCB2KADAgECAgkA3OphDGWVHTcwCgYIKoZIzj0EAwIwFDESMBAGA1UEAwwJ
MTI3LjAuMC4xMB4XDTI2MTIwMzE4NDc1MFoXDTM2MTEzMDE4NDc1MFowFDESMBAG
A1UEAwwJMTI3LjAuMC4xMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEnziuw8PM
H8AU8jAtzDdLRNfzZKfqeYfJUMYgvZakBfjUhV8V2OY4H47j0ZpIp8Q1JBFN48Im
Sd/+Y8hDY1IZi6MTMBEwDwYDVR0RBAgwBocEfwAAATAKBggqhkjOPQQDAgNJADBG
AiEAs+ZSAbEQlGmHewZ/IGVts0I7BqaHjj0PpMK+AOs7XIACIQC/K2do9waWRAOc
XJqf+88mSUmFPiz1ScjnWL8stddnEg==
-----END CERTIFICATE-----
`;

class SlowApiServerError extends Data.TaggedError("SlowApiServerError")<{
  message: string;
}> {}

/**
 * A scoped loopback API endpoint whose raw response can simulate a wire loss
 * after accepting a request, using the same TLS fixture as the slow API.
 */
export const hookWireServer = Effect.fn(function* (respond: RequestListener) {
  const raw = yield* Effect.sync(() => createServer({ key: KEY, cert: CERT }, respond));
  const server = yield* NodeHttpServer.make(() => raw, {
    host: "127.0.0.1",
    port: 0,
    gracefulShutdownTimeout: "1 second",
  });
  if (server.address._tag !== "InetAddressV4") {
    return yield* new SlowApiServerError({ message: "must bind IPv4 loopback" });
  }
  return {
    endpoint: `https://127.0.0.1:${server.address.port}`,
    certificateAuthorityData: Buffer.from(CERT).toString("base64"),
    headers: Effect.succeed({}),
  };
});

/**
 * A local HTTPS server that answers server-side apply like an API server
 * validating a large schema: every PATCH is accepted, but only after
 * `applyDelay`. GETs answer 404 and DELETEs succeed at once.
 *
 * `applies` counts the PATCH requests that arrived, so a test can tell one
 * slow apply from a deadline that cut it off and retried.
 */
export const slowApiServer = Effect.fn(function* (applyDelay: Duration.Input) {
  const applies = yield* Ref.make(0);
  const raw = yield* Effect.sync(() => createServer({ key: KEY, cert: CERT }));
  const server = yield* NodeHttpServer.make(() => raw, {
    host: "127.0.0.1",
    port: 0,
    gracefulShutdownTimeout: "1 second",
  });
  if (server.address._tag !== "InetAddressV4") {
    return yield* new SlowApiServerError({ message: "must bind IPv4 loopback" });
  }
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      if (request.method === "PATCH") {
        yield* Ref.update(applies, (n) => n + 1);
        const object = (yield* request.json) as {
          metadata?: Record<string, unknown>;
        };
        yield* Effect.sleep(applyDelay);
        return yield* HttpServerResponse.json({
          ...object,
          metadata: { ...object.metadata, uid: "slow-apply-uid" },
        });
      }
      if (request.method === "DELETE") {
        return yield* HttpServerResponse.json({ kind: "Status", status: "Success" });
      }
      return yield* HttpServerResponse.json(
        { kind: "Status", status: "Failure", reason: "NotFound", code: 404 },
        { status: 404 },
      );
    }),
  );
  return {
    endpoint: `https://127.0.0.1:${server.address.port}`,
    applies: Ref.get(applies),
  };
});
