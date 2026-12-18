// Generated once by `fly tokens attenuate` (flyctl v0.5.38): each expected value
// is the macaroon flyctl printed for BASE and the caveats, as
// `FLY_API_TOKEN="FlyV1 fm2_$BASE" fly tokens attenuate --file caveats.json`.
// Stored without their `fm2_` labels so they don't read as live tokens.
import { type Caveat } from "@alchemy.run/fly/Macaroon";

/** A permission macaroon signed with a throwaway key. */
export const BASE =
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkMQgEY/cBXfHyTMq7ULRZXzbqlOZiCXTxrzLSnMz9T++okY=";

export const VECTORS: ReadonlyArray<readonly [name: string, caveats: Caveat[], expected: string]> =
  [
    [
      "app id 0",
      [{ type: "Apps", apps: new Map([[0, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgQAfxCCqflKgQiXdKBpbO6+79hVihfETDv4iCIodBOv1nMdYsQ==",
    ],
    [
      "app id 1",
      [{ type: "Apps", apps: new Map([[1, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgQEfxCBnsa/sD+fOyW+DIJi8TVCCeSDFPEfnBr/e0R3kLC5bBQ==",
    ],
    [
      "app id 127",
      [{ type: "Apps", apps: new Map([[127, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgX8fxCC0u/2ZxaXXzZH6eHGM2m2j0WUSJ299iWEzie8/Ye7lrA==",
    ],
    [
      "app id 128",
      [{ type: "Apps", apps: new Map([[128, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgcyAH8Qg7mxACq+fIdnGndBqdogFc+fuQBoA71BNDRTVYf9s0J0=",
    ],
    [
      "app id 255",
      [{ type: "Apps", apps: new Map([[255, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgcz/H8QgVrHd61o/fl2UA78ikk+QF6kYigmrMdLc6Sef9vj44MY=",
    ],
    [
      "app id 256",
      [{ type: "Apps", apps: new Map([[256, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgc0BAB/EIKq8ETleV14y7x2aBc14vPWCdM0N3FQ32N0gUic0rQRh",
    ],
    [
      "app id 65535",
      [{ type: "Apps", apps: new Map([[65535, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgc3//x/EIACHmWANU7B/atoNyc4i4S0tvPTNtK6gGi2cVokPRFNY",
    ],
    [
      "app id 65536",
      [{ type: "Apps", apps: new Map([[65536, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgc4AAQAAH8Qgg2aY0eOxZWe5TnZmKOi9hf0VUlz9kFlLUxdjDBz93Kc=",
    ],
    [
      "app id 4294967295",
      [{ type: "Apps", apps: new Map([[4294967295, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgc7/////H8Qg4O5kAI/5q6y+N1q7683mCak2YNu4Qg5tVVdDB8nlQK0=",
    ],
    [
      "app id 4294967296",
      [{ type: "Apps", apps: new Map([[4294967296, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgc8AAAABAAAAAB/EIKsZDfcrliERf5jPWVncq4mDHJf2r46fv2E+WCv/VQHN",
    ],
    [
      "app id 9007199254740991",
      [{ type: "Apps", apps: new Map([[9007199254740991, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgc8AH////////x/EIBZ9KWBsEKTnqC9/U0bWJfVNBmUuvMNZkc1m5zkb06Dm",
    ],
    [
      "actions 0 (none)",
      [{ type: "Apps", apps: new Map([[42, 0]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoAxCBWPRnAwb5QDPGpzt4Ek2jbytqqdlJzeq3nsucUk00Syw==",
    ],
    [
      "actions 1 (r)",
      [{ type: "Apps", apps: new Map([[42, 1]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoBxCBbHVM/6S2WVcuIupzTEc77ZduqkXxJdvjdMMtQJwWOWg==",
    ],
    [
      "actions 2 (w)",
      [{ type: "Apps", apps: new Map([[42, 2]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoCxCCf0m6oQ1xvr1XcZMBDPHtschFAsn3D2muVVGXHm+e1sg==",
    ],
    [
      "actions 3 (rw)",
      [{ type: "Apps", apps: new Map([[42, 3]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoDxCCoaVFnabvZaU4i7F1Rgljp8t5QM2VD4MTv2I8N20vQ3A==",
    ],
    [
      "actions 4 (c)",
      [{ type: "Apps", apps: new Map([[42, 4]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoExCAj/T+hwAe8CjEdR+JjUBSoMK+ZbihsAuVFhpmi5kgXKg==",
    ],
    [
      "actions 5 (rc)",
      [{ type: "Apps", apps: new Map([[42, 5]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoFxCDO/ceYtypObd4g+Cl4VRuGR58oNFZ5D2XwMkyTeivfoA==",
    ],
    [
      "actions 6 (wc)",
      [{ type: "Apps", apps: new Map([[42, 6]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoGxCCClHXt8W873pUZ5Rf7Wc74fDC+uGv3Im8EuoAUzzIDgQ==",
    ],
    [
      "actions 7 (rwc)",
      [{ type: "Apps", apps: new Map([[42, 7]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoHxCCo1xCx1FSZUdKHIhV7R2pG3Caa7Ejelk7oqvsRl45R7g==",
    ],
    [
      "actions 8 (d)",
      [{ type: "Apps", apps: new Map([[42, 8]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoIxCBBH//aIehpxGTnotaDvKPmajW+tMGfUuT6WZuVS9chOA==",
    ],
    [
      "actions 9 (rd)",
      [{ type: "Apps", apps: new Map([[42, 9]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoJxCA9k9SC78bY5hF8tiReB1L4zUi3N4AlVrb+UvP0IvXgdw==",
    ],
    [
      "actions 10 (wd)",
      [{ type: "Apps", apps: new Map([[42, 10]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoKxCCqYSo6UCNfnQ3Jithd+OvbuGb79Abya30QK/eKRJwsIg==",
    ],
    [
      "actions 11 (rwd)",
      [{ type: "Apps", apps: new Map([[42, 11]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoLxCBqsJwayfRt4NAwOUW5xZXPt8Qo45Xmv0zVnE17kzoMLw==",
    ],
    [
      "actions 12 (cd)",
      [{ type: "Apps", apps: new Map([[42, 12]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoMxCBYhyWglw/IDo34yo7yxEJbYhSE88IlKf2a79MSxR0CTg==",
    ],
    [
      "actions 13 (rcd)",
      [{ type: "Apps", apps: new Map([[42, 13]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoNxCBJ7xrjFXM7xFukynDzHkNVZEQlQw+HobQ9//YzlXeyKA==",
    ],
    [
      "actions 14 (wcd)",
      [{ type: "Apps", apps: new Map([[42, 14]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoOxCAdkeHRO+JOaEAPcDqKB8hEPqlN3H600G6nCPZCs8HeMw==",
    ],
    [
      "actions 15 (rwcd)",
      [{ type: "Apps", apps: new Map([[42, 15]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoPxCA1iPvSwQSCIjTJ/YHrI32VWN9nZ6G48ZWcxzM7h2kVig==",
    ],
    [
      "actions 16 (C)",
      [{ type: "Apps", apps: new Map([[42, 16]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoQxCAsPBCZuyBk2WRQjaH4eCOnmNtHULeMO7lcJRHRFPj/ew==",
    ],
    [
      "actions 17 (rC)",
      [{ type: "Apps", apps: new Map([[42, 17]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoRxCA6SgWEDARW97G3If31u1ll3lKNC652N3Dei5RXT0I46A==",
    ],
    [
      "actions 18 (wC)",
      [{ type: "Apps", apps: new Map([[42, 18]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoSxCBfwQm4jPTdVrm7Dzq7MopixyKPz0pjSltJqaofzuxX4A==",
    ],
    [
      "actions 19 (rwC)",
      [{ type: "Apps", apps: new Map([[42, 19]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoTxCDjetrFo3J6YF5zVxxpOtnEr+B00LXlv2H9nzBtsuN/jA==",
    ],
    [
      "actions 20 (cC)",
      [{ type: "Apps", apps: new Map([[42, 20]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoUxCCiNcLQNtkAOqRnJVfyFZWtUY8ZGquRehUQ8nbwC1gA/A==",
    ],
    [
      "actions 21 (rcC)",
      [{ type: "Apps", apps: new Map([[42, 21]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoVxCCGcRdFhSWbhdbGXQkIV6rxf4GRz7pWxNoPlPif6kf4pQ==",
    ],
    [
      "actions 22 (wcC)",
      [{ type: "Apps", apps: new Map([[42, 22]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoWxCC+wM7nofS79pOdZUU3YNSNd1sFYAUfA00vyzn6wkcsRw==",
    ],
    [
      "actions 23 (rwcC)",
      [{ type: "Apps", apps: new Map([[42, 23]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoXxCBF7qprA1WYvIgin5xUy4NOFxOnyfgOC8LlmNu5ZjvFyg==",
    ],
    [
      "actions 24 (dC)",
      [{ type: "Apps", apps: new Map([[42, 24]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoYxCAcJBsfbP9dVJw5mmLXa/OKYyMvEeaEZx123A2A8Gu1ZQ==",
    ],
    [
      "actions 25 (rdC)",
      [{ type: "Apps", apps: new Map([[42, 25]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoZxCAbcUtvEycFPTnDWBxfzHoyhHe1+xltAyLb6I8ZpUVoqQ==",
    ],
    [
      "actions 26 (wdC)",
      [{ type: "Apps", apps: new Map([[42, 26]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoaxCCP9pMnFJsXbQsVlnNwu79UmDMDsXmxN6rNG29KFeoIlQ==",
    ],
    [
      "actions 27 (rwdC)",
      [{ type: "Apps", apps: new Map([[42, 27]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSobxCA/N21/w7LRsHz8fY50S10B1/P2qniQl4NldE648QIj0Q==",
    ],
    [
      "actions 28 (cdC)",
      [{ type: "Apps", apps: new Map([[42, 28]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSocxCC6C7D2mJT5vnxJZyADX2AoRr0DGrAqA406yEy15/3YMw==",
    ],
    [
      "actions 29 (rcdC)",
      [{ type: "Apps", apps: new Map([[42, 29]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSodxCBeneo4nuzJnN8yTrOl6Hro1w4SimXRJcttVmCtxqxvzg==",
    ],
    [
      "actions 30 (wcdC)",
      [{ type: "Apps", apps: new Map([[42, 30]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSoexCBuabf0V3cNtvwM6ui8iftvVaFJzbMsI1GlP7wmYF7QoQ==",
    ],
    [
      "actions 31 (rwcdC)",
      [{ type: "Apps", apps: new Map([[42, 31]]) }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgSofxCBEOjTCQvXlUC5FrBel67RruuLmqxECdnHlLkZOEpbWKQ==",
    ],
    [
      "window 0..1",
      [{ type: "ValidityWindow", notBefore: 0, notAfter: 1 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSAAHEIIFKM4y/86no/Z9+Cp80ohrwIPD2No3nm1AA4qll98pk",
    ],
    [
      "window 1..127",
      [{ type: "ValidityWindow", notBefore: 1, notAfter: 127 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSAX/EIOGAj8dsspQdm1IaRrwcG9jI2uu5koX5KFYE6KYtt71U",
    ],
    [
      "window 127..128",
      [{ type: "ValidityWindow", notBefore: 127, notAfter: 128 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSf8yAxCBLFxiqWE5c/OPRVMc2117n+PfTAGVyOUtGjBiJSuI82A==",
    ],
    [
      "window 128..255",
      [{ type: "ValidityWindow", notBefore: 128, notAfter: 255 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSzIDM/8Qgj4jX/+LKZ9lV2RUorzlAQE7HdEToHFkRzKoQOtqipy0=",
    ],
    [
      "window 255..256",
      [{ type: "ValidityWindow", notBefore: 255, notAfter: 256 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSzP/NAQDEIMO7r6IDlnALZGWw9FzzZ6+ZNLGU7zc2DOgPlbZxFlsd",
    ],
    [
      "window 256..65535",
      [{ type: "ValidityWindow", notBefore: 256, notAfter: 65535 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSzQEAzf//xCD4bdWqZ/MOks4PR8Yp1h51e9AJOuKEEWbsZV5EouJ7qA==",
    ],
    [
      "window 65535..65536",
      [{ type: "ValidityWindow", notBefore: 65535, notAfter: 65536 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSzf//zgABAADEIBQhavPk3ARQkET9AGUZgWQDcMZx0SGJFLMhopHSLd/u",
    ],
    [
      "window 65536..4294967295",
      [{ type: "ValidityWindow", notBefore: 65536, notAfter: 4294967295 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSzgABAADO/////8QgZzjNcrl7mtH4vdfvuwXnKPU+NnYB96mbOcY43tnJoX4=",
    ],
    [
      "window 4294967295..4294967296",
      [{ type: "ValidityWindow", notBefore: 4294967295, notAfter: 4294967296 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSzv/////PAAAAAQAAAADEIPNyRfBZoLLnKiC1AawnhJLv97tRc2PGCHYZLKALeP4E",
    ],
    [
      "window 4294967296..9007199254740991",
      [{ type: "ValidityWindow", notBefore: 4294967296, notAfter: 9007199254740991 }],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgSSzwAAAAEAAAAAzwAf////////xCDaPmkP5rQZuJjQj0akgwowPdM1qIBTJ0TabjCC+uwchw==",
    ],
    [
      "15 apps",
      [
        {
          type: "Apps",
          apps: new Map([
            [1000, 1],
            [8919, 2],
            [16838, 3],
            [24757, 4],
            [32676, 5],
            [40595, 6],
            [48514, 7],
            [56433, 8],
            [64352, 9],
            [72271, 10],
            [80190, 11],
            [88109, 12],
            [96028, 13],
            [103947, 14],
            [111866, 15],
          ]),
        },
      ],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORj80D6AHNItcCzUHGA81gtQTNf6QFzZ6TBs29ggfN3HEIzftgCc4AARpPCs4AATk+C84AAVgtDM4AAXccDc4AAZYLDs4AAbT6D8QgHtJtpJwkwHTJrhV2AOG/eGOZvQN3hstpl53iDSy1mAY=",
    ],
    [
      "16 apps",
      [
        {
          type: "Apps",
          apps: new Map([
            [1000, 1],
            [8919, 2],
            [16838, 3],
            [24757, 4],
            [32676, 5],
            [40595, 6],
            [48514, 7],
            [56433, 8],
            [64352, 9],
            [72271, 10],
            [80190, 11],
            [88109, 12],
            [96028, 13],
            [103947, 14],
            [111866, 15],
            [119785, 16],
          ]),
        },
      ],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgOR3gAQzQPoAc0i1wLNQcYDzWC1BM1/pAXNnpMGzb2CB83ccQjN+2AJzgABGk8KzgABOT4LzgABWC0MzgABdxwNzgABlgsOzgABtPoPzgAB0+kQxCB59LRxG3cJVwWHzkfbnt6oCZckygEDTmmHqtW3DzAbHQ==",
    ],
    [
      "17 apps",
      [
        {
          type: "Apps",
          apps: new Map([
            [1000, 1],
            [8919, 2],
            [16838, 3],
            [24757, 4],
            [32676, 5],
            [40595, 6],
            [48514, 7],
            [56433, 8],
            [64352, 9],
            [72271, 10],
            [80190, 11],
            [88109, 12],
            [96028, 13],
            [103947, 14],
            [111866, 15],
            [119785, 16],
            [127704, 17],
          ]),
        },
      ],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgOR3gARzQPoAc0i1wLNQcYDzWC1BM1/pAXNnpMGzb2CB83ccQjN+2AJzgABGk8KzgABOT4LzgABWC0MzgABdxwNzgABlgsOzgABtPoPzgAB0+kQzgAB8tgRxCCrI6L0Sy3c0CpC1Pm9ZpvB5s+PNpMcDnBLDayeXCMbxw==",
    ],
    [
      "apps listed out of order",
      [
        {
          type: "Apps",
          apps: new Map([
            [300, 1],
            [5, 2],
            [70000, 4],
          ]),
        },
      ],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgwUCzQEsAc4AARFwBMQgIwLAP/OMT7FWTwKhu7lLdINgrZgRNeiuVG9oaadXEqs=",
    ],
    [
      "7 caveats in one call",
      [
        { type: "Apps", apps: new Map([[1, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460001, notAfter: 1763463601 },
        { type: "Apps", apps: new Map([[3, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460003, notAfter: 1763463603 },
        { type: "Apps", apps: new Map([[5, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460005, notAfter: 1763463605 },
        { type: "Apps", apps: new Map([[7, 31]]) },
      ],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxngORgQEfBJLOaRxDoc5pHFGxA5GBAx8Eks5pHEOjzmkcUbMDkYEFHwSSzmkcQ6XOaRxRtQORgQcfxCDYBO/Hglq3NnHNzsRrxTjnPK13Wmly8Xqrg3WOCPxV/w==",
    ],
    [
      "8 caveats in one call",
      [
        { type: "Apps", apps: new Map([[1, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460001, notAfter: 1763463601 },
        { type: "Apps", apps: new Map([[3, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460003, notAfter: 1763463603 },
        { type: "Apps", apps: new Map([[5, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460005, notAfter: 1763463605 },
        { type: "Apps", apps: new Map([[7, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460007, notAfter: 1763463607 },
      ],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3Yx3AAQA5GBAR8Eks5pHEOhzmkcUbEDkYEDHwSSzmkcQ6POaRxRswORgQUfBJLOaRxDpc5pHFG1A5GBBx8Eks5pHEOnzmkcUbfEIPsf/7aNP7xwQhOC2eD3Tpz8GoaJ3YFBfPk6Gghu8xBb",
    ],
    [
      "9 caveats in one call",
      [
        { type: "Apps", apps: new Map([[1, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460001, notAfter: 1763463601 },
        { type: "Apps", apps: new Map([[3, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460003, notAfter: 1763463603 },
        { type: "Apps", apps: new Map([[5, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460005, notAfter: 1763463605 },
        { type: "Apps", apps: new Map([[7, 31]]) },
        { type: "ValidityWindow", notBefore: 1763460007, notAfter: 1763463607 },
        { type: "Apps", apps: new Map([[9, 31]]) },
      ],
      "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3Yx3AASA5GBAR8Eks5pHEOhzmkcUbEDkYEDHwSSzmkcQ6POaRxRswORgQUfBJLOaRxDpc5pHFG1A5GBBx8Eks5pHEOnzmkcUbcDkYEJH8QgNcHC9q9dFxRiuCdeKH7K/6QrUtAp5XDdlMYyYKzPyN0=",
    ],
  ];

/** Caveats added one `fly tokens attenuate` call at a time, starting from BASE. */
export const CHAIN: Caveat[] = [
  { type: "Apps", apps: new Map([[1, 31]]) },
  { type: "ValidityWindow", notBefore: 1763460001, notAfter: 1763463601 },
  { type: "Apps", apps: new Map([[3, 31]]) },
  { type: "ValidityWindow", notBefore: 1763460003, notAfter: 1763463603 },
  { type: "Apps", apps: new Map([[5, 31]]) },
  { type: "ValidityWindow", notBefore: 1763460005, notAfter: 1763463605 },
  { type: "Apps", apps: new Map([[7, 31]]) },
  { type: "ValidityWindow", notBefore: 1763460007, notAfter: 1763463607 },
  { type: "Apps", apps: new Map([[9, 31]]) },
];

/** The token after each step of CHAIN. */
export const CHAIN_STEPS: string[] = [
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxkgORgQEfxCBnsa/sD+fOyW+DIJi8TVCCeSDFPEfnBr/e0R3kLC5bBQ==",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxlAORgQEfBJLOaRxDoc5pHFGxxCAXZD3XFeFoCQrT+51w2KYo3x8bSSa1oa2yMrxl5Iinyg==",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxlgORgQEfBJLOaRxDoc5pHFGxA5GBAx/EIKFLynrWfEIV+TDxEFsuvz7rRyjfTy/VpmXm0bK64ar4",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxmAORgQEfBJLOaRxDoc5pHFGxA5GBAx8Eks5pHEOjzmkcUbPEIP1ZidccNHcKStTDIMJmpMIUzHMOklLRAM7zpV7Vus8r",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxmgORgQEfBJLOaRxDoc5pHFGxA5GBAx8Eks5pHEOjzmkcUbMDkYEFH8QguIixAWf3qgIaI7M3Q6RawbRQqnNvH2oroAuurqf1aYg=",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxnAORgQEfBJLOaRxDoc5pHFGxA5GBAx8Eks5pHEOjzmkcUbMDkYEFHwSSzmkcQ6XOaRxRtcQgvz7TV9Cf8AhYSfI1h1KP7stfQK3i2aTZhWLA5h2MHIE=",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3YxngORgQEfBJLOaRxDoc5pHFGxA5GBAx8Eks5pHEOjzmkcUbMDkYEFHwSSzmkcQ6XOaRxRtQORgQcfxCDYBO/Hglq3NnHNzsRrxTjnPK13Wmly8Xqrg3WOCPxV/w==",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3Yx3AAQA5GBAR8Eks5pHEOhzmkcUbEDkYEDHwSSzmkcQ6POaRxRswORgQUfBJLOaRxDpc5pHFG1A5GBBx8Eks5pHEOnzmkcUbfEIPsf/7aNP7xwQhOC2eD3Tpz8GoaJ3YFBfPk6Gghu8xBb",
  "lJPEAwkIB8QQQkJCQkJCQkJCQkJCQkJCQsK1aHR0cHM6Ly9hcGkuZmx5LmlvL3Yx3AASA5GBAR8Eks5pHEOhzmkcUbEDkYEDHwSSzmkcQ6POaRxRswORgQUfBJLOaRxDpc5pHFG1A5GBBx8Eks5pHEOnzmkcUbcDkYEJH8QgNcHC9q9dFxRiuCdeKH7K/6QrUtAp5XDdlMYyYKzPyN0=",
];
