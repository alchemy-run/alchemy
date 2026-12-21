# Python: memory model

CPython frees memory by **reference counting** (RC): every object stores how many references point at it, and the object is freed the moment that count reaches zero. A **cycle collector** finds groups of objects that only point at each other and frees them later. Every value is a heap object, and nothing about memory appears in the language or its types. The data ecosystem layers a second model on top: raw buffers shared between objects as **views**, guarded by export counters, read-only flags and copy-on-write, all checked at run time. Back to [overview](overview.md); interpreter tiers and the release timeline are on [runtime](runtime.md#memory).

Versions read: CPython 3.15.3 docs (3.15 released 9 Oct 2026; 3.14.5+ for the GC revert), NumPy 2.5 docs, pandas 3.1.2 docs, Apache Arrow 26.0.1 docs, Polars py-2.2.0 API docs, DLPack latest. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run. No Python was run.

| | |
| --- | --- |
| Mechanism | Reference counting on every object, plus a tracing cycle collector for containers; immortal objects skip counting; the free-threaded build adds biased, deferred and per-thread counting |
| Decided when | Run time, entirely. The bytecode compiler decides only which stack loads may skip a count (`LOAD_FAST_BORROW`) |
| Tracing GC? | Yes, but only for cycles: generational (3 generations) in the default build, whole-heap with two stop-the-world pauses in the free-threaded build. An incremental collector shipped in 3.14.0–3.14.4 and was reverted |
| Counts | Non-atomic in the default build (the GIL serializes them); biased (owner thread non-atomic, others atomic) in the free-threaded build |
| Programmer annotations | None. `with`/`async with` for resources, `weakref` to break cycles, `__slots__` for layout. C extensions follow written ownership conventions (new / borrowed / stolen references) by hand |
| What goes wrong at run time | Leaks through cycles with no collection, through caches, through tracebacks; `BufferError` when resizing a buffer that has live views; `ValueError` writing to a read-only array; aliasing surprises (a view changes when its base changes); use-after-free only in C extensions |

---

## 1. The model in one example

`load` reads a file into a `bytearray`, takes a zero-copy view of part of it, and builds a NumPy array over that view. Read top to bottom. **(sketch)**

```python
import numpy as np

def load(path: str) -> np.ndarray:
    with open(path, "rb") as f:          # file object: heap object, refcount 1 (name f)
        raw = bytearray(f.read())        # f.read() returns a bytes object (refcount 1, a temporary);
                                         # bytearray copies it; the bytes temporary hits 0 and is freed here
    # end of `with`: f.close() runs now, whatever happened inside; f itself is freed when the name dies
    view = memoryview(raw)[16:]          # no copy: view borrows raw's buffer; raw's export counter = 1
    arr = np.frombuffer(view, dtype=np.int32)   # no copy: arr.base keeps view alive, view keeps raw alive
    # raw.append(0) here would raise BufferError: raw has a live export, so it may not resize
    return arr                           # locals raw/view die at return: counts drop, but arr still
                                         # references the view chain, so the 4 MB buffer stays alive

a = load("data.bin")                     # one owner (a) of a chain: ndarray -> memoryview -> bytearray
del a                                    # count of the ndarray -> 0: freed now, then the view,
                                         # then the bytearray (export counter back to 0, then freed)
```

Three facts the example shows. Freeing is **prompt** in CPython: the moment the last reference disappears, deallocation runs, recursively. A **view** (an object that reads another object's memory without copying it) keeps its owner alive through an ordinary reference, so a 4-byte slice can pin a 4 MB buffer. And the one memory-safety rule that is enforced for buffers, "do not move memory that someone is viewing", is a **run-time counter**, not a type.

## 2. Where values live

Every Python value is a heap-allocated `PyObject`: a header with a reference count and a pointer to its type, then the type's fields. **Boxed** means exactly this: even an `int` is a pointer to such an object. **(real, CPython InternalDocs/garbage_collector.md)**

```
object -----> +-----------------------------+ \
              |          ob_refcnt          | |
              +-----------------------------+ | PyObject_HEAD
              |          *ob_type           | |
              +-----------------------------+ /
              |            ...              |
```

Containers that can form cycles (lists, dicts, class instances) get a second header *before* the object, two pointers that link them into the collector's lists. **(real, same source)**

```
              +-----------------------------+ \
              |          *_gc_next          | |
              +-----------------------------+ | PyGC_Head
              |          *_gc_prev          | |
object -----> +-----------------------------+ /
              |          ob_refcnt          | \
              ...
```

`id(x)` is that address, and `is` compares addresses ([type-system](type-system.md#objects-identity-type-value)). Identity is observable, so the runtime may share equal immutable objects but never has to.

| Shared object | Rule | Source |
| --- | --- | --- |
| Small ints | "CPython keeps an array of integer objects for all integers between `-5` and `1024`" (older docs said 256) | C API `PyLong_FromLong`, 3.15 docs |
| Identifiers | "the names used in Python programs are automatically interned"; `sys.intern(s)` adds more; "Interned strings are not immortal" in the default build | `sys` docs |
| `None`, `True`, `False`, static types | Immortal (§3) | PEP 683 |

Python code cannot place a value on the stack. A function's frame is itself heap memory: "most frames are allocated contiguously in a per-thread stack" that the interpreter manages, and a frame object is created only if code asks for one (`sys._getframe`, a traceback) **(real, InternalDocs/frames.md)**. Small ints on the evaluation stack can be stored inline in a tagged pointer (`_PyStackRef` with `Py_INT_TAG`) and never allocated.

**Layout control.** Python has no value types and no struct layout. The escape routes are libraries that own flat memory: `array.array`, `bytes`/`bytearray`, `struct`, `ctypes`, and NumPy, whose `dtype` gives C-like layout including structured records. `__slots__` removes the per-instance `__dict__` but every slot still holds a pointer to a boxed object.

```python
xs = [1.0, 2.0, 3.0]                  # (sketch) list: 3 pointers to 3 boxed float objects
a  = np.array([1.0, 2.0, 3.0])        # one object + one 24-byte buffer of raw doubles (unboxed)
pt = np.zeros(4, dtype=[("x", "f8"), ("y", "f8")])   # array of 16-byte C structs
```

**Allocators.** Objects of 512 bytes or less come from **pymalloc**: 1 MiB **arenas** (2 MiB with huge pages) on 64-bit, divided into 16 KiB **pools**, each pool holding blocks of one size class, size classes 16 bytes apart; larger requests go to `malloc` **(real, C API "Memory management" and `pycore_obmalloc.h`)**. An arena is returned to the OS only when every pool in it is empty, and the allocator prefers "most full" arenas "so that the nearly empty arenas [can] be completely freed" **(real, `obmalloc.c` comment)**. The free-threaded build replaces pymalloc with **mimalloc** (a general-purpose allocator written for Koka and Lean's runtimes), using per-thread heaps.

```c
#define SMALL_REQUEST_THRESHOLD 512          /* (real, pycore_obmalloc.h) */
#define ARENA_BITS            20             /* 1 MiB (USE_LARGE_ARENAS, 64-bit) */
#define POOL_BITS             14             /* 16 KiB (USE_LARGE_POOLS) */
```

## 3. Who frees, and when

### Reference counting

Every place that stores a reference increments the count; every place that drops one decrements it; at zero the type's deallocator runs, which decrements everything the object references. The interpreter inserts these operations in every bytecode; C code calls `Py_INCREF`/`Py_DECREF` by hand. "`del x` doesn't directly call `x.__del__()` — the former decrements the reference count for `x` by one, and the latter is only called when `x`'s reference count reaches zero" **(real, data model)**.

```python
a = [1, 2]      # (sketch) list count 1
b = a           # count 2 (two names)
del a           # count 1
b = None        # count 0: list freed now; its items' counts would drop, but 1, 2, 3 are immortal cached ints
```

Cost per operation: one memory write per reference copied, in the default build non-atomic because the GIL (global interpreter lock) lets only one thread run bytecode at a time. Since 3.14 the compiler avoids some of them: `LOAD_FAST_BORROW` pushes a local "as a borrowed `_PyStackRef`, avoiding both INCREF and DECREF for the temporary lifetime on the evaluation stack", used "when the interpreter can prove that the reference in the frame outlives the reference loaded onto the stack" **(real, InternalDocs/stackrefs.md; What's New 3.14)**. The 3.15 JIT goes further: "By tracking unique references to objects, the JIT optimizer can now eliminate reference count updates and perform in-place operations on ints and floats" **(real, What's New 3.15)**. This is **RC elision**: the compiler proves a count update is unnecessary and drops it.

A side effect: the count is no longer a reliable number. "do not rely on the returned value to be accurate, other than a value of 0 or 1" (`sys.getrefcount` docs), and 3.14 tells C extensions that checked `Py_REFCNT() == 1` to use `PyUnstable_Object_IsUniqueReferencedTemporary()` instead **(real, What's New 3.14)**. §5 shows a library this broke.

### Immortal objects (PEP 683, 3.12)

An **immortal** object has a reserved count value; `Py_INCREF`/`Py_DECREF` become no-ops on it and it is never freed. Motivation from the PEP: refcount writes invalidate CPU cache lines shared between cores, make "even otherwise immutable" objects like `None` racy across interpreters, and defeat copy-on-write memory sharing after `fork()`. Immortal: `None`, `True`, `False`, `Ellipsis`, `NotImplemented`, static types, small ints, runtime-global strings. The PEP measured a naive implementation at "roughly 4% slower" in one place and "2% slowdown (3% with MSVC)" in another, with mitigations claimed roughly neutral. 3.15 adds `PyUnstable_SetImmortal()` for C code; Python code can ask `sys._is_immortal(x)` (3.14).

```c
void Py_INCREF(PyObject *op)                         /* (real, PEP 703 pseudo-code, free-threaded) */
{
  uint32_t new_local = op->ob_ref_local + 1;
  if (new_local == 0)
    return;  // object is immortal
  ...
```

### The cycle collector

RC alone never frees `a.next = b; b.next = a`. The collector finds such garbage among **tracked** containers only (atomic objects like `int` and `str` are untracked; tuples holding only untracked objects are untracked during collection). Its algorithm, from CPython's internal docs: copy each tracked object's refcount to a scratch field `gc_ref`; for every container, subtract one from `gc_ref` of each object it references (via the type's `tp_traverse`); what remains above zero is referenced from outside the set; everything reachable from those is alive; the rest is garbage. It needs no extra memory: "the objects themselves contain all the storage the GC algorithms require" **(real, InternalDocs/garbage_collector.md)**.

```python
>>> link_3 = Link()                      # (real, InternalDocs/garbage_collector.md)
>>> link_2 = Link(link_3)
>>> link_1 = Link(link_2)
>>> link_3.next_link = link_1
>>> A = link_1
>>> del link_1, link_2, link_3
>>> link_4 = Link()
>>> link_4.next_link = link_4
>>> del link_4
>>> gc.collect()
2
```

Default build: three generations, collection triggered "When the number of allocations minus the number of deallocations exceeds `threshold0`" (2000 by default per the internal docs: `gc.get_threshold()` → `(2000, 10, 10)`), with the oldest generation collected only when "`long_lived_pending / long_lived_total` is above ... 25%", which keeps total cost amortized linear. Destroying garbage runs in order: weakref callbacks, `__del__` (`tp_finalize`), a re-check for **resurrected** objects (a finalizer stored `self` somewhere), clearing remaining weakrefs, then `tp_clear` on every object so counts fall to zero.

### The incremental GC that came and went

| When | What happened | Source |
| --- | --- | --- |
| 3.13 alphas–rc2 | Incremental cycle GC added (gh-108362, Mark Shannon) | 3.13.0rc3 release page |
| 3.13.0rc3 (Sept 2024) | Reverted: "a significant performance regression in specific workloads due to the incremental cyclic garbage collector"; release delayed a week | python.org 3.13.0rc3 page; DevClass (Sphinx build ~1.80 s vs 1.28 s) |
| 3.14.0–3.14.4 | Shipped: "maximum pause times are reduced by an order of magnitude or more for larger heaps"; two generations (young/old), `gc.collect(1)` "performs an increment" | What's New 3.14 |
| 3.14.5 (May 2026) | Reverted to the 3.13 generational GC "due to a number of reports of significant memory pressure in production environments" | What's New 3.14, gh-142516 |
| 3.15 | Generational GC (gh-148726) | What's New 3.15 |

The production reports in gh-142516 were steady RSS growth in long-running services (an SSL client created per request); one user afterwards reported memory "stable" on 3.14.5 with a lower floor than 3.13. The `gc` docs now carry both histories: "Changed in version 3.14: `generation=1` performs an increment of collection. Changed in version 3.14.5: `generation=1` performs collection of the middle generation."

### `gc`, `__del__`, `weakref`

```python
gc.disable()          # (sketch) RC still frees everything that isn't cyclic
gc.collect()          # full collection; returns collected + uncollectable count
gc.freeze()           # move everything to a permanent generation: avoids copy-on-write after fork()
gc.callbacks.append(lambda phase, info: ...)   # "duration", "candidates" added in 3.15
```

`__del__` runs when the count hits zero or when the collector destroys a cycle; since PEP 442 (3.4) objects with `__del__` in cycles are collected normally. The data model's warnings: `__del__` "can be invoked when arbitrary code is being executed, including from any arbitrary thread", exceptions in it are printed and ignored, and it is not guaranteed to run for objects alive at interpreter exit. `weakref.finalize(obj, func, *args)` is the recommended replacement because it holds only what cleanup needs. **(real, weakref docs)**

```python
class TempDir:
    def __init__(self):
        self.name = tempfile.mkdtemp()
        self._finalizer = weakref.finalize(self, shutil.rmtree, self.name)

    def remove(self):
        self._finalizer()
```

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| No use-after-free in Python code | | RC + GC: an object stays alive while referenced | |
| No use-after-free in C extensions | | | Programmer discipline (borrowed refs, §12) |
| No leaks | | Cycle GC frees unreachable cycles | Reachable-but-unused data (caches, tracebacks, a view pinning its base) |
| Resource closed on exit | | `with` runs `__exit__` on every exit path | Files not opened with `with` (closed when collected, maybe never) |
| Buffer not resized while viewed | | Export counter, `BufferError` | Pure-Python exporters that forget to count |
| No write through a read-only view | | `flags.writeable`, `memoryview.readonly`, `TypeError`/`ValueError` | A writeable view created *before* the base was locked (NumPy docs) |
| View vs copy | | `arr.base`, `np.shares_memory` (exact, possibly exponential) | Static types: `ndarray` is the same type either way |
| No data races | | GIL (default build); per-object locks on built-ins (free-threaded) | User data structures and buffers in the free-threaded build |
| Value used after "transfer" | | `memoryview.release()` → `ValueError`; Arrow `release == NULL`; DLPack capsule renamed `used_dltensor` | Ordinary Python values: no transfer exists |
| Ownership, mutability of parameters | Checkers: `Final`, `ReadOnly` (TypedDict items, PEP 767 attributes) only | | Everything else (§6) |

## 5. Aliasing, sharing and mutation

Assignment never copies in Python: it makes another reference. Mutation through one name is visible through every other. This is aliasing at the object level; the data libraries add aliasing at the **buffer** level.

```python
a = [1, 2]; b = a; b.append(3)     # (sketch) a == [1, 2, 3]
t = ([1], 2); t[0].append(3)       # a tuple is shallowly immutable
```

### The buffer protocol: borrowed views, checked at run time

The **buffer protocol** lets one object (the **exporter**) hand another (the **consumer**) a pointer to its raw memory, with shape and strides. It is a borrow in Rust's sense, enforced by a counter instead of a type. The exporter's contract, from the C API **(real, `typeobj` "Buffer Object Structures")**:

```
bf_getbuffer(exporter, view, flags):            bf_releasebuffer(exporter, view):
  1. Check if the request can be met. If not,     1. Decrement an internal counter for the
     raise BufferError ...                           number of exports.
  2. Fill in the requested fields.                2. If the counter is 0, free all memory
  3. Increment an internal counter for the           associated with view.
     number of exports.
  4. Set view->obj to exporter and increment view->obj.
```

"All memory pointed to in the `Py_buffer` structure belongs to the exporter and must remain valid until there are no consumers left." A consumer "must" pair `PyObject_GetBuffer` with exactly one `PyBuffer_Release`, "similar to `malloc()` and `free()`". `view->obj` is a strong reference, so the borrow also keeps the owner alive.

`bytearray` uses the counter to refuse moving its memory while borrowed. **(real, PyPy issue #5634 and CPython issue #146379)**

```python
b = bytearray(b'foo')

def leak():
    v = memoryview(b)
    return len(v)

n = leak()
del b[n:]  # BufferError on PyPy, works fine on CPython
```

The message is `BufferError: Existing exports of data: object cannot be re-sized`. On CPython it works because RC frees `v` when `leak` returns, releasing the export; on PyPy (a tracing GC) the view lives until the next collection. So this run-time borrow check is *only as prompt as the memory manager*: under tracing GC, a borrow ends whenever the collector says so. PyPy's maintainer: "Your example fails correctly on PyPy, since we cannot guarantee v is collected." The fix is to end the borrow explicitly. **(real, stdtypes)**

```python
>>> with memoryview(b'abc') as m:
...     m[0]
...
97
>>> m[0]
Traceback (most recent call last):
ValueError: operation forbidden on released memoryview object
```

3.15 adds `bytearray.take_bytes(n)`, which moves bytes out of a `bytearray` into a `bytes` "without copying" (an ownership transfer, done when no exports exist).

### NumPy: views vs copies

A NumPy array is a header (dtype, shape, strides, offset) over a data buffer. **Basic indexing** (ints, slices, `...`, `newaxis`) makes a new header over the same buffer: a view. **Advanced indexing** (integer or boolean arrays) copies. **(real, NumPy "Copies and views")**

```python
>>> x = np.arange(10)
>>> y = x[1:3]  # creates a view
>>> x[1:3] = [10, 11]
>>> y
array([10, 11])
>>> x = np.arange(9).reshape(3, 3)
>>> y = x[[1, 2]]
>>> y.base is None
True
```

| Tool | What it says |
| --- | --- |
| `a.base` | The array this one views, or `None` for a copy (not "is it new") |
| `a.flags.writeable` | "A view ... inherits WRITEABLE from its base array at creation time"; "locking a base object does not lock any views that already reference it" |
| `a.flags.owndata` | Owns or borrows its memory |
| `np.shares_memory(a, b)` | Exact answer; "NP-complete" in general, one example "takes around 1 minute", `max_work` bounds it |
| `np.may_share_memory(a, b)` | Bounds check only |
| `reshape`, `ravel` | View "where possible", copy otherwise: the result type doesn't say which |

Aliasing bugs the docs themselves describe:

```python
>>> x = np.arange(16).astype(float)              # (real, NumPy 1.13.0 release notes)
>>> np.add(x[1:], x[:-1], out=x[1:])             # undefined before 1.13; now == operating on copies
>>> x = np.random.rand(500, 500)
>>> x += x.T                                     # undefined before 1.13; now == x[...] = x + x.T

>>> x = np.arange(0, 50, 10)                     # (real, NumPy indexing docs)
>>> x[np.array([1, 1, 3, 1])] += 1
>>> x
array([ 0, 11, 20, 31, 40])                      # x[1] incremented once, not three times
```

Since 1.13 NumPy detects input/output overlap in ufuncs and makes temporary copies, using "a heuristic ... which may in rare cases result to needless temporary copies". And a small view keeps a large base alive: "the small portion extracted contains a reference to the large original array whose memory will not be released until all arrays derived from it are garbage-collected. In such cases an explicit `copy()` is recommended" **(real, NumPy indexing docs)**. A silent no-op is the other classic: `x[mask][0] = 1` writes into a temporary copy (inferred from "Advanced indexing always returns a copy"; the docs do not state the no-op in words).

### pandas Copy-on-Write: views behind a copy API

pandas 3.0 made **Copy-on-Write** (CoW) "the default and only mode": "any DataFrame or Series derived from another in any way always behaves as a copy", while internally sharing buffers and copying only at the first write to a shared one. **(real, pandas migration guide)**

```python
In [1]: df = pd.DataFrame({"foo": [1, 2, 3], "bar": [4, 5, 6]})
In [2]: subset = df["foo"]
In [3]: subset.iloc[0] = 100
In [4]: df            # before CoW: foo[0] == 100 (subset was a view)
                      # with CoW:   df unchanged; the write copied subset's column first
```

What it replaced: indexing returned views or copies depending on dtype layout and key kind ("Selecting a single column ... is always a view"; slicing columns is a view "if the original DataFrame consists of a single block"; boolean masks copy), and `SettingWithCopyWarning` guessed at run time whether a write would be lost. **(real, PDEP-7)**

```python
>>> df_filtered = df[df["A"] > 1]
>>> df_filtered["new_column"] = 1
SettingWithCopyWarning: A value is trying to be set on a copy of a slice from a DataFrame.
Try using .loc[row_indexer,col_indexer] = value instead
```

**How it decides to copy: a uniqueness test over weak references.** "We use a custom reference tracker object, `BlockValuesRefs`, that keeps track of every block, whose values share memory with each other. The reference is held through a weak-reference ... We can ask the reference tracking object if there is another block alive that shares data with us before writing into the values" **(real, pandas developer docs "Copy on write")**. That is the same test Lean and Koka make with a refcount ("is this the only owner?"), done with a weakref list because pandas cannot see CPython's counts reliably. The guide's performance advice is a uniqueness rule in disguise: reassign to the same name so the old object dies and no copy is needed.

```python
In [24]: df = pd.DataFrame({"foo": [1, 2, 3], "bar": [4, 5, 6]})   # (real, migration guide)
In [25]: df = df.reset_index(drop=True)       # old df dies here: the new one is unique
In [26]: df.iloc[0, 0] = 100                  # no copy
```

Arrays handed out are locked instead of tracked: `df.to_numpy()` that shares data "is read-only" (`ValueError: assignment destination is read-only`), and can be unlocked with `arr.flags.writeable = True`, which "circumvents Copy-on-Write rules".

**Chained assignment** (`df["foo"][df["bar"] > 5] = 100`) "will consistently never work" under CoW and raises a `ChainedAssignmentError` warning. pandas detected it by refcount: **(real, pandas issue #61368)**

```python
def __setitem__(self, key, value) -> None:
    if not PYPY:
        if sys.getrefcount(self) <= 3:
            warnings.warn(
                _chained_assignment_msg, ChainedAssignmentError, stacklevel=2
            )
```

3.14's borrowed stack loads lowered the counts, so ordinary `df[col] = value` inside a function looked like a temporary and warned falsely. pandas fixed it in PR #63186 (Nov 2025) by also checking whether the frame is a local in the caller's frame. A library had built a semantic check on an exact refcount; the interpreter's RC elision changed the number.

### Arrow and Polars: immutable buffers, explicit release at the boundary

Arrow arrays are built from **immutable** buffers; slicing is zero-copy and keeps the parent alive. pyarrow's `Buffer` "permits higher-level array classes to safely interact with memory which they may or may not own", and every allocation is tracked in a `MemoryPool` (`pa.default_memory_pool().backend_name` → `'mimalloc'`). **(real, pyarrow "Memory and IO")**

```python
>>> buf = pa.py_buffer(b'abcdefghijklmnopqrstuvwxyz')   # zero-copy view of a bytes object
>>> pa.total_allocated_bytes()
0
```

Polars stores columns as Arrow buffers owned by Rust. `DataFrame.clone()` "is a cheap operation that does not copy data". Export to NumPy is zero-copy only for numeric, null-free, single-chunk data, and the result is read-only because "the underlying Arrow data is immutable"; `writable=True` forces a copy, `allow_copy=False` makes a copy an error. **(real, Polars `Series.to_numpy`)**

```python
>>> s = pl.Series([1, 2, 3], dtype=pl.Int8)
>>> arr = s.to_numpy()
>>> arr.flags.writeable
False
>>> s.to_numpy(allow_copy=False)        # (on a Series with nulls)
RuntimeError: copy not allowed: cannot convert to a NumPy array without copying data
```

Lazy frames hold a *plan*, not data, so a `LazyFrame` pins no buffers until `collect()` ([metaprogramming](metaprogramming.md#polars-lazy-frames-the-tree-reaches-the-planner)).

**Ownership across libraries is a C struct with a release callback.** The Arrow C Data Interface passes `ArrowArray`/`ArrowSchema` structs; the producer owns all pointed-to memory, and "The only way the consumer influences data lifetime is by calling the base structure's `release` callback". A **move** is a bitwise copy after which the consumer "MUST mark the source structure released" by setting `release = NULL`, so "only one live copy of the struct is active at any given time". **(real, Arrow C Data Interface)**

```c
struct ArrowArray {
  int64_t length;
  int64_t null_count;
  int64_t offset;
  int64_t n_buffers;
  int64_t n_children;
  const void** buffers;
  struct ArrowArray** children;
  struct ArrowArray* dictionary;
  void (*release)(struct ArrowArray*);   // NULL == released (or moved out)
  void* private_data;
};
```

In Python the struct travels inside a `PyCapsule` named `"arrow_array"` from `__arrow_c_array__`/`__arrow_c_stream__`. The capsule's destructor calls `release` only "if it is not already null", so a consumer that moved the struct out leaves nothing to free, and "the PyCapsule objects defined here can only be consumed once" **(real, Arrow PyCapsule Interface)**. That is an affine (use-at-most-once) value, enforced by nulling a pointer.

**DLPack** (tensors, mostly GPU) does the same with a different flag: the producer names the capsule `"dltensor"`, the consumer takes ownership "by renaming the capsule to `"used_dltensor"` to ensure that `PyCapsule_Destructor` will not get called", and later calls the struct's `deleter`. Version 1 adds `DLPACK_FLAG_BITMASK_READ_ONLY` and `DLPACK_FLAG_BITMASK_IS_COPIED` ("the tensor is considered solely owned throughout its lifetime by the consumer"). **(real, DLPack C API)**

```c
struct DLManagedTensorVersioned {
  DLPackVersion version;
  void *manager_ctx;
  void (*deleter)(struct DLManagedTensorVersioned *self);
  uint64_t flags;           // READ_ONLY, IS_COPIED
  DLTensor dl_tensor;       // data, device, ndim, dtype, shape, strides, byte_offset
};
```

The older **dataframe interchange protocol** (`__dataframe__`) is deprecated in pandas 3.0 for "severe implementation issues" and removed in Polars 2.0; both point to the Arrow PyCapsule interface instead.

### In-place update of "immutable" values

CPython reuses a value in place when it can prove the reference is unique, without telling the programmer. `s += t` on a `str` held only by a local appends into the same string object (`BINARY_OP_INPLACE_ADD_UNICODE`, via `PyUnicode_Append`), and the 3.15 JIT does in-place int/float arithmetic on unique references. Getting the uniqueness proof wrong is a use-after-free: gh-143401 (Jan 2026) found the string specialization "not checking for uniqueness of the reference before appending to it" after the borrowing change, fixed by checking `_PyObject_IsUniquelyReferenced` and deoptimizing.

## 6. Linearity, affinity, uniqueness in the types

None. A **linear** value must be used exactly once and an **affine** one at most once ([concepts](../../concepts.md#6-affine-and-linear-values)); a **uniqueness** type says a value has exactly one reference. The typing spec has nothing of the kind, and its qualifiers do not help:

| Form | What it restricts | Ownership? |
| --- | --- | --- |
| `Final` | The *name* can't be rebound | No: the object stays mutable and aliasable |
| `ReadOnly` (PEP 705 TypedDict items; PEP 767 class attributes) | Assignment to that item/attribute through this type; PEP 767 forbids it on parameters and locals | No: says nothing about other references |
| `TypeIs`, `TypeGuard` | Narrowing | No |
| `Sequence` vs `list`, `Mapping` vs `dict` | Which methods this view exposes | No: the same object may be mutated through a `list` alias |
| `frozendict` (3.15), `frozenset`, `tuple` | Shallow run-time immutability | No |

Run-time proposals are where ownership is being discussed. **PEP 805 "Safe Parallel Python"** (Draft, created Sept 2025, Python-Version 3.16, Mark Shannon and Daniele Parmeggiani) gives every object a state checked at run time when a thread obtains a reference: Immutable, Local (owned by one `ThreadGroup`), Protected (by a mutex), Synchronized. Violations raise `IllegalThreadAccessException` or `UnprotectedAccessException`; "there is no implementation as yet". **(real, PEP 805)**

```python
m = Lock()
with m:
    l = m.protect([])      # the argument must be the sole reference

with m:
    l.append(0)
l.append(1) # Raises an exception as mutex is not held.
```

**PEP 795** (deep immutability, `freeze()`) is framed by its authors as the first of a series ending in region-based ownership for sharing mutable data between subinterpreters. Its status as of December 2026 was not verified (its PEP page returned 404; a "revamped" discussion thread exists from late 2025). In typing discussions a `Frozen[T]` qualifier and `isfrozen(x) -> TypeIs[Frozen[T]]` have been floated, not specified.

## 7. Closures

A closure captures **variables**, not values: each captured variable lives in a heap **cell** object shared by the enclosing frame and every closure that captures it. The closure holds strong references to its cells (`f.__closure__`), so captured data lives as long as the function object. **(sketch)**

```python
def make_counter():
    n = 0                      # n lives in a cell, not in the frame's local slots
    data = [0] * 1_000_000     # captured below: lives as long as `bump` does
    def bump():
        nonlocal n
        n += 1                 # writes the shared cell
        return n + len(data)
    return bump

c1 = make_counter(); c2 = c1   # copying a closure copies a reference: both share one cell
c1(); c2()                     # 1000001, 1000002
fs = [lambda: i for i in range(3)]
[f() for f in fs]              # [2, 2, 2]: late binding, all three read the same variable
```

A closure can be called any number of times and stored anywhere; nothing tracks what it captured. Sending it to another process means pickling, and plain `pickle` refuses lambdas and nested functions (pickles functions by qualified name; stated from general knowledge, not re-read). Sending it to another subinterpreter likewise copies or fails (§11). A common leak: a closure registered as a callback captures `self`, forming a cycle `self → callback → cell → self` that only the cycle collector frees.

## 8. Cyclic and shared data

Cycles are legal and collected eventually. Parent pointers, doubly linked lists and observer lists all work with plain references; the cost is that they are freed by the collector at an unpredictable time instead of promptly by RC. `weakref` makes one direction non-owning so RC frees the structure promptly. **(sketch)**

```python
class Node:
    __slots__ = ("value", "children", "_parent", "__weakref__")
    def __init__(self, value, parent=None):
        self.value, self.children = value, []
        self._parent = weakref.ref(parent) if parent else None   # does not keep parent alive
    @property
    def parent(self): return self._parent() if self._parent else None   # None if parent is gone
```

Caches use `WeakValueDictionary` ("Entries in the dictionary will be discarded when no strong reference to the value exists any more") or `functools.lru_cache` (strong, bounded). Not everything can be weakly referenced: `list` and `dict` only via subclasses, `int` and `tuple` not at all, `__slots__` classes only with a `'__weakref__'` slot.

Exceptions are the common surprise cycle: "A common cause of reference cycles is when an exception has been caught in a local variable. The frame's locals then reference the exception, which references its own traceback, which references the locals of all frames caught in the traceback" **(real, data model)**. Python deletes the `except ... as e` name at the end of the handler for this reason.

**Shared immutable data** has no special status in the default build: every reader still writes the refcount. That is why `fork()`-based servers lose copy-on-write page sharing (the PEP 683 motivation) and why `gc.freeze()` exists: "call `gc.disable()` early in the parent process, `gc.freeze()` right before `fork()`, and `gc.enable()` early in child processes" **(real, `gc` docs)**.

## 9. Resources that are not memory

RC frees a file object promptly when its last reference goes, but the language does not promise that: "Do not depend on immediate finalization of objects when they become unreachable (so you should always close files explicitly)", and "catching an exception with a `try`…`except` statement may keep objects alive" **(real, data model)**. Context managers exist because of this gap and because other implementations (PyPy, GraalPy) use tracing GC.

```python
with open("in.txt") as src, open("out.txt", "w") as dst:   # (sketch)
    dst.write(transform(src.read()))   # if transform raises, both __exit__ run, dst first
```

`__exit__(exc_type, exc_value, traceback)` runs on every exit path; returning true suppresses the exception. `contextlib.ExitStack` handles a dynamic number of resources, and `pop_all()` transfers the cleanup obligation to a new stack: an ownership move for cleanups. **(real, contextlib docs)**

```python
with ExitStack() as stack:
    files = [stack.enter_context(open(fname)) for fname in filenames]
    # Hold onto the close method, but don't call it yet.
    close_files = stack.pop_all().close
    # If opening any file fails, all previously opened files will be
    # closed automatically. If all files are opened successfully,
    # they will remain open even after the with statement ends.
```

Note "callbacks are *not* invoked implicitly when the context stack instance is garbage collected": an `ExitStack` that escapes its `with` is a manual-release value. Nothing forces the programmer to use `with`; forgetting it gives a `ResourceWarning` (silent by default) when the object is finalized, if it ever is. Out-of-process resources need explicit release regardless of RC: `SharedMemory.close()` per handle, `unlink()` once per block, or the block outlives every process ("trying to access data inside a shared memory block after `unlink()` may result in memory access errors").

## 10. Effects, continuations and async

Python has no effect handlers. Its continuations are **generators** and **coroutines**: one-shot, resumable frames. A generator or coroutine object embeds its frame ("they can be created with a single memory allocation"), so a suspended computation is an ordinary refcounted heap object holding its locals alive **(real, InternalDocs/frames.md)**. They are one-shot: a generator can't be copied or resumed twice, and "It is a `RuntimeError` to await on a coroutine more than once". Multi-shot continuations therefore don't arise (greenlet-style stack switching is a third-party C extension and was not read).

Cleanup on abandonment: "Coroutine objects are automatically closed ... when they are about to be destroyed", which raises `GeneratorExit` at the suspension point so `finally` and `with` blocks run. With RC that happens when the last reference drops; in a cycle, at the next collection. **(sketch)**

```python
def lines(path):
    with open(path) as f:      # f stays open while the generator is suspended
        yield from f
g = lines("big.txt"); next(g)
del g                          # count 0 → g.close() → GeneratorExit → f closed now
```

**asyncio cancellation** is an exception, `CancelledError`, delivered "at the next opportunity"; cleanup is `try/finally` and `async with`. Swallowing it breaks `TaskGroup` and `asyncio.timeout()`, which "are implemented using cancellation internally". A memory-model trap the docs put in a box: **(real, asyncio docs)**

> Save a reference to the result of this function, to avoid a task disappearing mid-execution. The event loop only keeps weak references to tasks. A task that isn't referenced elsewhere may get garbage collected at any time, even before it's done.

```python
async with asyncio.TaskGroup() as tg:    # (real) holds strong refs, awaits, propagates failures
    for i in range(10):
        tg.create_task(some_coro(param=i))
```

`contextvars` state (per-task context) is copied into each task at creation; in the free-threaded build `thread_inherit_context` copies it into threads too.

## 11. Concurrency

| Build / mechanism | Sharing | Data races | Cost |
| --- | --- | --- | --- |
| Default (GIL) | Threads share every object | Impossible on interpreter state (one thread runs bytecode); user-level races (check-then-act) still possible | No parallel bytecode |
| Free-threaded (PEP 703/779, `python3.14t`) | Threads share every object, in parallel | Built-ins protected by per-object locks; user data structures not | 1% (macOS aarch64) to 8% (x86-64 Linux) single-thread on pyperformance (3.15 HOWTO); more memory |
| Subinterpreters (PEP 734, 3.14) | Nothing by default; immutable builtins shared or "copied efficiently"; `memoryview` and `Queue` share mutable data; the rest pickled | Isolated (each has its own GIL since 3.12) | "starting each interpreter has not been optimized yet"; extra memory per interpreter |
| `multiprocessing` | Pickled copies; `shared_memory` blocks; protocol-5 out-of-band buffers | Separate processes; shared blocks unsynchronized | Process + serialization |

**Free-threaded reference counting.** RC must become thread-safe without making every count atomic. PEP 703 uses **biased reference counting**: each object records an owning thread; the owner updates a non-atomic local count, others atomically update a shared count, and the two are merged when the local count reaches zero. **(real, PEP 703)**

```c
struct _object {
  _PyObject_HEAD_EXTRA
  uintptr_t ob_tid;         // owning thread id (4-8 bytes)
  uint16_t __padding;       // reserved for future use (2 bytes)
  PyMutex ob_mutex;         // per-object mutex (1 byte)
  uint8_t ob_gc_bits;       // GC fields (1 byte)
  uint32_t ob_ref_local;    // local reference count (4 bytes)
  Py_ssize_t ob_ref_shared; // shared reference count and state bits (4-8 bytes)
  PyTypeObject *ob_type;
};
```

Two more schemes avoid contention on hot shared objects. **Deferred reference counting** (modules, module-level functions, methods, descriptors, `threading.local`): "references from Python function stacks are not added to the reference count", so such objects are freed only by the GC after it scans every thread's stack. **Per-thread reference counting** (heap types, code objects, module `__dict__`s): each thread keeps its own count array, summed when needed. Both delay freeing until a "safe point" or `gc.collect()`. **(real, free-threading HOWTO)**

**Per-object locks.** Lists, dicts and sets carry a 1-byte mutex; writes lock, many reads are optimistic and lock-free. Lock-free reads need memory that isn't reused while a reader might still look at it, so freed list/dict storage goes through **QSBR** (quiescent-state-based reclamation: free only after every thread has passed a point where it holds no such pointer), which "can delay freeing of memory". The docs' thread-safety page gives per-operation guarantees: `lst.append(x)` is atomic, `lst[i] = lst[i] + 1` is not, and for buffers: "even read-only memoryviews of mutable objects do not prevent data races if the underlying object is modified from another thread", while resizing a viewed `bytearray` "raises `BufferError`. This is enforced regardless of threading."

**What it costs in memory.** "`None` uses 32 bytes on the free-threaded build vs 16 bytes for the default build"; all interned strings become immortal; mimalloc's separate heaps can't lend free memory to each other; QSBR delays page reuse. PEP 779 set a phase-II target of 20% extra memory and reported "about 15-20% higher memory use (geometric mean, as measured by pyperformance)". The free-threaded GC is non-generational with "two 'stop the world' pauses" per collection, and finds objects by walking mimalloc's heaps instead of linked lists.

**C extensions under free threading.** Borrowed references become unsafe when another thread can drop the owner's reference. The docs' replacement table: `PyList_GetItem` → `PyList_GetItemRef`, `PyDict_GetItem` → `PyDict_GetItemRef`, `PyWeakref_GetObject` → `PyWeakref_GetRef` (the old one removed in 3.15), and critical sections around compound operations. **(real, "C API extension support for free threading")**

```c
Py_BEGIN_CRITICAL_SECTION(dict);
PyObject *key, *value;
Py_ssize_t pos = 0;
while (PyDict_Next(dict, &pos, &key, &value)) {
    ...
}
Py_END_CRITICAL_SECTION();
```

Critical sections "do not guarantee exclusive access throughout their entire duration": they are suspended if the thread blocks, to avoid deadlock.

**Sharing a large immutable value without copying** works in every model except plain pickling: threads share the object; subinterpreters share a `memoryview` over `bytes`; processes map a `SharedMemory` block and build arrays over `shm.buf`. Pickle protocol 5 (default from 3.14) can pass large buffers **out of band** so a transport can use shared memory: "Buffers accumulated by the *buffer_callback* will not see their data copied into the pickle stream".

## 12. Escape hatches

Everything below Python is C, and C extensions manage counts by hand. The ownership vocabulary is the C API's, not the language's: a function returns a **new** (owned, "strong") reference the caller must `Py_DECREF`, or a **borrowed** one it must not; a function that **steals** a reference ("takes over ownership") consumes the caller's. **(real, "Extending and embedding")**

> Nobody "owns" an object; however, you can *own a reference* to an object. ... There are three ways to dispose of an owned reference: pass it on, store it, or call `Py_DECREF()`. ... The borrower must not hold on to the object longer than the owner from which it was borrowed.

> There are exactly two important exceptions to this rule: `PyTuple_SetItem()` and `PyList_SetItem()`. These functions take over ownership of the item passed to them — even if they fail!

The canonical bug, from the tutorial's "Thin Ice" section: a borrowed reference invalidated by arbitrary code (`__del__`) running inside an unrelated call. **(real)**

```c
void
bug(PyObject *list)
{
    PyObject *item = PyList_GetItem(list, 0);       /* borrowed */

    PyList_SetItem(list, 1, PyLong_FromLong(0L));   /* may run __del__ → del list[0] */
    PyObject_Print(item, stdout, 0); /* BUG! */
}

void
no_bug(PyObject *list)
{
    PyObject *item = PyList_GetItem(list, 0);

    Py_INCREF(item);                                /* borrowed → owned */
    PyList_SetItem(list, 1, PyLong_FromLong(0L));
    PyObject_Print(item, stdout, 0);
    Py_DECREF(item);
}
```

"This is a true story." A footnote adds that "Checking that the reference count is at least 1 **does not work** — the reference count itself could be in freed memory".

Other hatches:

| Hatch | What it allows |
| --- | --- |
| `ctypes`, `cffi` | Raw pointers, `malloc`/`free`, casting addresses to objects (`ctypes.cast`); crashes are possible from pure Python |
| `np.lib.stride_tricks.as_strided` | Arbitrary shape/strides over a buffer; can read outside it |
| `arr.flags.writeable = True` | Bypass pandas CoW or Polars immutability on an exported array |
| `PyMem_SetAllocator`, `PYTHONMALLOC` | Swap or debug allocators (free-threaded: must wrap, not replace) |
| `gc.disable()`, `gc.freeze()`, `gc.set_threshold()` | Tune or switch off the cycle collector |
| Allocation domains | "raw", "mem", "object"; the free-threaded build *requires* `PyObject_Malloc` for objects only |
| Custom pools | pyarrow `MemoryPool`s (jemalloc, mimalloc, system) |

## 13. What can still go wrong

| Failure | Possible? | Ruled out by / caused by |
| --- | --- | --- |
| Use-after-free in Python code | No | RC + GC keep reachable objects alive |
| Use-after-free in C code | Yes | Borrowed references (Thin Ice), interpreter bugs (gh-143401) |
| Leak of an unreachable cycle | Rarely | Collector frees it; uncollectable only with legacy `tp_del` (`gc.garbage`) |
| Leak of reachable data | Yes | Caches, tracebacks holding frames, a view pinning its base, closures capturing `self`, never-finished tasks |
| GC-induced memory pressure | Yes | 3.14.0–3.14.4 incremental GC (reverted); free-threaded QSBR and deferred freeing |
| Pauses | Yes, short | RC frees promptly but a large structure frees recursively at once; cycle collections; free-threaded stop-the-world |
| Fragmentation | Yes | pymalloc returns an arena only when all its pools are empty |
| OOM | Yes | `MemoryError`, or the OS kills the process |
| Stack overflow | Guarded | Recursion limit → `RecursionError`; C stack protection settable in 3.15 |
| Aliasing surprise | Yes | Views (NumPy), shared mutable defaults, `[[]] * 3`; pandas CoW removes it for pandas objects |
| Silent lost write | Yes | Writing into a copy (`x[mask][0] = 1`); chained assignment now warns |
| Buffer resized under a view | No | Export counter → `BufferError` |
| Data race | Free-threaded build | User structures and buffers; built-ins won't corrupt but compound operations aren't atomic |
| Task garbage-collected mid-flight | Yes | Event loop holds weak references only |

## 14. Proofs and erasure

n/a. Python has no prover; static types are erased hints ([type-system](type-system.md#2-gradual-typing-and-the-checkers)), and no checker models memory, aliasing or ownership.

## 15. Other targets

CPython itself targets native code only. On the web it runs as Wasm (Emscripten is tier 3 as of 3.14; Pyodide packages it). There two memory managers meet, and the boundary becomes manual: every Python object handed to JavaScript is a `PyProxy` that holds a Python reference until JavaScript calls `destroy()`. **(real, Pyodide "Type translations")**

> To avoid memory leaks, you must store the PyProxy and destroy() it when you are done with it. ... Alternatively, you can declare the `PyProxy` with `using`.

Buffers cross the same way as in C: `getBuffer()` gives "low level access to the WASM memory backing the buffer" and must be paired with `buffer.release()`; Pyodide "can't stop you from changing a readonly buffer". PyPy (tracing GC, no refcounts) changes the timing of everything RC made prompt (§5's `BufferError`); GraalPy and the JVM-hosted implementations were not read.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Free-threaded single-thread overhead "about 1% on macOS aarch64 to 8% on x86-64 Linux" on pyperformance | Free-threading HOWTO (3.15 docs) | Official, benchmark-suite average |
| 3.14: "roughly 5-10%"; PEP 703 originally 5–6% one thread, 7–8% multiple (largest cost "biased reference counting followed by per-object locking") | What's New 3.14; PEP 703 | Official; numbers move release to release |
| Free-threaded memory "about 15-20% higher" (geomean); target ≤ 20% | PEP 779 | Official, at acceptance time |
| `None` 32 bytes free-threaded vs 16 default | Free-threading HOWTO | Exact |
| Immortal objects: naive "roughly 4% slower" / "2% slowdown (3% with MSVC)", mitigated to about neutral | PEP 683 | The PEP contradicts itself; final numbers left as TODOs |
| Incremental GC: max pauses "reduced by an order of magnitude or more for larger heaps" | What's New 3.14 | Official; but reverted for memory pressure, with no published size of that pressure (the issue's figures are in screenshots) |
| Incremental GC in 3.13 betas: Sphinx build ~1.80 s vs 1.28 s | DevClass report of gh-124567 | Second-hand |
| Free-threaded GC prefetching "20% to 40% faster for the entire full GC collection" in favourable cases | InternalDocs/garbage_collector.md | Internal docs, favourable cases only |
| 3.15 JIT (includes refcount elimination) 7–8% geomean x86-64 Linux, 11–12% AArch64 macOS; range "15% slowdown to over 100% speedup" | What's New 3.15 | Official; refcount elimination's own share not separated |
| CoW "will improve the average performance and memory usage" by delaying copies | pandas migration guide, PDEP-7 | Qualitative; no numbers given |
| `np.shares_memory` exact check took "around 1 minute" on a constructed example | NumPy docs | Exact for that case |

## 17. What it costs the programmer

**Annotation burden: none.** There is nothing to write. The cost moves to knowing which operations alias, which copy, and which hold resources, none of which a type or a compiler message tells you. The "errors" are run-time exceptions and warnings: **(real, from the cited docs)**

```text
BufferError: Existing exports of data: object cannot be re-sized
ValueError: operation forbidden on released memoryview object
ValueError: assignment destination is read-only                 # pandas to_numpy() under CoW
TypeError: cannot modify read-only memory                       # memoryview.toreadonly()
RuntimeError: copy not allowed: cannot convert to a NumPy array without copying data   # Polars
numpy.exceptions.TooHardError: Exceeded max_work                # shares_memory
SettingWithCopyWarning: A value is trying to be set on a copy of a slice from a DataFrame.
```

Patterns that are awkward:

| Want | In Python |
| --- | --- |
| "This function won't keep or mutate my argument" | Convention, docstrings, or a defensive copy |
| "This slice is a view" / "is a copy" | Read the library docs per operation; check `.base` at run time |
| Deterministic release of a resource | `with`, everywhere; nothing makes you |
| In-place update of a big value | Mutate explicitly (`a *= 2`, `out=`, `inplace=True` in pandas is mostly gone); or rely on CoW/uniqueness and reassign to the same name |
| Hand a buffer to another library without copying | Buffer protocol, Arrow PyCapsule, DLPack: three protocols, each with its own release rule |
| Prompt freeing in a cycle | `weakref`, or `gc.collect()` |
| C extension correctness | Hand-counted references; free-threading adds `...Ref` APIs and critical sections |

## 18. Rosetta: six small tasks

**1. In-place map.** A `list` of ints can be updated slot by slot, but every result is a new boxed `int` (except cached small ints), so "without allocating" is impossible for lists. NumPy does it on raw memory. **(sketch)**

```python
xs = [1, 2, 3]
for i, x in enumerate(xs):
    xs[i] = x * 2              # list object reused; each element a new int object (or a cached one)

a = np.array([1, 2, 3])
a *= 2                         # in place, no allocation: same buffer, same object
np.multiply(a, 2, out=a)       # explicit form; overlap-safe since NumPy 1.13
```

Uniqueness is not checked: if `b = a[:]` (a view) exists, `a *= 2` changes `b` too. In pandas 3, `s = s * 2` allocates; `s.iloc[:] *= 2` (sketch, not verified) writes in place only if no other object shares the block, else copies first.

**2. Call a closure twice.** Works; the captured list is shared by reference and kept alive by the closure's cell. **(sketch)**

```python
def apply_twice(f, x):
    return f(f(x))

big = list(range(1_000_000))
add_len = lambda n: n + len(big)     # captures the variable `big` (a cell holding a reference)
apply_twice(add_len, 0)              # 2000000; no copies; big freed when add_len and the name die
```

**3. Tree with parent pointers.** Plain references make cycles: freed by the collector. Weak parent links let RC free it at once. **(sketch)**

```python
class Node:
    def __init__(self, parent=None):
        self.parent = parent                  # strong: child -> parent
        self.children = []
        if parent: parent.children.append(self)

root = Node(); a = Node(root); b = Node(a)
del root, a, b                 # counts don't reach 0 (parent <-> child): freed at the next gc
gc.collect()                   # now

# with self.parent = weakref.ref(parent): `del root` frees the whole tree immediately by RC
```

**4. Open a file, use it, guarantee it is closed.** **(sketch)**

```python
def count_lines(path):
    with open(path) as f:          # __exit__ closes f on return, on exception, on cancellation
        return sum(1 for _ in parse(f))   # if parse raises, f is closed before the exception propagates
```

Without `with`, CPython usually closes the file when `f`'s count hits zero, but an exception's traceback holds the frame and so `f`, keeping it open until the traceback dies.

**5. Share a large immutable value between two concurrent tasks without copying.** **(sketch)**

```python
data = bytes(500_000_000)                       # one immutable buffer

# threads (default or free-threaded build): pass the reference
t1 = threading.Thread(target=work, args=(data,)); t2 = threading.Thread(target=work, args=(data,))

# asyncio tasks: same, one event loop thread
async with asyncio.TaskGroup() as tg:
    tg.create_task(awork(data)); tg.create_task(awork(data))

# subinterpreters: memoryview shares, most else is pickled (a copy)
interp = interpreters.create()
interp.call_in_thread(work_on_view, memoryview(data))   # unverified: memoryview over bytes as an argument

# processes: put it in shared memory once, map it in each process
shm = shared_memory.SharedMemory(create=True, size=len(data)); shm.buf[:] = data
```

Every reader of `data` in the default build writes its refcount (the object header, not the buffer); in the free-threaded build other threads' increments go to the atomic shared count.

**6. Use after free / use after move.** Python code cannot free or move an ordinary value. `del` removes a *name*; the object lives while anything references it. **(sketch)**

```python
xs = [1, 2, 3]
ys = xs
del xs
print(ys)            # [1, 2, 3]: works, RC kept it alive
print(xs)            # NameError: name 'xs' is not defined (the name, not the object, is gone)
```

The places where "given away" is real are run-time-checked handles: **(real, stdtypes; sketch for the capsule lines)**

```python
>>> m = memoryview(b'abc')
>>> m.release()
>>> m[0]
ValueError: operation forbidden on released memoryview object

cap = table.__arrow_c_array__()     # (sketch) a capsule: consumable once
pa.array(cap)                       # consumer moves the struct out, nulls `release`
pa.array(cap)                       # second consumer finds a released struct (error; exact message not verified)
```

In C, use-after-free is possible and silent (§12's `bug`).

## 19. Takeaways as options

General options from Python, each with its cost:

| Option | Gain | Cost |
| --- | --- | --- |
| **RC with a backup cycle collector** | Prompt, deterministic freeing for acyclic data; cycles still safe | A count write on every copy; a tracing collector anyway; the 3.13/3.14 reverts show its tuning is hard to get right |
| **Immortal objects** (reserved count) | Shared constants without contention or copy-on-write damage | A branch in every inc/dec; objects never freed |
| **Biased RC + deferred RC + per-thread RC** | Thread-safe RC without atomics on the common path | Three counting schemes, delayed freeing, larger headers (16 → 32 bytes for `None`), stop-the-world GC |
| **Compiler-borrowed stack references** (`LOAD_FAST_BORROW`) | Fewer count updates, no language change | Counts stop meaning anything observable; code that read them broke (pandas) |
| **Hidden uniqueness reuse** (str `+=`, JIT in-place floats) | In-place speed for "immutable" values | Invisible to the programmer; a wrong uniqueness proof is a use-after-free (gh-143401) |
| **Run-time borrow counters on buffers** (exports) | Zero-copy views that can't dangle | Errors at run time; release timing depends on the memory manager (PyPy) |
| **Context managers + `ExitStack`** | Scoped release that composes, including "move the obligation out" (`pop_all`) | Opt-in; nothing checks you used them |
| **Release-callback structs** (Arrow, DLPack) | Ownership transfer across languages with zero copies | Affinity enforced by nulling a pointer, by convention |
| **Ownership as run-time object states** (PEP 805 draft) | Race freedom without static types | Per-access checks; no implementation yet |

### What a typed dataframe/slice DSL without a GC would need

Python's data libraries spent fifteen years converging on a memory model by trial and error. Read as requirements for a language with static ownership, each Python mechanism has a static counterpart. These are options, not choices.

**Views as borrows.** A slice of a frame or array is a borrow of the parent's buffer: the parent can't be freed, resized or mutated through another path while the slice lives. Python enforces this with export counters and `BufferError`, and NumPy not at all. Options: (a) lexical or region-scoped borrows, so `df[0..k]` has a lifetime tied to `df` and `del` or resize of `df` is a compile error; cost: slices can't outlive the frame without an explicit copy, and returning a slice from a function needs lifetime annotations or inference. (b) Views as refcounted handles to an immutable buffer (Arrow's model), so a slice keeps the buffer alive and nothing can mutate it; cost: a count per view and the "4-byte slice pins 4 MB" problem, which a type could at least make visible. (c) A run-time export counter, as Python does, as a fallback for dynamic cases.

**Copy-on-write as a uniqueness test.** pandas CoW asks, at each write, "does any other live block share this buffer?" and copies if so. With exact RC that test is `count == 1` (Lean, Koka); with a static uniqueness or affine type it is a compile-time fact and the branch disappears. Options: (a) uniqueness in the type of the frame (`unique Frame<n, R>`), so `df.iloc[0, 0] = 100` is in place by construction and a shared frame must be explicitly copied; cost: annotations, and every API must say whether it returns a fresh or a shared frame. (b) Run-time uniqueness via RC with reuse; cost: silent O(n) copies when sharing is accidental, which pandas' guide already teaches users to avoid by reassigning to the same name. (c) Both: types where known, RC check otherwise.

**View vs copy in the type.** NumPy's `reshape` "creates a view where possible or a copy otherwise", and the result type is the same. Options: distinct types or a type-level flag (`View<'a, T>` vs `Owned<T>`), or a single immutable value type where the distinction is unobservable (pandas' rule "always behaves as a copy"); cost of the former is more types per operation, of the latter is that writes always go through a uniqueness test.

**Read-only vs writable as a capability.** `flags.writeable`, `toreadonly()`, DLPack `READ_ONLY` and Polars' read-only exports are all run-time capability bits, and NumPy admits a hole (a writable view created before the base was locked). Options: shared (read-only) vs exclusive (writable) borrows checked statically, so the hole can't be expressed.

**Aliasing between inputs and outputs.** NumPy 1.13 had to detect `out=` overlapping an input and copy, with a heuristic, because `x += x.T` was undefined. An exclusive borrow of `out` makes the overlap a compile error; the cost is that legitimate in-place stencils (`np.add(x[1:], x[:-1], out=x[:-1])`, which NumPy proves safe) need a disjointness proof or an explicit split (`split_at_mut`-style).

**Strides and disjointness as index terms.** A slice is `(offset, shape, strides)` over a buffer; whether two slices overlap is the problem `np.shares_memory` calls NP-complete in general. Options: restrict statically checked disjointness to cases a solver can do (contiguous ranges, split points, even/odd), and fall back to a run-time check or a copy otherwise.

**Chained assignment.** `df["foo"][mask] = 100` writes into a temporary; pandas detects it by refcount, and that broke when the interpreter changed its counts. In a typed DSL, assigning through the result of an indexing expression that produces an owned temporary can be a type error ("assignment target is a temporary"), with `df.loc[mask, "foo"] = 100` as a single place expression.

**Lazy plans hold no buffers.** A Polars `LazyFrame` is a tree; buffers exist only during `collect()`. Options: keep plans as pure values and scope all buffer lifetimes inside the executor, so user code never borrows mid-plan.

**Foreign buffers.** Arrow's C interface and DLPack are already affine protocols with a release callback. Options: model an imported buffer as a linear resource that must be released exactly once (or handed to an owner whose destructor releases it), so the "`release == NULL` after move" convention becomes a type rule.

**Resources and cancellation.** Python needs `with` because RC timing is not guaranteed and a traceback can extend lifetimes. A language with deterministic destruction can tie release to scope; cancellation (asyncio's `CancelledError`) then needs destructors to run on cancellation paths too, and tasks must be owned (`TaskGroup`) rather than weakly referenced by a scheduler.

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [runtime](runtime.md#memory) says "Python-level code has no FBIP-style reuse". The programmer has no control over reuse, but CPython does perform uniqueness-based in-place updates internally: `str` concatenation through `BINARY_OP_INPLACE_ADD_UNICODE` when the left operand is uniquely referenced, and (3.15) JIT "in-place operations on ints and floats" on unique references. pandas CoW is a library-level uniqueness test (weakref-based). The page also says refcounting "makes uniqueness observable to C code (`sys.getrefcount`)": since 3.14 borrowed stack loads make counts unreliable; the docs say only 0 and 1 are meaningful and point C code to `PyUnstable_Object_IsUniquelyReferenced` / `PyUnstable_Object_IsUniqueReferencedTemporary`.
- [runtime](runtime.md#memory)'s GC table says "≤3.13: Generational cycle collector". True of every 3.13 release, but the incremental collector was first merged during the 3.13 alphas and reverted in 3.13.0rc3 for a performance regression, before shipping in 3.14.0. Not a contradiction, an omission.
- [runtime](runtime.md#the-gil-and-free-threading) gives the free-threaded single-thread penalty as "roughly 5-10%" (3.14 What's New). The 3.15 free-threading HOWTO gives "about 1% on macOS aarch64 to 8% on x86-64 Linux". Newer figure, not a contradiction.
- [overview](overview.md) lists "Polars 1.x". The Polars API reference read for this page is py-2.2.0, and a Polars 2.0 upgrade guide exists (removing `DataFrame.__dataframe__` and `to_numpy(use_pyarrow=...)`). The metaprogramming page's Polars facts were not re-checked against 2.x.
- [type-system](type-system.md#objects-identity-type-value) says equal-int identity is unspecified (correct). For reference, the 3.15 C API docs put CPython's small-int cache at -5 to 1024 (older docs: 256).

## Sources

CPython documentation (3.15.3 unless noted), read for this page:

- [Data model](https://docs.python.org/3/reference/datamodel.html): §3.1 garbage collection, `__del__`, context managers, emulating buffer types (`__buffer__`), coroutine objects, frame `clear()`, async context managers
- [gc](https://docs.python.org/3/library/gc.html): thresholds, `freeze`, `garbage`, callbacks, 3.14/3.14.5 version notes
- [sys](https://docs.python.org/3/library/sys.html): `getrefcount`, `intern`, `_is_immortal`, `_is_interned`, `getsizeof`
- [weakref](https://docs.python.org/3/library/weakref.html): weak-referenceable types, `finalize`, `__del__` comparison
- [contextlib](https://docs.python.org/3/library/contextlib.html): `ExitStack`, `pop_all`, `closing`
- [asyncio tasks](https://docs.python.org/3/library/asyncio-task.html): weak task references, cancellation, `TaskGroup`, `timeout`, `shield`
- [Built-in types: memoryview](https://docs.python.org/3/library/stdtypes.html) (characters 150k–250k): views, `release`, `toreadonly`, `cast`, `obj`
- [Thread safety guarantees](https://docs.python.org/3/library/threadsafety.html): list, dict, bytearray, memoryview
- [multiprocessing.shared_memory](https://docs.python.org/3/library/multiprocessing.shared_memory.html), [pickle](https://docs.python.org/3/library/pickle.html) (out-of-band buffers, memo), [concurrent.interpreters](https://docs.python.org/3/library/concurrent.interpreters.html) (sharing objects)
- C API: [Buffer protocol](https://docs.python.org/3/c-api/buffer.html), [Type objects](https://docs.python.org/3/c-api/typeobj.html) (Buffer Object Structures, characters 100k+), [Memory management](https://docs.python.org/3/c-api/memory.html) (pymalloc, mimalloc, domains), [Integer objects](https://docs.python.org/3/c-api/long.html) (small-int cache)
- [Extending: reference counts, ownership rules, thin ice](https://docs.python.org/3/extending/extending.html)
- [Free-threading HOWTO](https://docs.python.org/3/howto/free-threading-python.html) (immortalization, memory, deferred and per-thread RC, overhead), [C API extension support for free threading](https://docs.python.org/3/howto/free-threading-extensions.html)
- What's New [3.14](https://docs.python.org/3/whatsnew/3.14.html) (all three parts: GC, refcount changes, `LOAD_FAST_BORROW`, C API uniqueness functions, free threading, interpreters) and [3.15](https://docs.python.org/3.15/whatsnew/3.15.html) (characters 0–200k: GC revert, `take_bytes`, JIT refcount elimination, `PyUnstable_SetImmortal`, PEP 788, `frozendict`, contextlib, `TaskGroup.cancel`)

CPython internals and issues:

- [InternalDocs/garbage_collector.md](https://github.com/python/cpython/blob/main/InternalDocs/garbage_collector.md): headers, algorithm, thresholds, free-threaded GC, finalization order, untracking
- [InternalDocs/frames.md](https://github.com/python/cpython/blob/main/InternalDocs/frames.md), [InternalDocs/stackrefs.md](https://github.com/python/cpython/blob/main/InternalDocs/stackrefs.md)
- [Objects/obmalloc.c](https://raw.githubusercontent.com/python/cpython/main/Objects/obmalloc.c) (first 100k characters: arena management comments), [Include/internal/pycore_obmalloc.h](https://raw.githubusercontent.com/python/cpython/main/Include/internal/pycore_obmalloc.h) (size classes, arena and pool sizes)
- [gh-142516](https://github.com/python/cpython/issues/142516) (memory pressure behind the 3.14.5 revert), [gh-143401](https://github.com/python/cpython/issues/143401) (in-place str append uniqueness bug), [gh-146379](https://github.com/python/cpython/issues/146379) (asyncio `BufferError`)
- [Python 3.13.0rc3 release page](https://www.python.org/downloads/release/python-3130rc3/); search summaries (not fetched) of the [core-dev thread](https://discuss.python.org/t/incremental-gc-and-pushing-back-the-3-13-0-release/65285) and [DevClass](https://www.devclass.com/development/2024/10/04/python-313-delayed-by-drastic-change-removal-of-incremental-garbage-collector/1625827) for the Sphinx timings
- Search summaries only: [faster-cpython ideas #269](https://github.com/faster-cpython/ideas/discussions/269) and [gh-99862](https://github.com/python/cpython/issues/99862) for the history of in-place `str` concatenation

PEPs: [683](https://peps.python.org/pep-0683/) (immortal objects), [703](https://peps.python.org/pep-0703/) (free threading: biased/deferred RC, locks, mimalloc, GC, borrowed refs, overhead), [779](https://peps.python.org/pep-0779/) (phase II criteria and measurements), [805](https://peps.python.org/pep-0805/) (Safe Parallel Python, Draft). PEP 795 page returned 404; its status and design are from search summaries of the [discussion](https://discuss.python.org/t/pep-795-add-deep-immutability-to-python/96014), the [revamp thread](https://discuss.python.org/t/pep-795-revamped-deep-immutability-for-efficient-sharing-and-concurrency-safety/105356) and [LWN](https://lwn.net/Articles/1030291/), plus [Controlling mutability with static types](https://discuss.python.org/t/controlling-mutability-with-static-types/53741) and [PEP 767](https://peps.python.org/pep-0767/) (search summary).

Data ecosystem:

- NumPy: [Copies and views](https://numpy.org/doc/stable/user/basics.copies.html), [Indexing](https://numpy.org/doc/stable/user/basics.indexing.html) (view-pins-base note, repeated-index assignment), [`ndarray.flags`](https://numpy.org/doc/stable/reference/generated/numpy.ndarray.flags.html), [`shares_memory`](https://numpy.org/doc/stable/reference/generated/numpy.shares_memory.html), [1.13.0 release notes](https://numpy.org/doc/stable/release/1.13.0-notes.html) (overlap)
- pandas: [Migration guide, Copy-on-Write](https://pandas.pydata.org/docs/user_guide/migration.html), [developer docs: Copy on write](https://pandas.pydata.org/docs/development/copy_on_write.html) (`BlockValuesRefs`), [PDEP-7](https://pandas.pydata.org/pdeps/0007-copy-on-write.html), [`ChainedAssignmentError`](https://pandas.pydata.org/docs/reference/api/pandas.errors.ChainedAssignmentError.html), [issue #61368](https://github.com/pandas-dev/pandas/issues/61368) (refcount check broken by 3.14); search summaries of the [3.0.0 what's new](https://pandas.pydata.org/docs/dev/whatsnew/v3.0.0.html) and [`__dataframe__`](https://pandas.pydata.org/pandas-docs/stable/reference/api/pandas.DataFrame.__dataframe__.html) deprecation
- Arrow: [C Data Interface](https://arrow.apache.org/docs/format/CDataInterface.html), [PyCapsule Interface](https://arrow.apache.org/docs/format/CDataInterface/PyCapsuleInterface.html), [pyarrow Memory and IO](https://arrow.apache.org/docs/python/memory.html)
- Polars: [`Series.to_numpy`](https://docs.pola.rs/api/python/stable/reference/series/api/polars.Series.to_numpy.html), [`DataFrame.clone`](https://docs.pola.rs/api/python/stable/reference/dataframe/api/polars.DataFrame.clone.html), [Upgrading to 2.0](https://docs.pola.rs/releases/upgrade/2/), [`Series.scatter`](https://docs.pola.rs/api/python/stable/reference/series/api/polars.Series.scatter.html) (says nothing on in-place mutation)
- DLPack: [Python specification](https://dmlc.github.io/dlpack/latest/python_spec.html), [C API](https://dmlc.github.io/dlpack/latest/c_api.html)
- PyPy: [issue #5634](https://github.com/pypy/pypy/issues/5634) (view lifetime under tracing GC)
- Pyodide: [Type translations](https://pyodide.org/en/stable/usage/type-conversions.html) (PyProxy `destroy`, `getBuffer`/`release`)

Not read (stated from general knowledge or left out): PEP 442, 684 and 734 themselves; greenlet; GraalPy; the exact pickling rules for nested functions and lambdas; NumPy's C-level `WRITEBACKIFCOPY` workflow; the pandas PR #63186 diff; pyarrow `Buffer.slice` docs; Polars Rust internals (Arc-shared buffers are inferred from "cheap clone" and Arrow immutability, not read); free-threaded JIT status in 3.15 (3.14 said "Free-threaded builds do not support JIT compilation").
