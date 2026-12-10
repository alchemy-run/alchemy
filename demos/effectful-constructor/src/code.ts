/**
 * Every snippet shown in the talk. Alchemy, Domain and AI snippets follow
 * the shipped APIs (examples/cloudflare-domain, website docs); pseudo-code
 * and the abandoned "inferred" design are marked as such on their slides.
 */

// ── The hook ─────────────────────────────────────────────────────────────

export const STORAGE_LIVE = `const StorageLive = Layer.effect(
  Storage,
  Effect.gen(function* () {
    const db = yield* Database;
    return {
      get: (key: string) => db.get(key),
    };
  }),
);`;

// ── Act I: the imagined language ─────────────────────────────────────────

export const PSEUDO = `const bucket = Bucket()
const queue = Queue()

function fetch(req) {
  const file = bucket.get(req.key)
  queue.send(file)
}`;

export const POLICY = `{
  "Effect": "Allow",
  "Action": "s3:GetObject",
  "Resource": "arn:aws:s3:::bucket/*"
}`;

export const COLORED = `construct app() {
  const bucket = Bucket()
  const queue = Queue()

  runtime fetch(req) {
    const file = bucket.get(req.key)
    queue.send(file)
  }
}`;

/** Punchcard on the AWS CDK: runtime code written against CDK constructs. */
export const PUNCHCARD = `const topic = new SNS.Topic(stack, "Topic", {
  shape: NotificationRecord,
});

new Lambda.Function(stack, "MyFunction", {
  depends: topic,
}, async (event, topic) => {
  await topic.publish(new NotificationRecord({ key: "some key" }));
});`;

/** Functionless, simplified: no dependency list, the body is read instead. */
export const FUNCTIONLESS = `const table = new Table(stack, "Todos");

new Function(stack, "Delete", async (id: string) => {
  await table.delete({ id });
});`;

/** A Function built around a callback it can't see inside, typed as `type`. */
export const deleter = (type: string) => `function deleter(remove: (id: string) => ${type}) {
  return new Function(stack, "Delete", async (id: string) => {
    await remove(id);
  });
}`;

export const FUNCTIONLESS_PASSED = deleter("Promise<void>");

export const EFFECT_TYPE = `Effect<A, E, R>`;

// ── Act II: the leak ─────────────────────────────────────────────────────

export const INFERRED = `const api = Effect.gen(function* () {
  const bucket = yield* R2.Bucket("Uploads");
  return {
    fetch: Effect.gen(function* () {
      const file = yield* bucket.get("hello.txt");
      return HttpServerResponse.text("ok");
    }),
  };
});`;

export const INFERRED_ON_FETCH = `const api = Effect.gen(function* () {
  const bucket = yield* R2.Bucket("Uploads");
  return {
    fetch: Effect.gen(function* () {
      const file = yield* bucket.get("hello.txt");
      return HttpServerResponse.text("ok");
    }).pipe(Effect.provide(R2.ReadBucket(bucket))),
  };
});`;

export const HOIST_TYPE = `type Hoisted<A> =
  A extends { fetch: Effect<any, any, infer R> } ? R : never;`;

export const INFERRED_DEV = `const api = Effect.gen(function* () {
  const bucket = yield* Uploads;
  const logs = dev ? yield* Logs : undefined;
  return {
    fetch: Effect.gen(function* () {
      const file = yield* bucket.get("hello.txt");
      if (logs) yield* logs.put("last-read", file);
      return HttpServerResponse.text("ok");
    }),
  };
}).pipe(Effect.provide([R2.ReadBucket(Uploads), R2.WriteBucket(Logs)]));`;

export const LEAK = `class Storage extends Context.Service<Storage, {
  get(key: string): Effect<File, NotFound, R2.GetObject<Uploads>>;
}>()("Storage") {}

const StorageR2 = Layer.effect(Storage, Effect.gen(function* () {
  const bucket = yield* R2.Bucket("Uploads");
  return { get: (key) => bucket.get(key) };
}));

const StorageS3 = Layer.effect(Storage, Effect.gen(function* () {
  const bucket = yield* S3.Bucket("Files");
  return { get: (key) => bucket.get(key) };
}));`;

// ── Act III: the effectful constructor ───────────────────────────────────

export const SERVICE_AND_LIVE = `class Storage extends Context.Service<Storage, {
  get(key: string): Effect<File, NotFound>;
}>()("Storage") {}

const StorageLive = Layer.effect(
  Storage,
  Effect.gen(function* () {
    const db = yield* Database;
    return {
      get: (key) => db.get(key),
    };
  }),
);`;

export const STORAGE_CLASS = `class StorageImpl {
  constructor(private db: Database) {}

  get(key: string) {
    return this.db.get(key);
  }
}`;

export const STORAGE_LAYER = `const StorageLive = Layer.effect(Storage, Effect.gen(function* () {
  const db = yield* Database;

  return {
    get: (key) => db.get(key),
  };
}));`;

export const WORKER = `export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const bucket = yield* R2.Bucket("Uploads");
    const uploads = yield* R2.ReadBucket(bucket);
    return {
      fetch: Effect.gen(function* () {
        const file = yield* uploads.get("hello.txt");
        return HttpServerResponse.text(file ? "found" : "missing");
      }),
    };
  }).pipe(Effect.provide(R2.ReadBucketBinding)),
) {}`;

export const BINDING_LAYER = `export const ReadBucketBinding = Layer.effect(
  BucketRead,
  Effect.gen(function* () {
    const worker = yield* Worker;
    const env = yield* WorkerEnvironment;
    return Effect.fn(function* (bucket: Bucket) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* worker.bind\`\${bucket}\`({
          bindings: [{ type: "r2_bucket", name: bucket.LogicalId }],
        });
      }
      return makeReadClient(env[bucket.LogicalId]);
    });
  }),
);`;

export const CONDITIONAL = `Effect.gen(function* () {
  const uploads = yield* R2.ReadBucket(yield* Uploads);
  const logs = dev ? yield* R2.WriteBucket(yield* Logs) : undefined;
  return {
    fetch: Effect.gen(function* () {
      const file = yield* uploads.get("hello.txt");
      if (logs) yield* logs.put("last-read", file);
      return HttpServerResponse.text("ok");
    }),
  };
})`;

// ── Act IV: the bank ─────────────────────────────────────────────────────

export const PROCESS = `export class Assistant extends AI.Process<Assistant>()("Assistant", {
  as: [CurrentActor],
}) {}

export const AssistantLive = Assistant.toLayer({
  description: "Help one customer with their account.",
})\`
  Take a deposit with \${Bank.DepositMoney}.
  Read the balance with \${Bank.AccountSummary}.
  Save a statement with \${SaveStatement}.
\`;`;

export const TOOL = `export const Statements = AWS.S3.Bucket("Statements", {});

export const SaveStatementLive = SaveStatement.make(
  Effect.gen(function* () {
    const putObject = yield* AWS.S3.PutObject(yield* Statements);

    return Effect.fn(function* ({ accountId, markdown }) {
      yield* putObject({ Key: \`\${accountId}.md\`, Body: markdown });
    });
  }),
).pipe(Layer.provide(AWS.S3.PutObjectHttp));`;

export const AGGREGATE = `export class Account extends Domain.Aggregate("Account", {
  id: AccountId,
  state: State,
  initial: { _tag: "Unopened" },
  decide: {
    WithdrawMoney: (account, cmd) =>
      account._tag !== "Open"
        ? new NotOpen()
        : cmd.amount > account.balance
          ? new InsufficientFunds({ balance: account.balance, requested: cmd.amount })
          : [new MoneyWithdrawn({
              amount: cmd.amount,
              balanceAfter: account.balance - cmd.amount,
            })],
  },
  evolve: {
    MoneyWithdrawn: (account, event) =>
      account._tag === "Open"
        ? { ...account, balance: event.balanceAfter }
        : account,
  },
  // invariants, …
}) {}`;

export const POLICY_LIVE = `export class FraudReview extends Domain.Policy("FraudReview", {
  from: DailyOutflow,
  on: [DailyOutflowExceeded],
}) {}

export const FraudReviewLive = FraudReview.toLayer(
  Effect.gen(function* () {
    const fraud = yield* FraudCheck;
    const accounts = yield* Account;

    return Effect.fn(function* ({ source, event }) {
      const { risk } = yield* fraud.score({ accountId: source.id, amount: event.total });
      if (risk > 0.8) yield* accounts.send(new FreezeAccount({ accountId: source.id }));
    });
  }),
);`;

export const PORT = `// @bank/domain: the port
export class LedgerStore extends Context.Service<LedgerStore, {
  record: (rows: LedgerRow[]) => Effect<void>;
  forAccount: (id: AccountId, page: Page) => Effect<LedgerPage>;
}>()("LedgerStore") {}`;

export const ADAPTER = `// @bank/server: the adapter
export const D1LedgerStore = Layer.effect(
  LedgerStore,
  Effect.gen(function* () {
    const db = yield* Cloudflare.D1.QueryDatabase(yield* LedgerDatabase);
    return {
      record: (rows) => db.batch(rows.map(insert(db))),
      forAccount: (id, page) => selectPage(db, id, page),
    };
  }),
);`;

export const HOSTING = `const BankLive = Bank.layer(BankHandlers).pipe(
  Layer.provideMerge(D1LedgerStore),
  Layer.provide(Layer.mergeAll(
    DomainCloudflare.DurableObjects,
    SiftFraudCheck,
    Cloudflare.D1.QueryDatabaseBinding,
  )),
);

const AssistantSessions = AICloudflare.DurableObjectSessions(
  AssistantLive.pipe(
    Layer.provide(Layer.mergeAll(Harness, BankLive, SaveStatementLive)),
  ),
);

export const Live = BankLive.pipe(Layer.provideMerge(AssistantSessions));`;

export const BANK_WORKER = `export default class BankWorker extends Cloudflare.Worker<BankWorker>()(
  "BankWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* CustomerApi;
    const assistant = yield* Assistant;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (request.url.startsWith("/assistant")) {
          const customer = yield* signedIn(request);
          const reply = yield* assistant.get(customer.id).prompt(yield* request.text);
          return HttpServerResponse.text(reply.text);
        }
        return yield* api.fetch;
      }),
    };
  }).pipe(Effect.provide(Live)),
) {}`;

export const STACK = `export default Alchemy.Stack(
  "Bank",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers(),
      AWS.providers(),
    ),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const bank = yield* BankWorker;
    return { url: bank.url };
  }),
);`;

// ── v2: prove the domain ─────────────────────────────────────────────────

export const STORY = `it.effect("an overdraft is rejected with the evidence", () =>
  story(
    Story.given(account, opened, new MoneyDeposited({ amount: 50, balanceAfter: 50 })),
    asSam,
    Story.when(new WithdrawMoney({ accountId: account.id, amount: 80 })),
    Story.rejected(new InsufficientFunds({ balance: 50, requested: 80 })),
  ),
);`;

export const INVARIANTS = `export class Account extends Domain.Aggregate("Account", {
  // id, state, evolve, …
  decide: {
    WithdrawMoney: (account, cmd) =>
      account._tag !== "Open"
        ? new NotOpen()
        : cmd.amount > account.balance
          ? new InsufficientFunds({ … })
          : [new MoneyWithdrawn({ balanceAfter: account.balance - cmd.amount })],
  },
  invariants: {
    NeverOverdrawn: (account) =>
      account._tag !== "Open" || account.balance >= 0,
  },
  transitions: {
    AClosedAccountStaysClosed: ({ before, after }) =>
      before._tag !== "Closed" || after._tag === "Closed",
  },
}) {}`;

export const VERIFY = `it.effect("the bank keeps its promises", () =>
  Verify.model(Bank, { apis: [CustomerApi, SupportApi] }),
);`;

/** Abridged from the report in website/src/content/docs/domain/verifying-models.mdx. */
export const REPORT = [
  "Proved: for every state and every input, after any number of commands",
  "  ✓ Account.NeverOverdrawn",
  "  ✓ Account.AClosedAccountStaysClosed",
  "  ✓ Account.MoneyLeavesOnlyByWithdrawalOrTransfer",
  "",
  "Checked: in every sequence of up to 2 commands, 20,138 sequences",
  "  ✓ Bank.TransfersLoseNoMoney",
  "  ✓ Bank.NoTransferLeftPending",
];

// ── v3: projections ──────────────────────────────────────────────────────

export const STORY_MAKE = `const story = Story.make(Bank, {
  layer: BankHandlers.pipe(Layer.provide(MemoryLedgerStore)),
  stub: [FraudCheck, Payments],
});`;

// ── v4: the preamble, one small step per slide ───────────────────────────

export const MEMORY = `const cache = new Map()
const jobs = new Queue()

function fetch(req) {
  const file = cache.get(req.key)
  jobs.push(file)
}`;

export const EAGER = `const bucket = Bucket()
const config = bucket.get("config")

function fetch(req) {
  const file = bucket.get(req.key)
}`;

export const REQUIREMENT = `const bucket = yield* R2.Bucket("Uploads");

const file = bucket.get("hello.txt");
//    Effect<File, NotFound, R2.GetObject<Uploads>>`;

export const STORAGE_FIXED = `class Storage extends Context.Service<Storage, {
  get(key: string): Effect<File, NotFound>;
}>()("Storage") {}

const StorageR2 = Layer.effect(Storage, Effect.gen(function* () {
  const bucket = yield* R2.Bucket("Uploads");
  const uploads = yield* R2.ReadBucket(bucket);
  return { get: (key) => uploads.get(key) };
}));`;

// ── v5: the pattern, in three steps ──────────────────────────────────────

export const CONSTRUCTOR = `const makeStorage = Effect.gen(function* () {
  const db = yield* Database;

  return {
    get: (key: string) => db.get(key),
  };
});`;

export const CONSUMER = `const program = Effect.gen(function* () {
  const storage = yield* Storage;
  return yield* storage.get("hello.txt");
});
// Effect<File, NotFound, Storage>

program.pipe(Effect.provide(StorageLive));
// Effect<File, NotFound, Database>`;

/** Props from packages/cloudflare/src/Queues/{Queue,EventSource}.ts. */
export const EXTEND = `Effect.gen(function* () {
  const jobs = yield* AWS.SQS.Queue("Jobs", {
    visibilityTimeout: "30 seconds",
  });
  const send = yield* AWS.SQS.SendMessage(jobs);
  yield* AWS.SQS.consumeQueueMessages(
    jobs,
    { batchSize: 10 },
    work,
  );

  return {
    enqueue: (job: Job) => send(encode(job)),
  };
});`;

// ── v6: one section per use of the pattern ───────────────────────────────

export const STORAGE_S3 = `const StorageS3 = Layer.effect(Storage, Effect.gen(function* () {
  const bucket = yield* S3.Bucket("Uploads");
  const getObject = yield* S3.GetObject(bucket);
  return { get: (key) => getObject({ Key: key }) };
}));`;

/** Simplified: the real requirement types are longer. */
export const LAYER_TYPES = `StorageR2: Layer<Storage, never, R2.BucketRead | Provider<R2.Bucket>>
StorageS3: Layer<Storage, never, S3.GetObject  | Provider<S3.Bucket>>`;

/** Follows website/src/content/docs/infrastructure-as-effects/layers.mdx. */
export const API_WORKER = `export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const storage = yield* Storage;
    return {
      fetch: Effect.gen(function* () {
        const file = yield* storage.get("hello.txt");
        return HttpServerResponse.text(file.text);
      }),
    };
  }).pipe(
    Effect.provide(
      StorageR2.pipe(Layer.provide(R2.ReadBucketBinding)),
    ),
  ),
) {}`;

/** Trimmed from website/src/content/docs/domain/projection.mdx. */
export const PROJECTION = `export class Ledger extends Domain.Projection("Ledger", {
  from: [Account],
  key: Account,
  on: [MoneyDeposited, MoneyWithdrawn],
}) {}

export const LedgerLive = Ledger.toLayer(
  Effect.gen(function* () {
    const store = yield* LedgerStore;
    return Effect.fn(function* (batch) {
      yield* store.record(batch.map(toRow));
    });
  }),
);`;

/** From website/src/content/docs/ai/sandbox-gateway.mdx. */
export const SANDBOX = `export default class MySandbox extends E2B.Template<MySandbox>()(
  "MySandbox",
  { main: import.meta.url },
  Effect.gen(function* () {
    const createIssue = yield* GitHub.CreateIssue(MyRepo);
    return {
      fetch: Effect.gen(function* () {
        const issue = yield* createIssue({ title: "Found by the agent" });
        return yield* HttpServerResponse.json({ number: issue.number });
      }),
    };
  }).pipe(
    Effect.provide(
      GitHub.CreateIssueHttp.pipe(Layer.provide(Cloudflare.Workers.SandboxGateway)),
    ),
  ),
) {}`;

export const SANDBOX_LINE = `const createIssue = yield* GitHub.CreateIssue(MyRepo);`;

// ── The pair, beside its TypeScript counterpart (same line count, so rows align) ──

export const INTERFACE_AND_CLASS = `interface Storage {
  get(key: string): Promise<File>;
}

class StorageImpl implements Storage {
  constructor(private db: Database) {}

  get(key: string) {
    return this.db.get(key);
  }
}`;

export const SERVICE_AND_LAYER = `class Storage extends Context.Service<Storage, {
  get(key: string): Effect<File, NotFound>;
}>()("Storage") {}

const StorageLive = Layer.effect(Storage, Effect.gen(function* () {
  const db = yield* Database;

  return {
    get: (key) => db.get(key),
  };
}));`;

// ── v7: Layers with their requirement types (simplified), and the Stack ──

export const STORAGE_R2_TYPED = `class Storage extends Context.Service<Storage, {
  get(key: string): Effect<File, NotFound>;
}>()("Storage") {}

const StorageR2 = Layer.effect(Storage, Effect.gen(function* () {
  const bucket = yield* R2.Bucket("Uploads");
  const uploads = yield* R2.ReadBucket(bucket);
  return { get: (key) => uploads.get(key) };
}));
// Layer<Storage, never, R2.BucketRead | Provider<R2.Bucket>>`;

export const STORAGE_S3_TYPED = `const StorageS3 = Layer.effect(Storage, Effect.gen(function* () {
  const bucket = yield* S3.Bucket("Uploads");
  const getObject = yield* S3.GetObject(bucket);
  return { get: (key) => getObject({ Key: key }) };
}));
// Layer<Storage, never, S3.GetObject | Provider<S3.Bucket>>`;

export const API_STACK = `export default Alchemy.Stack(
  "App",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);`;

// ── Domain building blocks ───────────────────────────────────────────────

/**
 * The declaration is trimmed from website/src/content/docs/domain/view.mdx.
 * The Layer is the read check a view gets when clients read it. The bank
 * example writes it with a helper that reads CurrentActor per request; here
 * it takes an AccessControl service at construction, to show the dependency.
 */
export const VIEW = `export class AccountSummary extends Domain.View("AccountSummary", {
  from: [Account],
  key: Account,
  state: Summary,
  initial: { owner: null, balance: 0 },
  evolve: {
    AccountOpened: (v, e) => ({ ...v, owner: e.owner }),
    MoneyWithdrawn: (v, e) => ({ ...v, balance: e.balanceAfter }),
  },
}) {}

export const AccountSummaryLive = AccountSummary.toLayer(
  Effect.gen(function* () {
    const access = yield* AccessControl;

    return Effect.fn(function* (request, summary) {
      yield* access.mustOwn(summary.owner);
    });
  }),
);`;

/**
 * The Layer of examples/cloudflare-domain's ExecuteTransfer saga, trimmed: the
 * approval wait, the failure finalizer and each Activity's `error` are left out.
 */
export const SAGA = `export const ExecuteTransferLive = ExecuteTransfer.toLayer(
  Effect.gen(function* () {
    const accounts = yield* Account;

    return Effect.fn(function* ({ key, from, to, amount }) {
      yield* Activity.make({
        name: "debit",
        execute: accounts.send(new DebitTransfer({ accountId: from, transferId: key, amount })),
      }).pipe(
        ExecuteTransfer.withCompensation(() =>
          Activity.make({
            name: "refund",
            execute: accounts.send(new RefundTransfer({ accountId: from, transferId: key, amount })),
          }),
        ),
      );

      yield* Activity.make({
        name: "credit",
        execute: accounts.send(new CreditTransfer({ accountId: to, transferId: key, amount })),
      });
    });
  }),
);`;

// ── v8: declare, then verify, at every layer ─────────────────────────────

/** The read-only client has no put; the message is how TypeScript reports a missing member. */
export const LEAST_PRIVILEGE = `Layer.effect(Storage, Effect.gen(function* () {
  const bucket = yield* R2.Bucket("Uploads");
  const uploads = yield* R2.ReadBucket(bucket);

  return {
    get: (key) => uploads.get(key),
    put: (key, file) => uploads.put(key, file),
  };
}));`;

export const LEAST_PRIVILEGE_ERROR = `Property 'put' does not exist on type 'ReadBucketClient'.`;

export const STACK_NO_PROVIDERS = `export default Alchemy.Stack(
  "App",
  {
    providers: Layer.empty,
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);`;

/** Illustrative: the real message is longer. */
export const STACK_ERROR = `Type 'Provider<R2.Bucket> | Provider<Worker>' is not assignable to type 'never'.`;

/** The shape of every fixture test in the repo (AGENTS.md, "Test shape"). */
export const DEPLOY_TEST = `const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
});

const stack = beforeAll(deploy(Stack));
afterAll(destroy(Stack));

test(
  "a stored file can be read back",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;

    const res = yield* client.get(\`\${url}/hello.txt\`);
    expect(res.status).toBe(200);
  }),
);`;

/** From website/src/content/docs/domain/command.mdx. */
export const COMMAND = `export class WithdrawMoney extends Domain.Command("WithdrawMoney", {
  input: { accountId: AccountId, amount: Schema.Int },
  events: [MoneyWithdrawn],
  rejects: [NotOpen, InsufficientFunds],
  reply: { balance: Schema.Int },
}) {}

export class MoneyWithdrawn extends Domain.Event("MoneyWithdrawn", {
  amount: Schema.Int,
  balanceAfter: Schema.Int,
}) {}

export class InsufficientFunds extends Domain.Rejection("InsufficientFunds", {
  balance: Schema.Int,
  requested: Schema.Int,
}) {}`;

/** The platform Layers named in the domain docs' cloudflare, rivet, effect-cluster and workerd pages. */
export const PLATFORM = `const BankLive = Bank.layer(BankHandlers).pipe(
  Layer.provide(DomainCloudflare.DurableObjects),
);`;

// ── v6: from the wall to the cloud ───────────────────────────────────────

/** From the report in website/src/content/docs/domain/verifying-models.mdx. */
export const COUNTEREXAMPLE = [
  "Checked: in every sequence of up to 3 commands on a new instance",
  "  ✓ NeverOverdrawn",
  '      not proved: Capture { id: "" } breaks it from { balance: 0, reserved: 1 },',
  "      a state the rules allow",
  "      Every command keeps this, and with it the rule is proved. Add it to the invariants:",
  "        ReservedWithinBalance: (hold) => hold.reserved <= hold.balance,",
];

/** From website/src/content/docs/domain/crypto-shredding.mdx. */
export const SEALED = `/** A customer's postal address, sealed under the customer's own key. */
export class Address extends Domain.Sealed(Schema.String) {}

export class AddressSet extends Domain.Event("AddressSet", { address: Address }) {}

export class SetAddress extends Domain.Command("SetAddress", {
  input: { customerId: CustomerId, address: Address },
  events: [AddressSet],
  rejects: [NotYourAddress],
}) {}`;

/** Abridged from the saga in website/src/content/docs/domain/erasing-personal-data.mdx. */
export const SHRED = `export const EraseCustomerLive = EraseCustomer.toLayer(
  Effect.gen(function* () {
    const vault = yield* Domain.Vault;

    return Effect.fn(function* ({ key }) {
      yield* Activity.make({
        name: "shred-key",
        execute: vault.shred(key),
      });
      // then the rewrites, …
    });
  }),
);`;

export const SHRED_STORY = `it.effect("an address stops opening once its key is shredded", () =>
  story(
    Story.when(new SetAddress({ customerId: sam, address: Address.plain(sam, "1 Main St") })),
    Story.query(CustomerAddress, { customerId: sam }, { address: "1 Main St" }),
    Story.shred(sam),
    Story.query(CustomerAddress, { customerId: sam }, { address: null }),
  ),
);`;

/** From "Keep the keys on AWS" in website/src/content/docs/domain/crypto-shredding.mdx. */
export const VAULT_AWS = `export const Keys = AWS.DynamoDB.Table("VaultKeys", {
  partitionKey: "subject",
  attributes: { subject: "S" },
});
export const RootKey = AWS.KMS.Key("VaultRootKey");

export const Sealing = Domain.VaultLive.pipe(
  Layer.provide(
    Layer.merge(
      DomainAWS.DynamoKeyStore(Keys),
      DomainAWS.KmsKeyWrap(RootKey),
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      AWS.DynamoDB.GetItemHttp,
      AWS.DynamoDB.PutItemHttp,
      AWS.DynamoDB.DeleteItemHttp,
      AWS.KMS.GenerateDataKeyHttp,
      AWS.KMS.DecryptHttp,
    ),
  ),
);`;

// ── v7: after the first talk-through ─────────────────────────────────────

/** From "Fix what breaks" in website/src/content/docs/domain/verifying-models.mdx. */
export const BROKEN = [
  "✗ Shop.NoOrderIsHeld breaks",
  '    1. Order "A" Place { id: "A", total: 100 }  → OrderPlaced',
  "       ↳ Review asks Risk.score  → { risk: 1.5 }",
  '       ↳ Review: Order "A" Hold { id: "A" }  → OrderHeld',
  "",
  "    As a story, to keep as a test:",
  "",
  "    story(",
  '      Story.when(new Place({ id: "A", total: 100 })),',
  "      Story.call(Risk.score, {}),",
  "      Story.succeed(Risk.score, { risk: 1.5 }),",
  '      Story.then(Order.ref("A"), new OrderPlaced({ total: 100 }), new OrderHeld({})),',
  "    )",
];

/** Trimmed from website/src/content/docs/domain/query.mdx: the session and the owner check are left out. */
export const QUERY = `export class AccountLedger extends Domain.Query("AccountLedger", {
  input: { account: AccountId },
  success: LedgerRow,
  paged: true,
  waitsFor: [Ledger],
}) {}

export const AccountLedgerLive = AccountLedger.toLayer(
  Effect.gen(function* () {
    const store = yield* LedgerStore;
    return Effect.fn(function* ({ account }, page) {
      return yield* store.forAccount(account, page);
    });
  }),
);`;

// ── v8: infrastructure arrives gradually ─────────────────────────────────

/**
 * The ledger's port on DynamoDB, with its table declared inside the Layer.
 * Written for the slide: Table, PutItem and Query are the bindings in
 * packages/aws/src/DynamoDB; toItem and pageOf stand for the mapping.
 */
export const LEDGER_DYNAMO = `export const DynamoLedgerStore = Layer.effect(
  LedgerStore,
  Effect.gen(function* () {
    const table = yield* AWS.DynamoDB.Table("Ledger", {
      partitionKey: "account",
      sortKey: "seq",
      attributes: { account: "S", seq: "N" },
    });
    const put = yield* AWS.DynamoDB.PutItem(table);
    const query = yield* AWS.DynamoDB.Query(table);
    return {
      record: (rows) => Effect.forEach(rows, (row) => put({ Item: toItem(row) })),
      forAccount: (id, page) => query(pageOf(id, page)),
    };
  }),
);`;

export const LEDGER_PORT = `export class LedgerStore extends Context.Service<LedgerStore, {
  record: (rows: LedgerRow[]) => Effect<void>;
  forAccount: (id: AccountId, page: Page) => Effect<LedgerPage>;
}>()("LedgerStore") {}`;

// ── v9: the AI teaser ────────────────────────────────────────────────────

/**
 * A business process of the bank, in the shape of PROCESS above and of
 * website/src/content/docs/ai/domain.mdx. Written for the slide.
 */
export const INVESTIGATION = `export class FraudInvestigation extends AI.Process<FraudInvestigation>()(
  "FraudInvestigation",
  { as: [CurrentActor] },
) {}

export const FraudInvestigationLive = FraudInvestigation.toLayer({
  description: "Investigate one account's unusual outflow.",
})\`
  Read the account with \${Bank.AccountSummary}.
  If it looks like fraud, \${Bank.FreezeAccount}.
  Save what you found with \${SaveReport}.
\`;`;

/** After "Let a policy hand it work" in ai/domain.mdx, with `steer` from ai/processes.mdx. */
export const INVESTIGATE_POLICY = `// a policy, on DailyOutflowExceeded
export const InvestigateLive = Investigate.toLayer(
  Effect.gen(function* () {
    const investigation = yield* FraudInvestigation;
    return Effect.fn(function* ({ source, event }) {
      yield* investigation.get(source.id).steer(\`Outflow is now \${event.total}.\`);
    });
  }),
);`;

// ── v10: stepping ────────────────────────────────────────────────────────

/** LEDGER_DYNAMO, asking for the wrong access: PutItem replaced with GetItem. */
export const LEDGER_WRONG = LEDGER_DYNAMO.replace(
  "AWS.DynamoDB.PutItem(table)",
  // Both names, as an inline diff: the slide strikes the first out.
  "AWS.DynamoDB.PutItemGetItem(table)",
);

/** How TypeScript reports a property the request type doesn't have. GetItemRequest has Key, not Item. */
export const LEDGER_WRONG_ERROR = `Object literal may only specify known properties, and 'Item' does not exist in type 'GetItemRequest'.`;

/**
 * DEPLOY_TEST against the bank. Written for the slide: customerClient is the
 * helper in examples/cloudflare-domain/test/integ.test.ts.
 */
export const BANK_TEST = `const stack = beforeAll(deploy(Stack));
afterAll(destroy(Stack));

test(
  "an overdraft is refused",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const sam = yield* customerClient(url, "sam");

    const refused = yield* sam
      .WithdrawMoney({ amount: 80 })
      .pipe(Effect.flip);
    expect(refused._tag).toBe("InsufficientFunds");
  }),
);

// …and the rest of the bank's tests`;

/** A new view in the model, and a view's version bumped. Shapes from website/src/content/docs/domain/model.mdx. */
export const MODEL_CHANGE = `export class Bank extends Domain.Model("Bank", {
  aggregates: [Account],
  views: [AccountSummary, Timeline],
}) {}

export class AccountSummary extends Domain.View("AccountSummary", {
  from: [Account],
  key: Account,
  // state, evolve, …
  version: 2,
}) {}`;

/**
 * LEDGER_DYNAMO's port on S3 instead: one object per row, listed by prefix.
 * Written for the slide: Bucket, PutObject and ListObjectsV2 are in packages/aws/src/S3;
 * objectOf, prefixOf and pageOf stand for the mapping.
 */
export const LEDGER_S3 = `export const S3LedgerStore = Layer.effect(
  LedgerStore,
  Effect.gen(function* () {
    const bucket = yield* AWS.S3.Bucket("Ledger");
    const put = yield* AWS.S3.PutObject(bucket);
    const list = yield* AWS.S3.ListObjectsV2(bucket);
    return {
      record: (rows) => Effect.forEach(rows, (row) => put(objectOf(row))),
      forAccount: (id, page) => pageOf(list(prefixOf(id)), page),
    };
  }),
);`;
