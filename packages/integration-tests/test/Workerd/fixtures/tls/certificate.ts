import * as Redacted from "effect/Redacted";

/**
 * A self-signed certificate for `localhost`, generated once for this suite
 * and valid for a hundred years. Its key protects nothing.
 */
export const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBPzCB5aADAgECAgkAl4G3XTewN/owCgYIKoZIzj0EAwIwFDESMBAGA1UEAwwJ
bG9jYWxob3N0MCAXDTI2MTIwNDA3NDA1MFoYDzIxMjYxMTEwMDc0MDUwWjAUMRIw
EAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASo3MJA
AKQO5zO6dtq+Ol2xFjcD7S+0Qpfrn+TEZoz118ZgBJ4BHQDKTYEf3h4BDpLcZZFN
rIfp1qjAdcgCz6SQox4wHDAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwCgYI
KoZIzj0EAwIDSQAwRgIhAOtWKpdAbUY+8tEDcCma7S6bHJy0Q+9V6GKEotCp5jWf
AiEAn6ishP1PjRoVJS1zgP7wVY5ygion3vrLpRJej5kQ3FY=
-----END CERTIFICATE-----
`;

export const PRIVATE_KEY = Redacted.make(`-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgQKkIFkTIY/zvGDNk
7uw+bWC8EqNsNR72HQRpEAImg9WhRANCAASo3MJAAKQO5zO6dtq+Ol2xFjcD7S+0
Qpfrn+TEZoz118ZgBJ4BHQDKTYEf3h4BDpLcZZFNrIfp1qjAdcgCz6SQ
-----END PRIVATE KEY-----
`);
