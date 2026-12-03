<div align="center">

<a href="https://alchemy.run">
  <img src="https://raw.githubusercontent.com/alchemy-run/alchemy/main/images/readme-hero.webp" alt="Alchemy — build, verify and deploy production-ready software" width="360" />
</a>

<br />

[![npm](https://img.shields.io/npm/v/alchemy?style=flat-square&color=3f5a2a&label=alchemy)](https://www.npmjs.com/package/alchemy)
[![license](https://img.shields.io/badge/license-Apache%202.0-3f5a2a?style=flat-square)](./LICENSE)
[![discord](https://img.shields.io/badge/discord-join-3f5a2a?style=flat-square&logo=discord&logoColor=white)](https://alchemy.run/discord)

**Build, verify and deploy production-ready software.**

Model your business as a verifiable domain model, the work as AI processes, and your infrastructure as code, in one typed [Effect](https://effect.website) program.

[Docs](https://alchemy.run) · [Getting Started](https://alchemy.run/getting-started) · [Domain](https://alchemy.run/domain) · [AI](https://alchemy.run/ai) · [Examples](./examples) · [Discord](https://alchemy.run/discord)

</div>

The model, a story that specifies it, an AI process that works on it, and the infrastructure that serves it, in one typed program:

```typescript
// the model: what the business is, and the rules it keeps
export class Bank extends Domain.Model("Bank", {
  aggregates: [Account, Customer],
  views: [AccountSummary],
}) {}

// a story: a rule in the business's words, run in memory in milliseconds
it.effect("an overdraft is rejected with the evidence", () =>
  story(
    Story.given(
      account,
      new AccountOpened({ owner: "sam" }),
      new MoneyDeposited({ amount: 50, balanceAfter: 50 }),
    ),
    Story.when(account, new WithdrawMoney({ amount: 80 })),
    Story.rejected(new InsufficientFunds({ balance: 50, requested: 80 })),
  ),
);

// an AI process: it can read and send only what its prose mentions
export class FraudReview extends AI.Process("FraudReview")`
  Read ${Bank.AccountSummary}. If it looks
  stolen, send ${Bank.FreezeAccount}.
` {}

// the infrastructure: a Worker serving the API, its ledger in D1
export default Cloudflare.Worker(
  "Api", { main: import.meta.url },
  CustomerApi.pipe(Effect.provide(BankD1)),
);
```

Stories and proofs verify the rules, the type checker verifies the infrastructure, and Layers ground it in any platform. Swap `Cloudflare.Worker` and `BankD1` for `AWS.Lambda.Function` and `BankDynamoDB` and the same program runs on AWS.

## Declare the model

[Alchemy Domain](https://alchemy.run/domain) gives the words your business already uses a place in the code. A command declares what it asks for and every way it can end, an aggregate decides it in a pure function, and an event records what happened.

```typescript
export class WithdrawMoney extends Domain.Command("WithdrawMoney", {
  target: AccountId,
  input: { amount: Schema.Int },
  events: [MoneyWithdrawn],
  rejects: [NotOpen, InsufficientFunds],
  reply: { balance: Schema.Int },
}) {}
```

## Specify it as stories

A [story](https://alchemy.run/domain/story) is a test in the model's own terms: given this history, when this command, then these events. It reads like the requirement it came from, and fails if anything happens that it doesn't account for. It runs the real model in memory, policies and sagas included:

```typescript
it.effect("a risky withdrawal freezes the account", () =>
  story(
    Story.given(
      account,
      new AccountOpened({ owner: "sam" }),
      new MoneyDeposited({ amount: 90_000, balanceAfter: 90_000 }),
    ),
    Story.when(account, new WithdrawMoney({ amount: 60_000 })),
    Story.then(
      account,
      new MoneyWithdrawn({ amount: 60_000, balanceAfter: 30_000 }),
    ),
    // the fraud policy asks the scoring service; the story answers
    Story.call(FraudCheck.score, { accountId: account.id, amount: 60_000 }),
    Story.succeed(FraudCheck.score, { risk: 0.95 }),
    Story.then(
      account,
      new AccountFrozen({ reason: "fraud risk 0.95", by: system("FraudReview") }),
    ),
  ),
);
```

## Prove it

A story tests the cases you thought of. An [invariant](https://alchemy.run/domain/verifying-models) is a predicate that must hold in every case. One test proves each aggregate's invariants for every state and every input, then explores every short sequence of commands for one that breaks a rule.

```typescript
// rules sit on the aggregate, beside decide
invariants: {
  NeverOverdrawn: (account) =>
    account._tag !== "Open" || account.balance >= 0,
},

// one test verifies every rule in the model
it.effect("the bank keeps its promises", () =>
  Verify.model(Bank, { apis: [CustomerApi, SupportApi], story }),
);
```

```
Proved: for every state and every input, after any number of commands
  ✓ Account.NeverOverdrawn
  ✓ Account.AClosedAccountStaysClosed

Checked: every sequence of up to 2 commands (19,641 sequences, 10,648 states)
  ✓ Bank.TransfersLoseNoMoney
```

A broken invariant fails with the shortest sequence that breaks it, written as a story. An [AI process](https://alchemy.run/ai) sends the same commands as anyone else, so every rule you proved holds whatever the agent does.

## Ground it in a real platform

A proved model still knows nothing about the cloud. A Layer answers each of its contracts with a real platform: Durable Objects for the aggregates, a database for the ledger, a vendor for payments. Swap a Layer and the same program runs in memory, on your machine, or on another platform.

```typescript
const BankLive = Bank.layer(BankHandlers).pipe(
  // the ledger projection writes to a D1 database
  Layer.provideMerge(D1LedgerStore),
  Layer.provide(
    Layer.mergeAll(
      // one Durable Object per aggregate
      DomainCloudflare.layerDurableObjects(),
      // Payments and FraudCheck, answered by vendors
      StripePayments,
      SiftFraudCheck,
      Cloudflare.D1.QueryDatabaseBinding,
    ),
  ),
);
```

## Deploy it on a Worker

The Worker that serves the model is declared in the same program, so deploying it deploys the model:

```typescript
export default class BankWorker extends Cloudflare.Worker<BankWorker>()(
  "BankWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const customerApi = yield* CustomerApi;
    return { fetch: customerApi.fetch };
  }).pipe(Effect.provide(BankLive)),
) {}
```

```sh
pnpm alchemy deploy
```

There are no Durable Object classes, bindings or IAM policies to write. Each Layer owns the resources and the access it needs, and the type checker rejects a Worker that leaves one of the model's contracts unanswered.

## Every step proves it works

- **Types, stories and proofs** answer in milliseconds.
- **`alchemy dev`** runs the whole system on your machine: Workers, Durable Objects, queues and buckets on emulated services.
- **The same tests** run emulated in seconds, then against a live deployment in a stage of their own in about 20 seconds.
- **Every pull request** gets its own deployment and a comment linking to it. Merging deploys to production.
- **Production traces** speak the model's language: every command, event, policy and view is an OpenTelemetry span.
- **Many platforms, one program.** AWS, Cloudflare, GCP, Fly, Hetzner, Kubernetes, Railway, Neon, PlanetScale, Stripe, and more.

```sh
pnpm add alchemy@latest @alchemy.run/cloudflare@latest effect @effect/platform-bun @effect/platform-node
```

## GitHub Action

Use the root action to deploy `prod` from `main`, deploy PR previews as
`staging-{number}`, and destroy PR previews when the PR closes:

```yaml
- uses: alchemy-run/alchemy@main
  env:
    CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

The workflow must install the `alchemy` CLI before this action runs.

## Bootstrap with an AI coding agent

Paste this into Claude Code, Cursor, or any agent that can fetch a URL:

```
You are an Alchemy expert. Read https://alchemy.run/llms.txt to load the
full documentation index, then act as my pair on this project.

Goal: help me set up, build, test, and deploy a cloud application with
`alchemy`: a verifiable domain model, AI processes, and infrastructure as
code in one typed Effect program.

Follow the patterns from the docs and the /examples folder. Stay idiomatic
to Effect: use Layers for wiring, return Effects from lifecycle code, and
keep the model, infra and runtime in the same program. Specify behavior as
stories and state invariants before changing the model. Ask before introducing new
dependencies or breaking conventions.
```

## Learn more

- [What is Alchemy?](https://alchemy.run/what-is-alchemy) — the framework in 2 minutes
- [Getting Started](https://alchemy.run/getting-started) — your first Stack
- [Domain](https://alchemy.run/domain) — model your business as commands, aggregates and events
- [Verifying a model](https://alchemy.run/domain/verifying-models) — state invariants and have them proved
- [AI](https://alchemy.run/ai) — describe work as AI processes
- [Tutorial](https://alchemy.run/cloudflare/tutorial/part-1) — build, test, and deploy a Cloudflare app step by step
- [Examples](./examples) — runnable projects on AWS and Cloudflare
- [llms.txt](https://alchemy.run/llms.txt) — agent-ready documentation index

> **alchemy** v2 is in beta. Expect breaking changes. Come hang in our [Discord](https://alchemy.run/discord).

## Credits

### Blacksmith

Thanks to [Blacksmith](https://blacksmith.sh/?ref=alchemy.run) for sponsoring our CI runners. Their fast Linux, macOS, and Windows runners help us test our packages across platforms and deploy our content-heavy website in mere minutes.

## License

Licensed under the [Apache License 2.0](./LICENSE). See
[Third-Party Licenses](./THIRD_PARTY_LICENSES.md) for code incorporated from
upstream projects.
