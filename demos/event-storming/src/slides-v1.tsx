import React from "react";
import * as K from "./code.ts";
import { brand, hand, mono, serif, tone, type Tone } from "./theme.ts";
import { C, Chip, Code, Col, Diagram, M, Panel, Statement } from "./ui.tsx";

export type Slide = {
  id: string;
  act?: string;
  title?: React.ReactNode;
  /** What to say. Also the plain-text title used in TALK.md when `title` is JSX. */
  heading: string;
  notes: string;
  /** Plan for what this slide becomes when it's animated. Not said aloud. */
  build?: string;
  body: () => React.ReactNode;
};

const I = "I · A language for the cloud";
const II = "II · The leak";
const III = "III · The effectful constructor";
const IV = "IV · One system, top to bottom";
const V = "V · Close";

const Divider: React.FC<{ n: string; title: string; sub: string }> = ({ n, title, sub }) => (
  <div style={{ textAlign: "center" }}>
    <div style={{ fontFamily: mono, fontSize: 30, color: brand.fgMuted, letterSpacing: 6 }}>
      {n}
    </div>
    <div style={{ fontFamily: serif, fontSize: 110, fontWeight: 600, marginTop: 20 }}>{title}</div>
    <div style={{ fontSize: 36, color: brand.fgMuted, marginTop: 28 }}>{sub}</div>
  </div>
);

const Legend: React.FC = () => (
  <div style={{ display: "flex", gap: 36, fontSize: 26, justifyContent: "center" }}>
    <span>
      <C t="construct">■</C> construction: runs once
    </span>
    <span>
      <C t="runtime">■</C> runtime: runs per request
    </span>
  </div>
);

export const slides: Slide[] = [
  // ── Hook ──────────────────────────────────────────────────────────────
  {
    id: "title",
    heading: "The Effectful Constructor",
    notes:
      "Hi, I'm Sam, I build Alchemy. This talk is about one pattern you already use every day, and why I think it's the unit you build entire systems out of.",
    body: () => (
      <div style={{ textAlign: "center" }}>
        <div style={{ fontFamily: serif, fontSize: 140, fontWeight: 600, lineHeight: 1.05 }}>
          The Effectful
          <br />
          Constructor
        </div>
        <div style={{ fontSize: 38, color: brand.fgMuted, marginTop: 48 }}>
          one shape for services, domains, agents and clouds
        </div>
        <div style={{ fontFamily: mono, fontSize: 26, color: brand.fgDim, marginTop: 72 }}>
          Sam Goodwin · Alchemy · Effect Days 2026
        </div>
      </div>
    ),
  },
  {
    id: "hook-shape",
    heading: "You've written this a hundred times",
    title: "You've written this a hundred times",
    notes:
      "Everyone in this room has written this. A Layer whose body yields what it needs, once, and returns methods that close over it. Gold is construction, it runs once. Blue is what you hand back, it runs every time someone calls you. Keep those two colours in mind: they mean the same thing on every slide from here on.",
    body: () => (
      <Col gap={48} align="center">
        <Code
          code={K.STORAGE_LIVE}
          size={34}
          labelWidth={480}
          tints={[
            { lines: [3, 4], t: "construct" },
            { lines: [5, 7], t: "runtime" },
          ]}
          marks={[
            { find: "yield* Database", t: "construct", label: "take what you need, once" },
            {
              find: "get: (key: string) => db.get(key)",
              t: "runtime",
              label: "return what you do",
            },
          ]}
        />
        <Legend />
      </Col>
    ),
  },
  {
    id: "thesis",
    heading: "This shape is how you build a whole system",
    notes:
      "My claim today: this little shape isn't a detail of dependency injection. It's the universal abstraction. The same shape builds a service, a domain model, an AI agent, and the cloud infrastructure they all run on, and it's why those pieces compose. I didn't start out believing this. I found it by failing at something else.",
    body: () => (
      <Statement
        sub={
          <>
            services · domain models · AI agents · <C t="iac">cloud infrastructure</C>
          </>
        }
      >
        This shape is how you build
        <br />a <C t="construct">whole system</C>.
      </Statement>
    ),
  },

  // ── Act I ─────────────────────────────────────────────────────────────
  {
    id: "act-1",
    heading: "Act I: A language for the cloud",
    notes: "Let's go back to where Alchemy started.",
    body: () => <Divider n="I" title="A language for the cloud" sub="what I set out to build" />,
  },
  {
    id: "dream",
    act: I,
    heading: "I wanted variables that are cloud resources",
    title: "I wanted variables that are cloud resources",
    notes:
      "I wanted a programming language for the cloud. Declare a bucket like a variable and a real bucket exists. Same for a queue. A function is a resource too, and when it uses the bucket, the two become connected. The program describes a graph that outlives the program.",
    body: () => (
      <>
        <Code code={K.PSEUDO} size={36} badge="pseudo-code" />
        <Diagram
          width={600}
          height={420}
          nodes={[
            { id: "fn", x: 0, y: 160, w: 220, title: "fetch", sub: "Function", t: "runtime" },
            { id: "b", x: 360, y: 40, w: 240, title: "bucket", sub: "Bucket", t: "construct" },
            { id: "q", x: 360, y: 290, w: 240, title: "queue", sub: "Queue", t: "construct" },
          ]}
          edges={[
            { from: "fn", to: "b", label: "reads", t: "muted" },
            { from: "fn", to: "q", label: "sends", t: "muted" },
          ]}
        />
      </>
    ),
  },
  {
    id: "infer",
    act: I,
    heading: "…and the infrastructure inferred from the code",
    title: "…and the infrastructure inferred from the code",
    notes:
      "And the language would infer the wiring. bucket.get means the function needs s3:GetObject on that bucket, plus its name in an environment variable. queue.send means sqs:SendMessage. Least privilege, worked out from what the code does, not written by hand.",
    body: () => (
      <>
        <Code
          code={K.PSEUDO}
          size={34}
          badge="pseudo-code"
          labelWidth={380}
          marks={[
            { find: "bucket.get(req.key)", t: "good", label: "s3:GetObject + BUCKET_NAME" },
            { find: "queue.send(file)", t: "good", label: "sqs:SendMessage + QUEUE_URL" },
          ]}
        />
        <Code code={K.POLICY} lang="json" size={26} file="inferred IAM policy" />
      </>
    ),
  },
  {
    id: "phases",
    act: I,
    heading: "A cloud program runs in two phases",
    title: "A cloud program runs in two phases",
    notes:
      "Building it, you discover the language has two phases. Construction declares the resources: it runs once, at deploy and at cold start. Runtime handles requests and runs millions of times. Creating a bucket inside a request makes no sense, and neither does reading one during construction. They're coloured functions, and the colours are rules a compiler can check.",
    body: () => (
      <>
        <Code
          code={K.COLORED}
          size={34}
          badge="pseudo-code"
          tints={[
            { lines: [1, 3], t: "construct" },
            { lines: [5, 8], t: "runtime" },
          ]}
        />
        <Col gap={36}>
          <Panel title="construction" t="construct" width={520}>
            declares resources and bindings
            <br />
            runs <b>once</b>: deploy, cold start
          </Panel>
          <Panel title="runtime" t="runtime" width={520}>
            serves requests, jobs, events
            <br />
            runs <b>millions of times</b>
          </Panel>
        </Col>
      </>
    ),
  },
  {
    id: "coupled",
    act: I,
    heading: "Problem: runtime code coupled to the infrastructure library",
    title: "Runtime code coupled to the infrastructure library",
    notes:
      "One way to build this: write the runtime code against the infrastructure library itself. That's what Punchcard did on the AWS CDK. The function's handler gets a typed topic client, and the IAM policy is generated for you. But the runtime is now coupled to the CDK. Importing the Topic imports everything needed to provision it, so every Lambda ships the CDK. And every dependency has to be listed up front and drilled down into the handler as an argument.",
    body: () => (
      <Col gap={40} align="center">
        <Code
          code={K.PUNCHCARD}
          size={30}
          badge="Punchcard, on the AWS CDK"
          labelWidth={460}
          marks={[
            {
              find: "new SNS.Topic(stack",
              t: "bad",
              label: "a CDK construct, imported at runtime",
            },
            { find: "depends: topic", t: "bad", label: "every dependency listed and drilled in" },
          ]}
        />
        <div style={{ fontFamily: hand, fontSize: 44, color: brand.red }}>
          ✗ every Lambda bundle ships the whole CDK
        </div>
      </Col>
    ),
  },
  {
    id: "static-analysis",
    act: I,
    heading: "Problem: static analysis has to see inside every function",
    title: "Static analysis has to see inside every function",
    notes:
      "The other way: drop the declarations and analyse the code. That's what Functionless did with a compiler plugin. It walks the function's syntax tree, sees table.delete, and infers the DynamoDB permission. That works, until a function is passed in. Which function is remove? It depends on the caller, so reading this body tells you nothing. The analysis leaks: to know what one function needs, it has to read every function it calls.",
    body: () => (
      <Col gap={28} align="center">
        <Code
          code={K.FUNCTIONLESS}
          size={28}
          badge="Functionless"
          labelWidth={480}
          marks={[
            {
              find: "table.delete({ id })",
              t: "good",
              label: "read the body: dynamodb:DeleteItem ✓",
            },
          ]}
        />
        <Code
          code={K.FUNCTIONLESS_PASSED}
          size={28}
          badge="Functionless"
          labelWidth={480}
          marks={[{ find: "remove(id)", t: "bad", label: "which function is remove? ✗" }]}
        />
      </Col>
    ),
  },
  {
    id: "type-says",
    act: I,
    heading: "Unless its type says what it needs",
    title: "Unless its type says what it needs",
    notes:
      "But what if the type of remove told us? Imagine Promise had a second parameter that lists what the function needs from the outside world. Here, permission to delete an item.",
    body: () => (
      <Code
        code={K.deleter("Promise<void, DeleteItem>")}
        size={26}
        badge="pseudo-code"
        labelWidth={400}
        marks={[
          { find: "DeleteItem", t: "construct", kind: "box", label: "what it needs, in its type" },
        ]}
      />
    ),
  },
  {
    id: "type-checking",
    act: I,
    heading: "Then inferring permissions is just type checking",
    title: "Then inferring permissions is just type checking",
    notes:
      "Now nobody has to read the body. A type checker never looks inside the functions you call; it reads their signatures. The Function calls remove, so it needs DeleteItem too, and that's the policy. Higher-order functions just work.",
    body: () => (
      <Code
        code={K.deleter("Promise<void, DeleteItem>")}
        size={26}
        badge="pseudo-code"
        labelWidth={400}
        marks={[
          { find: "DeleteItem", t: "construct", kind: "box" },
          { find: "new Function", t: "construct", label: "so it needs DeleteItem too" },
        ]}
      />
    ),
  },
  {
    id: "errors-too",
    act: I,
    heading: "It could say how it fails too",
    title: "It could say how it fails too, that seems like a good idea 😏",
    notes: "And while we're at it, the type could say how the function fails, too.",
    body: () => (
      <Code
        code={K.deleter("Promise<void, NotFound, DeleteItem>")}
        size={26}
        badge="pseudo-code"
        labelWidth={400}
        marks={[{ find: "NotFound", t: "bad", kind: "box", label: "how it fails" }]}
      />
    ),
  },
  {
    id: "familiar",
    act: I,
    heading: "Wait… this looks familiar",
    title: "Wait… this looks familiar",
    notes: "Wait. A value, an error, and its requirements. We've seen this before.",
    body: () => (
      <Code
        code={K.deleter("Effect<void, NotFound, DeleteItem>")}
        size={26}
        labelWidth={400}
        marks={[
          {
            find: "Effect<void, NotFound, DeleteItem>",
            t: "good",
            kind: "box",
            label: "oh. it's an Effect",
          },
        ]}
      />
    ),
  },
  {
    id: "effect-type",
    act: I,
    heading: "We re-invented Effect",
    title: "We re-invented Effect",
    notes:
      "We re-invented Effect. A is what it returns, E is how it fails, and R is what it needs from the outside world. R is the type I was missing: inferring what a function needs is just type inference.",
    body: () => (
      <Col gap={56} align="center">
        <div style={{ fontFamily: mono, fontSize: 150, letterSpacing: -4 }}>
          Effect&lt;<C t="muted">A</C>, <C t="muted">E</C>, <C t="construct">R</C>&gt;
        </div>
        <div style={{ display: "flex", gap: 80, fontSize: 36 }}>
          <span>
            <M t="muted">A</M> what it returns
          </span>
          <span>
            <M t="muted">E</M> how it fails
          </span>
          <span>
            <M t="construct">R</M> <C t="construct">what it needs</C>
          </span>
        </div>
      </Col>
    ),
  },

  // ── Act II ────────────────────────────────────────────────────────────
  {
    id: "act-2",
    heading: "Act II: The leak",
    notes:
      "So I built it the obvious way first. It didn't work, and how it fails is the point of this talk.",
    body: () => <Divider n="II" title="The leak" sub="my first design, and why it broke" />,
  },
  {
    id: "inferred",
    act: II,
    heading: "First try: infer the requirement from usage",
    title: "First try: infer the requirement from usage",
    notes:
      "My first try looked exactly like the imagined language. Call bucket.get, and the type of that call carries the requirement: R2.GetObject on Uploads. Provide a Layer for it and you get exactly that permission. Least privilege, checked by the compiler. I was very pleased with myself.",
    body: () => (
      <Col gap={36} align="center">
        <Code
          code={K.INFERRED}
          size={30}
          badge="abandoned design"
          labelWidth={480}
          marks={[
            {
              find: 'bucket.get("hello.txt")',
              t: "construct",
              label: "requires R2.GetObject<Uploads>",
            },
          ]}
        />
        <div style={{ fontFamily: mono, fontSize: 30 }}>
          fetch: Effect&lt;Response, never, <C t="construct">R2.GetObject&lt;Uploads&gt;</C>&gt;
        </div>
      </Col>
    ),
  },
  {
    id: "wrong-phase",
    act: II,
    heading: "Problem 1: the requirement lands in the wrong phase",
    title: "Problem 1: the requirement lands in the wrong phase",
    notes:
      "First problem. The requirement is on fetch, so that's where you provide its Layer. But fetch runs per request, and permissions are granted at deploy. To move it up to construction, you dig into the return type, find fetch, and hoist its requirements. That's peeking inside a function again: Functionless, with types instead of a compiler.",
    body: () => (
      <Col gap={32} align="center">
        <Code
          code={K.INFERRED_ON_FETCH}
          size={28}
          badge="abandoned design"
          labelWidth={420}
          tints={[{ lines: [4, 7], t: "runtime" }]}
          marks={[
            {
              find: "Effect.provide(R2.ReadBucket(bucket))",
              t: "bad",
              kind: "box",
              label: "grant a permission… per request?",
            },
          ]}
        />
        <Code
          code={K.HOIST_TYPE}
          size={26}
          file="the workaround: peek inside fetch's type"
          labelWidth={420}
          marks={[{ find: "infer R", t: "bad", label: "peeking inside again" }]}
        />
      </Col>
    ),
  },
  {
    id: "every-path",
    act: II,
    heading: "Problem 2: a type is every path at once",
    title: "Problem 2: a type is every path at once",
    notes:
      "Second problem: conditional infrastructure. Say there's a Logs bucket only in dev, and fetch writes to it when it's there. The type can't know that write only happens in dev. fetch's type is the union of every path, so the write requirement is there in every stage, and production gets permission to write a bucket only dev uses. The type system just broke the goal it was meant to guarantee.",
    body: () => (
      <Code
        code={K.INFERRED_DEV}
        size={26}
        badge="abandoned design"
        labelWidth={440}
        marks={[
          { find: "dev ? yield* Logs : undefined", t: "muted", label: "only in dev" },
          {
            find: 'logs.put("last-read", file)',
            t: "construct",
            label: "R2.PutObject<Logs>, in every stage",
          },
          { find: "R2.WriteBucket(Logs)", t: "bad", kind: "box", label: "prod can write Logs ✗" },
        ]}
      />
    ),
  },
  {
    id: "leak",
    act: II,
    heading: "Problem 3: the implementation leaks into the interface",
    title: "Problem 3: the implementation leaks into the interface",
    notes:
      "And the one that killed it. Take an ordinary Effect service, Storage, with a get method. Implement it on R2, and get now requires R2.GetObject on Uploads. That doesn't fit the interface, so the only fix is to write R2, and the bucket, into the interface. Now try an S3 implementation: its get requires S3.GetObject, and the interface already promised R2. There can never be a second implementation, which was the whole point of a service.",
    body: () => (
      <Code
        code={K.LEAK}
        size={26}
        badge="abandoned design"
        labelWidth={500}
        marks={[
          {
            find: "R2.GetObject<Uploads>",
            t: "bad",
            kind: "box",
            label: "the implementation, in the contract",
          },
          {
            find: "bucket.get(key)",
            nth: 1,
            t: "bad",
            label: "needs S3.GetObject<Files>: doesn't fit ✗",
          },
        ]}
      />
    ),
  },
  {
    id: "lesson",
    act: II,
    heading: "Requirements inferred from usage leak into the contract",
    notes:
      "So here's the lesson. When a function's requirements are inferred from how it uses things, they end up in its type, and its type is its contract. Every caller now depends on how it's implemented. That's broken encapsulation.",
    body: () => (
      <Statement sub="a method's type is its contract, so what it touches becomes everyone's problem">
        Requirements inferred from usage
        <br />
        <C t="bad">leak into the contract.</C>
      </Statement>
    ),
  },

  // ── Act III ───────────────────────────────────────────────────────────
  {
    id: "act-3",
    heading: "Act III: The effectful constructor",
    notes: "The fix was the pattern from the first slide.",
    body: () => (
      <Divider n="III" title="The effectful constructor" sub="Effect already had the answer" />
    ),
  },
  {
    id: "clean",
    act: III,
    heading: "Yield in the body, close over in the methods",
    title: "Yield in the body, close over in the methods",
    notes:
      "Effect already solved this. A Layer doesn't reach for its dependencies inside each method. It yields them once, in the body, and returns methods that close over them. The requirement sits on the Layer, not on get. So the interface says nothing about Database, and any implementation can sit behind it.",
    body: () => (
      <>
        <Code
          code={K.SERVICE_AND_LIVE}
          size={28}
          labelWidth={420}
          tints={[
            { lines: [7, 8], t: "construct" },
            { lines: [9, 11], t: "runtime" },
          ]}
          marks={[
            { find: "Effect<File, NotFound>", t: "good", label: "no Database here" },
            { find: "yield* Database", t: "construct", label: "the requirement lives here" },
          ]}
        />
        <Panel title="the types" width={520}>
          <div style={{ fontFamily: mono, fontSize: 24, lineHeight: 1.7 }}>
            <C t="muted">get:</C> Effect&lt;File, NotFound&gt;
            <br />
            <C t="muted">StorageLive:</C>
            <br />
            &nbsp;&nbsp;Layer&lt;Storage, never, <C t="construct">Database</C>&gt;
          </div>
        </Panel>
      </>
    ),
  },
  {
    id: "constructor",
    act: III,
    heading: "It's a constructor, with typed dependencies",
    title: "It's a constructor, with typed dependencies",
    notes:
      "This is just a class constructor. Take your dependencies once, up front, and the methods use them. The difference is that the constructor is an Effect, so what it needs is tracked in its type, and it can do work while it's being built. That's why it's called an effectful constructor.",
    body: () => (
      <Col gap={28}>
        <Code
          code={K.STORAGE_CLASS}
          file="a class"
          size={28}
          labelWidth={480}
          marks={[{ find: "private db: Database", t: "construct", label: "dependencies, once" }]}
        />
        <Code
          code={K.STORAGE_LAYER}
          file="an effectful constructor"
          size={28}
          labelWidth={480}
          marks={[
            { find: "yield* Database", t: "construct", label: "dependencies, once, typed in R" },
            { find: "db.get(key)", t: "runtime", label: "methods close over them" },
          ]}
        />
      </Col>
    ),
  },
  {
    id: "cloud-shape",
    act: III,
    heading: "A cloud program has exactly the same shape",
    title: "A cloud program has exactly the same shape",
    notes:
      "Then it clicked. Look at a cloud program written with Effect. The body yields a bucket. It yields a binding: permission to read that bucket. And it returns a fetch handler that closes over the client. It's the same shape. A cloud program is an effectful constructor, and I'd been fighting the model instead of using it.",
    body: () => (
      <Code
        code={K.WORKER}
        size={26}
        labelWidth={480}
        tints={[
          { lines: [5, 6], t: "construct" },
          { lines: [7, 12], t: "runtime" },
        ]}
        marks={[
          { find: 'R2.Bucket("Uploads")', t: "construct", label: "a resource" },
          { find: "R2.ReadBucket(bucket)", t: "construct", label: "a binding: just a dependency" },
          { find: 'uploads.get("hello.txt")', t: "runtime", label: "closes over the client" },
        ]}
      />
    ),
  },
  {
    id: "binding-dep",
    act: III,
    heading: "The requirement lands on the program, not on fetch",
    title: "The requirement lands on the program, not on fetch",
    notes:
      "And the requirement goes where it belongs. The constructor needs R2.BucketRead, and a Layer satisfies it at construction, which runs at deploy. fetch needs nothing about R2. Its only requirement is RuntimeContext, which says it can only run inside a deployed Worker. Any service built on top keeps a clean interface.",
    body: () => (
      <>
        <Code
          code={K.WORKER}
          size={24}
          focus={[
            [6, 6],
            [13, 13],
          ]}
          tints={[{ lines: [6, 6], t: "construct" }]}
        />
        <Col gap={32}>
          <Panel title="construction needs" t="construct" width={540}>
            <Chip t="construct" note="satisfied by R2.ReadBucketBinding">
              R2.BucketRead
            </Chip>
          </Panel>
          <Panel title="fetch needs" t="runtime" width={540}>
            <Chip t="runtime" note="nothing about R2, or which bucket">
              RuntimeContext
            </Chip>
          </Panel>
        </Col>
      </>
    ),
  },
  {
    id: "two-faces",
    act: III,
    heading: "A binding Layer has two faces",
    title: "A binding Layer has two faces",
    notes:
      "Here's what the binding Layer does, simplified. It's an effectful constructor too. Face one runs at deploy: it attaches the binding to the Worker, which for AWS would be the IAM policy statement. Face two runs inside the Worker: it returns the typed client. Same code, two phases, and the caller sees neither.",
    body: () => (
      <Code
        code={K.BINDING_LAYER}
        size={24}
        badge="simplified"
        labelWidth={520}
        tints={[
          { lines: [7, 11], t: "construct" },
          { lines: [12, 12], t: "runtime" },
        ]}
        marks={[
          {
            find: "worker.bind",
            t: "construct",
            label: "face 1, at deploy: attach the binding (or IAM policy)",
          },
          {
            find: "makeReadClient(env[bucket.LogicalId])",
            t: "runtime",
            label: "face 2, in the Worker: the typed client",
          },
        ]}
      />
    ),
  },
  {
    id: "run-is-analysis",
    act: III,
    heading: "Running the constructor is the analysis",
    title: "Running the constructor is the analysis",
    notes:
      "And the conditional case fixes itself. Conditional infrastructure is just an if in the constructor. We don't analyse the code to find out what it might touch. We run the constructor, and whatever it yields is what it gets. In dev it yields the Logs binding. In production it never does, so production never gets the permission.",
    body: () => (
      <>
        <Code
          code={K.CONDITIONAL}
          size={22}
          tints={[{ lines: [2, 3], t: "construct" }]}
          marks={[{ find: "dev ? yield* R2.WriteBucket(yield* Logs) : undefined", t: "construct" }]}
        />
        <Col gap={20}>
          <div style={{ fontSize: 26, color: brand.fgMuted }}>stage: dev</div>
          <Diagram
            width={620}
            height={200}
            nodes={[
              { id: "api", x: 0, y: 60, w: 180, title: "Api", t: "runtime" },
              { id: "u", x: 400, y: 0, w: 220, title: "Uploads", t: "construct" },
              { id: "l", x: 400, y: 120, w: 220, title: "Logs", t: "construct" },
            ]}
            edges={[
              { from: "api", to: "u", label: "read", t: "good" },
              { from: "api", to: "l", label: "write", t: "good" },
            ]}
          />
          <div style={{ fontSize: 26, color: brand.fgMuted, marginTop: 24 }}>stage: prod</div>
          <Diagram
            width={620}
            height={200}
            nodes={[
              { id: "api", x: 0, y: 60, w: 180, title: "Api", t: "runtime" },
              { id: "u", x: 400, y: 0, w: 220, title: "Uploads", t: "construct" },
              { id: "l", x: 400, y: 120, w: 220, title: "Logs", ghost: true },
            ]}
            edges={[{ from: "api", to: "u", label: "read", t: "good" }]}
          />
        </Col>
      </>
    ),
  },
  {
    id: "properties",
    act: III,
    heading: "What the effectful constructor gives you",
    title: "What the effectful constructor gives you",
    notes:
      "So here's what this one shape buys you. Encapsulation: the contract says what it does, never what it needs. Substitution: swap the Layer and the contract stays the same. Composition: constructors yield other constructors, and requirements bubble up through R until something satisfies them. And discovery by running it: execute the construction phase and you get the full graph and every grant, without any static analysis. Now let's see all four across a whole system.",
    body: () => (
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 36, width: 1500 }}>
        {[
          {
            h: "Encapsulation",
            b: "the contract says what it does, never what it needs",
            t: "good" as Tone,
          },
          { h: "Substitution", b: "swap the Layer, keep the contract", t: "runtime" as Tone },
          {
            h: "Composition",
            b: "constructors yield constructors; R bubbles up until it's satisfied",
            t: "construct" as Tone,
          },
          {
            h: "Discovery by running",
            b: "running construction produces the graph and every grant",
            t: "iac" as Tone,
          },
        ].map((x) => (
          <Panel key={x.h} t={x.t}>
            <div style={{ fontFamily: serif, fontSize: 50, fontWeight: 600, color: tone[x.t] }}>
              {x.h}
            </div>
            <div style={{ fontSize: 32, marginTop: 12 }}>{x.b}</div>
          </Panel>
        ))}
      </div>
    ),
  },

  // ── Act IV ────────────────────────────────────────────────────────────
  {
    id: "act-4",
    heading: "Act IV: One system, top to bottom",
    notes:
      "Let's build a bank. An AI assistant on top, a domain model in the middle, cloud infrastructure underneath. Same shape at every level.",
    body: () => (
      <Divider
        n="IV"
        title="One system, top to bottom"
        sub="Alchemy AI → Alchemy Domain → Alchemy IaC"
      />
    ),
  },
  {
    id: "bank-map",
    act: IV,
    heading: "A bank, in three layers",
    title: "A bank, in three layers",
    notes:
      "Here's the system. On top, an AI Assistant that helps a customer with their account, with a tool to save statements. In the middle, the Bank domain model: accounts, transfers, a fraud-review policy, and a ledger. At the bottom, the infrastructure: a Worker, Durable Objects, a D1 database, and an S3 bucket on another cloud. We'll walk down it, and at each level look at two things: the contract the caller sees, and what the constructor quietly closes over.",
    body: () => (
      <Diagram
        width={1600}
        height={760}
        groups={[
          { label: "Alchemy AI", x: 0, y: 0, w: 1600, h: 200, t: "ai" },
          { label: "Alchemy Domain", x: 0, y: 250, w: 1600, h: 220, t: "domain" },
          { label: "Alchemy IaC", x: 0, y: 520, w: 1600, h: 240, t: "iac" },
        ]}
        nodes={[
          {
            id: "assistant",
            x: 360,
            y: 70,
            w: 300,
            title: "Assistant",
            sub: "AI.Process",
            t: "ai",
          },
          { id: "tool", x: 1000, y: 70, w: 300, title: "SaveStatement", sub: "AI.Tool", t: "ai" },
          {
            id: "account",
            x: 120,
            y: 330,
            w: 280,
            title: "Account",
            sub: "Aggregate",
            t: "domain",
          },
          { id: "fraud", x: 480, y: 330, w: 280, title: "FraudReview", sub: "Policy", t: "domain" },
          { id: "ledger", x: 840, y: 330, w: 280, title: "LedgerStore", sub: "port", t: "domain" },
          {
            id: "worker",
            x: 60,
            y: 610,
            w: 280,
            title: "BankWorker",
            sub: "Cloudflare.Worker",
            t: "iac",
          },
          {
            id: "do",
            x: 420,
            y: 610,
            w: 280,
            title: "Bank.Domain",
            sub: "Durable Objects",
            t: "iac",
          },
          { id: "d1", x: 840, y: 610, w: 280, title: "LedgerDatabase", sub: "D1", t: "iac" },
          {
            id: "s3",
            x: 1240,
            y: 610,
            w: 280,
            title: "Statements",
            sub: "AWS S3 Bucket",
            t: "iac",
          },
        ]}
        edges={[
          { from: "assistant", to: "account", label: "sends commands", t: "ai" },
          { from: "assistant", to: "tool", label: "calls", t: "ai" },
          { from: "tool", to: "s3", t: "ai" },
          { from: "fraud", to: "account", t: "domain" },
          { from: "ledger", to: "d1", t: "domain" },
          { from: "account", to: "do", t: "domain" },
          { from: "worker", to: "do", t: "iac" },
        ]}
      />
    ),
  },
  {
    id: "process",
    act: IV,
    heading: "AI: a process is prose that mentions what it may use",
    title: "AI: a process is prose that mentions what it may use",
    notes:
      "Start at the top. An AI process is prose. Everything it mentions is a real reference: a command on the Bank model, a view, a tool. Each mention becomes a tool the LLM can call, and each one is also a requirement on the Layer. The session can do what its prose mentions and nothing else. A caller only sees Assistant: get a session, prompt it.",
    body: () => (
      <Code
        code={K.PROCESS}
        size={26}
        labelWidth={480}
        tints={[{ lines: [8, 10], t: "construct" }]}
        marks={[
          {
            find: "Bank.DepositMoney",
            t: "domain",
            label: "a Domain command → a tool + a requirement",
          },
          { find: "SaveStatement", nth: 0, t: "ai", label: "an AI tool → a requirement" },
        ]}
      />
    ),
  },
  {
    id: "tool",
    act: IV,
    heading: "A tool is an effectful constructor",
    title: "A tool is an effectful constructor",
    notes:
      "A tool's class is its contract: the parameters and result the LLM sees. Its implementation is an effectful constructor. It yields an S3 bucket and a PutObject binding, and returns the handler that closes over them. This runs in a Cloudflare Worker, so the HTTP Layer mints an AWS identity that can do exactly s3:PutObject on that one bucket. The LLM never sees S3. The process doesn't either.",
    body: () => (
      <>
        <Code
          code={K.TOOL}
          size={24}
          labelWidth={380}
          tints={[
            { lines: [5, 5], t: "construct" },
            { lines: [7, 9], t: "runtime" },
          ]}
          marks={[
            {
              find: "AWS.S3.PutObject(yield* Statements)",
              t: "construct",
              label: "closes over a bucket + a grant",
            },
            { find: "AWS.S3.PutObjectHttp", t: "iac", label: "how: over HTTP, from Cloudflare" },
          ]}
        />
        <Col gap={28}>
          <Panel title="the LLM sees" t="ai" width={420}>
            <M>save_statement(accountId, markdown)</M>
          </Panel>
          <Panel title="deploy grants" t="iac" width={420}>
            <M>s3:PutObject</M>
            <br />
            <M t="muted">on statements-…/*</M>
          </Panel>
        </Col>
      </>
    ),
  },
  {
    id: "aggregate",
    act: IV,
    heading: "Domain: the model is pure rules",
    title: "Domain: the model is pure rules",
    notes:
      "Now the middle layer. The Bank's aggregates are pure business rules: given the state and a command, decide which events happen, or reject. No database, no cloud, no I/O. This is what the process's mentions pointed at.",
    body: () => (
      <Code
        code={K.AGGREGATE}
        size={26}
        labelWidth={420}
        marks={[{ find: "decide: {", t: "good", label: "no database, no cloud, no I/O" }]}
      />
    ),
  },
  {
    id: "policy",
    act: IV,
    heading: "A policy is an effectful constructor",
    title: "A policy is an effectful constructor",
    notes:
      "Behaviour that reaches outside the model is a policy, and a policy's implementation is an effectful constructor. FraudReview yields the FraudCheck external system and the Account aggregate, then returns the handler that runs whenever an account's daily outflow crosses the threshold. Same shape as the tool, same shape as the Worker.",
    body: () => (
      <Code
        code={K.POLICY_LIVE}
        size={22}
        labelWidth={440}
        tints={[
          { lines: [8, 9], t: "construct" },
          { lines: [11, 14], t: "runtime" },
        ]}
        marks={[
          { find: "yield* FraudCheck", t: "construct", label: "an external system" },
          { find: "yield* Account", t: "construct", label: "an aggregate's client" },
          {
            find: "Effect.fn(function* ({ source, event })",
            t: "runtime",
            label: "runs on every event",
          },
        ]}
      />
    ),
  },
  {
    id: "port",
    act: IV,
    heading: "Ports keep the infrastructure out of the model",
    title: "Ports keep the infrastructure out of the model",
    notes:
      "Where does the ledger live? The domain package declares a port, LedgerStore, with no mention of a database. The server package implements it with an effectful constructor that yields a D1 database and a query binding. That's Problem 3 from earlier, solved: the D1 requirement lives in the constructor, so the interface stays clean and the tests run the same port in memory.",
    body: () => (
      <Col gap={24}>
        <Code
          code={K.PORT}
          size={22}
          labelWidth={500}
          marks={[{ find: "LedgerStore,", t: "good", label: "no D1 here" }]}
        />
        <Code
          code={K.ADAPTER}
          size={22}
          labelWidth={500}
          marks={[
            {
              find: "Cloudflare.D1.QueryDatabase(yield* LedgerDatabase)",
              t: "construct",
              label: "a D1 database + its binding",
            },
          ]}
        />
      </Col>
    ),
  },
  {
    id: "hosting",
    act: IV,
    heading: "Where it all runs is just more Layers",
    title: "Where it all runs is just more Layers",
    notes:
      "Choosing where things run is just more Layers. The Bank runs on Durable Objects, with its ledger in D1. Swap layerDurableObjects for Domain.InMemory and nothing else changes. Each Assistant session is a Durable Object too, built with the harness, the bank and the tool it mentions. The process needs the bank, and a bank policy can start the process. The host closes that loop.",
    body: () => (
      <Code
        code={K.HOSTING}
        size={22}
        labelWidth={540}
        marks={[
          {
            find: "DomainCloudflare.layerDurableObjects()",
            t: "iac",
            label: "or Domain.InMemory: nothing else changes",
          },
          {
            find: "AICloudflare.DurableObjectSessions(",
            t: "ai",
            label: "each session is a Durable Object",
          },
          {
            find: "Harness, BankLive, SaveStatementLive",
            t: "construct",
            label: "what the prose mentioned",
          },
        ]}
      />
    ),
  },
  {
    id: "worker",
    act: IV,
    heading: "The Worker closes over the whole bank",
    title: "The Worker closes over the whole bank",
    notes:
      "The Worker is one more effectful constructor. It yields the customer API, and it yields Assistant: an entire AI agent, as a dependency. fetch closes over both. Notice what isn't here: no S3, no D1, no Durable Object classes, no IAM. They're all in there, enclosed.",
    body: () => (
      <Code
        code={K.BANK_WORKER}
        size={21}
        labelWidth={460}
        tints={[
          { lines: [5, 6], t: "construct" },
          { lines: [7, 16], t: "runtime" },
        ]}
        marks={[
          { find: "yield* Assistant", t: "ai", label: "a whole AI agent, as a dependency" },
          { find: "Effect.provide(Live)", t: "construct", label: "everything below, enclosed" },
        ]}
      />
    ),
  },
  {
    id: "stack",
    act: IV,
    heading: "The Stack satisfies the last requirement",
    title: "The Stack satisfies the last requirement",
    notes:
      "At the very top, the Stack is the last constructor. It yields the Worker. Everything still left in R at this point is a provider: the code that creates Workers, Durable Objects, D1 databases and S3 buckets. The Stack provides them, R reaches never, and it compiles. None of that provisioning code ships in the Worker's bundle.",
    body: () => (
      <>
        <Code
          code={K.STACK}
          size={26}
          tints={[{ lines: [4, 8], t: "iac" }]}
          marks={[{ find: "yield* BankWorker", t: "construct" }]}
        />
        <Panel title="R at the Stack" t="iac" width={560}>
          <Chip t="iac">Provider&lt;Cloudflare.Worker&gt;</Chip>
          <Chip t="iac">Provider&lt;DurableObjectNamespace&gt;</Chip>
          <Chip t="iac">Provider&lt;D1.Database&gt;</Chip>
          <Chip t="iac">Provider&lt;AWS.S3.Bucket&gt;</Chip>
          <div style={{ fontFamily: hand, fontSize: 36, color: brand.moss, marginTop: 8 }}>
            providers → R = never ✓
          </div>
        </Panel>
      </>
    ),
  },
  {
    id: "bubble",
    act: IV,
    heading: "Requirements bubble up until something satisfies them",
    title: "Requirements bubble up until something satisfies them",
    notes:
      "Here's the whole picture as types. Each level's contract is small. Each level's R is satisfied by the level below, and what's left bubbles up. By the time you reach the Stack, all that's left is how to create resources. The AI layer never learned about S3. The domain never learned about D1.",
    body: () => (
      <div style={{ display: "flex", flexDirection: "column", gap: 18, width: 1560 }}>
        {[
          {
            l: "Assistant",
            t: "ai" as Tone,
            c: "get(id).prompt(text)",
            r: "Bank · SaveStatement · Harness",
          },
          {
            l: "SaveStatement",
            t: "ai" as Tone,
            c: "save_statement(accountId, markdown)",
            r: "S3.PutObject<Statements>",
          },
          {
            l: "FraudReview",
            t: "domain" as Tone,
            c: "on DailyOutflowExceeded",
            r: "FraudCheck · Account",
          },
          {
            l: "LedgerStore",
            t: "domain" as Tone,
            c: "record · forAccount",
            r: "D1.QueryDatabase<LedgerDatabase>",
          },
          { l: "BankWorker", t: "iac" as Tone, c: "fetch", r: "Provider<Worker | DO | D1 | S3>" },
          { l: "Stack", t: "iac" as Tone, c: "{ url }", r: "never" },
        ].map((row) => (
          <div
            key={row.l}
            style={{
              display: "grid",
              gridTemplateColumns: "300px 1fr 1fr",
              gap: 24,
              alignItems: "center",
            }}
          >
            <div style={{ fontSize: 34, fontWeight: 600, color: tone[row.t] }}>{row.l}</div>
            <div
              style={{
                fontFamily: mono,
                fontSize: 24,
                padding: "14px 20px",
                background: brand.panel,
                borderRadius: 10,
                border: `1px solid ${brand.border}`,
              }}
            >
              <C t="muted">contract </C>
              {row.c}
            </div>
            <div
              style={{
                fontFamily: mono,
                fontSize: 24,
                padding: "14px 20px",
                background: `${tone.construct}10`,
                borderRadius: 10,
                border: `1px solid ${tone.construct}66`,
              }}
            >
              <C t="construct">R </C>
              {row.r}
            </div>
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "graph",
    act: IV,
    heading: "alchemy deploy runs the constructors, and the graph falls out",
    title: "alchemy deploy runs the constructors, and the graph falls out",
    notes:
      "Then alchemy deploy runs the construction phase. Every resource yielded becomes a node, every binding becomes an edge with its grant, and the plan shows exactly that. Nobody wrote this graph down, and nobody wrote these permissions. Running the constructors found them.",
    body: () => (
      <Diagram
        width={1560}
        height={720}
        nodes={[
          {
            id: "w",
            x: 620,
            y: 300,
            w: 320,
            title: "BankWorker",
            sub: "Cloudflare.Worker",
            t: "iac",
          },
          {
            id: "do",
            x: 0,
            y: 60,
            w: 340,
            title: "Bank.Domain",
            sub: "Durable Object class",
            t: "domain",
          },
          {
            id: "ai",
            x: 0,
            y: 540,
            w: 340,
            title: "AssistantProcess",
            sub: "Durable Object class",
            t: "ai",
          },
          { id: "d1", x: 1220, y: 60, w: 340, title: "LedgerDatabase", sub: "D1", t: "iac" },
          {
            id: "s3",
            x: 1220,
            y: 540,
            w: 340,
            title: "Statements",
            sub: "AWS S3 Bucket",
            t: "iac",
          },
        ]}
        edges={[
          { from: "w", to: "do", label: "durable_object_namespace", t: "domain" },
          { from: "w", to: "ai", label: "durable_object_namespace", t: "ai" },
          { from: "w", to: "d1", label: "d1 binding", t: "iac" },
          { from: "w", to: "s3", label: "s3:PutObject", t: "iac" },
        ]}
      />
    ),
  },

  // ── Close ─────────────────────────────────────────────────────────────
  {
    id: "every-scale",
    act: V,
    heading: "The same shape at every scale",
    title: "The same shape at every scale",
    notes:
      "Step back. A service, a domain policy, a tool, an agent, a Worker, a whole Stack. Every one of them is the same shape: take what you need once, return what you do. That's why they compose. The contract is always small, and the dependencies are always enclosed.",
    body: () => (
      <div style={{ display: "flex", flexDirection: "column", gap: 16, width: 1500 }}>
        {[
          { k: "Service", y: "Database", r: "{ get }" },
          { k: "Domain policy", y: "FraudCheck, Account", r: "(event) => …" },
          { k: "AI tool", y: "S3.PutObject(Statements)", r: "(args) => …" },
          { k: "AI process", y: "Bank.DepositMoney, SaveStatement", r: "a session" },
          { k: "Worker", y: "CustomerApi, Assistant", r: "{ fetch }" },
          { k: "Stack", y: "BankWorker", r: "{ url }" },
        ].map((x) => (
          <div
            key={x.k}
            style={{
              display: "grid",
              gridTemplateColumns: "300px 1fr 360px",
              gap: 24,
              fontSize: 34,
              alignItems: "center",
            }}
          >
            <div style={{ fontWeight: 600 }}>{x.k}</div>
            <div style={{ fontFamily: mono, fontSize: 28 }}>
              <C t="construct">yield* </C>
              {x.y}
            </div>
            <div style={{ fontFamily: mono, fontSize: 28 }}>
              <C t="runtime">return </C>
              {x.r}
            </div>
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "close",
    heading: "Take what you need. Return what you do.",
    notes:
      "Take what you need. Return what you do. That's the effectful constructor, and it's how you build a whole system out of pieces that never leak into each other. Thank you.",
    body: () => (
      <Statement sub={<span style={{ fontFamily: mono, fontSize: 32 }}>alchemy.run</span>}>
        <C t="construct">Take what you need.</C>
        <br />
        <C t="runtime">Return what you do.</C>
      </Statement>
    ),
  },
];
