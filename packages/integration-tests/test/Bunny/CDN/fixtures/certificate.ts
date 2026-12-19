import * as Redacted from "effect/Redacted";

// A self-signed wildcard certificate for `*.alchemy-bunny.test`, generated
// once (P-256, valid 100 years) for the custom certificate tests. `.test` is a
// reserved TLD, so the key protects nothing.
export const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBljCCATugAwIBAgIUV7wDTEmC5WeAbd7q78arVx/baKkwCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUKi5hbGNoZW15LWJ1bm55LnRlc3QwIBcNMjYxMjE5MTMzNDEx
WhgPMjEyNjExMjUxMzM0MTFaMB8xHTAbBgNVBAMMFCouYWxjaGVteS1idW5ueS50
ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEIbY8IKzqOZca9wnv8typw59U
NQFQRegJHeFPvutOSm5L9XjyfrKASV2+0nRpbpTlISq5ncUW+5tnPv/GyFFF+aNT
MFEwHQYDVR0OBBYEFFQmlxd+jhWDxGgTzjPu7lssCQCYMA8GA1UdEwEB/wQFMAMB
Af8wHwYDVR0RBBgwFoIUKi5hbGNoZW15LWJ1bm55LnRlc3QwCgYIKoZIzj0EAwID
SQAwRgIhANKy6P6u7GoSJEI3FTle6K9aiwC77wf/4DQAqFn/DXWiAiEA/yXINCGF
ZOfFCaEqBzDHeWiT65HAwxM22wfZztj+2Ls=
-----END CERTIFICATE-----
`;

export const PRIVATE_KEY = Redacted.make(`-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgztkI1gomIKFVJ1b8
ZGucjFK0wwh05AwujNxWFFt3MwehRANCAAQhtjwgrOo5lxr3Ce/y3KnDn1Q1AVBF
6Akd4U++605Kbkv1ePJ+soBJXb7SdGlulOUhKrmdxRb7m2c+/8bIUUX5
-----END PRIVATE KEY-----
`);
