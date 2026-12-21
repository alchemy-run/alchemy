# Python: metaprogramming

How Python's data DSLs are built (one subscript hook plus operator overloading), how expression trees, tracing and code reflection turn a Python function into something else, and how much of a type can be read at run time. Measured against Sam's goals: dependent types, mapped types, runtime type reflection, runtime code/syntax reflection, literal types, derived structural types. Back to [overview](overview.md). The static checker's side (`Literal`, `TypedDict`, overloads, `TypeVarTuple`, pandera/jaxtyping typing) is on [type-system](type-system.md).

Python is the opposite of TypeScript. Its static type system is weak and bolted on, and its run-time metaprogramming is total: every class, function, annotation, frame, code object and syntax tree is an ordinary object you can read, build and rewrite while the program runs. The data ecosystem (NumPy, pandas, Polars, xarray) is built on one small protocol, `obj[key]`, plus operator overloading, and the most interesting DSLs either build **expression trees** out of overloaded operators (Polars, SQLAlchemy, `pd.col`), **trace** a function by running it on stand-in values (JAX, `torch.compile`), or **read the function's own code** (PonyORM, Numba, Dynamo). The parts that matter are those for our typed dataframe DSL ([§11.5](../../design.md#115-dataframes-and-other-dsls)) and our reflection story ([§8.3](../../design.md#83-reflection)).

Versions: the CPython docs read were the current 3.15 docs; each feature says which release added it (most of what we care about is 3.11–3.14). Libraries as documented in December 2026: NumPy 2.5, pandas 3.1, Polars 1.x, xarray stable, pandera stable, Pydantic v2, jaxtyping, JAX, PyTorch 2.x. Code copied or adapted from a doc page says **(from the docs)**; code marked **(sketch)** was written for this page and not run (no Python was executed).

| Stage | What runs | Who provides it |
| --- | --- | --- |
| Type-check | Checker-only rules (Literal, TypedDict, overloads, TypeVarTuple); plugins (mypy, pandera) | mypy, pyright, ty; no user code except plugins |
| Import / class creation | Decorators, metaclasses, `__init_subclass__`, `__set_name__`, annotation evaluation | The interpreter, running library code |
| Run | `__getitem__`, operator overloading, `inspect`, `ast`, frames, tracing, bytecode rewriting | The interpreter |

As in TypeScript, the stages never share one definition, but the split is reversed: in Python the *run-time* program is the real metaprogram and the checker is told about it after the fact (`dataclass_transform`, plugins, stubs).

---

## 1. Slicing protocol and dataframe DSLs

### One hook: `__getitem__(key)`

Subscription is a single method call. `x[k]` is `type(x).__getitem__(x, k)`; assignment and `del` call `__setitem__`/`__delitem__` with the same key. Whatever is between the brackets is evaluated to one **value** and passed in. The library interprets it.

```python
class SubscriptionDemo:                         # (from the docs)
    def __getitem__(self, key):
        print(f"subscripted with: {key!r}")

demo = SubscriptionDemo()
demo[1]                    # subscripted with: 1
demo[2:3]                  # subscripted with: slice(2, 3, None)
demo[::"spam"]             # subscripted with: slice(None, None, 'spam')
demo[1, 2, 3]              # subscripted with: (1, 2, 3)
demo[1:2, 3]               # subscripted with: (slice(1, 2, None), 3)
demo["spam",]              # subscripted with: ('spam',)
demo["a", "b", *range(3)]  # subscripted with: ('a', 'b', 0, 1, 2)   (3.11, PEP 646)
demo[...]                  # subscripted with: Ellipsis
```

The grammar (`subscript: single_subscript | tuple_subscript`, `proper_slice: [expr] ":" [expr] [":" [expr]]`) means a subscript is a tiny value-level AST made of three node kinds: plain values, `slice(start, stop, step)` (missing parts are `None`, and the attributes "can have any type"), and tuples of those. `...` is the `Ellipsis` singleton. There is no other information: the receiver never sees the syntax, only the value.

### `slice` objects and `indices`

A `slice` is data. `slice.indices(length)` normalizes negatives and out-of-range bounds the way built-in sequences do, which is how a container implements Python's slice semantics without re-deriving them. As of 3.15 `slice[float]` is subscriptable for annotations ("The `slice` type now supports subscription, making it a generic type").

```python
class Seq:                                       # (sketch)
    def __init__(self, data): self._d = list(data)
    def __len__(self): return len(self._d)
    def __getitem__(self, key):
        if isinstance(key, slice):
            return Seq(self._d[i] for i in range(*key.indices(len(self))))
        return self._d[operator.index(key)]      # __index__: "losslessly convert ... to an integer"
```

`__index__` is the hook for "this numeric type is an integer"; NumPy integer scalars implement it, floats don't. `__len__`, `__iter__`, `__contains__`, `__reversed__` and `__missing__` (for `dict` subclasses) complete the container protocol; `__length_hint__` is "purely an optimization and is never required for correctness".

### Operators that return non-booleans

The other half of the DSL trick: rich comparisons "can return any value". `x > y` calls `x.__gt__(y)` and may return an array, a mask or an expression node. Only a boolean *context* (`if`, `and`, `or`, `not`, chained comparison) forces `bool()`. `&`, `|`, `^`, `~` (`__and__`, `__or__`, `__xor__`, `__invert__`) are ordinary overloadable binary/unary operators; `and`/`or`/`not` have no hook at all (only `__bool__`, see [truthiness](type-system.md#truthiness-and-boolean-operators)).

```python
mask = df.age > 30          # (sketch) DataFrame.__getattr__("age") -> Series; Series.__gt__(30) -> bool Series
adults = df[mask]           # DataFrame.__getitem__(bool Series) -> row filter
df[df.age > 30 and df.active]       # ✗ ValueError: truth value of a Series is ambiguous (via __bool__)
df[(df.age > 30) & df.active]       # ✓ but parentheses are mandatory: & binds tighter than >
```

The pandas guide spells out the precedence trap: `df['A'] > 2 & df['B'] < 3` parses as `df['A'] > (2 & df['B']) < 3`, and the chained comparison then calls `bool()` on a Series. Reusing bitwise operators for logic is the single most common dataframe bug, and it exists only because the language has no overloadable logical operators.

### NumPy: basic vs advanced indexing

NumPy defines the reference semantics for the protocol. **Basic** indexing (ints, slices, `...`, `np.newaxis`/`None`) always returns a **view**; **advanced** indexing (integer or boolean arrays, or any non-tuple sequence) always returns a **copy**.

```python
x = np.arange(35).reshape(5, 7)                 # (from the docs)
x[1:4, ::2]                     # view, shape (3, 4)
x[..., 0]                       # Ellipsis expands to as many ':' as needed (only one allowed)
x[:, np.newaxis, :].shape       # (5, 1, 7): None/newaxis inserts a unit axis
x[np.array([0, 2, 4]), np.array([0, 1, 2])]   # pairwise: [x[0,0], x[2,1], x[4,2]] -> [0, 15, 30]
x[np.ix_([0, 3], [0, 2])]       # outer product of index sets: shape (2, 2)
x[x > 20]                       # boolean mask: 1-D copy of selected elements, row-major order
x[(1, 2, 3),]  !=  x[(1, 2, 3)] # tuple-in-tuple is advanced; a bare tuple is three basic indices
```

The result-shape rules are subtle: with advanced indices adjacent (`x[..., i1, i2, :]`) their broadcast shape replaces those axes in place; separated by a slice (`x[i1, :, i2]`) the broadcast dimensions go first "because there is no unambiguous place to drop in the indexing subspace". A boolean mask is "practically identical to `x[obj.nonzero()]`". Structured arrays add a fourth kind of key: `x['field']` is a view with that field's dtype. Assignment through advanced indices has no ordering guarantee: `x[[1, 1, 3, 1]] += 1` increments `x[1]` once.

### pandas: three indexers on one object

pandas keeps NumPy's protocol but has to index by **label** and by **position** on two axes, so it splits indexing across three objects, and `df[...]` itself dispatches on the run-time type of the key.

| Expression | Key kind | Meaning |
| --- | --- | --- |
| `df["name"]` | label | column → `Series` |
| `df[["name", "age"]]` | list of labels | columns → `DataFrame`, in the given order |
| `df[:3]` | slice | **rows** ("provided largely as a convenience") |
| `df[df.age > 30]` | boolean Series | rows where true |
| `df.loc["a":"f", "A":"C"]` | label slices | rows and columns, **both ends inclusive** |
| `df.iloc[1:5, 2:4]` | positions | end exclusive; slices may run past the end |
| `df.loc[lambda d: d.A > 0, :]` | callable | called with the frame, returns any of the above |
| `df.at["r", "A"]`, `df.iat[3, 0]` | scalar | fastest single-cell access |

```python
df.loc[criterion & (df.b == "x"), "b":"c"]      # (from the docs) mask on rows, label slice on columns
df.loc[:, ["A"]]                                # DataFrame (list keeps the axis)
df.loc[:, "A"]                                  # Series, unless "A" is duplicated: then DataFrame
df.query("a < b < c and color == 'red'")        # string DSL, parsed and handed to numexpr
s.loc[10:50:5]                                  # start/stop are labels, step is positional
```

Three lessons: the same brackets mean columns, rows, or cells depending on the key's run-time type; the *result type* depends on run-time facts (duplicate labels); and label slices are inclusive while positional slices are exclusive. Copy-on-Write is the default in pandas 3.0, so "chained indexing will never work" for assignment.

### xarray: named dimensions

xarray indexes by dimension **name** instead of position: "we do not have to rely on dimension order". Positional and named, label and integer, are four separate spellings, and operations between arrays align on names.

```python
da.isel(space=0, time=slice(None, 2))          # (from the docs) name + position
da.sel(time=slice("2000-01-01", "2000-01-02")) # name + label (inclusive)
da[dict(space=0)] = 0                          # dict key: assignment by name
da.isel(x=xr.DataArray([0, 1, 6], dims="z"),   # pointwise: indexers share a new dim "z"
        y=xr.DataArray([0, 1, 0], dims="z"))
da.where(da.x + da.y < 4)                      # mask keeps shape; aligns and broadcasts by name
```

Positional `da[[0, 1], [0, 1]]` is **orthogonal** (like `np.ix_`), unlike NumPy's pointwise rule; pointwise selection is requested by giving indexers a shared new dimension name. The *names* decide the semantics, not the call shape.

---

## 2. Expression trees

### pandas 3: deferred column expressions

pandas 3.0 added `pd.col(name)`, which returns an `Expression`: "a deferred object representing a column", accepted anywhere `lambda df: df[name]` is. 3.x also added `DataFrame.select` and `filter(cond=...)`. This moves pandas from masks toward Polars-style trees.

```python
df.loc[pd.col("speed") > 105]                                        # (from the docs)
df.assign(C=pd.col("A") + pd.col("B")).filter(lambda d: d["C"] > 5)
df.select("A", pd.col("B") * 2, C=pd.col("A") + pd.col("B"))
```

### Polars: expressions are data, contexts run them

In Polars, `pl.col("age") > 30` computes nothing: "an expression is a lazy representation of a data transformation". It is a tree you can store, print and reuse; a **context** (`select`, `with_columns`, `filter`, `group_by().agg`) evaluates it against a frame, and the same expression "can produce different results" depending on the context.

```python
bmi = pl.col("weight") / (pl.col("height") ** 2)                     # (from the docs)
print(bmi)        # [(col("weight")) / (col("height").pow([dyn int: 2]))]

df.select(bmi=bmi, avg=bmi.mean(), ideal_max=25)                     # scalars broadcast
df.filter(pl.col("height") > 1.7, pl.col("birthdate").is_between(a, b))
df.group_by((pl.col("birthdate").dt.year() // 10 * 10).alias("decade")).agg(
    pl.len(), pl.col("weight", "height").mean().name.prefix("avg_"),
)
```

Expression **expansion** makes one expression stand for many, resolved against the frame's schema: several names, a regex (a string starting `^` and ending `$`), a dtype, or a selector algebra.

```python
pl.col("price", "^.*_high$", pl.Float64)          # ✗ TypeError: can't mix names and dtypes
(pl.col(pl.Float64) / rate).round(2)              # every Float64 column; zero columns is fine
pl.all().exclude("^day_.*$")
df.select(cs.string() | cs.ends_with("_high"))    # selectors: | & - ^ ~ over column sets
cs.expand_selector(people, cs.starts_with("has_"))  # ('has_partner', 'has_kids', 'has_tattoos')
```

`~cs.starts_with("has_")` is the complement *selector*; `~cs.starts_with("has_").as_expr()` is boolean negation of those columns. One operator, two meanings, chosen by whether the operand is a column-set or a column-value: an ambiguity a type system would remove.

### Polars lazy frames: the tree reaches the planner

`LazyFrame` operations build a query plan. The optimizer "must be able to infer the schema at every step of a query plan", so `pl.col("foo").round(2)` on a string column fails with `InvalidOperationError` at `collect()`, before any data is read. It then pushes filters and projections into the scan.

```text
q.explain(optimized=False)                    q.explain()
FILTER [(col("comment_karma")) > (0)] FROM     WITH_COLUMNS: [col("name").str.uppercase()]
  WITH_COLUMNS: [col("name").str.uppercase()]    CSV SCAN data/reddit.csv
    CSV SCAN data/reddit.csv                       PROJECT */6 COLUMNS
    PROJECT */6 COLUMNS                            SELECTION: [(col("comment_karma")) > (0)]
```

Documented passes: predicate, projection and slice pushdown, common-subplan elimination, expression simplification (to a fixed point), join ordering, type coercion, cardinality estimation. `pivot` is **not available lazily** because its output columns come from data values: the schema would depend on the data. `df[...]` still works on eager frames (`df["a"]`, `df[0:2, ["a", "c"]]`, and `df[:, "a":"c"]` which is inclusive by column *position*), but selection is meant to go through contexts.

---

## 3. Runtime type reflection

### Annotations are values; 3.14 makes them lazy

Annotations live at run time. Through 3.13 they were evaluated eagerly at definition time (or kept as strings under `from __future__ import annotations`). PEP 649/749 (3.14) makes evaluation **deferred**: the compiler emits an `__annotate__(format)` function, and `annotationlib.get_annotations` calls it in one of four formats.

```python
def func(a: Cls) -> None: ...      # (from the docs) Cls not yet defined
class Cls: pass
func.__annotations__               # 3.14: {'a': <class 'Cls'>, 'return': None}

from annotationlib import get_annotations, Format   # (sketch from here down)
def g(x: Undefined[int]): ...
get_annotations(g, format=Format.FORWARDREF)  # {'x': ForwardRef('Undefined[int]')...} real where possible
get_annotations(g, format=Format.STRING)      # {'x': 'Undefined[int]'}  source text, normalized
get_annotations(g)                            # Format.VALUE: NameError
```

`FORWARDREF` runs the annotate function with fake globals, so defined names resolve to real objects and undefined ones become `ForwardRef` proxies. Metaclasses read annotations before the class exists via `get_annotate_from_class_namespace(ns)`. The docs warn that most of this "can execute arbitrary code", and `zerodiv(x: 1/0)` still raises under `FORWARDREF`. `TypeAliasType.__value__` and `TypeVar.__bound__` are also lazy, with `evaluate_value()`/`evaluate_bound()` (3.14).

### Decomposing types: `get_type_hints`, `get_origin`, `get_args`

Types are objects with structure. `get_type_hints` resolves strings, merges a class's MRO, and strips qualifiers unless `include_extras=True`; `get_origin`/`get_args` take a parameterized type apart.

```python
get_type_hints(f, include_extras=True)   # (adapted from doc examples) {'x': Annotated[int, 'metadata'], ...}
get_origin(dict[str, int]) is dict;  get_args(dict[str, int]) == (str, int)
get_origin(Annotated[str, "m"]) is Annotated;  Annotated[int, "a", "b"].__metadata__ == ("a", "b")
Movie.__required_keys__, Movie.__readonly_keys__, Movie.__closed__        # TypedDict reflection
get_protocol_members(P) == frozenset({"a", "b"})                         # 3.13
get_overloads(f)                                                         # 3.11
```

Generic instances are erased: `Node[int]()` is a plain `Node`. `get_args` order for `Union`/`Literal` "may differ due to type caching".

### `Annotated`: typed metadata namespaces

`Annotated[T, x, y]` attaches arbitrary values to a type. Checkers ignore what they don't recognise; consumers scan `__metadata__` with `isinstance`, so "the class of the metadata object acts as a namespace". This is how refinements reach run-time libraries. The spec: at least one metadata element, order preserved and significant, duplicates kept, nested `Annotated` flattened innermost first.

```python
PositiveInt = Annotated[int, Meta(gt=0)]          # msgspec
Age = Annotated[int, Field(ge=0, le=150)]         # Pydantic
intpk = Annotated[int, mapped_column(primary_key=True)]   # SQLAlchemy column template
```

### `TypeForm` (PEP 747, 3.15)

Values that *are* types finally get a type. `TypeForm[T]` is the type of any evaluated type expression denoting `T` or a subtype: unions, `Literal`, `Annotated`, strings. `type[T]` (classes only) is a subtype of it. At run time `TypeForm(x)` returns `x`.

```python
def cast[T](typ: TypeForm[T], value: Any) -> T: ...                  # (from the docs)
reveal_type(cast(int, "x"))          # int
ok: TypeForm[str | None] = "str | None"
bad: TypeForm = tuple()              # ✗ call expression is not a type expression
```

This is what Pydantic's `TypeAdapter(T).validate_python(x) -> T` and `msgspec.json.decode(b, type=T)` always wanted.

### dataclasses and attrs

`@dataclass` reads annotations to find fields but, apart from `ClassVar`/`InitVar`, "nothing in `@dataclass` examines the type". `fields(C)` returns `Field(name, type, default, metadata, ...)`; `metadata` is "provided as a third-party extension mechanism". `make_dataclass("C", [("x", int), ("z", int, field(default=5))])` builds one from data. attrs records `Attribute.type` and offers a `field_transformer(cls, fields) -> fields` hook that runs before the class is built: the closest thing in the stdlib world to a derivation pass.

### Pydantic v2: types compiled to validators

At class creation Pydantic's metaclass collects annotations and `GenerateSchema` turns each type into a **core schema**, a serializable `TypedDict` tree handed to `pydantic-core` (Rust). Validation, serialization and JSON Schema are all derived from it.

```python
class Order(BaseModel):                            # (sketch)
    id: UUID
    qty: Annotated[int, Field(gt=0)]
    total: Decimal

Order.model_fields["qty"]          # FieldInfo(annotation=int, metadata=[Gt(gt=0)], ...)
Order.model_json_schema()          # {"properties": {"qty": {"exclusiveMinimum": 0, ...}}, ...}
Order(id="…", qty="3", total="9.5")  # lax mode coerces; strict=True forbids conversion
TypeAdapter(list[Order]).validate_json(raw)     # any type, not just models

# core schema for `foo: bool = Field(strict=True)`:   (from the docs)
{"type": "bool", "strict": True}
```

Extension is a wrapper chain: each `Annotated` item's `__get_pydantic_core_schema__(source, handler)` calls `handler` to get the inner schema and decorates it. Generic models are parameterized at run time (`Response[int]` is a cached subclass). Forward references need `model_rebuild()`.

### msgspec

`msgspec.Struct` subclasses are decoded straight from bytes with the type driving validation (`msgspec.json.decode(b, type=User)`), and `msgspec.inspect.type_info(T)` reflects any supported type into a closed tree (`IntType(gt=0, ...)`, `StructType(cls, fields, ...)`) "to build tooling", such as OpenAPI or Hypothesis strategies. `defstruct(name, fields)` creates one dynamically.

---

## 4. Runtime code and syntax reflection

### `inspect`: signatures, source, closures, frames

```python
sig = inspect.signature(f)                # (sketch) Signature: ordered Parameters with kind/default/annotation
sig.bind(10, b=20).arguments              # validate a call without making it
inspect.getsource(f)                      # text; OSError if unavailable, TypeError for built-ins
inspect.getclosurevars(f)                 # ClosureVars(nonlocals, globals, builtins, unbound)
inspect.unwrap(f)                         # follow __wrapped__ through decorators
frame = inspect.currentframe()            # f_locals, f_globals, f_back, f_code, f_lineno
```

`getclosurevars` is exactly the capture set our closure serializer needs ([§8.2](../../design.md#82-closure-serialization)), recovered after the fact from names. Frames give callers' locals; the docs warn that holding them creates reference cycles. Since 3.13 (PEP 667) `locals()` in a function is a snapshot and `frame.f_locals` a write-through proxy ([runtime](runtime.md#interpreter)).

### `ast`: parse, transform, compile

`ast.parse` returns the tree; `NodeTransformer` rewrites it; `compile` turns it back into a code object. The node set "might change with each Python release".

```python
class RewriteName(ast.NodeTransformer):            # (from the docs)
    def visit_Name(self, node):
        return ast.Subscript(value=ast.Name(id="data"), slice=ast.Constant(node.id), ctx=node.ctx)

tree = ast.fix_missing_locations(RewriteName().visit(ast.parse("age >= 18", mode="eval")))
code = compile(tree, "<expr>", "eval")
eval(code, {"data": {"age": 21}})                  # True   (sketch: the last two lines)

ast.dump(ast.parse("l[1:2, 3]", mode="eval"))
# Subscript(value=Name('l'), slice=Tuple([Slice(Constant(1), Constant(2)), Constant(3)]))
ast.dump(ast.parse("1 <= a < 10", mode="eval"))
# Compare(left=Constant(1), ops=[LtE(), Lt()], comparators=[Name('a'), Constant(10)])
```

`ast.unparse` (3.9) round-trips modulo formatting, `ast.compare` (3.14) compares trees ignoring positions, `ast.get_source_segment` recovers source spans, and `ast.literal_eval` is no longer called "safe". A chained comparison is one `Compare` node with a list of operators, which is how `df.query("a < b < c")` can mean the elementwise thing that Python's own `a < b < c` can't.

### Code objects and `dis`

Every function carries a `__code__` with constants, names, locals and bytecode; `dis.Bytecode(f)` yields `Instruction`s with source positions. "No guarantees are made that bytecode will not be added, removed, or changed between versions of Python", so every tool built on it (PonyORM's decompiler, Numba's front end, Dynamo) is version-pinned.

```text
>>> dis.dis(lambda alist: len(alist))
  RESUME 0
  LOAD_GLOBAL 1 (len + NULL)
  LOAD_FAST_BORROW 0 (alist)
  CALL 1
  RETURN_VALUE
```

### Three ways to turn a Python function into something else

| Approach | Reads | Example | Fails on |
| --- | --- | --- | --- |
| **Expression objects** | Nothing; operators build a tree | Polars, SQLAlchemy, `pd.col` | `and`/`or`/`if`, Python calls in the middle |
| **Tracing** | Runs the function on stand-ins | JAX `jit`, `torch.fx` | control flow on traced values |
| **Code reflection** | Bytecode or AST | PonyORM, Numba, TorchDynamo | unsupported constructs; Python version changes |

**JAX tracing.** `jit` calls the function with tracers that carry an abstract value (`ShapedArray`: shape and dtype, no data) and records primitives into a jaxpr. Python side effects run once, at trace time. Branching on a traced value raises `TracerBoolConversionError`; arguments that control structure are declared `static_argnums` and force a recompile per value, i.e. a manual stage annotation.

```text
make_jaxpr(lambda x, y: jnp.dot(x + 1, y + 1))(x, y)            (from the docs)
{ lambda ; a:f32[3,4] b:f32[4]. let
    c:f32[3,4] = add a 1.0:f32[]
    d:f32[4] = add b 1.0:f32[]
    e:f32[3] = dot_general[dimension_numbers=(([1], [0]), ([], []))] c d
  in (e,) }
```

**TorchDynamo** (`torch.compile`) hooks CPython's frame evaluation (PEP 523), symbolically interprets the bytecode (`InstructionTranslatorBase` "has about 200 methods, implementing almost all of Python bytecodes"), records tensor ops into an FX graph, and caches it behind **guards**: "an assumption (a boolean expression on an input) made in order to specialize a frame". Unsupported code causes a **graph break**: CPython runs that part and Dynamo compiles a continuation.

```text
___check_type_id(L['b'], 94334122025024)                         (from the docs)
L['b'] == 'Hello'
check_tensor(L['a'], torch.float32, size=[None, 3], stride=[3, 1])
2 <= L['a'].size()[0]
```

**PonyORM** reads a generator's code and translates it to SQL; generators and lambdas translate identically, and values Python can compute are bound as parameters, which "makes SQL-injection impossible".

```python
select(c for c in Customer if sum(o.total_price for o in c.orders) > 1000)    # (from the docs)
Person.select(lambda p: p.age > 20 and p.name == "John")
# SELECT "p"."id", "p"."name", "p"."age" FROM "Person" "p"
# WHERE "p"."age" > 20 AND "p"."name" = 'John'
```

Note what reflection buys over expression objects: `and`, `sum(...)` over a relation, and attribute paths across joins all work, because Pony sees the syntax rather than the values.

### `sys.settrace` and `sys.monitoring`

`sys.settrace` installs a per-thread callback on every call/line/return. `sys.monitoring` (3.12, PEP 669) replaces it for tools: six tool IDs, events as bit flags (`PY_START`, `LINE`, `BRANCH_LEFT`, `CALL`, `RAISE`, ...), and callbacks that can return `DISABLE` per location so monitoring costs nothing where it is off. These observe execution; they don't change semantics.

### t-strings (PEP 750, 3.14): structured input without reflection

`t"..."` evaluates like an f-string but returns a `Template`: the static `strings`, and `Interpolation(value, expression, conversion, format_spec)` for each hole. `expression` is the **source text** of the interpolated expression. The processor decides what each value means in context; templates are never implicitly a `str`.

```python
evil = "<script>alert('evil')</script>"                              # (from the docs)
html(t"<p>{evil}</p>")             # "<p>&lt;script&gt;...</p>"
html(t"<img {attributes} />")      # a dict in attribute position becomes attributes

def sql(t: Template) -> tuple[str, list]:                            # (sketch)
    q, params = [], []
    for part in t:
        match part:
            case str(): q.append(part)
            case Interpolation(value, expression):
                q.append("?"); params.append(value)
    return "".join(q), params

sql(t"SELECT * FROM users WHERE age >= {min_age}")   # ("... age >= ?", [18])
```

The static `strings` tuple is a cache key, so a processor can parse once per call site. The AST has `TemplateStr`/`Interpolation` nodes, so the template's shape is visible to static tools too.

---

## 5. Metaclasses, class hooks, descriptors

### Class creation

A class body runs in a namespace from `metaclass.__prepare__(name, bases, **kw)`; then `type.__new__` calls every attribute's `__set_name__(owner, name)`, then the parent's `__init_subclass__(cls, **kw)`. Class keywords flow to `__init_subclass__`, which is enough for most frameworks without a metaclass.

```python
class Philosopher:                                                   # (from the docs)
    def __init_subclass__(cls, /, default_name, **kwargs):
        super().__init_subclass__(**kwargs)
        cls.default_name = default_name

class AustralianPhilosopher(Philosopher, default_name="Bruce"): ...
```

### Descriptors: one attribute, two meanings

A class attribute with `__get__` controls access. `__get__(None, Owner)` runs for `Owner.x`; `__get__(obj, Owner)` for `obj.x`. A **data** descriptor (`__set__` or `__delete__`) beats the instance dict; `property` is one, methods are non-data descriptors. ORMs use this to make `User.name` a *column expression* and `user.name` a *value*.

```python
class Column:                                       # (sketch)
    def __set_name__(self, owner, name): self.name = name
    def __get__(self, obj, owner):
        if obj is None: return ColumnRef(owner, self.name)   # User.age  -> expression node
        return obj.__dict__[self.name]                        # user.age  -> int
class ColumnRef:
    def __ge__(self, other): return BinOp(">=", self, other)  # User.age >= 18 -> SQL tree
```

### `__class_getitem__`

`list[int]` calls `list.__class_getitem__(int)` and returns a `GenericAlias`. Subscription picks `__getitem__` on the type if present, else `__class_getitem__` if the object is a class, so a metaclass with `__getitem__` (enum's `Menu["SPAM"]`) wins. The docs discourage using it "for purposes other than type hinting", but pandera (`DataFrame[Schema]`), jaxtyping (`Float[Tensor, "b c"]`) and Pydantic generics all use it to turn a subscript into a run-time object that carries a schema.

### SQLAlchemy 2.0: annotations become columns

```python
class User(Base):                                   # (from the docs)
    __tablename__ = "user"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
    nickname: Mapped[str | None]                    # no value: column inferred; Optional => NULL

class Base(DeclarativeBase):
    type_annotation_map = {int: BIGINT, str: String().with_variant(VARCHAR(255), "mysql")}

select(User.id).where(User.name == "x")
# SELECT "user".id FROM "user" WHERE "user".name = :name_1
```

Declarative reads each `Mapped[...]` annotation at class creation, maps the Python type through `type_annotation_map` (enums and string `Literal`s become SQL `Enum`), and infers nullability from `Optional`. `Annotated[datetime, mapped_column(server_default=...)]` is a reusable column template. Columns added after mapping need explicit SQL types because "the `Mapped` annotation can't take part". Django does the same with `models.Field` instances and a metaclass (not read for this page).

### `dataclass_transform`: telling the checker

A library whose metaclass, base class or decorator synthesizes `__init__` tells the checker so with `@dataclass_transform(...)` (3.11, PEP 681), including its field-specifier functions and parameters (`default`, `factory`, `alias`, `converter`, `kw_only`, `init`). At run time it only sets `__dataclass_transform__`. This is a **declaration about a metaprogram**, not the metaprogram: the checker trusts that `ModelBase` does what dataclasses do.

```python
@dataclass_transform(kw_only_default=True, field_specifiers=(model_field,))   # (from the docs)
class ModelBase:
    def __init_subclass__(cls, *, frozen: bool = False): ...

class Customer(ModelBase, frozen=True):
    id: int = model_field(resolver=lambda: 0)
    name: str
```

From the spec: defaults `eq_default`, `order_default`, `kw_only_default`, `frozen_default`; field-specifier parameters are keyword-only, and giving more than one of `default`/`default_factory`/`factory` is an error; a `converter`'s first parameter becomes the `__init__` parameter type; frozen classes can't inherit from non-frozen ones; method synthesis is skipped when the class declares the method itself; more than one `dataclass_transform` in a hierarchy is undefined. pyright added it to the spec in place of plugins; Pyrefly builds Pydantic/Django/attrs support in instead ([type-system](type-system.md#four-checkers-one-spec)).

---

## 6. Derived structural types

### What Python can't express statically

No mapped types, no `keyof`, no conditional types, no type-level strings or integers (Pyrefly's experimental shape `IntVar`s aside, [type-system](type-system.md#pyrefly-tensor-shapes)). Given `class User(TypedDict)`, there is no `Partial[User]`, no `Pick[User, "id" | "name"]`, and no type for "the columns of `df.select("a", "b")`". Every derivation is done at run time, then re-declared for the checker.

### Workarounds

| Technique | Derives at | Static checker sees it? |
| --- | --- | --- |
| `create_model("Partial", **{k: (T | None, None) ...})` | run time | No: `type[BaseModel]` |
| `make_dataclass`, `defstruct`, `TypedDict("T", {...})` | run time | Only if the dict is a literal |
| `get_type_hints` + loop + `type(...)` | run time | No |
| Codegen (datamodel-code-generator, protobuf, stubgen) | build time | Yes: it's source |
| mypy plugins (`get_dynamic_class_hook`, `get_function_hook`, ...) | check time | mypy only; "no guarantees about backwards compatibility" |
| `dataclass_transform` | check time | Yes, but only the dataclass shape |
| Inheritance (TypedDict, pandera, Pydantic) | both | Yes, additive only |

```python
def partial_of(model: type[BaseModel]) -> type[BaseModel]:          # (sketch)
    return create_model(
        f"Partial{model.__name__}",
        **{name: (f.annotation | None, None) for name, f in model.model_fields.items()},
    )
PartialOrder = partial_of(Order)      # correct at run time; to mypy, just type[BaseModel]
```

```python
@dataclass
class Point: x: int; y: int
PointDict = TypedDict("PointDict", {f.name: f.type for f in fields(Point)})   # (sketch)
# runs; checkers reject it: the functional form's second argument "must be a dictionary display"
```

The general pattern: a run-time value describes the type (a Pydantic model, a pandera schema, a Polars `Schema`), a run-time function computes a new description, and the static checker learns about the result only through a plugin, a stub, or a cast.

---

## 7. Scorecard

| Goal | Rating | Why |
| --- | --- | --- |
| Dependent types | **None** | No type-level values beyond literals; jaxtyping's `"dim-1"` and pandera's checks are run-time contracts, not types. Pyrefly's experimental shape `IntVar`s are the one exception, in one checker |
| Mapped types | **None** | No `keyof`, `Partial`, `Pick`; derivations happen at run time (`create_model`) or in plugins/codegen |
| Runtime type reflection | **Strong** | Annotations are live objects; `annotationlib` formats, `get_type_hints`/`get_origin`/`get_args`, `Annotated` metadata, `TypeForm`; Pydantic and msgspec compile them to validators and schemas |
| Runtime code/syntax reflection | **Strong** | `inspect`, `ast` (parse → transform → compile), code objects, `dis`, frames, PEP 523, `sys.monitoring`; unstable across versions and untyped |
| Literal types | **Partial** | `Literal`, `LiteralString`, literal-keyed TypedDict/tuple indexing, overload expansion; no computation on literals |
| Derived structural types | **Partial** | Structural `Protocol`/`TypedDict` exist, and `TypeVarTuple` lists types, but nothing is derived from another type statically |

---

## What we take

- **The subscript is a value, and the key's type picks the meaning.** Python's protocol passes a small tree (`slice`, tuples, `...`) to one method and lets the library decide. Ours does the same, but decides statically: `Index<F, K>` is a type-level function of the key type ([§6.2](../../design.md#62-type-level-computation)). `df["name"]` (key `"name"`, a literal) gives `Column<n, Text>`; `df[mask]` (key `Column<n, Bool>`) gives a filtered frame; `df[0..k]` (key `Range`) gives `Frame<k, R>` with obligation `k <= n` ([§11.5](../../design.md#115-dataframes-and-other-dsls)). pandas-stubs' overloads are the right shape with types too weak to finish the job.
- **Comparisons that return columns, typed.** `df.age >= 18` lifts `>=` pointwise to `Column<n, Nat> -> Column<n, Bool>`, as pandas does, with three fixes: lifted `and`/`or`/`not` with normal precedence (no `&` trap), no `__bool__` coercion of a column (no truthiness, [§1.1](../../design.md#11-javascripts-value-model)), and a chained `a < b < c` that means the elementwise thing, as `df.query` does.
- **Filtered size as an existential with a bound.** `df[df.age >= 18] : Σ m. Frame<m, R> where m <= n`. Python can't state it; NumPy documents it ("1-dimensional array filled with the elements ... corresponding to the True values").
- **Expressions as data, resolved against a schema.** Polars' `Expr` plus "infer the schema at every step" is the design for our query layer: `Expr<R, T>` indexed by the row type it reads, so an unknown column or `round` on `Text` is a *compile-time* error rather than a `collect()` error, and pushdown/CSE stay possible because the tree is inspectable data. The same tree feeds the planner, SQL backends, IAM derivation for scans ([§11.2](../../design.md#112-iam-from-effect-rows)), and the verifier.
- **Columns as optics.** SQLAlchemy's `User.name` (expression) vs `user.name` (value) is what our derived optics already give ([§6.4](../../design.md#64-derivation)): `User.name` is a lens, and lifting a lens over a frame gives the column. One definition, no descriptor trickery.
- **Selectors as row functions.** `cs.string() | cs.ends_with("_high")`, `pl.col(pl.Float64)`, `.name.prefix("avg_")` are Row → Row functions (filter by value type, map keys) that our `comptime` row operations express directly, with the result row known statically. Keep the set algebra; split column-set `~` from boolean `~` by type.
- **Two index spaces, two types.** pandas' `.loc` (labels, inclusive) vs `.iloc` (positions, exclusive) becomes distinct key types (`Label<K>` vs `Nat` ranges), never one overloaded bracket.
- **Annotations evaluated in formats.** `annotationlib`'s VALUE / FORWARDREF / STRING is a good model for reflecting types that mention not-yet-resolved things. Deploy-stage Outputs ([§8.1](../../design.md#81-three-stages)) are exactly "names that resolve later"; a FORWARDREF-style reflection would let `comptime` derivation see a type whose attribute values are still unknown.
- **`TypeForm[T]`.** A type passed as a value is typed by the type it denotes, so `decode(T, raw) : T`. We get this from types-as-values; keep the index on the value so reflection is not `Any`.
- **`Annotated` metadata namespaced by its own type.** Attachments to a type (column type in SQL, JSON field name, validation hint) are typed values whose type is the namespace; derivations read only the ones they understand.
- **Pydantic's core-schema pipeline**: type → closed, serializable schema tree → validator, serializer, JSON Schema. That is our derivation story, minus the second language: our "core schema" is the reflected type itself ([§6.4](../../design.md#64-derivation)).
- **Guards as an explicit specialization record** (Dynamo), and `static_argnums` as a manual stage marker (JAX). Our `comptime` parameters are `static_argnums` checked by the compiler; a cached specialization keyed by a guard over `comptime` inputs is the closure hash ([§13.1](../../design.md#131-identity)).
- **t-strings as the boundary for foreign DSLs.** Static parts and typed holes, with each hole's source text, and no implicit conversion to `Text`. Our SQL, HTML-in-a-string and shell literals should be templates whose holes are typed per context; `expression` is a small, tracked reflection that needs no `Reflect` effect.

(Named dimensions and schema-level vs data-level checks are on [type-system](type-system.md#what-we-take).)

## What we leave

- A checker that is told about metaprograms after the fact (`dataclass_transform`, stubs, mypy plugins with no compatibility guarantees). Derivation runs at `comptime` and its output is what the checker sees.
- `df[x]` meaning columns, rows or cells by the *run-time* type of `x`, and results whose type depends on data (duplicate labels give a `DataFrame` instead of a `Series`).
- Reusing `&`/`|`/`~` for logic because `and`/`or`/`not` can't be overloaded, and the precedence bug that follows.
- Views vs copies, Copy-on-Write and chained assignment: values are immutable; in-place updates are an optimization for unique values ([§12](../../design.md#12-memory-model)).
- Reflection on bytecode and frames (PonyORM, Dynamo, Numba): version-pinned, untyped, and it makes extensionally equal functions distinguishable everywhere. Our reflection is over the content-addressed syntax tree and is an effect ([§8.3](../../design.md#83-reflection)).
- Tracing with stand-in values as the way to get a graph: it silently specializes on Python control flow and breaks on `if traced`. Quoted code shows branches.
- Run-time-only schema derivation (`create_model`, `make_dataclass` from computed dicts) with a static type of `type[BaseModel]`.
- Annotation evaluation that can run arbitrary code (`get_type_hints`, FORWARDREF with `1/0`). `comptime` is hermetic.

## Questions for us

1. **Predicate: closure, expression tree, or quote?** `df[df.age >= 18]` can be eager (pandas: build a `Column<n, Bool>` now), an `Expr` tree (Polars: pushdown, plans, SQL), or a quoted lambda `df[fn r => r.age >= 18]` read under `Reflect` (Pony: `and`, `if`, aggregates). Is the tree a library type built by lifted operators, or is it the quoted syntax of an ordinary closure, so the same predicate runs in memory, compiles to SQL, and derives IAM? ([§11.5](../../design.md#115-dataframes-and-other-dsls), [§8.3](../../design.md#83-reflection), [open question 13](../../design.md#open-question-13-implicit-or-explicit-stages))
2. **Does `df.age` exist?** In Python it is attribute access with collisions (`df.min`, `df.index`). Ours could be field access on a frame whose row has `age` (type-directed, never colliding with methods), or only `df["age"]`, or optic application `Row.age(df)`. Which one is canonical?
3. **How is the filtered size surfaced?** `Frame<m, R>` with a hidden `m <= n` is precise but noisy. Do we show `Frame<_, R>` by default and keep `m` for the prover, as [open question 17](../../design.md#open-question-17-typed-dom-ergonomics) asks for DOM trees?
4. **Data-dependent schemas.** `pivot` and `Csv.read` with unknown headers produce rows that depend on values. Do we return `Σ r: Row. Frame<n, r>` and require a decode against an expected row (pandera's `validate` with a proof), or forbid them outside a checked decode? Polars' answer (eager only) is the run-time version of this. ([§6.1](../../design.md#61-refinements-and-dependent-types))
5. **One overloaded bracket or several indexers?** A single `df[k]` with `Index<F, K>` computed from the key type, or pandas' `.loc`/`.iloc`/`.at` split? The type function makes one bracket safe; separate names may still read better. And is a label range inclusive?
6. **Broadcasting and alignment rules as type functions.** NumPy broadcasts by position, xarray aligns by name. Which do our tensors and frames use, and is alignment on index labels (pandas assigns by label, fills `NaN`) allowed at all without an explicit join? ([§5.4](../../design.md#54-collections))
7. **What does reflection of a type return before it's resolved?** If a resource's attribute types are known but values are deploy-time Outputs, does `comptime` reflection see a FORWARDREF-like placeholder, and can derivation (codecs, IAM) proceed over it? ([§8.1](../../design.md#81-three-stages), [open question 1](../../design.md#open-question-1-interaction-nets))
8. **Templates vs syntax extension.** Are SQL/HTML string DSLs t-string-style templates (typed holes, static parts as literal `Text` types) or full syntax extensions? The template is simpler and keeps `Reflect` out. ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries))

## Sources

Read in full or in large sections (from the metaprogramming research this page reorganizes; typing-spec chapters, numpy.typing, pandera and jaxtyping are listed on [type-system](type-system.md#sources)):

- Python language reference: [Data model](https://docs.python.org/3/reference/datamodel.html) (special method lookup; sequences and slicing semantics; slice objects and `indices`; rich comparisons and `NotImplemented`; `__bool__`; descriptors; `__set_name__`; `__init_subclass__`; metaclasses and `__prepare__`; `__class_getitem__` vs `__getitem__`; emulating container types; `__index__`; numeric and reflected operators); [Expressions](https://docs.python.org/3/reference/expressions.html) (subscriptions and slicings, comma-separated and starred subscripts, formal grammar; comparisons and chaining; boolean operations)
- Standard library: [typing](https://docs.python.org/3/library/typing.html) (both halves: special forms, TypeAliasType, TypeVar/TypeVarTuple attributes, Annotated, TypedDict reflection, introspection helpers, `get_overloads`, `dataclass_transform`, TypeForm); [annotationlib](https://docs.python.org/3/library/annotationlib.html); [inspect](https://docs.python.org/3/library/inspect.html); [ast](https://docs.python.org/3/library/ast.html); [dis](https://docs.python.org/3/library/dis.html); [dataclasses](https://docs.python.org/3/library/dataclasses.html); [sys.monitoring](https://docs.python.org/3/library/sys.monitoring.html)
- PEPs: [PEP 750 – Template Strings](https://peps.python.org/pep-0750/)
- NumPy: [Indexing on ndarrays](https://numpy.org/doc/stable/user/basics.indexing.html)
- pandas: [Indexing and selecting data](https://pandas.pydata.org/docs/user_guide/indexing.html) (both halves); [`pandas.col`](https://pandas.pydata.org/docs/reference/api/pandas.col.html)
- Polars: [Expressions and contexts](https://docs.pola.rs/user-guide/concepts/expressions-and-contexts/); [Expression expansion](https://docs.pola.rs/user-guide/expressions/expression-expansion/); [Lazy API index](https://docs.pola.rs/user-guide/lazy/); [Schemas](https://docs.pola.rs/user-guide/lazy/schemas/); [Optimizations](https://docs.pola.rs/user-guide/lazy/optimizations/); [Query plan](https://docs.pola.rs/user-guide/lazy/query-plan/); [`DataFrame.__getitem__`](https://docs.pola.rs/api/python/stable/reference/dataframe/api/polars.DataFrame.__getitem__.html)
- xarray: [Indexing and selecting data](https://docs.xarray.dev/en/stable/user-guide/indexing.html)
- JAX: [Tracing](https://docs.jax.dev/en/latest/tracing.html)
- PyTorch: [Dynamo Deep-Dive](https://docs.pytorch.org/docs/main/user_guide/torch_compiler/torch.compiler_dynamo_deepdive.html)
- PonyORM: [Queries](https://docs.ponyorm.org/queries.html)
- Pydantic: [Models](https://pydantic.dev/docs/validation/latest/concepts/models/); [Architecture](https://pydantic.dev/docs/validation/latest/internals/architecture/)
- msgspec: [Inspecting types](https://msgspec.dev/inspect)
- attrs: [Extending](https://www.attrs.org/en/stable/extending.html)
- SQLAlchemy 2.0: [Table configuration with Declarative](https://docs.sqlalchemy.org/en/20/orm/declarative_tables.html) (first ~100k characters: `Mapped`, nullability, `type_annotation_map`, `Annotated` templates)
- mypy: [Extending and integrating mypy](https://mypy.readthedocs.io/en/stable/extending_mypy.html) (plugin hooks, stability)

New for this folder: the typing spec's [Dataclasses](https://typing.python.org/en/latest/spec/dataclasses.html) and [Type qualifiers](https://typing.python.org/en/latest/spec/qualifiers.html) chapters re-read for the `dataclass_transform` and `Annotated` rules above; What's new in 3.13–3.15 for version facts.

Not read (stated from general knowledge, unverified here): `sys.settrace` details, Numba's bytecode front end, Django's model metaclass, `msgspec.json.decode(type=...)` and `defstruct` beyond the search-result summary, how PonyORM decompiles bytecode (its docs defer to a Stack Overflow answer that could not be fetched), and the `TypeAdapter` page.
