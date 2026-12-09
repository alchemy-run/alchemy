# Polar usage billing

An API on a Cloudflare Worker, sold with [Polar](https://polar.sh) as a monthly plan: $10 a month plus half a cent per API call, with single sign-on for paying customers. The meter, the benefit and the plan are declared next to the Worker that uses them.

- `POST /signup?user=…&email=…` creates the Polar customer, keyed by your user id
- `POST /checkout?user=…` starts a checkout for the plan
- `POST /call?user=…` reports a billable API call
- `GET /entitled?user=…` says whether the user has single sign-on
- `Polar.consumeEvents` logs paid orders and canceled subscriptions

```sh
alchemy profile edit --add Polar   # a sandbox organization access token
pnpm deploy
pnpm test
```

See the [Polar docs](https://alchemy.run/polar).
