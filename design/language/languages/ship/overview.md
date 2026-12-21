# Ship

> A statically typed, ML-family language whose codebase is a content-addressed database of definitions instead of a folder of files. Around that store it puts effect and error rows in every signature, OxCaml-style modes over a garbage collector, and tests that live beside the code as first-class definitions.

Made by TJ DeVries · public nightlies since 2026 (no versioned release; first date not published), current build `e98ead44` published 2026-12-20 · compiles to native code (LLVM), JavaScript, JVM/Android bytecode and WebGL shaders; only a Linux x86-64 archive is published · experimental, closed source, no license ("DO NOT USE THIS FOR ANYTHING REAL").

Snippets are labelled **(real)**, copied or lightly abridged from the book at `https://ship-lang.dev/book/<chapter>/` (chapter named), or **(sketch)**, written for this page and never compiled. Lines starting `;>` or `// error:` are compiler messages as the book prints them. Ship was not installed or run.

## The pitch in one program

An invariant on a type, a function that may fail, a caller that handles every failure, and the test that pins it all. **(real, abridged and annotated, `errors`)**

```ship
/// Validate TCP port range 1..=65535
fn check_port(p: Int): Unit effects [] errors [:bad_port(Int)] =
  if p < 1 || p > 65535 { error :bad_port(p) };       // raise a tag: no exception type to declare

type PortRange #{                                       // #{ ... } attaches metadata to a declaration
  ensure = fn(r: PortRange) {                           // runs on construction, `with` updates and decoding
    if r.low > r.high { error :inverted(r.low, r.high) }
  };
} = {
  low: Int #{ ensure = check_port; };
  high: Int #{ ensure = check_port; }
};

/// Constant construction is proven at compile time, so its error row is empty
fn standard_web_ports(): PortRange errors [] =
  PortRange { low = 80, high = 443 };

fn describe_range(lo: Int, hi: Int): String =           // no `errors` row: every tag is handled
  match dynamic_range(lo, hi) {                         // dynamic_range builds a PortRange from its inputs
    | r -> f"${r.low}..${r.high}"
    | error :bad_port(p) -> f"bad port ${p}"            // success and failure arms in one match
    | error :inverted(a, b) -> f"inverted ${a}>${b}"
  };

let errors_test =                                       // a test is a definition, stored and hashed like code
  test(
    "Typed error rows, comptime-proven ensures, and exhaustive error matching",
    #expect describe_range(9000, 8000) == "inverted 9000>8000",
    #expect.error(dynamic_range(70000, 80), :bad_port(70000))
  );
```

Three things happened that most languages leave to convention. `dynamic_range` (not shown) builds a `PortRange` from run-time inputs, so the tags `:bad_port` and `:inverted` sit in its error row; the `match` handles both, so nothing is left in `describe_range`'s inferred row (had it declared `errors []` and dropped an arm, that would be a compile error). `standard_web_ports` declares `errors []` although construction can fail: the compiler ran `ensure` on the constants and proved it cannot. And none of this sits in a file: each definition, the test included, is a node in the workspace database, addressed by `ship:` URI and hashed, so editing `check_port`'s body re-runs `errors_test` without re-typechecking its callers.

## What makes it different

### One definition, two views, stored by hash

The store keeps a canonical S-expression tree ("Tree") per definition; the ML-like "Surface" syntax is a projection of it. Edits are structured batches sent to a daemon, with a reason, not file saves. **(real, `domain-modeling` and the code reference)**

```ship
fn task_complete(t: TaskState): TaskState errors [:already_done] =
  if t.done { error :already_done } else { { t with done = true } };
```

```lisp
(fn task_complete ((t TaskState))
  (returns TaskState) (errors :already_done)
  (if (.done t) (error :already_done) (with t .done true)))
```

```bash
ship edit def add apps/demo@live --into App '(fn scale ((value Int) (?factor Int (= 2))) (returns Int) (* value factor))' --why "Functions and pipes"
```

The daemon replies with verdicts that name definitions by URI (`ship:app@live#M/Point`), and its hash ladder separates a body edit from a signature edit, so callers are re-checked only when a signature changes ([tooling](tooling.md#the-hash-ladder)).

### Effect rows list exactly what code touches

A function's type lists the services it uses (`effects`), the tags it may raise (`errors`), the foreign libraries it calls (`provides`) and what it must never do (`forbid`). A service is a module interface; `provide` installs an implementation for a block. **(real, `effects`)**

```ship
module service interface Counter {
  op next(): Int;
}

module struct MemoryCounter <: Counter {           // `<:` = implements
  fn drop(self: t @ local, exit: Std.Provided): Unit = ();
  fn init(start: Int): t = t(value = start);
  fn next(self: t @ local): Int = { let cur = self.value; self.value := cur + 1; cur };
  type t = { value: mut Int };
}

fn pair_ids(): (Int, Int) effects [Counter] = (Counter.next(), Counter.next());

// in a test:
provide c = MemoryCounter(10) <: Counter { #expect pair_ids() == (10, 11) },
```

The call sites are plain calls: there is no `async`/`await` and no monadic plumbing ("colourless" effects). Fibers, timers and I/O are services too, so a test can swap in `Std.Timer.Virtual` and let an hour pass in microseconds ([effects](effects.md#virtual-time-and-select)).

### Errors are polymorphic tags, and nothing may leak them

`:tag` values are structural variants whose rows are inferred, open (`[> :a]`) or closed (`[< :a]`). Top-level values, `comptime` blocks, a provider's `drop` and tests must handle everything. **(real, `errors`)**

```lisp
;> is declared to raise :timeout, but `divide(n, 0)` raises :division_by_zero
(fn narrow ((n Int)) (returns Int) (errors :timeout) (divide n 0))

;> `divide(1, 0)` raises :division_by_zero, which nothing handles: check it in an #expect, match it with an (error ...) arm, or expect it with #expect.error
(test "an error nothing handles"
  (let q (divide 1 0))
  (#expect (Std.Equality.equal q 0)))
```

The compiler rejected both; there is no `try`, no `?` and no exception: an unhandled tag simply flows into the caller's row until something matches it.

### Modes decide where values live and when they can be reused

Every value carries three compile-time labels, taken from OxCaml: locality (`@ local` may not escape, so it can live on the stack), uniqueness (`@ unique` is the only reference, so it can be updated in place) and linearity (`@ once` closures run at most once). Most are inferred; none exist at run time. **(real, `uniqueness`)**

```ship
fn transform_scores(scores: Std.Array(Int) @ unique): Std.Array(Int) effects [] errors [] =
  Std.Array.reverse(Std.Array.map(Std.Array.filter(scores, f = fn(x) { x >= 10 }), f = fn(x) { x * 2 }));
```

```ship
fn aliased_take(): String {
  let b = Std.String.Buf.new();
  let alias = b;
  Std.String.Buf.push(alias, "hello");
  Std.String.Buf.take(b)
}
// error: cannot satisfy `@ unique`: `b` is `@ aliased` (aliased by multiple uses of `b`)
```

On a unique array the ordinary `filter`/`map`/`reverse` calls compile to in-place loops with zero heap allocation; on an aliased one the same calls copy. Inference includes modes: `fn greet(user) = "Hi, " ++ name(user)` is given the type `fn(User) { String @ placed }` ([type system](type-system.md#modes), [memory](memory.md)).

### Allocation is an effect you can forbid

Garbage-collector allocation is itself an effect, so it can be denied transitively, and tests can pin exact heap usage in words. **(real, `introduction`, `modes`)**

```ship
/// Statically verified zero-GC kernel function: any transitive heap allocation fails at compile time.
fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] =
  (acc * 31 + byte_val) % 65521;

#expect.allocates(length_squared(Point { x = 3, y = 4 }), heap: 0),
```

The compiler also chooses packed layouts (a three-case enum takes two bits; `Option(Int)` is one word) and an internal "Facts" pass deletes bounds and overflow checks it can prove away ([runtime](runtime.md#facts-proofs-used-to-delete-checks)).

### `comptime` runs ordinary Ship, and only hermetic Ship

There is no separate macro language. `comptime { … }` evaluates any pure function in the compiler; `#( … )` quotes code, `$( … )` splices it, and a function marked `expands` is a macro. Compile-time code has its own closed effect row. **(real, `comptime`)**

```ship
fn twice_code(code: Std.Syntax.Expr): Std.Syntax.Expr = #($(code) + $(code));
fn expands double_expr(expr: Std.Syntax.Expr): Std.Syntax.Expr = twice_code(expr);

let fact6 = comptime { factorial_ct(6) },        // 720, computed by the compiler
#expect.expand(comptime { twice_code(#(5)) }, #(5 + 5))
```

```lisp
;> a `comptime` may perform Std.Asset.Build.Service, Std.Build.Service, Std.Codebase.Read.Service and Std.Files.Read.Service, but `Std.Console.Service.print("hi")` performs Std.Console.Service
(let greeting (comptime (Std.Console.Service.print "hi")))
```

Quotes are hygienic because a quoted name is a content-addressed identity, not a string, and everything a `comptime` reads is recorded in the cache key ([metaprogramming](metaprogramming.md#comptime-and-hermeticity)).

### Derivers write the boilerplate, and say why when they refuse

Every concrete data type gets JSON and binary codecs, equality, ordering, printing and cross-thread sharing derived. A deriver is an ordinary function over a type description; opting out propagates to every type that contains yours. **(real, `serialization`)**

```lisp
(type Secret (meta (Std.derive (Std.Derive.except Std.Wire.Encode))) (record (.pin Int)))
(type Vault (record (.owner String) (.secret Secret)))

;> `Std.Json.encode(vault)` needs Vault to have `Std.Wire.Encode`, but `Vault` has none: `Std.Wire.Encoder.field(slots, 1, value.secret)` needs Secret to have `Std.Wire.Encode`, but `Secret` has none: it is declared without `Std.Wire.Encode` via `derive` metadata
(fn send_vault ((vault Vault)) (returns String) (Std.Json.encode vault))
```

A secret cannot be serialized by accident, and the error shows the derived code that needed it ([metaprogramming](metaprogramming.md#behaviors-and-derivation)).

### Tests and expectations are syntax

`test(...)` is a value; `#expect`, `#expect.type`, `#expect.error`, `#expect.expand` and `#expect.allocates` assert values, inferred types, raised tags, macro output and heap words; `#observe` renders evidence for the book. **(real, `inference`, `testing`)**

```ship
let products_test =
  test(
    "Inferred signatures",
    #expect.type(greet, fn(User) { String @ placed }),
    #expect greet(User { name = "Ada", age = 36 }) == "Hi, Ada"
  );
```

A pending test must name a task note that exists, or the run fails; `ship test --mode both` runs the interpreter and the native build and compares their output ([tooling](tooling.md#testing)).

### Schemas, routes and policies are declarations

A `database` block derives row types, insert types, DDL, transactions and an in-memory test provider; a `module api` puts HTTP routes in the type and derives a client; its effect rows enforce architecture. **(real, `databases`, `datastar-guide`)**

```ship
database BookDemoDb: Sqlite {
  table Workspace {
    id: Int #{ database.key = Std.Database.Key.Generated; };
    seats: Int #{ database.default = Std.Database.Expr.int(5); };
    slug: String #{ database.unique = true; };
  }
}

module api CqrsApi /"guide" {
  op events(): Stream(effects [BoardRegion.Patch]) = GET /"cqrs"/"events";  // only reads push view patches
  op toggle(id: Int) #{ status = 204; }: Unit = POST /"cqrs"/"toggle"/{id};
}
```

`BookDemoDb.Workspace.New { slug = "ship-core" }` type-checks with `seats` omitted because it has a default. The standard library's `Std.Domain` builds entities, event-sourced aggregates and SQL pushdown on top ([domain](domain.md)).

### Merges pass gates written over structural diffs

Topics (`@live`, `@feat/x`) replace branches. A workspace policy rejects or warns on merges by matching patterns over the definition diff. **(real, `topic-policies`)**

```bash
ship query apps/tasks '(!only (doc _*))' -t @docs/guide --diff=@live   # any change on @docs/* that is not a doc edit
ship query <scope> "(#todo _*)" -t @feat/...                           # unfinished contract stubs
```

A module can declare its contract and a `#todo`, so callers type-check before the implementation exists, and `ship merge --into=@live` refuses it until the stub is gone ([tooling](tooling.md#topics-and-diff-gates)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Rename and doc edits that invalidate nothing; precise re-checking | Definitions are hashed trees in a store, with a signature hash as the cut-off | No plain files: editing goes through the daemon, its CLI, LSP or batches |
| Signatures that say what code can touch and how it fails | `effects`/`errors`/`provides`/`forbid` rows, inferred and checked | Rows on every public signature; no user-level continuations |
| In-place updates and stack values without a borrow checker | Inferred modes over a GC | A silent copy when uniqueness is lost; `#expect.allocates` is how you notice |
| Codecs, equality, ordering, sharing for free | Hermetic derivers with propagating opt-outs | No run-time reflection; closures never serialize |
| Fast, deterministic tests of effectful code | Services swapped with `provide`, virtual time, in-memory databases | Everything effectful has to be a service |
| One language for server, browser, Android, shaders | LLVM, JS, JVM and WebGL backends | Undocumented backend limits; only a Linux build ships |

## Where it falls short

- Nightly, closed source, no license, one Linux archive; syntax "can change without warning" ([assessment](assessment.md)).
- Invariants are run-time `ensure` checks, proved only for constant inputs; there are no user-level proofs ([type system](type-system.md#ensure-invariants)).
- Mutation is shared through aliases (`mut` fields), so it is an ML with tracked mutation, not a pure language ([type system](type-system.md#mutability)).
- No string or number literal types; finite choices must be tags or variants ([type system](type-system.md#no-string-or-number-literal-types)).
- The GC's algorithm, pause times and thread mapping are undocumented ([memory](memory.md#3-who-frees-and-when)).
- RPC schema ids and tags are written by hand, so the schema hash covers declarations, not derived codecs ([effects](effects.md#rpc)).
- Reflection shapes (`Std.Meta.*`) and the git story are undocumented ([metaprogramming](metaprogramming.md#limits), [tooling](tooling.md#git-and-github)).

## Try reading this

A capability-gated Android over-the-air update: a service interface, effect and error rows, string interpolation, matching an error arm, and a hermetic test that provides two in-memory services. **(real, abridged, `jvm-and-android`)**

```ship
/// Capability-gated OTA update status.
type OtaStatus =
  | Disabled
  | UpToDate { current: Int }
  | Installing { version_code: Int; version_name: String }
  | Failed { reason: String };

/// Commits a verified local APK file to Android PackageInstaller.
module service interface OtaInstaller {
  op install_apk(path: String): Unit;
}

fn verify_and_stage_apk(
  manifest: OtaManifest,
  cache_dir: String,
  apk_bytes: Std.Bytes
): OtaStatus effects [OtaInstaller | Std.Files.Write.Service] errors [] =
  if Std.Equality.not_equal(Std.Bytes.len(apk_bytes), manifest.size_bytes) {
    OtaStatus.Failed {
      reason = f"APK size mismatch: expected ${manifest.size_bytes}, got ${Std.Bytes.len(apk_bytes)}"
    }
  } else {
    let actual_sha = Std.Bytes.to_hex(Std.Crypto.Hash.sha256(apk_bytes));
    if Std.Bool.not(Std.Crypto.ct_equal(actual_sha, manifest.sha256)) {
      OtaStatus.Failed { reason = f"APK SHA-256 mismatch: expected ${manifest.sha256}" }
    } else {
      let apk_path = f"${cache_dir}/ota-v${manifest.version_code}.apk";
      match Std.Files.Write.Service.write_bytes(apk_path, apk_bytes) {
        | error _ -> OtaStatus.Failed { reason = "failed to stage verified APK" }
        | _ -> {
            OtaInstaller.install_apk(apk_path);
            OtaStatus.Installing {
              version_code = manifest.version_code,
              version_name = Std.Clone.clone(manifest.version_name)
            }
          }
      }
    }
  };

let ota_sha256_and_install_gate_test =
  test(
    "JvmAndroid: Ota SHA-256 verification gates write_bytes and install_apk hermetically",
    let payload = b"PK\x03\x04pure-ship-android-apk",
    let expected_sha = Std.Bytes.to_hex(Std.Crypto.Hash.sha256(payload)),
    let store = Std.Files.Memory.empty(),
    Std.Files.Memory.Store.add_dir(store, "cache"),
    let (ok_status, ok_calls) = provide rec = RecordingInstaller <: OtaInstaller,
        Std.Files.Memory.Writer(store) <: Std.Files.Write.Service {
      let st = verify_and_stage_apk(
        OtaManifest { version_code = 9, version_name = "0.9.0",
                      sha256 = expected_sha, size_bytes = Std.Bytes.len(payload) },
        "cache",
        payload
      );
      (st, rec.paths())
    },
    #observe ok_status,
    #expect matches(ok_status, OtaStatus.Installing { version_code = 9, version_name = "0.9.0" }),
    #expect ok_calls == ["cache/ota-v9.apk"]
  );
```

On a device, `OtaInstaller` is provided by an Android `Runnable` compiled to JVM bytecode; in the test it is a recording fake, and the file system is an in-memory store.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of Surface and Tree syntax, with code |
| [assessment](assessment.md) | Status, what to take and leave for our design, open questions, full source list |
| [type-system](type-system.md) | Records, `sparse` patches, variants and tags, narrowing, modules and functors, behaviors, modes, `ensure`, instance types |
| [metaprogramming](metaprogramming.md) | `comptime`, quotes and expanders, `describe_module`, derivers, codecs, typed HTTP, CSS and HTML DSLs, reflection limits |
| [effects](effects.md) | Services and `provide`, error rows, fibers, virtual time, `@ shared` domains, signals, Datastar, RPC |
| [runtime](runtime.md) | GC and allocation, packed layouts, call policies, Facts check elision, targets, foreign bindings |
| [memory](memory.md) | The GC under modes in depth: locality, uniqueness, `@ once`, `Std.Drop`, sharing, what can still go wrong |
| [tooling](tooling.md) | The codebase store, edit batches, hash ladder, verified merges, topics and gates, testing |
| [domain](domain.md) | Typed databases and the `Std.Domain` library |
