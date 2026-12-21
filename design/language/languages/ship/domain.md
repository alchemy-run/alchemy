# Ship: typed databases and Std.Domain

`Std.Domain`'s vocabulary is close to `@alchemy.run/domain`. Back to [overview](overview.md); compare [design.md §11.3](../../design.md#113-domain).

## Typed databases

### A schema is a module

```ship
database BookDemoDb: Sqlite {
  table Workspace {
    id: Int #{
      database.key = Std.Database.Key.Generated;
    };

    seats: Int #{
      database.default = Std.Database.Expr.int(5);
    };

    slug: String #{ database.unique = true; };

    check PositiveSeats #{
      database.sql = "seats > 0";
    };
  }
}
```

```lisp
(module (database Sqlite)
  BookDemoDb
  (module (table) Workspace
    (column id Int (meta (database.key Std.Database.Key.Generated)))
    (column seats Int (meta (database.default (Std.Database.Expr.int 5))))
    (column slug String (meta (database.unique true)))
    (check PositiveSeats (meta (database.sql "seats > 0")))))
```

The declaration generates a row record, a `.New` insert record whose defaulted and generated columns are `Option`, DDL, `transaction`, and a `test_db()` provider. Postgres shares the declaration syntax. The `check` is raw SQL text, so the invariant is not shared with Ship code here; `Std.Domain` is what derives `CHECK` from Ship invariants. `.New` as a mapped type is discussed in [metaprogramming.md](metaprogramming.md#structural-derivations).

### Generated rows, inserts, transactions, test databases

```ship
match provide BookDemoDb.test_db() {
  BookDemoDb.transaction(
    fn() {
      let ws =
        BookDemoDb.Workspace.insert(
          BookDemoDb.Workspace.New {
            slug = "ship-core"
          }
        );
```

```ship
BookDemoDb.Workspace.insert(
  BookDemoDb.Workspace.New {
    slug = "ship-enterprise",
    seats = Std.Option.Some(25)
  }
);
```

`test_db()` is an in-memory provider.

### Domain-derived tables and sound pushdown

Inside a `database`, `include` splices tables and journals derived from a domain module (dependency is one-way, `Database -> Domain`). Metadata-only overrides adjust a derived column:

```lisp
(column title (meta (database.pg_type "TEXT")))
```

Typo'd overrides and `sql_name` collisions fail at compile time.

| Rule | Behaviour |
| --- | --- |
| Pushdown (`Std.Domain.Database.Pushdown`) | Only lowers predicates whose host and SQL semantics agree on both dialects |
| Nullable equality | Bare `==` on nullable columns is rejected for `EqOpt` (`IS NOT DISTINCT FROM` / `IS`) |
| Strings | Pin `COLLATE "C"` |
| Divergent operations | `Lower`, `LikeCI`, unproven integer division (`DivInt`) or overflow, `NaN` are refused (via `Std.Comptime.fail`, [metaprogramming.md](metaprogramming.md#stdcomptimefail-policy-anchored-on-a-symbol)) |
| Transitions | Compile to one atomic statement (a data-modifying CTE on Postgres, `BEGIN IMMEDIATE` on SQLite) |
| `VerifyIndexes` | Checks at compile time that queries have matching indexes |

These are described in prose; the book shows only helper code.

### Engine level

`Std.Database.Sqlite.Engine` copies a blob once on read and zero times on bind (`SQLITE_STATIC`); `Single` is the exclusive, one-owner connection used by the workspace store ([tooling.md](tooling.md#where-the-code-lives-on-disk)). A connection holds mutable buffers, so "the mode system refuses to make it `@ shared`".

## Std.Domain

The book's two domain chapters are mostly prose; their code is plain functions. What is shown:

### Pure state-based entity

```ship
type TaskState = { title: String; done: Bool };

fn task_valid(t: TaskState): Bool =
  Std.String.byte_len(t.title) > 0;

fn task_create(
  title: String
): TaskState errors [:non_empty_title] =
  if Std.String.byte_len(title) == 0 {
    error :non_empty_title
  } else {
    TaskState { title, done = false }
  };
```

`task_complete` is shown in Surface and Tree in [overview.md](assessment.md#one-definition-two-views-stored-by-hash).

### Event-sourced aggregate

```ship
type AccountEvent =
  | Deposited(Int)
  | Withdrawn(Int)
  | Frozen;

fn evolve_account(
  s: AccountState,
  e: AccountEvent
): AccountState =
  match e {
    | AccountEvent.Deposited(a) ->
      { s with balance = s.balance + a }
    | AccountEvent.Withdrawn(a) ->
      { s with balance = s.balance - a }
    | AccountEvent.Frozen ->
      { s with frozen = true }
  };

fn withdraw_account(
  s: AccountState,
  amount: Int
): Std.Array(AccountEvent) errors [
  :frozen
  | :insufficient_funds
] =
  if s.frozen {
    error :frozen
  } else {
    if s.balance < amount {
      error :insufficient_funds
    } else {
      [AccountEvent.Withdrawn(amount)]
    }
  };
```

### What the library claims to generate (prose only, no code shown)

| Piece | Claimed behaviour |
| --- | --- |
| `Std.Domain.Entity` | `Invariant.*` checked on every transition; generates pure checks, `Prove` obligations and SQL `CHECK` |
| `Std.Domain.Aggregate` | From `Event` + `initial` + total `evolve`: `ExpectedRevision`, `IdemKey`, `occurred_at`/`effective_at`, `journal_seq`, hash chains, versioned snapshots (`state_schema_rev + evolve_logic_rev`), upcasters, `Story` given/when/expect tests |
| `Domain.Prove` | `Proved`, `Checked`, `Sampled`, `Unknown`, plus an invariant `lock_hash`; never upgrades a bound check |
| `Std.Domain.Model` | Lock-ordered `Decision`s, read-your-own-write `View`s (`at_least` receipts), idempotent `Projection`s (`forbid [Domain.Command]`), deduplicated `Policy`, reverse-compensating `Saga`s |
| Storage | `Store.Crud`, `Store.Filter`, `Store.AtomicTransition`, `Store.Transactional`, `Store.Journal`; decorators `Cached`, `Audited`, `SoftDeleted`, `TenantScoped`, `EmulateFilter` |
| Hosting | `Std.Domain.OnActors(Model, Pool \| Cluster)` with journal-backed activate/passivate; `Std.Domain.Http`, `Std.Domain.Trigger`, `Std.Domain.Datastar.{Form, Admin}`; secrets excluded by type |

The mechanisms these rely on are all shown elsewhere in the book: `private` state types (callers read, can't construct; [type-system.md](type-system.md#private-type-seal-type-contract-inferred-signatures)), `forbid` rows, `describe_module` + `Std.Comptime.fail` to enforce purity of command modules ([metaprogramming.md](metaprogramming.md#reflection-describe_module-and-stdmeta)), origin-keyed `include` for storage capabilities, and functors for decorators (`Cached(Audited(MemStore))`, [type-system.md](type-system.md#type-equalities-flow-through-functor-stacks)). How `Prove` reaches `Proved` (which solver, what trust) is not documented.

## Sources

Book: [databases](https://ship-lang.dev/book/databases/), [domain-modeling](https://ship-lang.dev/book/domain-modeling/), [domain-database-guide](https://ship-lang.dev/book/domain-database-guide/). Code reference: `/code/databases/`, `/code/domain-modeling/`, `/code/domain-database-guide/` (index: [code](https://ship-lang.dev/code/)). All read 2026-12-20; full list in [overview.md](assessment.md#sources).
