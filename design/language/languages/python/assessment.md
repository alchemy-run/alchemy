# Python: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A dynamically typed, object-oriented language with an optional, gradual static type system checked by external tools, and the host of the dominant data ecosystem (NumPy, pandas, Polars, xarray, JAX, PyTorch) |
| Versions read | CPython 3.13–3.15 (3.15.3 docs; 3.15 released 9 Oct 2026); typing spec at typing.python.org (latest, Dec 2026); NumPy 2.5, pandas 3.1, Polars 1.x (the memory page read py-2.2.0; Polars 2.0 exists and these facts were not re-checked against it, see [memory](memory.md#arrow-and-polars-immutable-buffers-explicit-release-at-the-boundary)), Pydantic v2; checkers mypy, pyright, Pyrefly 1.5.x, ty |
| Who | Python Steering Council and core developers (CPython); Typing Council (spec); checkers by the mypy project, Microsoft (pyright), Meta (Pyrefly), Astral (ty) |
| Related | [design](../../design.md), [concepts](../../concepts.md) |

Python's static types are bolted on, optional and unsound; its run-time metaprogramming is total. Every class, annotation, function, frame and syntax tree is an object you can read and rebuild while the program runs, and the data ecosystem is built on one subscript hook plus operator overloading. It is the best study we have of what a typed dataframe DSL needs, because it shows every piece working at run time and failing statically.

Snippets are copied from the sources unless marked **(sketch)**; no Python was run.

## Core ideas

### 1. A subscript is one value handed to one method

`x[k]` evaluates `k` to a value (ints, `slice` objects, tuples, `...`) and calls `__getitem__`. The library decides what it means, so the same brackets select columns, rows, masks or cells. → [metaprogramming](metaprogramming.md#1-slicing-protocol-and-dataframe-dsls)

```python
demo[1:2, 3]               # subscripted with: (slice(1, 2, None), 3)
df["name"]; df[["a", "b"]]; df[:3]; df[df.age > 30]; df.loc["a":"f", "A":"C"]   # column, columns, rows, mask, labels (inclusive)
```

### 2. Operators return data, not booleans

Rich comparisons "can return any value", so `df.age > 30` is a column of booleans. `and`/`or`/`not` can't be overloaded, so dataframe logic uses `&`/`|`/`~` and inherits their precedence. → [metaprogramming](metaprogramming.md#operators-that-return-non-booleans)

```python
df[(df.age > 30) & df.active]       # ✓ parentheses mandatory
df[df.age > 30 and df.active]       # ✗ ValueError: truth value of a Series is ambiguous
```

### 3. Expressions as data, run by a context against a schema

Polars' `pl.col("age") > 30` computes nothing; it is a tree. A context evaluates it, a lazy plan infers the schema at every step and pushes filters into the scan. → [metaprogramming](metaprogramming.md#2-expression-trees)

```python
bmi = pl.col("weight") / (pl.col("height") ** 2)
print(bmi)        # [(col("weight")) / (col("height").pow([dyn int: 2]))]
df.select(cs.string() | cs.ends_with("_high"))    # selectors: set algebra over columns
```

### 4. Gradual, optional, unsound static types

The spec defines types as sets of values, `Any` by materialization, and assignability as consistent subtyping; four checkers implement it differently. "Python will remain a dynamically typed language." → [type-system](type-system.md#2-gradual-typing-and-the-checkers)

```python
reveal_type(val)   # after isinstance str/int branches: mypy object, pyright str | int
x = []; x.append(1); x.append("two")   # mypy, Pyrefly: error; pyright: silent
```

### 5. Literals, overloads and records, but no type-level computation

`Literal`, `TypedDict` and `@overload` make a result depend on a literal key. Type expressions are a whitelist: no `keyof`, no `Pick`, no arithmetic, so `df["agee"]` type-checks. → [type-system](type-system.md#8-overloads-and-dataframe-typing)

```python
m["yaer"]                       # ✗ TypedDict knows its keys
df["agee"]                      # ✓ pandas-stubs only knows key: str -> Series
def remove_last(x: Float[Tensor, "dim"]) -> Float[Tensor, "dim-1"]: ...   # jaxtyping: a string checked at run time
```

### 6. Types are run-time objects, and libraries compile them

Annotations evaluate lazily in formats (3.14), `get_origin`/`get_args` take types apart, `Annotated` carries typed metadata, `TypeForm` (3.15) types a type passed as a value; Pydantic compiles all of it to a Rust validator. → [metaprogramming](metaprogramming.md#3-runtime-type-reflection)

```python
get_annotations(g, format=Format.FORWARDREF)  # {'x': ForwardRef('Undefined[int]')...}
qty: Annotated[int, Field(gt=0)]              # Pydantic: JSON Schema "exclusiveMinimum": 0
def cast[T](typ: TypeForm[T], value: Any) -> T: ...
```

### 7. Code is data too: expression objects, tracing, or reflection

A function becomes SQL or a GPU graph by building trees from overloaded operators (Polars), running it on tracers (JAX), or reading its bytecode/AST (PonyORM, Dynamo). t-strings (3.14) give templates with typed holes. → [metaprogramming](metaprogramming.md#4-runtime-code-and-syntax-reflection)

```python
Person.select(lambda p: p.age > 20 and p.name == "John")   # PonyORM reads the bytecode → SQL
sql(t"SELECT * FROM users WHERE age >= {min_age}")         # (sketch) → ("... age >= ?", [18])
```

### 8. Exact integers and decimals, observable identity

`int` is a bignum, `Decimal` and `Fraction` are in the stdlib, and equal numbers hash equal across all of them; but `a is b` is unspecified for equal ints, `Decimal` depends on an ambient context, and strings are code points. → [type-system](type-system.md#1-runtime-value-model)

```python
Decimal('0.1') + Decimal('0.1') + Decimal('0.1') - Decimal('0.3')   # Decimal('0.0')
hash(1) == hash(1.0) == hash(Fraction(1))                            # required
```

## What we take

Detailed items on each page; headlines:

- The key's type picks the subscript's meaning, decided statically by `Index<F, K>`; lifted comparisons with real `and`/`or`; filtered size as `Σ m. Frame<m, R> where m <= n`; Polars `Expr<R, T>` checked against the row type; selectors as row functions; `.loc`/`.iloc` as two key types → [metaprogramming](metaprogramming.md#what-we-take), [§11.5](../../design.md#115-dataframes-and-other-dsls)
- Annotation formats (VALUE/FORWARDREF/STRING) for reflecting deploy-time Outputs; `TypeForm`; `Annotated` namespaces; Pydantic's type → schema → codec pipeline; Dynamo guards and `static_argnums` as stage markers; t-strings for foreign DSLs → [metaprogramming](metaprogramming.md#what-we-take), [§8.3](../../design.md#83-reflection)
- Named dimensions with alignment by name; jaxtyping's grammar as a checklist; Pyrefly's shape DSL as type-level `Nat` functions; schema-level vs data-level checks; `TypeIs`; enums as literal unions; `TypedDict` closedness → [type-system](type-system.md#what-we-take)

## What we leave

- Optional, unsound types; checkers that disagree; metaprograms declared to the checker after the fact → [type-system](type-system.md#what-we-leave), [metaprogramming](metaprogramming.md#what-we-leave)
- Run-time key dispatch and data-dependent result types; `&`/`|` as logic; views vs copies → [metaprogramming](metaprogramming.md#what-we-leave)
- Bytecode/frame reflection and tracing as the way to get a graph; annotation evaluation that runs arbitrary code → [metaprogramming](metaprogramming.md#what-we-leave)
- Observable identity, truthiness, implicit widening, ambient `Decimal` context, surrogate-carrying strings → [type-system](type-system.md#what-we-leave), [§1.1](../../design.md#11-javascripts-value-model)
- Retrofitted parallelism and JIT → [runtime](runtime.md#what-we-leave)

## Questions for us

- **Predicate as closure, expression tree, or quote?** The central dataframe question; Python offers all three and each fails somewhere → [metaprogramming](metaprogramming.md#questions-for-us), [open question 13](../../design.md#open-question-13-implicit-or-explicit-stages)
- `df.age` vs `df["age"]`; surfacing the filtered size; data-dependent schemas (`pivot`); one bracket or several indexers; broadcasting by position or by name; reflection of unresolved types; templates vs syntax extension → [metaprogramming](metaprogramming.md#questions-for-us)
- Intersections; structural vs nominal records; how much inference; shape rules as types or functions → [type-system](type-system.md#questions-for-us)

## Pages

- [assessment.md](assessment.md) — this page; the code-first tour is [overview.md](overview.md), the syntax reference [syntax.md](syntax.md)
- [type-system.md](type-system.md) — value model (objects, identity, numbers, `Decimal`/`Fraction`, text, collections), gradual typing and the four checkers, generics and variance, `ParamSpec`, protocols, unions/`Literal`/`LiteralString`/enums, `TypedDict` and tuples, narrowing, overloads, shape typing (`TypeVarTuple`, numpy.typing, pandera, jaxtyping, Pyrefly shapes), soundness holes, scorecard
- [metaprogramming.md](metaprogramming.md) — slicing protocol, NumPy/pandas/xarray indexing, expression trees (`pd.col`, Polars), runtime type reflection (`annotationlib`, `get_type_hints`, `Annotated`, `TypeForm`, dataclasses, Pydantic, msgspec), code/syntax reflection (`inspect`, `ast`, `dis`, JAX, Dynamo, PonyORM, `sys.monitoring`, t-strings), metaclasses and descriptors, SQLAlchemy, `dataclass_transform`, derived structural types, scorecard
- [runtime.md](runtime.md) — interpreter tiers, memory and GC, GIL and free-threading, JIT, release timeline 3.11–3.15
- [memory.md](memory.md) — memory model: reference counting, immortal objects, the cycle collector, the buffer protocol, NumPy views, pandas Copy-on-Write, Arrow/Polars buffers, resources and `with`, free-threading, performance evidence

## Sources

The data-ecosystem and reflection research (NumPy, pandas, Polars, xarray, pandera, jaxtyping, JAX, PyTorch, PonyORM, Pydantic, msgspec, attrs, SQLAlchemy, mypy plugins, `typing`, `annotationlib`, `inspect`, `ast`, `dis`, `dataclasses`, `sys.monitoring`, PEP 750, PEP 764, the data model and expressions reference) is listed on [metaprogramming](metaprogramming.md#sources) and [type-system](type-system.md#sources). New research for this folder, read 2026-12-20:

**Typing specification** (https://typing.python.org/en/latest/spec/), every chapter except Exceptions, Named tuples, Distributing type information and Historical features:
- [index](https://typing.python.org/en/latest/spec/index.html) (full table of contents), [type-system](https://typing.python.org/en/latest/spec/type-system.html) (purpose, non-goals), [concepts](https://typing.python.org/en/latest/spec/concepts.html), [annotations](https://typing.python.org/en/latest/spec/annotations.html), [special-types](https://typing.python.org/en/latest/spec/special-types.html), [generics](https://typing.python.org/en/latest/spec/generics.html), [qualifiers](https://typing.python.org/en/latest/spec/qualifiers.html), [class-compat](https://typing.python.org/en/latest/spec/class-compat.html), [aliases](https://typing.python.org/en/latest/spec/aliases.html), [literal](https://typing.python.org/en/latest/spec/literal.html), [protocol](https://typing.python.org/en/latest/spec/protocol.html), [callables](https://typing.python.org/en/latest/spec/callables.html), [constructors](https://typing.python.org/en/latest/spec/constructors.html), [overload](https://typing.python.org/en/latest/spec/overload.html), [dataclasses](https://typing.python.org/en/latest/spec/dataclasses.html), [typeddict](https://typing.python.org/en/latest/spec/typeddict.html), [tuples](https://typing.python.org/en/latest/spec/tuples.html), [enums](https://typing.python.org/en/latest/spec/enums.html), [narrowing](https://typing.python.org/en/latest/spec/narrowing.html), [directives](https://typing.python.org/en/latest/spec/directives.html)
- Type forms (`TypeForm`) was read for the metaprogramming research. `spec/intro.html` returned 404 (the content is at `type-system.html`).

**Python documentation** (3.15.3):
- [Data model](https://docs.python.org/3/reference/datamodel.html) §3.1–3.2 (first 100k of 190k characters)
- [Built-in types](https://docs.python.org/3/library/stdtypes.html) (first 100k characters, plus 200k–272k: integer string conversion limit, `frozendict`)
- [decimal](https://docs.python.org/3/library/decimal.html), [fractions](https://docs.python.org/3/library/fractions.html), [numbers](https://docs.python.org/3/library/numbers.html)
- What's New [3.13](https://docs.python.org/3/whatsnew/3.13.html), [3.14](https://docs.python.org/3/whatsnew/3.14.html) (first 100k characters each), [3.15](https://docs.python.org/3.15/whatsnew/3.15.html) (first 200k of 219k characters)

**Checkers**
- pyright: [Mypy comparison](https://github.com/microsoft/pyright/blob/main/docs/mypy-comparison.md)
- Pyrefly: [docs index](https://pyrefly.org/en/docs/), [Typing for Python developers](https://pyrefly.org/en/docs/typing-for-python-developers/), [Compare type checkers](https://pyrefly.org/en/docs/compare/), [Tensor shapes](https://pyrefly.org/en/docs/tensor-shapes/) (overview page only; Reference and Tutorials not read). `pyrefly-vs-mypy-pyright/` returned 404.
- ty: [docs index](https://docs.astral.sh/ty/), [Type system](https://docs.astral.sh/ty/features/type-system/)

**Search results only** (summaries, not fetched; claims from them are marked unverified where used): [danilchenko.dev ty vs mypy vs pyright](https://www.danilchenko.dev/posts/ty-vs-mypy-vs-pyright/) and [Pyrefly vs mypy vs ty](https://www.danilchenko.dev/posts/pyrefly-vs-mypy-vs-ty/) (conformance scores), [pydevtools: how mypy, ty and Pyrefly handle untyped code](https://pydevtools.com/handbook/explanation/how-mypy-ty-and-pyrefly-handle-untyped-code/), [Posit: choosing Positron's type checker](https://opensource.posit.co/blog/2026-03-31_python-type-checkers/), [mypy optional error codes](https://mypy.readthedocs.io/en/stable/error_code_list2.html) (`mutable-override`), [mypy #18724](https://github.com/python/mypy/issues/18724), [python/typing #1516](https://github.com/python/typing/discussions/1516), [python/typing #2007](https://github.com/python/typing/discussions/2007), [PEP 705](https://peps.python.org/pep-0705/), [Python 3 Types in the Wild (DLS 2020)](http://hirzels.com/martin/papers/dls20-python-types.pdf)

**Not read:** the typing spec chapters Exceptions, Named tuples, Distributing type information, Historical and deprecated features, and Glossary; PEPs 484, 646, 659, 695, 703, 744, 747 themselves; the ty typing FAQ and `ty-extensions` reference; mypy's own docs beyond the plugin page and the search summary; `math.integer`; NamedTuple rules.
