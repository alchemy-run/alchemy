import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Layer from "effect/Layer";
import { CERTIFICATE, PRIVATE_KEY } from "./certificate.ts";

/** One node that terminates TLS itself, with the suite's certificate. */
export const Pool = WorkerdDocker.SwarmPool("TlsPool", {
  replicas: 1,
  tls: { certificate: CERTIFICATE, privateKey: PRIVATE_KEY },
}).pipe(Layer.provide(WorkerdDocker.VersityBucket("TlsPoolState")));
