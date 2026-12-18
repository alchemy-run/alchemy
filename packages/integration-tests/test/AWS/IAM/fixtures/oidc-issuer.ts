// A minimal OpenID Connect issuer on a Lambda function URL. IAM reads an
// issuer's discovery document when a provider declares no thumbprints, so a
// test that leaves `thumbprintList` out needs an issuer that serves one.
export default async (event: { rawPath?: string; requestContext: { domainName: string } }) => {
  const issuer = `https://${event.requestContext.domainName}`;
  const body =
    event.rawPath === "/jwks"
      ? { keys: [] }
      : {
          issuer,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["id_token"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
        };
  return {
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
};
