# Polar usage billing

An AI API on a Cloudflare Worker, sold with [Polar](https://polar.sh): $20 a month with 100,000 tokens included, then $0.00002 a token. The meter, the included credits and the plan are declared next to the Worker that uses them. It is the finished app of the [Polar tutorial](https://alchemy.run/polar/tutorial/part-1).

- `POST /signup?user=…&email=…` creates the Polar customer, keyed by your user id
- `POST /checkout?user=…` starts a checkout for the plan
- `POST /generate?user=…&tokens=…` spends tokens, refused once none are left
- `GET /usage?user=…` reports tokens used and left
- `GET /plan?user=…` reads the plan Polar's `customer.state_changed` webhook stored
- `POST /portal?user=…` opens Polar's customer portal

```sh
alchemy profile edit --add Polar   # a sandbox organization access token
pnpm deploy
pnpm test
```

See the [Polar docs](https://alchemy.run/polar).
