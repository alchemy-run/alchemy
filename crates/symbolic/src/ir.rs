//! What a model's code is lowered to: the same for every engine.
//!
//! The TypeScript is read once, with oxc, and each handler becomes a small
//! tree of these. An engine never sees the source: one that runs states
//! interprets the tree, one that hands the model to another checker writes
//! it out in that checker's language.

use std::collections::BTreeMap;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex, OnceLock};

/// A name, as a number: two names are the same when their numbers are.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
pub struct Sym(pub u32);

#[derive(Default)]
pub struct Names {
    by_text: BTreeMap<Arc<str>, Sym>,
    texts: Vec<Arc<str>>,
    /// The names met while the model runs: a key that is computed, such as an id. They are
    /// few, and are kept for as long as the engine runs.
    late: Late,
}

/// Names that are added while many threads look names up, and never taken away. The library's
/// code is read as it is come to, so nearly every step of a search asks for one of these: a
/// lock they all read by is one they all wait at.
struct Late {
    /// By place: each part holds twice as many as the one before, and none is moved.
    parts: [OnceLock<Box<[OnceLock<&'static str>]>>; 24],
    /// By text: where a text's names begin, each leading to the next.
    begins: Box<[OnceLock<Box<Known>>]>,
    /// How many there are, held by the one thread that adds another.
    count: Mutex<usize>,
}

struct Known {
    text: &'static str,
    sym: Sym,
    next: OnceLock<Box<Known>>,
}

impl Default for Late {
    fn default() -> Self {
        Late {
            parts: std::array::from_fn(|_| OnceLock::new()),
            begins: (0..Self::BEGINS).map(|_| OnceLock::new()).collect(),
            count: Mutex::new(0),
        }
    }
}

impl Late {
    const FIRST: usize = 256;
    const BEGINS: usize = 4096;

    /// The part a place is in, and where in it.
    fn part(at: usize) -> (usize, usize) {
        let part = (at / Self::FIRST + 1).ilog2() as usize;
        (part, at - Self::FIRST * ((1 << part) - 1))
    }

    fn text(&self, at: usize) -> &'static str {
        let (part, at) = Self::part(at);
        self.parts[part]
            .get()
            .and_then(|part| part[at].get())
            .expect("a name that was met")
    }

    /// The name, or where it would be put.
    fn look(&self, text: &str) -> Result<Sym, &OnceLock<Box<Known>>> {
        use std::hash::{BuildHasher, BuildHasherDefault};
        let hash = BuildHasherDefault::<rustc_hash::FxHasher>::default().hash_one(text);
        let mut at = &self.begins[(hash >> 32) as usize % Self::BEGINS];
        while let Some(known) = at.get() {
            if known.text == text {
                return Ok(known.sym);
            }
            at = &known.next;
        }
        Err(at)
    }

    fn is_empty(&self) -> bool {
        self.parts[0].get().is_none()
    }

    /// The name for a text, made where there is none: `before` names come before these.
    fn add(&self, text: &str, before: usize) -> Sym {
        let mut count = self.count.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let place = match self.look(text) {
            Ok(sym) => return sym,
            Err(place) => place,
        };
        let kept: &'static str = Box::leak(text.to_string().into_boxed_str());
        let sym = Sym((before + *count) as u32);
        let (part, at) = Self::part(*count);
        let part =
            self.parts[part].get_or_init(|| (0..Self::FIRST << part).map(|_| OnceLock::new()).collect());
        // Its text is there before it can be found. Only this thread adds one now.
        let _ = part[at].set(kept);
        let _ = place.set(Box::new(Known {
            text: kept,
            sym,
            next: OnceLock::new(),
        }));
        *count += 1;
        sym
    }
}

impl Names {
    pub fn of(&mut self, text: &str) -> Sym {
        if let Some(sym) = self.by_text.get(text) {
            return *sym;
        }
        // A name met while the model runs has the number after the last one written: once
        // there is one, a name read from code is met the same way, and none is renumbered.
        // That is so of a rule a report writes out and reads back, long after the model's files.
        if !self.late.is_empty() {
            return self.met(text);
        }
        let sym = Sym(self.texts.len() as u32);
        let text: Arc<str> = Arc::from(text);
        self.texts.push(text.clone());
        self.by_text.insert(text, sym);
        sym
    }
    pub fn find(&self, text: &str) -> Option<Sym> {
        match self.by_text.get(text) {
            Some(sym) => Some(*sym),
            None => self.late.look(text).ok(),
        }
    }
    pub fn text(&self, sym: Sym) -> &str {
        match self.texts.get(sym.0 as usize) {
            Some(text) => text,
            None => self.late.text(sym.0 as usize - self.texts.len()),
        }
    }
    /// The name of a key that is computed while the model runs: every name the code wrote
    /// was given its number before.
    pub fn met(&self, text: &str) -> Sym {
        if let Some(sym) = self.find(text) {
            return sym;
        }
        self.late.add(text, self.texts.len())
    }
}

/// The names `toString` and `valueOf`, for code that has no program at hand: an object
/// that holds one of its own is turned into text or a number by calling it.
pub static TO_STRING: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(u32::MAX);
pub static VALUE_OF: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(u32::MAX);

/// The name of a tag, `_tag`, for code that has no program at hand.
pub static TAG: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(u32::MAX);

/// A value a handler holds while it runs.
#[derive(Clone)]
pub enum Value {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    /// A whole number of any size the engine holds: `12n`. One too big for it is not followed.
    Big(Arc<Whole>),
    Str(Arc<str>),
    Arr(Arc<Vec<Value>>),
    Obj(Arc<Obj>),
    Fn(Arc<Closure>),
    /// Something of the library or the model that code calls or yields.
    Lib(Arc<Lib>),
}

/// An object: its fields in the order they were written, and the class it was made with.
pub struct Obj {
    pub class: Option<Sym>,
    pub fields: Vec<(Sym, Value)>,
}

impl Obj {
    pub fn get(&self, key: Sym) -> Option<&Value> {
        self.fields
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| value)
    }
}

pub struct Closure {
    pub function: Arc<Function>,
    pub env: Env,
}

/// The variables in scope, innermost last.
#[derive(Clone, Default)]
pub struct Env(pub Option<Arc<Frame>>);

pub struct Frame {
    pub name: Sym,
    pub value: Value,
    pub parent: Env,
    /// How many names are in scope with this one.
    depth: u32,
}

impl Env {
    pub fn with(&self, name: Sym, value: Value) -> Env {
        Env(Some(Arc::new(Frame {
            name,
            value,
            parent: self.clone(),
            depth: self.depth() + 1,
        })))
    }
    /// How many names are in scope.
    pub fn depth(&self) -> u32 {
        self.0.as_ref().map_or(0, |frame| frame.depth)
    }
    /// The scope as it is once a block ends: what the block declared is gone, and what it
    /// gave another value to keeps it.
    pub fn cut(&self, depth: u32) -> Env {
        let mut at = self;
        while at.depth() > depth {
            match &at.0 {
                Some(frame) => at = &frame.parent,
                None => break,
            }
        }
        at.clone()
    }
    /// The scope with a name given another value: the nearest of that name, wherever it
    /// was declared. Nothing where no such name is in scope.
    pub fn assign(&self, name: Sym, value: Value) -> Option<Env> {
        let frame = self.0.as_ref()?;
        if frame.name == name {
            return Some(Env(Some(Arc::new(Frame {
                name,
                value,
                parent: frame.parent.clone(),
                depth: frame.depth,
            }))));
        }
        let parent = frame.parent.assign(name, value)?;
        Some(Env(Some(Arc::new(Frame {
            name: frame.name,
            value: frame.value.clone(),
            parent,
            depth: frame.depth,
        }))))
    }
    pub fn get(&self, name: Sym) -> Option<&Value> {
        let mut at = &self.0;
        while let Some(frame) = at {
            if frame.name == name {
                return Some(&frame.value);
            }
            at = &frame.parent.0;
        }
        None
    }
}

/// What the library and the model give code to call: the engine says what each does.
pub enum Lib {
    /// `Effect`, `Schema`, `Activity` and the like, by name.
    Module(Sym),
    /// A member of one: `Effect.map`.
    Member(Sym, Sym),
    /// An aggregate, saga, event, command or rejection the model declares.
    Class(Sym),
    /// What `yield* Aggregate` gives: the way to send to it.
    Client(Sym),
    /// What `yield* Domain.Vault` gives: the keys what is sealed is sealed under.
    Vault,
    /// `client.send`, not yet called.
    Send(Sym),
    /// What `yield* Saga` gives, and its `start`.
    Runs(Sym),
    Start(Sym),
    /// An effect, not yet run.
    Effect(Effect),
    /// A step of `pipe`: what to do with an effect.
    Op(Op),
    /// A method of a value, not yet called: `list.map`.
    Method(Value, Sym),
    /// An optic: the way into a part of a value.
    Optic(Vec<Step>),
    /// `optic.modify(change)`: called with a value, it changes the part. With `true`,
    /// `optic.modifyAll(change)`: it changes each thing in the part.
    Modify(Vec<Step>, Value, bool),
    /// An issue of `effect/SchemaIssue` the code made: why an optic leads nowhere.
    Issue,
    /// A function of a module written without the value it works on: `Optic.get(optic)`.
    /// Called with the value, it is the function called with the value first.
    Partial(Sym, Sym, Vec<Value>),
    /// What `yield* System` gives: each of its operations is called on it.
    System(Sym),
    /// `runs.get(target)`: one run of a saga, which can be signalled.
    Handle(Sym, Value),
    /// What `yield* View` gives: the way to read it.
    Reads(Sym),
    /// A stream of these values, and a step of one: `Stream.filter(f)` or `Stream.map(f)`.
    Stream(Arc<Vec<Value>>),
    StreamOp(bool, Value),
    /// `slot.record` in a decision: which of the instances it reads.
    Slot(u32),
    /// What `DurableDeferred.make(name)` gives: something a saga waits for, by name.
    Deferred(Arc<str>),
    /// A schema the code declares, as far as it is read.
    Schema(Arc<Described>),
    /// A tagged union's `guards.Case`: whether a value is what the case's schema says.
    Is(Arc<Described>),
    /// `Schema.decodeUnknownOption(schema)` and the like, of a schema read whole: the value
    /// it is given, as the schema keeps it, by the function of that name.
    Decode(Arc<Described>, Sym),
    /// Whether a value carries one of these tags: `union.isAnyOf(tags)` and
    /// `Predicate.isTagged(tag)`. The first reads the tag of whatever it is given, and so
    /// throws on nothing: the second says no.
    /// The last is the field that holds the tag.
    Tagged(Vec<Arc<str>>, bool, Sym),
    /// `union.match(cases)` and `union.matchOrElse(cases, orElse)`: called with a value,
    /// the case its tag names, or the other.
    /// The last is the field that holds the tag.
    Match(Value, Option<Value>, Sym),
    /// Something only the engine can do, that the library written in `prelude.ts` is built
    /// of: what kind of value something is, a list put in order.
    Native(&'static str),
    /// `dual(arity, body)`: a function of the library written both ways. Called with all it
    /// takes it is `body`: called without the value it works on, it waits for that. The
    /// first is how many arguments are all of them, or a function that says so of them.
    Dual(Value, Value),
    /// A function of the library given all but the value it works on.
    Curried(Value, Vec<Value>),
    /// A function that holds fields too: what `Brand.nominal()` gives is called, and is
    /// asked `.is(value)`.
    Callable(Value, Arc<Obj>),
    /// A regular expression: `/a+/g`, read once where it is written.
    Regex(Arc<crate::regex::Regex>),
}

/// What the code says a schema is. A part that is not read is `Type::Any`: whether a value
/// is one is then not said.
#[derive(Clone)]
pub struct Described {
    pub ty: crate::model::Type,
    /// What `make` gives a field of this schema where it is left out.
    pub filled: Option<Filled>,
    /// The fields of a struct, each as its own schema, in the order they are written.
    pub fields: Vec<(Sym, Arc<Described>)>,
    /// What a union is of.
    pub members: Vec<Arc<Described>>,
    /// What each thing in a list or a record is.
    pub items: Option<Arc<Described>>,
    /// The things a list starts with, each its own kind: a tuple's.
    pub starts: Vec<Arc<Described>>,
    /// The things a list ends with, after any number of one kind.
    pub ends: Vec<Arc<Described>>,
    /// Whether `make` could fill something in somewhere in a value of it: see `sealed`.
    pub fills: bool,
    /// It is made of a schema with fields `make` fills in, in a way that is not followed.
    pub hides: bool,
    /// It is a class's, whose `make` makes an instance of the fields it is given.
    pub class: bool,
    /// What gives the schema when it is first asked for: `Schema.suspend(() => Tree)`.
    pub later: Option<Value>,
    /// The cases of a tagged union, each by its tag, in the order they are written.
    pub cases: Vec<(Arc<str>, Arc<Described>)>,
    /// The field that tells the cases apart, where it is not `_tag`.
    pub by: Option<Sym>,
    /// What it is to `Schema.is` and to decoding, where that reads more than the type says:
    /// a field that may be left out, a text held to a length.
    pub shape: Option<Arc<Shape>>,
}

/// What `make` gives a field that is left out.
#[derive(Clone)]
pub enum Filled {
    /// The tag a schema is written with: `Schema.tag`, and each tagged struct.
    Tag(Value),
    /// What `Schema.withConstructorDefault` says, where it is a value that is there already.
    With(Value),
    /// What it says is worked out each time one is made, which is not read.
    Unread,
}

impl Default for Described {
    /// A schema nothing is said of.
    fn default() -> Described {
        Described {
            ty: crate::model::Type::Any,
            filled: None,
            fields: Vec::new(),
            members: Vec::new(),
            items: None,
            starts: Vec::new(),
            ends: Vec::new(),
            fills: false,
            hides: false,
            class: false,
            later: None,
            cases: Vec::new(),
            by: None,
            shape: None,
        }
    }
}

impl Described {
    /// The same, knowing whether `make` could fill something in, in any part of it.
    pub fn sealed(mut self) -> Described {
        self.fills = self.hides
            || self.class
            || self.later.is_some()
            || self.each().any(|of| of.filled.is_some() || of.fills)
            || self.members.iter().any(|member| member.fills)
            || (self.fields.iter()).any(|(_, field)| field.filled.is_some() || field.fills);
        self
    }
    /// What the things in a list or a record of it are, each kind once.
    fn each(&self) -> impl Iterator<Item = &Arc<Described>> {
        self.starts.iter().chain(&self.items).chain(&self.ends)
    }
    /// Whether it is a list's, or a record's.
    pub fn lists(&self) -> bool {
        self.each().next().is_some()
    }
    /// What each thing in a list of so many is, where it says: the ones it starts with, any
    /// number of one kind, and the ones it ends with. A list with fewer than it needs is told
    /// of those too.
    pub fn listed(&self, given: usize) -> Vec<Option<&Arc<Described>>> {
        let count = given.max(self.starts.len() + self.ends.len());
        let last = count - self.ends.len();
        (0..count)
            .map(|at| match at {
                at if at < self.starts.len() => self.starts.get(at),
                at if at >= last => self.ends.get(at - last),
                _ => self.items.as_ref(),
            })
            .collect()
    }
    /// Whether an object, or a list, could be one: not where it is read to be something else.
    pub fn could_be(&self, list: bool) -> bool {
        use crate::model::Type;
        if self.hides || self.later.is_some() {
            return true;
        }
        if !self.members.is_empty() {
            return self.members.iter().any(|member| member.could_be(list));
        }
        match list {
            true if self.class || !self.fields.is_empty() => false,
            false if !self.starts.is_empty() || !self.ends.is_empty() => false,
            _ => !matches!(
                self.ty,
                Type::Null | Type::Undef | Type::Bool | Type::Num { .. } | Type::Lit { .. }
            ),
        }
    }
    /// Whether it fills in more than tags.
    pub fn fills_more(&self) -> bool {
        self.hides
            || self.class
            || self.later.is_some()
            || self
                .each()
                .any(|of| matches!(of.filled, Some(Filled::With(_) | Filled::Unread)) || of.fills_more())
            || self.members.iter().any(|member| member.fills_more())
            || self.fields.iter().any(|(_, field)| {
                matches!(field.filled, Some(Filled::With(_) | Filled::Unread)) || field.fills_more()
            })
    }
}

/// A schema as it is asked of a value that is known whole: more than a proof reads of one.
#[derive(Clone)]
pub enum Shape {
    /// What the type says, where it is read whole.
    Ty(crate::model::Type),
    /// Anything at all: `Schema.Unknown`.
    Unknown,
    /// A text, held to checks.
    Str(Vec<Check>),
    /// A list of one kind of thing, of a length between two.
    List(Box<Shape>, usize, Option<usize>),
    /// A list of this many things, each its own kind.
    Tuple(Vec<Shape>),
    /// A list that starts with these things, and goes on with any number of one kind.
    TupleRest(Vec<Shape>, Box<Shape>),
    /// An object of any text keys, each holding one kind of thing, with a count of keys
    /// between two.
    Record(Box<Shape>, usize, Option<usize>),
    /// An object with these fields, and any other keys holding one kind of thing.
    StructRest(Vec<(Arc<str>, Shape)>, Box<Shape>),
    /// What is read one way and written another: a number from its text.
    Codec(Codec),
    /// An option, read from what is nothing or the thing itself: nothing is `null` where
    /// the flag is set, and `undefined` where it is not.
    OptionFrom(bool, Box<Shape>),
    /// An option of one kind of thing.
    OptionOf(Box<Shape>),
    /// A schema as what it reads to, and as what it reads from.
    TypeOf(Box<Shape>),
    EncodedOf(Box<Shape>),
    /// Anything, kept as nothing: `Schema.Void`.
    Void,
    /// An object, a list or a function.
    Object,
    /// A schema held to checks that are asked of what it reads to: a function of the model,
    /// a number that divides another, a list with nothing in it twice.
    Checked(Box<Shape>, Vec<Check>),
    /// A schema a function gives when it is asked: `Schema.suspend`.
    Suspend(Value),
    /// One schema read, a function of the model called with what it gave, and another schema
    /// read of that: with the function that takes it back.
    Transform(Box<Shape>, Box<Shape>, Value, Value),
    /// One schema read, and then another of what it gave: `from.pipe(Schema.decodeTo(to))`.
    Compose(Box<Shape>, Box<Shape>),
    /// Something the library makes.
    Made(Made),
    /// A list, read from a list or from one thing: and written back as the thing where it
    /// holds one.
    Ensure(Box<Shape>),
    /// A whole number of any size, held to checks.
    Big(Vec<Check>),
    /// A result of one kind of thing, or a failure of another.
    ResultOf(Box<Shape>, Box<Shape>),
    /// An option read from nothing of either kind, and written back as `undefined`.
    OptionNullish(Box<Shape>),
    /// A field that is an option: none where it is left out, and where it is `undefined`
    /// or `null` if the flags say so.
    OptionField(bool, bool, Box<Shape>),
    /// A tag that may be left out of what is read, and is left out of what is written.
    TagOmit(Arc<str>),
    /// A field that may be left out, read as a value where it is: the value is what the
    /// field reads to where the first flag is set, and what it is read from where it is
    /// not; only a field left out takes it where the second is set, and one that holds
    /// `undefined` too where it is not.
    Default(Box<Shape>, Value, bool, bool),
    /// What JSON writes: nothing, a text, a finite number, a truth, and lists and objects of
    /// them.
    Json,
    /// An object with these fields, in the order they are declared.
    Struct(Vec<(Arc<str>, Shape)>),
    Union(Vec<Shape>),
    /// A field that may be left out.
    Optional(Box<Shape>),
    /// No schema: a check one is held to.
    Check(Check),
}

/// A schema of something the library makes, by the functions of the library that say what
/// one is, make one, and take one apart.
#[derive(Clone)]
pub enum Made {
    /// One of a kind, as it is: the module, and what says a value is one.
    Is(&'static str, &'static str),
    /// One read from something else: the module, what says a value is one, what it is read
    /// from, what makes it, and what writes it back. A flag says the function gives an
    /// option, and none is a refusal.
    From(
        &'static str,
        &'static str,
        Box<Shape>,
        (&'static str, bool),
        (&'static str, bool),
    ),
    /// Something that holds things of one kind: the module, what says a value is one, what
    /// gives the things it holds (its own list of them, where none is named), and what
    /// makes one of them.
    Each(&'static str, &'static str, &'static str, &'static str, Box<Shape>),
    /// A value kept from being shown: read from the value itself where the flag is set.
    Redacted(Box<Shape>, bool),
}

/// A value read one way and written another.
#[derive(Clone, Copy)]
pub enum Codec {
    /// A number from its text: a finite one where the flag is set.
    NumberFromString(bool),
    /// A text without the blanks at its ends.
    Trim,
    /// A truth from one or nought.
    BooleanFromBit,
    /// A truth from the words for one: `true`, `yes`, `on`, and the like.
    BooleanLiterals,
    /// A whole number of any size from its digits.
    BigIntFromString,
    /// A text from what base64 writes of its bytes: the letters of a web address where the
    /// flag is set.
    Base64(bool),
    /// A text from what hex writes of its bytes.
    Hex,
    /// A text from what `encodeURIComponent` writes of it.
    Uri,
    /// Anything from the JSON text of it.
    Json,
}

/// What a schema is asked of a value: whether it is one, whether it is what one is read
/// from, and what it reads to and writes back as.
#[derive(Clone, Copy, PartialEq)]
pub enum Way {
    Is,
    Encoded,
    Decode,
    Encode,
}

/// What a text or a list is held to.
#[derive(Clone)]
pub enum Check {
    /// A length between two.
    Len(usize, Option<usize>),
    /// A count of the characters of a text between two: one of two units is one.
    Points(usize, Option<usize>),
    /// A text base64 writes, with the letters of a web address where the flag is set.
    Base64(bool),
    /// A whole number of any size between two, each end one of them where its flag is set.
    BigBound(Option<(Arc<Whole>, bool)>, Option<(Arc<Whole>, bool)>),
    /// What a function of the model says of a value: a guard where the flag is set, which
    /// says yes or no, and a filter where it is not, which says nothing for yes.
    Call(Value, bool),
    /// A number another divides.
    Multiple(f64),
    /// A list with nothing in it twice.
    Unique,
    /// What a function of the library says of a value and these: `BigDecimal.isLessThan`.
    Library(&'static str, &'static str, Vec<Value>),
    /// An object whose keys a schema takes.
    Keys(Box<Shape>),
    /// A list of pairs with no key in two of them.
    UniqueKey,
    /// Every one of these.
    All(Vec<Check>),
    /// A count of keys between two.
    Props(usize, Option<usize>),
    /// A text a pattern matches.
    Pattern(Arc<crate::regex::Regex>),
    StartsWith(Arc<str>),
    EndsWith(Arc<str>),
    Includes(Arc<str>),
    Trimmed,
    Lower,
    Upper,
    Capitalized,
    Uncapitalized,
    /// A check of a number, which the type holds: here only so that it is known for a check.
    Number,
}

pub enum Effect {
    Succeed(Value),
    Fail(Value),
    /// `Effect.die(defect)`: it ends with a defect, which no handler of failures catches.
    Die(Value),
    /// An effect that ends for more than one reason: with the cause that holds them.
    Cause(Value),
    /// A command sent to an aggregate.
    Send {
        aggregate: Sym,
        command: Value,
    },
    /// A saga started under a key.
    Start {
        saga: Sym,
        key: Value,
        input: Value,
    },
    /// A command sent to an aggregate some time from now.
    Schedule {
        aggregate: Sym,
        command: Value,
    },
    /// An operation of an external system, called.
    Call {
        system: Sym,
        operation: Sym,
    },
    /// A saga's run given what it waits for.
    Signal {
        saga: Sym,
        key: Value,
        name: Arc<str>,
        value: Value,
    },
    /// A saga waiting for something to be given it.
    Await(Arc<str>),
    /// Something to run when the saga ends, given how it ended.
    Finalizer(Value),
    /// A step of a saga: its name, and what it runs.
    Activity(Arc<str>, Value),
    /// What a view holds under a key, read where the effect runs.
    Read(Sym, Value),
    /// The state of one instance of an aggregate, read where the effect runs.
    Get(Sym, Value),
    /// A rewrite run on what one instance recorded.
    Rewrite {
        aggregate: Sym,
        id: Value,
        rewrite: Value,
    },
    /// `Effect.all`: each of these, one after another, and what each gave.
    All(Value),
    /// `Effect.forEach(items, f)`: what `f` makes of each item, one after another.
    Each(Arc<Vec<Value>>, Value),
    /// `Effect.sync(f)`: what `f` gives when the effect runs.
    Sync(Value),
    /// A generator function, with its arguments: its body is run when the effect is.
    Gen {
        closure: Arc<Closure>,
        args: Vec<Value>,
    },
    Piped {
        base: Value,
        ops: Vec<Arc<Lib>>,
    },
}

/// What an optic can do: an Iso reads and writes without fail and needs nothing of what was
/// there, a Lens reads without fail, a Prism writes with nothing of what was there, and an
/// Optional does neither.
#[derive(Clone, Copy, PartialEq)]
pub enum OpticKind {
    Iso,
    Lens,
    Prism,
    Optional,
}

/// One step of an optic, as `effect/Optic` composes them.
#[derive(Clone)]
pub enum Step {
    /// `.key(a).key(b)`: the fields on the way in, one after another.
    Path(Vec<Sym>),
    /// `.optionalKey(key)`: a field that may not be there, taken away when given nothing.
    OptionalKey(Sym),
    /// `.at(key)`: a field, where the value has it.
    At(Sym),
    /// `.tag(tag)`: the value, where it carries the tag.
    Tag(Arc<str>),
    /// `.pick(keys)` and `.omit(keys)`: a plain record of some of the fields.
    Pick(Vec<Sym>),
    Omit(Vec<Sym>),
    /// `.check(...checks)`, `.refine(guard)` and `Optic.fromChecks`: the value, where every
    /// check passes. A check is a function, or a check of `Schema` the engine reads.
    Checks(Vec<Value>),
    /// `Optic.some()`, `Optic.none()`, `Optic.success()` and `Optic.failure()`.
    Some,
    None,
    Success,
    Failure,
    /// `Optic.entries()`: a record as its pairs.
    Entries,
    /// `Optic.makeIso`, `makeLens`, `makePrism` and `makeOptional`: the two functions given.
    Made(OpticKind, Value, Value),
    /// `outer.forEach(inner)`: each thing in the list `outer` leads to, where `inner` leads
    /// into it.
    Each(Arc<Vec<Step>>, Arc<Vec<Step>>),
    /// `Schema.toIso(Class)`: an instance as its fields.
    Class(Sym),
}

pub enum Op {
    /// A request context given to the effect: `Effect.provideService(CurrentActor, actor)`.
    Provide(Sym, Value),
    Map(Value),
    /// `Effect.mapError(f)`: what the effect failed with, made into something else.
    MapError(Value),
    FlatMap(Value),
    AsVoid,
    /// `Saga.withCompensation(undo)`: what undoes the step if the saga fails after it.
    Compensate(Value),
    /// A step that changes nothing here: `Effect.orDie`.
    Same,
    As(Value),
    Ignore,
    CatchTag(Vec<Sym>, Value),
    CatchAll(Value),
    /// `Effect.result`: how it ended, as a value.
    Result,
    /// `Effect.exit`: how it ended, as an exit: with a value, a failure or a defect.
    Exit,
    /// `Effect.tap(f)`: run what `f` makes of the value, and keep the value.
    Tap(Value),
    /// `Effect.filterOrFail(keep, orFail)`.
    FilterOrFail(Value, Value),
    /// `Effect.orElseSucceed(f)`.
    OrElseSucceed(Value),
}

pub struct Function {
    pub params: Vec<Pattern>,
    /// `...rest`: what takes the arguments past the ones named.
    pub rest: Option<Pattern>,
    pub body: Body,
    pub generator: bool,
    /// What it was written as, as one number: two functions written the same are the same
    /// number. Nothing where it was not written in the model's files.
    pub written: u64,
}

#[derive(Clone)]
pub enum Body {
    Expr(Expr),
    Block(Vec<Stmt>),
}

#[derive(Clone)]
pub enum Pattern {
    Name(Sym),
    /// Each field it takes, and what takes the fields left over.
    Object(Vec<(Key, Pattern)>, Option<Box<Pattern>>),
    /// Each item it takes, in order, and what takes the items left over.
    Array(Vec<Pattern>, Option<Box<Pattern>>),
    /// `a = 1`: what it takes, and what it is given where that is not there.
    Default(Box<Pattern>, Box<Expr>),
    Ignore,
}

#[derive(Clone)]
pub enum Stmt {
    Let(Pattern, Expr),
    Expr(Expr),
    Return(Option<Expr>),
    If(Expr, Vec<Stmt>, Vec<Stmt>),
    /// `switch`: what it turns on, and each case with what it is compared to (`None` for `default`).
    Switch(Expr, Vec<(Option<Expr>, Vec<Stmt>)>),
    /// `for (const item of list)`: the body, once for each.
    Each(Pattern, Expr, Vec<Stmt>),
    Break,
    /// `name = value`, as a statement: a name the function declares is given another value.
    Assign(Sym, Expr),
    /// `while`, `do while` and `for (;;)`: the test, the body, what is run after each turn,
    /// and whether the body runs once before the test.
    Loop(Expr, Vec<Stmt>, Vec<Stmt>, bool),
    Continue,
}

#[derive(Clone)]
pub enum Expr {
    Lit(Value),
    Var(Sym, u32),
    Array(Vec<Item>),
    Object(Vec<Field>),
    Member(Box<Expr>, Sym),
    Index(Box<Expr>, Box<Expr>),
    Call(Box<Expr>, Vec<Expr>, u32),
    /// `new Class(…)`, and the line it is written on.
    New(Sym, Vec<Expr>, u32),
    Function(Arc<Function>),
    Cond(Box<Expr>, Box<Expr>, Box<Expr>),
    Binary(Binary, Box<Expr>, Box<Expr>),
    And(Box<Expr>, Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
    Coalesce(Box<Expr>, Box<Expr>),
    /// `...list`, among the arguments of a call.
    Spread(Box<Expr>),
    Not(Box<Expr>),
    Neg(Box<Expr>),
    /// `yield* effect`: run it, and go on with what it gives.
    Yield(Box<Expr>),
    /// A template: its texts, with a value written between each two.
    Template(Vec<Arc<str>>, Vec<Expr>),
    /// Code the engine does not run. It stops a run that gets to it, and only that:
    /// a file may hold much that no handler the model runs ever reaches.
    Unread(u32, Arc<str>),
}

impl Expr {
    /// The line it is written on: that of the first thing in it that has one.
    pub fn line(&self) -> Option<u32> {
        match self {
            Expr::Var(_, line) | Expr::Call(_, _, line) | Expr::New(_, _, line) | Expr::Unread(line, _) => {
                Some(*line)
            }
            Expr::Member(of, _) | Expr::Spread(of) | Expr::Not(of) | Expr::Neg(of) | Expr::Yield(of) => {
                of.line()
            }
            Expr::Index(a, b)
            | Expr::Binary(_, a, b)
            | Expr::And(a, b)
            | Expr::Or(a, b)
            | Expr::Coalesce(a, b) => a.line().or_else(|| b.line()),
            Expr::Cond(a, b, c) => a.line().or_else(|| b.line()).or_else(|| c.line()),
            Expr::Template(_, parts) => parts.iter().find_map(Expr::line),
            Expr::Array(items) => items.iter().find_map(|item| match item {
                Item::One(expr) | Item::Spread(expr) => expr.line(),
            }),
            Expr::Object(fields) => fields.iter().find_map(|field| match field {
                Field::One(_, expr) | Field::Spread(expr) => expr.line(),
                Field::Computed(key, expr) => key.line().or_else(|| expr.line()),
            }),
            Expr::Function(function) => function.line(),
            Expr::Lit(_) => None,
        }
    }
}

impl Stmt {
    /// The line it is written on: that of the first thing in it that has one.
    pub fn line(&self) -> Option<u32> {
        match self {
            Stmt::Let(_, expr) | Stmt::Expr(expr) | Stmt::Return(Some(expr)) | Stmt::Assign(_, expr) => {
                expr.line()
            }
            Stmt::If(test, then, or) => test
                .line()
                .or_else(|| Stmt::first(then))
                .or_else(|| Stmt::first(or)),
            Stmt::Switch(on, cases) => on
                .line()
                .or_else(|| cases.iter().find_map(|(_, body)| Stmt::first(body))),
            Stmt::Each(_, of, body) => of.line().or_else(|| Stmt::first(body)),
            Stmt::Loop(test, body, ..) => test.line().or_else(|| Stmt::first(body)),
            Stmt::Return(None) | Stmt::Break | Stmt::Continue => None,
        }
    }

    fn first(body: &[Stmt]) -> Option<u32> {
        body.iter().find_map(Stmt::line)
    }
}

impl Function {
    /// The line its body starts on, as near as anything in it says.
    pub fn line(&self) -> Option<u32> {
        match &self.body {
            Body::Expr(expr) => expr.line(),
            Body::Block(body) => Stmt::first(body),
        }
    }
}

#[derive(Clone)]
pub enum Item {
    One(Expr),
    Spread(Expr),
}

/// The key of a field: written, or computed where the code runs.
#[derive(Clone)]
pub enum Key {
    Named(Sym),
    Computed(Expr),
}

#[derive(Clone)]
pub enum Field {
    One(Sym, Expr),
    Computed(Expr, Expr),
    Spread(Expr),
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Binary {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Add,
    Sub,
    Mul,
    Div,
    Rem,
}

/// A number as two states are told apart by it. `NaN` is one value to JavaScript, and to
/// the processor it is many: what `Infinity - Infinity` leaves has its sign set on x86 and
/// not on ARM, and neither is the `NaN` a model writes. Told apart by all their bits, two
/// states that hold `NaN` would be one state on one machine and two on another. Nought and
/// negative nought stay apart: `1 / x` tells them apart.
fn bits(value: f64) -> u64 {
    if value.is_nan() {
        f64::NAN.to_bits()
    } else {
        value.to_bits()
    }
}

/// A whole number of any size.
pub type Whole = num_bigint::BigInt;

/// The most bits a whole number is let grow to: past it, what makes one is not followed.
pub const MOST_BITS: u64 = 1 << 20;

/// The number nearest a whole number of any size, as `Number(big)` gives it: without end
/// where it is past every number.
pub fn number_of_whole(whole: &Whole) -> f64 {
    use num_traits::ToPrimitive;
    whole.to_f64().unwrap_or(f64::NAN)
}

/// The whole number a number is, where it is one: every bit of it, not rounded.
pub fn whole_of(number: f64) -> Whole {
    let bits = number.abs().to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i64;
    let fraction = bits & ((1u64 << 52) - 1);
    let (mantissa, shift) = if exponent == 0 {
        (fraction, -1074)
    } else {
        (fraction | (1u64 << 52), exponent - 1075)
    };
    let magnitude = if shift >= 0 {
        Whole::from(mantissa) << (shift as usize)
    } else if shift > -64 {
        Whole::from(mantissa >> (-shift))
    } else {
        Whole::from(0u8)
    };
    if number < 0.0 { -magnitude } else { magnitude }
}

impl Value {
    /// A whole number of any size, as a value.
    pub fn big(whole: Whole) -> Value {
        Value::Big(Arc::new(whole))
    }
}

impl PartialEq for Value {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Value::Undef, Value::Undef) | (Value::Null, Value::Null) => true,
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Num(a), Value::Num(b)) => bits(*a) == bits(*b),
            (Value::Big(a), Value::Big(b)) => a == b,
            (Value::Str(a), Value::Str(b)) => a == b,
            (Value::Arr(a), Value::Arr(b)) => a == b,
            (Value::Obj(a), Value::Obj(b)) => a.class == b.class && a.fields == b.fields,
            (Value::Fn(a), Value::Fn(b)) => Arc::ptr_eq(a, b),
            (Value::Lib(a), Value::Lib(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }
}

impl Eq for Value {}

impl Hash for Value {
    fn hash<H: Hasher>(&self, state: &mut H) {
        match self {
            Value::Undef => 0u8.hash(state),
            Value::Null => 1u8.hash(state),
            Value::Bool(value) => (2u8, value).hash(state),
            Value::Num(value) => (3u8, bits(*value)).hash(state),
            Value::Big(value) => (9u8, value).hash(state),
            Value::Str(value) => (4u8, value).hash(state),
            Value::Arr(items) => {
                5u8.hash(state);
                items.len().hash(state);
                for item in items.iter() {
                    item.hash(state);
                }
            }
            Value::Obj(obj) => {
                6u8.hash(state);
                obj.class.hash(state);
                obj.fields.len().hash(state);
                for (name, value) in &obj.fields {
                    name.hash(state);
                    value.hash(state);
                }
            }
            Value::Fn(closure) => (7u8, Arc::as_ptr(closure) as usize).hash(state),
            Value::Lib(lib) => (8u8, Arc::as_ptr(lib) as usize).hash(state),
        }
    }
}

/// A number as JavaScript writes it into text: `1e+21`, `0.000001`, `1e-7`, `Infinity`, and
/// `0` for negative zero. The digits are the fewest that read back as the same number.
pub fn written(number: f64) -> String {
    if number.is_nan() {
        return "NaN".to_string();
    }
    if number == 0.0 {
        return "0".to_string();
    }
    if number.is_infinite() {
        return if number > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    // `1.2345e-7`: the fewest digits, and the place of the first of them.
    let shortest = format!("{:e}", number.abs());
    let (mantissa, exponent) = shortest.split_once('e').unwrap_or((&shortest, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let count = digits.len() as i32;
    // The place of the point, counted from before the first digit.
    let point = exponent.parse::<i32>().unwrap_or(0) + 1;
    let body = if count <= point && point <= 21 {
        format!("{digits}{}", "0".repeat((point - count) as usize))
    } else if 0 < point && point <= 21 {
        format!("{}.{}", &digits[..point as usize], &digits[point as usize..])
    } else if -6 < point && point <= 0 {
        format!("0.{}{digits}", "0".repeat((-point) as usize))
    } else {
        let power = point - 1;
        let sign = if power < 0 { '-' } else { '+' };
        if count == 1 {
            format!("{digits}e{sign}{}", power.abs())
        } else {
            format!("{}.{}e{sign}{}", &digits[..1], &digits[1..], power.abs())
        }
    };
    if number < 0.0 { format!("-{body}") } else { body }
}

/// Text as JavaScript orders it: by its halves of sixteen bits, not by its letters.
pub fn before(left: &str, right: &str) -> std::cmp::Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

impl Value {
    /// As a step of a trace reads: JSON, with the numbers JSON cannot write as JavaScript
    /// writes them. A bigint and what the library makes are written as the request writes
    /// them, so that a step is read back: a report shows them as JavaScript writes them.
    pub fn shown(&self, names: &Names) -> String {
        let mut shown = self.json(names).to_string();
        for name in ["NaN", "Infinity", "-Infinity"] {
            shown = shown.replace(&format!("{{\"$number\":\"{name}\"}}"), name);
        }
        shown
    }
    pub fn str(text: &str) -> Value {
        Value::Str(Arc::from(text))
    }
    /// `left === right`. A number is the same as another where JavaScript says so: zero is
    /// negative zero, and what is no number is not itself. Whether two things made are one
    /// and the same is not followed: nothing is said of them.
    pub fn same(&self, other: &Value) -> Option<bool> {
        Some(match (self, other) {
            (Value::Num(a), Value::Num(b)) => a == b,
            (Value::Arr(_), Value::Arr(_)) | (Value::Obj(_), Value::Obj(_)) => return None,
            // A regular expression written once is another each time it is come to: whether
            // two are one and the same is not followed.
            (Value::Lib(a), Value::Lib(b)) if matches!((&**a, &**b), (Lib::Regex(_), Lib::Regex(_))) => {
                return None;
            }
            (a, b) => a == b,
        })
    }
    /// A value as the key it is where it names a field or a place: a whole number of any
    /// size names what its digits write, as the number of the same digits does.
    pub fn keyed(self) -> Value {
        match self {
            Value::Big(whole) if whole.bits() <= 53 => Value::Num(number_of_whole(&whole)),
            Value::Big(whole) => Value::Str(Arc::from(whole.to_string())),
            other => other,
        }
    }
    /// The number a value is where a number is asked for: nothing is zero, a truth is one or
    /// zero, and what is not there is no number. A text or something made is not turned into one.
    pub fn number(&self) -> Option<f64> {
        match self {
            Value::Num(value) => Some(*value),
            // A whole number of any size is not turned into a number without being asked:
            // JavaScript throws.
            Value::Big(_) => None,
            Value::Null => Some(0.0),
            Value::Bool(value) => Some(f64::from(u8::from(*value))),
            Value::Undef => Some(f64::NAN),
            _ => None,
        }
    }
    /// The text a value is where it is joined to text.
    pub fn text(&self) -> Option<String> {
        match self {
            Value::Str(value) => Some(value.to_string()),
            Value::Num(value) => Some(written(*value)),
            Value::Big(value) => Some(value.to_string()),
            Value::Bool(value) => Some(if *value { "true" } else { "false" }.to_string()),
            Value::Null => Some("null".to_string()),
            Value::Undef => Some("undefined".to_string()),
            // A list is its items with commas between, and nothing for one that is not there.
            Value::Arr(items) => {
                let mut parts = Vec::with_capacity(items.len());
                for item in items.iter() {
                    parts.push(match item {
                        Value::Null | Value::Undef => String::new(),
                        other => other.text()?,
                    });
                }
                Some(parts.join(","))
            }
            // An option or a result writes what it holds, in the library's own words: that
            // is not followed.
            Value::Obj(obj)
                if matches!(
                    obj.get(Sym(TAG.load(std::sync::atomic::Ordering::Relaxed))),
                    Some(Value::Str(tag)) if matches!(&**tag, "Some" | "None" | "Success" | "Failure")
                ) =>
            {
                None
            }
            // An object that says itself what text it is: calling that is not followed.
            Value::Obj(obj)
                if obj.fields.iter().any(|(name, _)| {
                    name.0 == TO_STRING.load(std::sync::atomic::Ordering::Relaxed)
                        || name.0 == VALUE_OF.load(std::sync::atomic::Ordering::Relaxed)
                }) =>
            {
                None
            }
            // An object with no class of its own says only that it is one.
            Value::Obj(obj) if obj.class.is_none() => Some("[object Object]".to_string()),
            _ => None,
        }
    }
    pub fn truthy(&self) -> bool {
        match self {
            Value::Undef | Value::Null => false,
            Value::Bool(value) => *value,
            Value::Num(value) => *value != 0.0 && !value.is_nan(),
            Value::Big(value) => value.sign() != num_bigint::Sign::NoSign,
            Value::Str(value) => !value.is_empty(),
            _ => true,
        }
    }
    /// As JSON, for a report: a class is written as its fields.
    pub fn json(&self, names: &Names) -> serde_json::Value {
        match self {
            Value::Undef | Value::Null => serde_json::Value::Null,
            Value::Bool(value) => serde_json::Value::Bool(*value),
            Value::Num(value) => {
                // A whole number is written as one, up to the last JavaScript holds exactly.
                if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
                    serde_json::Value::from(*value as i64)
                } else if value.is_finite() {
                    serde_json::Value::from(*value)
                } else {
                    // JSON has no way to write these: they are named, as JavaScript names them.
                    serde_json::json!({ "$number": written(*value) })
                }
            }
            Value::Big(value) => serde_json::json!({ "$bigint": value.to_string() }),
            Value::Str(value) => serde_json::Value::String(value.to_string()),
            Value::Arr(items) => {
                serde_json::Value::Array(items.iter().map(|item| item.json(names)).collect())
            }
            // Something the library makes is written as the call that makes it again, which
            // either side runs with its own library.
            Value::Obj(obj) if library_call(obj, names).is_some() => {
                let (call, args) = library_call(obj, names).unwrap_or_default();
                let mut written = serde_json::Map::new();
                written.insert("$library".into(), serde_json::json!(call));
                if let Some(args) = args {
                    written.insert(
                        "args".into(),
                        serde_json::Value::Array(args.iter().map(|arg| arg.json(names)).collect()),
                    );
                }
                serde_json::Value::Object(written)
            }
            // What else the library makes holds what the engine keeps of it, and not what the
            // library's own does: it is named, and compared with nothing.
            Value::Obj(obj)
                if obj.class.is_some_and(|class| names.text(class).starts_with('#'))
                    && obj
                        .fields
                        .iter()
                        .any(|(name, _)| names.text(*name).starts_with('\u{1}')) =>
            {
                let kind = obj.class.map_or("", |class| names.text(class));
                serde_json::json!({ "$unwritten": kind.trim_start_matches('#') })
            }
            // A report writes fields by name, so that one value is always written one way.
            Value::Obj(obj) => serde_json::Value::Object(
                obj.fields
                    .iter()
                    .map(|(name, value)| (names.text(*name).to_string(), value.json(names)))
                    .collect::<std::collections::BTreeMap<_, _>>()
                    .into_iter()
                    .collect(),
            ),
            Value::Fn(_) => serde_json::Value::String("<function>".into()),
            Value::Lib(_) => serde_json::Value::String("<library>".into()),
        }
    }
}

/// The call that makes something of the library again: the module and the function, and
/// what it is given, or nothing where the member is the value itself. Only the kinds both
/// sides make the same way are written so.
type LibraryCall = ([&'static str; 2], Option<Vec<Value>>);

fn library_call(obj: &Obj, names: &Names) -> Option<LibraryCall> {
    let kind = names.text(obj.class?).strip_prefix('#')?;
    let field = |name: &str| names.find(name).and_then(|key| obj.get(key)).cloned();
    match kind {
        "BigDecimal" => Some((
            ["BigDecimal", "make"],
            Some(vec![field("value")?, field("scale")?]),
        )),
        "Rational" => Some((
            ["Rational", "makeUnsafe"],
            Some(vec![field("numerator")?, field("denominator")?]),
        )),
        "Duration" => {
            let Value::Obj(value) = field("value")? else {
                return None;
            };
            let inside = |name: &str| names.find(name).and_then(|key| value.get(key)).cloned();
            match inside("_tag")? {
                Value::Str(tag) if &*tag == "Millis" => {
                    Some((["Duration", "millis"], Some(vec![inside("millis")?])))
                }
                Value::Str(tag) if &*tag == "Nanos" => {
                    Some((["Duration", "nanos"], Some(vec![inside("nanos")?])))
                }
                Value::Str(tag) if &*tag == "Infinity" => Some((["Duration", "infinity"], None)),
                Value::Str(tag) if &*tag == "NegativeInfinity" => {
                    Some((["Duration", "negativeInfinity"], None))
                }
                _ => None,
            }
        }
        // A moment at no time is one neither makes from a number.
        "DateTime" => {
            let time = field("epochMilliseconds")?;
            if !matches!(time, Value::Num(time) if time.is_finite()) {
                return None;
            }
            match field("zone") {
                None => Some((["DateTime", "makeUnsafe"], Some(vec![time]))),
                Some(zone) => Some((["DateTime", "makeZonedUnsafe"], {
                    let options = vec![(names.find("timeZone")?, zone)];
                    let options = Value::Obj(Arc::new(Obj {
                        class: None,
                        fields: options,
                    }));
                    Some(vec![time, options])
                })),
            }
        }
        "TimeZone" => Some((["DateTime", "zoneMakeOffset"], Some(vec![field("offset")?]))),
        // One that is what it holds is made again of that.
        "Chunk" | "HashMap" | "HashSet" | "Trie" => {
            let module = match kind {
                "Chunk" => "Chunk",
                "HashMap" => "HashMap",
                "HashSet" => "HashSet",
                _ => "Trie",
            };
            Some(([module, "fromIterable"], Some(vec![field("\u{1}iterate")?])))
        }
        _ => None,
    }
}

/// Code an engine does not run: what it is, and where.
#[derive(Debug, Clone)]
pub struct Unread {
    pub line: u32,
    pub what: String,
}

impl fmt::Display for Unread {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "line {}: {}", self.line, self.what)
    }
}

#[cfg(test)]
mod names {
    use super::Names;

    #[test]
    fn names_met_by_many_threads_at_once_are_each_one_name() {
        let mut names = Names::default();
        let first = names.of("written");
        let names = &names;
        let met: Vec<Vec<super::Sym>> = std::thread::scope(|scope| {
            let threads: Vec<_> = (0..8)
                .map(|by| {
                    scope.spawn(move || {
                        (0..5_000)
                            .map(|at| {
                                let text = format!("name-{}", (at * 7 + by * 613) % 5_000);
                                let sym = names.met(&text);
                                assert_eq!(names.text(sym), text);
                                assert_eq!(names.find(&text), Some(sym));
                                sym
                            })
                            .collect()
                    })
                })
                .collect();
            threads.into_iter().map(|thread| thread.join().unwrap()).collect()
        });
        let mut all: Vec<u32> = met.iter().flatten().map(|sym| sym.0).collect();
        all.sort_unstable();
        all.dedup();
        // Each has a number of its own, and none is left out.
        assert_eq!(all, (first.0 + 1..=5_000).collect::<Vec<_>>());
        assert_eq!(names.find("written"), Some(first));
        assert_eq!(names.find("never met"), None);
    }
}
