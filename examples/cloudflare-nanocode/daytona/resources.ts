import * as Daytona from "@alchemy.run/daytona";
import * as Dockerfile from "@alchemy.run/docker/Dockerfile";
import * as Output from "alchemy/Output";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { storage } from "./cloud.ts";
export const resources = Effect.gen(function* () {
  const image = yield* Daytona.Image("Python", {
    dockerfile: Dockerfile.inline`
      FROM python:3.13-slim-bookworm
      RUN apt-get update && apt-get install -y --no-install-recommends nodejs curl ca-certificates poppler-utils && rm -rf /var/lib/apt/lists/*
      RUN pip install --no-cache-dir PyMuPDF==1.26.5 Pillow==11.3.0
    `,
  });

  const { bucket, token } = yield* storage;
  const host = bucket.accountId.pipe(Output.map((id) => id + ".r2.cloudflarestorage.com"));
  const key = yield* Daytona.Secret("Access", {
    value: token.tokenId.pipe(Output.map((id) => Redacted.make(id))),
    allowedDomains: [host],
  });
  const secret = yield* Daytona.Secret("Secret", {
    value: token.value.pipe(
      Output.mapEffect((v) => sha256(Redacted.value(v)).pipe(Effect.map((x) => Redacted.make(x)))),
    ),
    allowedDomains: [host],
  });
  const volume = yield* Daytona.Volume("Files", {
    type: "bucket",
    bucket: {
      name: bucket.bucketName,
      endpoint: host.pipe(Output.map((h) => "https://" + h)),
      pathStyle: true,
      region: "auto",
      credentials: { accessKeySecret: key.name, secretKeySecret: secret.name },
    },
  });
  return { image, bucket, volume };
});
