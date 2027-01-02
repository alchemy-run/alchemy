/**
 * Public keys and a self-signed certificate for the ClientCredential tests,
 * generated once with openssl (RSA 2048) and checked in. Only the public
 * halves: Auth0 stores no private key and the tests sign nothing.
 */

/** An RSA public key (SPKI). Its JWK thumbprint (RFC 7638) is {@link PUBLIC_KEY_1_KID}. */
export const PUBLIC_KEY_1 = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAl08K3a86IH1YfWmzshZ0
ZS2kojU/tl5w0lVRJwIyJDx+gNOLNm1T3/aZKKKYTep/vAF1WdAQZRsVIitLg64t
jrc/u8UaoWFYI0XO5kLnhWjwVDesWUuMngCT2+hm88bO3vAOAohpF/ByetageAeo
8UdcyecQ3fPsIF9FB9e/8yCVLj5qE+Y6/kw3SAlONXEIzpE9Cc9iEGpheqOmf8ZZ
t4HmcA1vGoP4qmI6syAfxEFbBag85HMdIhPKo3IherYmLc+KV2X8sKVNrfhzQ0TM
pbGRRllgf6uNcmfmV14+4N5KQ8PPfCJGUTKTzkjkH2l2itEOGItRaqSa1bTdAwXu
vQIDAQAB
-----END PUBLIC KEY-----`;

/** The key ID Auth0 derives for {@link PUBLIC_KEY_1}: its JWK thumbprint. */
export const PUBLIC_KEY_1_KID = "hLXUtxd3KRJE3ZaxaCA1KBAAR4-Tgr9i-kwpkOCtyLc";

/** A second RSA public key (SPKI), the key of {@link CERTIFICATE}. */
export const PUBLIC_KEY_2 = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAw2uHUnDIkwhH5I3OSutV
5EEqsMzMcZcf9RKC5jls8aePB5Velm3H6hlaRZ91cyha2SNt6kCcjSapDlfDaZyy
Ftt7Y+i7VIJiARX8QIqOck26cmoOtQgwodeeMYl1lG9YQPAGgUEHL+5WZnyYQg6Q
fBy9pAOSMAb6tCR0TP8YpwmU+lirqQ83NGEr4PmfyxhpB7JDz6n0GNJpUf+BRhob
P6rU3mFNKVCskkZmWML/ny+nDrElx+lEyzuZTW3MaL5DVK3LQXKvJjezpIIg4mjv
Wn1OUq7CZ3qJ6OSUcHBmFs8gjC6pqtvVh0GENK3LnCssDrt0R8Zs7e0tnzrtQyNf
+wIDAQAB
-----END PUBLIC KEY-----`;

/**
 * A self-signed X.509 certificate for {@link PUBLIC_KEY_2}, subject
 * `CN=alchemy-auth0-test-credential`, valid until 2126-11-17T21:00:39Z.
 */
export const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIDMzCCAhugAwIBAgIUS9wQeNOmqXMlk+DzA8r5dnLZxawwDQYJKoZIhvcNAQEL
BQAwKDEmMCQGA1UEAwwdYWxjaGVteS1hdXRoMC10ZXN0LWNyZWRlbnRpYWwwIBcN
MjYxMjExMjEwMDM5WhgPMjEyNjExMTcyMTAwMzlaMCgxJjAkBgNVBAMMHWFsY2hl
bXktYXV0aDAtdGVzdC1jcmVkZW50aWFsMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A
MIIBCgKCAQEAw2uHUnDIkwhH5I3OSutV5EEqsMzMcZcf9RKC5jls8aePB5Velm3H
6hlaRZ91cyha2SNt6kCcjSapDlfDaZyyFtt7Y+i7VIJiARX8QIqOck26cmoOtQgw
odeeMYl1lG9YQPAGgUEHL+5WZnyYQg6QfBy9pAOSMAb6tCR0TP8YpwmU+lirqQ83
NGEr4PmfyxhpB7JDz6n0GNJpUf+BRhobP6rU3mFNKVCskkZmWML/ny+nDrElx+lE
yzuZTW3MaL5DVK3LQXKvJjezpIIg4mjvWn1OUq7CZ3qJ6OSUcHBmFs8gjC6pqtvV
h0GENK3LnCssDrt0R8Zs7e0tnzrtQyNf+wIDAQABo1MwUTAdBgNVHQ4EFgQUzzgb
ReKpHIkX93OSPqKrKDABpNUwHwYDVR0jBBgwFoAUzzgbReKpHIkX93OSPqKrKDAB
pNUwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAG+rW9CyX1GPV
Sh5n7R2R4mO89KLSd+KxNC+h1a4DteAMzxWR53NI9W0Zp2crFh8tYaY4lEG/9Z1w
m+Ak7bhiM/UjG+I2g1w5bLIm8s52KmJeWSOalSz9cvuFM+1QpN1M70/pnQCZW+bv
XKcuVvHOR+2M07c8uSaSHkeUh8RDfTl/xlShP/fopklJ+tWUBglNa9+XN6P4adBd
bVNbSQSULd1kWaNQe2tY3a/Mvf1oiM7XBjm5KN7jMbdpOiyBacx2Nl+za/SwCoHo
PsP1AQi4y+s2oBm5lDHlSTNWsddUFCPpe1liw4iqKQjK3SlJG4dZN0whvt9KPFPk
CqiAYUX6yw==
-----END CERTIFICATE-----`;

/** The certificate's Subject DN. */
export const CERTIFICATE_SUBJECT_DN = "CN=alchemy-auth0-test-credential";

/** When {@link CERTIFICATE} expires, as Auth0 reports it. */
export const CERTIFICATE_EXPIRES_AT = "2126-11-17T21:00:39.000Z";

/** SHA-256 thumbprint of {@link CERTIFICATE} (base64url), as Auth0 reports it. */
export const CERTIFICATE_THUMBPRINT = "Ku0xhtVEsPzU8NW8AL9FgjV0TNcQvx-EgasWFhn-V3g";
