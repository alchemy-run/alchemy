# Python

> A dynamically typed, everything-is-an-object language whose syntax is a set of hooks: `x[k]`, `a > b`, `a @ b`, `with`, `for` and `obj.attr` each call a "dunder" (double-underscore) method a library can define. NumPy, pandas and Polars are built almost entirely on those hooks, which is why Python is where people slice arrays and query dataframes.

Made by Guido van Rossum, now governed by the Python Steering Council and core developers · first release 1991, current release 3.15 (released 9 Oct 2026; docs 3.15.3), 3.14 still maintained · runs on CPython (bytecode interpreter, optional JIT, optional free-threaded build), also PyPy and Pyodide/WebAssembly · mature, ubiquitous; static types are optional and checked by external tools.

Snippets are **(real)** when copied or lightly abridged from the source named, **(sketch)** when written for this page; no Python was run.

## The pitch in one program

A twenty-line dataframe. Nothing here is special syntax: the brackets, the `>` and the `&` are method calls the class defines, and the same protocol is what pandas and Polars implement. **(sketch)**

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Col:                                    # a column: a name and a list of values
    name: str
    values: list
    def __gt__(self, other):                  # `col > 30` returns a mask, not a bool
        return Col(f"({self.name} > {other})", [v > other for v in self.values])
    def __and__(self, other):                 # `&` combines masks elementwise
        return Col(f"{self.name} & {other.name}", [a and b for a, b in zip(self.values, other.values)])

class Frame:
    def __init__(self, **cols): self.cols = {k: Col(k, v) for k, v in cols.items()}
    def __getattr__(self, name): return self.cols[name]           # df.age  -> Col
    def __getitem__(self, key):                                   # df[...] -> depends on the KEY
        match key:
            case str():   return self.cols[key]                   # df["age"]       column
            case list():  return Frame(**{k: self.cols[k].values for k in key})   # columns
            case slice(): return Frame(**{k: c.values[key] for k, c in self.cols.items()})  # rows
            case Col():   return Frame(**{k: [v for v, m in zip(c.values, key.values) if m]
                                           for k, c in self.cols.items()})          # mask
    def __repr__(self): return repr({k: c.values for k, c in self.cols.items()})

df = Frame(name=["ann", "bo", "cy"], age=[34, 25, 41], active=[True, True, False])
df["name"]                                    # Col(name='name', values=['ann', 'bo', 'cy'])
df[1:]                                        # {'name': ['bo', 'cy'], 'age': [25, 41], ...}
df[(df.age > 30) & df.active]                 # {'name': ['ann'], 'age': [34], 'active': [True]}
```

`df[1:]` arrives in `__getitem__` as the value `slice(1, None, None)`; `df.age > 30` calls `Col.__gt__`, which is free to return a column; `match` dispatches on the key's run-time class. The class never sees syntax, only values, so the same three hooks give one bracket four meanings. That is the whole design of `df[mask]`, `x[1:4, ::2]` and `df.loc["a":"f", "A":"C"]`, and it needs no macros, no compiler plugin and no new grammar.

## What makes it different

### A subscript is one value handed to one method

Whatever is between the brackets is evaluated to a single object (an int, a `slice`, a tuple of those, `...`) and passed to `__getitem__`. **(real, Python data model docs)**

```python
class SubscriptionDemo:
    def __getitem__(self, key):
        print(f"subscripted with: {key!r}")

demo = SubscriptionDemo()
demo[1]                    # subscripted with: 1
demo[2:3]                  # subscripted with: slice(2, 3, None)
demo[1:2, 3]               # subscripted with: (slice(1, 2, None), 3)
demo["a", "b", *range(3)]  # subscripted with: ('a', 'b', 0, 1, 2)   (3.11, PEP 646)
demo[...]                  # subscripted with: Ellipsis
```

The interpreter did one thing: build the key. NumPy reads a tuple of slices as one index per axis, pandas reads a string as a column name; see [metaprogramming](metaprogramming.md#1-slicing-protocol-and-dataframe-dsls).

### NumPy defined what slicing means for arrays

Basic indexing (ints, slices, `...`, `np.newaxis`) gives a view; advanced indexing (integer or boolean arrays) gives a copy. **(real, NumPy "Indexing on ndarrays")**

```python
x = np.arange(35).reshape(5, 7)
x[1:4, ::2]                     # view, shape (3, 4)
x[:, np.newaxis, :].shape       # (5, 1, 7): None/newaxis inserts a unit axis
x[np.array([0, 2, 4]), np.array([0, 1, 2])]   # pairwise -> [0, 15, 30]
x[x > 20]                       # boolean mask: 1-D copy of selected elements
```

`x > 20` is itself an array of booleans; the whole vocabulary is operators plus `__getitem__`. Which results alias the original is a run-time fact the type does not record ([memory](memory.md#numpy-views-vs-copies)).

### Operators are methods, and may return anything

Every operator maps to a dunder method with a reflected twin (`__add__` / `__radd__`) and an in-place form (`__iadd__`). Rich comparisons "can return any value", and `@` (3.5) exists only for libraries: no built-in type implements it. **(sketch)**

```python
class Vec:
    def __init__(self, *xs): self.xs = xs
    def __add__(self, o):  return Vec(*(a + b for a, b in zip(self.xs, o.xs)))
    def __rmul__(self, k): return Vec(*(k * a for a in self.xs))   # reflected: k * v
    def __matmul__(self, o): return sum(a * b for a, b in zip(self.xs, o.xs))

2 * Vec(1, 2) + Vec(3, 4)       # Vec(5, 8): int.__mul__ returns NotImplemented, then Vec.__rmul__
Vec(3, 4) @ Vec(1, 1)           # 7
Vec(1, 2) * 2                   # ✗ TypeError: unsupported operand type(s) for *: 'Vec' and 'int'
```

What it cannot overload: `and`, `or`, `not`, `is`, `=`. So dataframes use `&`, `|`, `~` for logic and inherit their precedence: `df[df.age > 30 and df.active]` raises `ValueError: The truth value of a Series is ambiguous`, and `df[(df.age > 30) & df.active]` needs the parentheses ([metaprogramming](metaprogramming.md#operators-that-return-non-booleans)).

### pandas: one object, several indexers

pandas indexes by label and by position, on two axes, so it splits the bracket across accessor objects, each with its own `__getitem__`. **(real, pandas "Indexing and selecting data", abridged)**

```python
df["name"]                                   # column -> Series
df[["name", "age"]]                          # columns -> DataFrame
df[:3]                                       # rows (a slice means rows)
df[df.age > 30]                              # rows where the mask is true
df.loc["a":"f", "A":"C"]                     # labels, both ends INCLUSIVE
df.iloc[1:5, 2:4]                            # positions, end exclusive
df.loc[pd.col("speed") > 105]                # pandas 3.0: a deferred column expression
```

`df[k]` means columns, rows or a mask depending on the run-time type of `k`, and `df.loc[:, "A"]` is a `Series` unless the label is duplicated ([metaprogramming](metaprogramming.md#pandas-three-indexers-on-one-object)).

### Polars: the operators build a query plan

In Polars an expression computes nothing; it is a tree a context (`select`, `filter`, `group_by().agg`) evaluates, and a `LazyFrame` hands the whole tree to an optimizer that checks the schema before reading data. **(real, Polars user guide)**

```python
bmi = pl.col("weight") / (pl.col("height") ** 2)
print(bmi)        # [(col("weight")) / (col("height").pow([dyn int: 2]))]

df.select(bmi=bmi, avg=bmi.mean(), ideal_max=25)
df.group_by((pl.col("birthdate").dt.year() // 10 * 10).alias("decade")).agg(
    pl.len(), pl.col("weight", "height").mean().name.prefix("avg_"),
)
df.select(cs.string() | cs.ends_with("_high"))     # selectors: set algebra over columns
```

`pl.col("foo").round(2)` on a string column fails at `collect()` with `InvalidOperationError`, before any row is read; a type checker still sees only `Expr` ([metaprogramming](metaprogramming.md#polars-lazy-frames-the-tree-reaches-the-planner)).

### Classes, functions and annotations are run-time objects

A decorator is a function applied at definition time; a class body is code that runs; annotations are values (lazily evaluated since 3.14). Libraries read them to generate code. **(sketch, Pydantic v2 API)**

```python
from typing import Annotated
from pydantic import BaseModel, Field

class Order(BaseModel):                       # the metaclass reads the annotations...
    id: int
    qty: Annotated[int, Field(gt=0)]          # ...and Annotated metadata

Order(id="7", qty="3")                        # Order(id=7, qty=3): lax mode coerces
Order(id=7, qty=0)                            # ✗ ValidationError: Input should be greater than 0
Order.model_json_schema()["properties"]["qty"]   # {'exclusiveMinimum': 0, 'type': 'integer', ...}
```

One class declaration became a validator, a serializer and a JSON Schema at import time, compiled to Rust; the type checker learns about the synthesized `__init__` only through `dataclass_transform` ([metaprogramming](metaprogramming.md#3-runtime-type-reflection)).

### Optional static types, with modern syntax

The interpreter ignores annotations; mypy, pyright, Pyrefly and ty check them against the typing spec. Since 3.12 generics have their own syntax. **(sketch)**

```python
from typing import Protocol, TypedDict, Literal

class SupportsClose(Protocol):                     # structural: anything with close()
    def close(self) -> None: ...

class Movie(TypedDict, closed=True):               # closed=True: 3.15 (PEP 728)
    name: str
    year: int

type Pair[T] = tuple[T, T]                         # 3.12 type statement
def first[T](xs: list[T]) -> T: return xs[0]       # 3.12 type parameters

def show(m: Movie, mode: Literal["short", "long"]) -> str:
    return m["yaer"]                               # checker: ✗ "yaer" is not a defined key
```

The run-time program is unaffected (a `TypedDict` is a plain `dict`), and the four checkers disagree on inference, so "passes" depends on which one you run ([type-system](type-system.md#four-checkers-one-spec)).

### Structural pattern matching

`match` (3.10) destructures sequences, mappings and class instances, with guards; class patterns use `__match_args__`, which dataclasses generate. **(sketch)**

```python
match event:
    case {"type": "click", "pos": (x, y)} if x > 0:  ...   # mapping + tuple + guard
    case Point(x=0, y=0):                             ...   # keyword class pattern
    case Point(x, y):                                 ...   # positional, via __match_args__
    case [first, *rest]:                              ...   # sequence (not str/bytes)
    case int() | float() as n:                        ...   # or-pattern, capture
    case _:                                           ...
```

It is a statement, not an expression, and the interpreter does not check exhaustiveness; checkers do, for enums and unions.

### Iteration is a protocol, and comprehensions are its syntax

`for` calls `__iter__` and `__next__`; a function with `yield` is a lazy iterator; comprehensions build lists, sets, dicts and generators in one expression. **(sketch; the `*` form is 3.15, PEP 798)**

```python
def lines(path):
    with open(path) as f:                      # file closed when the generator finishes or is dropped
        yield from (l.rstrip("\n") for l in f)

words = {w for line in lines("a.txt") for w in line.split()}      # set comprehension
counts = {w: n for w in words if (n := len(w)) > 3}               # dict comp + walrus (3.8)
flat = [*row for row in [[1, 2], [3]]]                            # [1, 2, 3]  (3.15)
```

### Resources and concurrency are block statements

`with` calls `__enter__`/`__exit__` on every exit path; `async def`/`await` give coroutines, and `TaskGroup` plus `except*` (3.11) give structured concurrency. **(real, Python asyncio docs, for `main`; the `except*` part is a sketch)**

```python
async def main():
    async with asyncio.TaskGroup() as tg:
        task1 = tg.create_task(some_coro(...))
        task2 = tg.create_task(another_coro(...))
    print(f"Both tasks have completed now: {task1.result()}, {task2.result()}")

try:
    asyncio.run(main())
except* ConnectionError as eg:                 # handles the ConnectionErrors in an ExceptionGroup
    log(eg.exceptions)
```

If one task fails, the group cancels the others and raises an `ExceptionGroup`; there are no effect types, so nothing says statically which errors a coroutine raises.

### t-strings: templates instead of strings (3.14)

`t"..."` looks like an f-string but evaluates to a `Template` of static parts and `Interpolation` objects, so a library can escape or parameterize each hole. **(sketch, PEP 750 API)**

```python
from string.templatelib import Template, Interpolation

def sql(t: Template) -> tuple[str, list]:
    q, params = [], []
    for part in t:
        match part:
            case str():                    q.append(part)
            case Interpolation(value, _):  q.append("?"); params.append(value)
    return "".join(q), params

min_age = 18
sql(t"SELECT * FROM users WHERE age >= {min_age}")   # ('SELECT * FROM users WHERE age >= ?', [18])
```

A `Template` is never implicitly a `str`, so passing one where text is expected fails instead of injecting ([metaprogramming](metaprogramming.md#t-strings-pep-750-314-structured-input-without-reflection)).

### Blocks are indentation; names are references

What surprises newcomers: indentation is the block syntax, assignment never copies, and a default argument is evaluated once, at `def` time. **(sketch)**

```python
def append(x, into=[]):          # one list, created when `def` ran
    into.append(x)
    return into

append(1); append(2)             # [1, 2]: the default is shared across calls
a = [[0] * 3] * 2; a[0][0] = 9   # [[9, 0, 0], [9, 0, 0]]: two references to one row
fs = [lambda: i for i in range(3)]
[f() for f in fs]                # [2, 2, 2]: closures capture variables, not values
```

Linters flag the first; the idiom is `into: list | None = None`.

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Library-defined notation: `x[1:4, ::2]`, `df[df.a > 3]`, `A @ B` | Every operator, subscript and attribute access is a dunder method; `slice` and `...` are values | The meaning of `df[k]` is decided at run time by the key's type; no checker knows which column you meant |
| The data ecosystem (NumPy, pandas, Polars, xarray, JAX, PyTorch) | Thirty years of libraries on one buffer protocol and one indexing protocol | Views vs copies, `&` vs `and`, inclusive `.loc` vs exclusive `.iloc`, each learned per library |
| Code that reads like pseudocode | Indentation blocks, comprehensions, `with`, `match`, few symbols | Whitespace-sensitive, one-line `lambda`, statements that are not expressions |
| Frameworks that derive code from declarations (Pydantic, SQLAlchemy, dataclasses) | Classes, annotations, functions and frames are inspectable, rewritable objects | The checker is told about the metaprogram after the fact, or not at all |
| Gradual adoption of static types | Annotations are optional and ignored at run time | Unsound by design; four checkers with different answers |
| Exact integers, `Decimal`, `Fraction` in the standard library | `int` is a bignum; numeric tower with reflected operators | Every value boxed; `1 + 2.0` widens silently; `Decimal` depends on an ambient context |
| A huge, stable, batteries-included runtime | CPython is the reference; C extensions for speed | Interpreter speed; the GIL is optional only since 3.14 (free-threaded build) |

## Where it falls short

- Static types are optional and unsound, and checkers disagree on the same program → [type-system](type-system.md#2-gradual-typing-and-the-checkers), [soundness holes](type-system.md#9-soundness-holes)
- No type-level computation: `df["agee"]` type-checks, `select("a", "b")` can't narrow a schema, there is no `Pick` or `keyof` → [type-system](type-system.md#where-static-typing-gives-up), [metaprogramming](metaprogramming.md#6-derived-structural-types)
- `and`/`or`/`not` can't be overloaded, so dataframe logic uses `&`/`|` with the wrong precedence → [metaprogramming](metaprogramming.md#operators-that-return-non-booleans)
- One bracket means columns, rows or cells by the key's run-time type; results can depend on data (duplicate labels) → [metaprogramming](metaprogramming.md#pandas-three-indexers-on-one-object)
- Aliasing is invisible: a slice may be a view or a copy, and pandas needed Copy-on-Write to make it sane → [memory](memory.md#numpy-views-vs-copies), [pandas CoW](memory.md#pandas-copy-on-write-views-behind-a-copy-api)
- Parallelism and speed are retrofits: free-threading costs 1–10% single-thread, the JIT ranges from a slowdown to 2x → [runtime](runtime.md#the-gil-and-free-threading), [JIT](runtime.md#jit)
- Code-reflecting tools (PonyORM, Dynamo, Numba) depend on bytecode that changes every release → [metaprogramming](metaprogramming.md#code-objects-and-dis)

## Try reading this

A small report job: a frozen dataclass for settings, a Polars lazy query, a `match` on the command line, error handling, and a pytest test in the same file. **(sketch)**

```python
import sys
from dataclasses import dataclass
from pathlib import Path

import polars as pl

@dataclass(frozen=True, slots=True)
class Settings:
    path: Path
    min_qty: int = 1
    top: int = 5

class ReportError(Exception): ...

def revenue_by_region(s: Settings) -> pl.DataFrame:
    if not s.path.exists():
        raise ReportError(f"no such file: {s.path}")
    return (
        pl.scan_csv(s.path)                                   # LazyFrame: nothing read yet
        .filter(pl.col("qty") >= s.min_qty)
        .with_columns(revenue=pl.col("qty") * pl.col("unit_price"))
        .group_by("region")
        .agg(pl.col("revenue").sum(), pl.len().alias("orders"))
        .sort("revenue", descending=True)
        .head(s.top)
        .collect()                                            # plan optimized, then executed
    )

def main(argv: list[str]) -> int:
    match argv:
        case [_, path]:
            settings = Settings(Path(path))
        case [_, path, "--top", n] if n.isdigit():
            settings = Settings(Path(path), top=int(n))
        case _:
            print("usage: report.py ORDERS.csv [--top N]", file=sys.stderr)
            return 2
    try:
        print(revenue_by_region(settings))
    except (ReportError, pl.exceptions.ColumnNotFoundError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0

def test_revenue(tmp_path: Path) -> None:
    csv = tmp_path / "o.csv"
    csv.write_text("region,qty,unit_price\neu,2,10.0\nus,1,5.0\neu,0,99.0\n")
    out = revenue_by_region(Settings(csv))
    assert out.rows() == [("eu", 20.0, 1), ("us", 5.0, 1)]

if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct in Python 3.15, with the slicing and indexing forms of NumPy, pandas, Polars and xarray in §17 |
| [assessment](assessment.md) | The research assessment: versions read, core ideas, what to take and leave, open questions, sources |
| [type-system](type-system.md) | The run-time value model, gradual typing and the four checkers, generics, protocols, literals, `TypedDict`, narrowing, overloads, shape typing, soundness holes |
| [metaprogramming](metaprogramming.md) | The slicing protocol and dataframe DSLs, expression trees, run-time type reflection, `ast`/`dis`/tracing, metaclasses and descriptors, derived types |
| [runtime](runtime.md) | Interpreter tiers, GC, the GIL and free-threading, the JIT, release timeline 3.11–3.15 |
| [memory](memory.md) | Reference counting, the cycle collector, the buffer protocol, NumPy views, pandas Copy-on-Write, Arrow and Polars buffers, resources, concurrency |
