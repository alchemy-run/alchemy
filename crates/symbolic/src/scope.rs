//! The values a search tries, where the request names none.
//!
//! A search runs commands that are known whole, so each field of each command needs a few
//! values to be tried with. They are made here from three things. What a schema says a
//! field is gives every literal, both truths, and the ends of a number's range. The
//! guards of the handlers give the numbers a command is taken or refused around. And a
//! short search with a text of its own in every field shows which fields name an
//! instance of which aggregate, and which are held against each other: those are given
//! the same few ids, and the ids a reaction makes of them are added.

use crate::engine::Engine;
use crate::ir::{Sym, Value};
use crate::model::{AnswersRequest, Faults, Model, Request};
use serde_json::{Value as Json, json};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

/// What marks a text as standing for one field: no model writes it.
const MARK: char = '\u{a7}';
/// The most values of one field that is a record or a list: each part multiplies them.
const MOST: usize = 24;
/// The most ids one kind of instance is searched under.
const IDS: usize = 4;
/// The most numbers tried for one field.
const NUMBERS: usize = 4;
/// The models a search made to learn of the fields goes on for.
const LOOK: usize = 20_000;

static WATCH: AtomicBool = AtomicBool::new(false);
static WATCHED: Mutex<Option<Watched<Sym>>> = Mutex::new(None);

/// What a search did with the texts it was given.
struct Watched<A> {
    /// Each instance something was sent to or read: its aggregate and its id.
    addressed: BTreeSet<(A, String)>,
    /// Each instance that recorded something.
    made: BTreeSet<(A, String)>,
    /// Each two texts held against each other, where one stands for a field.
    compared: BTreeSet<(String, String)>,
    /// What leads to what: an aggregate or a view a reaction read, and what a reaction sent
    /// a command to or started.
    leads: BTreeSet<(A, A)>,
    /// Each number a field that stands for itself was held against: the field, the number,
    /// and whether the field turns the answer past it or at it.
    weighed: BTreeSet<(usize, u64, Option<bool>)>,
}

impl<A> Default for Watched<A> {
    fn default() -> Self {
        Watched {
            addressed: BTreeSet::new(),
            made: BTreeSet::new(),
            compared: BTreeSet::new(),
            leads: BTreeSet::new(),
            weighed: BTreeSet::new(),
        }
    }
}

thread_local! {
    /// The policy or the saga this thread is running a step of.
    static REACTING: std::cell::Cell<Option<Sym>> = const { std::cell::Cell::new(None) };
}

/// A step of a reaction begins, or ends.
pub fn reacting(by: Option<Sym>) {
    if WATCH.load(Ordering::Relaxed) {
        REACTING.with(|held| held.set(by));
    }
}

/// The reaction being run read an aggregate's instance, or a view.
pub fn read(of: Sym) {
    if WATCH.load(Ordering::Relaxed)
        && let Some(by) = REACTING.with(|held| held.get())
    {
        watched(|held| {
            held.leads.insert((of, by));
        });
    }
}

/// The reaction being run sent an aggregate a command, or started a saga.
pub fn sent(to: Sym) {
    if WATCH.load(Ordering::Relaxed)
        && let Some(by) = REACTING.with(|held| held.get())
    {
        watched(|held| {
            held.leads.insert((by, to));
        });
    }
}

fn watched(note: impl FnOnce(&mut Watched<Sym>)) {
    if let Ok(mut held) = WATCHED.lock()
        && let Some(held) = held.as_mut()
    {
        note(held);
    }
}

/// A command was sent to an instance, or one was read.
pub fn addressed(aggregate: Sym, id: &str) {
    if WATCH.load(Ordering::Relaxed) {
        watched(|held| {
            held.addressed.insert((aggregate, id.to_string()));
        });
    }
}

/// An instance recorded something.
pub fn made(aggregate: Sym, id: &str) {
    if WATCH.load(Ordering::Relaxed) {
        watched(|held| {
            held.made.insert((aggregate, id.to_string()));
        });
    }
}

/// Two values were held against each other.
pub fn compared(left: &Value, right: &Value) {
    if !WATCH.load(Ordering::Relaxed) {
        return;
    }
    if let (Value::Num(left), Value::Num(right)) = (left, right) {
        weighed(*left, *right, None);
    }
    // One field held against itself is a value it was given held against one it was given
    // before: whether they are the same matters, so there have to be two to give it.
    if let (Value::Str(left), Value::Str(right)) = (left, right)
        && (marked(left).is_some() || marked(right).is_some())
    {
        watched(|held| {
            held.compared.insert((left.to_string(), right.to_string()));
        });
    }
}

/// The number that stands for the first field that is one: a field's is this and its place.
/// No model writes a number so near it, and one this big is past any limit a handler sets.
const FIRST: f64 = 900_000_001.0;

/// The field a number stands for, where it is nothing else.
fn numbered(value: f64) -> Option<usize> {
    (value.fract() == 0.0 && (FIRST..FIRST + 65_536.0).contains(&value)).then_some((value - FIRST) as usize)
}

/// Whether numbers held against each other are being noted.
pub fn weighing() -> bool {
    WATCH.load(Ordering::Relaxed)
}

/// Two numbers were held against each other. `above` says the first turns the answer once
/// it is past the second, as `>` and `<=` do, and not once it reaches it; nothing where
/// they were asked to be the same.
pub fn weighed(left: f64, right: f64, above: Option<bool>) {
    let found = match (numbered(left), numbered(right)) {
        (Some(field), None) => Some((field, right, above)),
        // The field is the second: it turns the answer the other way round.
        (None, Some(field)) => Some((field, left, above.map(|above| !above))),
        _ => None,
    };
    if let Some((field, against, above)) = found {
        watched(|held| {
            held.weighed.insert((field, against.to_bits(), above));
        });
    }
}

/// The field a text stands for, where it is nothing else.
fn marked(text: &str) -> Option<usize> {
    text.strip_prefix(MARK)?.parse().ok()
}

/// One field that is a text, wherever it is.
struct Leaf {
    /// The field's own name: what its ids are called after where nothing else names them.
    field: String,
    /// Texts the code holds it against.
    literals: Vec<String>,
}

#[derive(Default)]
struct Plan {
    leaves: Vec<Leaf>,
    /// Each leaf by where it is: `RegisterCustomer.customerId`.
    index: BTreeMap<String, usize>,
    /// Leaves that are given the same ids are one kind: each leaf's kind is its root here.
    parent: Vec<usize>,
    /// The aggregates a kind's ids name instances of.
    roles: BTreeMap<usize, BTreeSet<String>>,
    /// More than one leaf of a kind is held against another.
    held: BTreeSet<usize>,
    pools: BTreeMap<usize, Vec<String>>,
    /// The numbers the handlers' guards turn on, by the name of the field.
    numbers: BTreeMap<String, Vec<f64>>,
    /// Each field that is a number, by the name of the field: its place is what stands for it.
    counted: Vec<String>,
    counts: BTreeMap<String, usize>,
    /// The values the request named for a field, by what the field is of: they are kept.
    fixed: BTreeMap<String, BTreeMap<String, Vec<Json>>>,
    /// Every text field stands for itself: nothing is known of the fields yet.
    marking: bool,
    /// What no value could be made for.
    notes: Vec<String>,
}

impl Plan {
    fn root(&self, mut at: usize) -> usize {
        while self.parent[at] != at {
            at = self.parent[at];
        }
        at
    }

    fn join(&mut self, left: usize, right: usize) {
        let (left, right) = (self.root(left), self.root(right));
        if left == right {
            return;
        }
        let (kept, gone) = (left.min(right), left.max(right));
        self.parent[gone] = kept;
        if let Some(roles) = self.roles.remove(&gone) {
            self.roles.entry(kept).or_default().extend(roles);
        }
        if self.held.remove(&gone) {
            self.held.insert(kept);
        }
        self.held.insert(kept);
    }

    fn leaf(&mut self, place: &str, field: &str) -> usize {
        if let Some(at) = self.index.get(place) {
            return *at;
        }
        let at = self.leaves.len();
        self.leaves.push(Leaf {
            field: field.to_string(),
            literals: Vec::new(),
        });
        self.parent.push(at);
        self.index.insert(place.to_string(), at);
        at
    }

    fn note(&mut self, what: String) {
        if !self.notes.contains(&what) {
            self.notes.push(what);
        }
    }

    /// The texts tried for a field.
    fn texts(&mut self, shape: &Json, place: &str, field: &str, first: bool) -> Vec<Json> {
        if let Some(examples) = examples(shape) {
            return examples;
        }
        // A value its schema would refuse is one no caller can send: none is made, and what
        // is sent with the field is not sent.
        if shape.get("patterns").is_some() || shape.get("opaque").is_some() {
            self.note(format!(
                "{place} is held to something no value is made for, and nothing with it is sent: give its schema `examples`, and they are what is tried"
            ));
            return Vec::new();
        }
        let at = self.leaf(place, field);
        let min = shape.get("min").and_then(Json::as_u64).unwrap_or(0) as usize;
        let max = shape.get("max").and_then(Json::as_u64).map(|max| max as usize);
        // As long as its schema asks, and no longer than it allows: an id keeps what tells
        // it from the others, which is what comes last.
        let fitted = |text: &str| -> Option<Json> {
            let mut text = text.to_string();
            while text.chars().count() < min {
                text.push('0');
            }
            if let Some(max) = max.filter(|max| text.chars().count() > *max) {
                let (name, last) = text.rsplit_once('-')?;
                let room = max.checked_sub(last.chars().count() + 1)?;
                text = format!("{}-{last}", name.chars().take(room).collect::<String>());
                if text.chars().count() < min {
                    return None;
                }
            }
            Some(Json::String(text))
        };
        let root = self.root(at);
        // One that names an instance is given its ids once they are known.
        if self.marking && !(self.roles.contains_key(&root) && self.pools.contains_key(&root)) {
            return vec![Json::String(format!("{MARK}{at}"))];
        }
        let mut made: Vec<Json> = Vec::new();
        for text in self.pools.get(&root).into_iter().flatten() {
            if let Some(value) = fitted(text).filter(|value| !made.contains(value)) {
                made.push(value);
            }
        }
        if first {
            made.truncate(1);
        }
        for literal in &self.leaves[at].literals {
            let long = literal.chars().count();
            if long < min || max.is_some_and(|max| long > max) {
                continue;
            }
            let literal = Json::String(literal.clone());
            if !made.contains(&literal) {
                made.push(literal);
            }
        }
        made
    }

    /// The numbers tried for a field: the least its schema allows, and each side of what a
    /// guard holds a field of its name against.
    fn numbers(&mut self, shape: &Json, place: &str, field: &str) -> Vec<Json> {
        if let Some(examples) = examples(shape) {
            return examples;
        }
        // While nothing is known of the fields each stands for itself: what the code holds
        // it against is what is worth trying.
        if self.marking {
            let at = match self.counts.get(place) {
                Some(at) => *at,
                None => {
                    self.counted.push(field.to_string());
                    self.counts.insert(place.to_string(), self.counted.len() - 1);
                    self.counted.len() - 1
                }
            };
            return vec![json!((FIRST as i64) + at as i64)];
        }
        if shape.get("opaque").is_some() {
            self.note(format!(
                "{place} is held to something no value is made for, and nothing with it is sent: give its schema `examples`, and they are what is tried"
            ));
            return Vec::new();
        }
        let bound = |key: &str| shape.get(key).and_then(Json::as_f64);
        let (min, max, xmin, xmax) = (bound("min"), bound("max"), bound("xmin"), bound("xmax"));
        let int = shape.get("int").and_then(Json::as_bool).unwrap_or(false);
        let finite = int || shape.get("finite").and_then(Json::as_bool).unwrap_or(false);
        let allowed = |value: f64| {
            min.is_none_or(|bound| value >= bound)
                && max.is_none_or(|bound| value <= bound)
                && xmin.is_none_or(|bound| value > bound)
                && xmax.is_none_or(|bound| value < bound)
                && (!int || value.fract() == 0.0)
        };
        let mut made: Vec<f64> = Vec::new();
        let add = |value: f64, made: &mut Vec<f64>| {
            if value.is_finite() && allowed(value) && !made.contains(&value) && made.len() < NUMBERS {
                made.push(value);
            }
        };
        let turned: Vec<f64> = self.numbers.get(field).cloned().unwrap_or_default();
        // The least it can be, then what the code turns on, then enough to tell two apart.
        let least = [
            Some(0.0),
            Some(1.0),
            min,
            xmin.map(|bound| bound + 1.0),
            max,
            xmax.map(|bound| bound - 1.0),
        ];
        let least = least.into_iter().flatten().find(|value| allowed(*value));
        if let Some(value) = least {
            add(value, &mut made);
        }
        for value in turned {
            add(value, &mut made);
        }
        for value in [min, max].into_iter().flatten() {
            add(value, &mut made);
        }
        if made.len() < 2 {
            let from = made.first().copied().unwrap_or(0.0);
            for step in [1.0, 2.0, -1.0] {
                if made.len() < 2 {
                    add(from + step, &mut made);
                }
            }
        }
        // A number that need not be whole is tried between two whole ones too.
        if !int {
            let between = least.unwrap_or(0.0) + 0.5;
            if allowed(between) && !made.contains(&between) {
                made.push(between);
            }
        }
        made.sort_by(|a, b| a.total_cmp(b));
        // What a schema lets through that is no number at all: `NaN` where nothing is held
        // against it, and an infinity on a side it is not held on. Every comparison with
        // `NaN` is false, so a guard written for numbers lets it by.
        let unheld = |bounds: [Option<f64>; 2]| bounds.iter().all(Option::is_none);
        let mut beyond = Vec::new();
        if !finite {
            if unheld([min, xmin]) && unheld([max, xmax]) {
                beyond.push("NaN");
            }
            if unheld([max, xmax]) {
                beyond.push("Infinity");
            }
            if unheld([min, xmin]) {
                beyond.push("-Infinity");
            }
        }
        made.into_iter()
            .map(|value| {
                if value.fract() == 0.0 && value.abs() < 9.0e15 {
                    json!(value as i64)
                } else {
                    json!(value)
                }
            })
            .chain(beyond.into_iter().map(|name| json!({ "$number": name })))
            .collect()
    }

    /// The `bigint`s tried for a field: the least its schema allows, one more, and one past
    /// what a number holds exactly.
    fn bigints(&mut self, shape: &Json, place: &str) -> Vec<Json> {
        use crate::ir::Whole;
        if let Some(examples) = examples(shape) {
            return examples;
        }
        if shape.get("opaque").is_some() {
            self.note(format!(
                "{place} is held to something no value is made for, and nothing with it is sent: give its schema `examples`, and they are what is tried"
            ));
            return Vec::new();
        }
        let bound = |key: &str| {
            shape
                .get(key)
                .and_then(Json::as_str)
                .and_then(|text| text.parse::<Whole>().ok())
        };
        let (min, max, xmin, xmax) = (bound("min"), bound("max"), bound("xmin"), bound("xmax"));
        let allowed = |value: &Whole| {
            min.as_ref().is_none_or(|bound| value >= bound)
                && max.as_ref().is_none_or(|bound| value <= bound)
                && xmin.as_ref().is_none_or(|bound| value > bound)
                && xmax.as_ref().is_none_or(|bound| value < bound)
        };
        let one = Whole::from(1u8);
        let least = [
            Some(Whole::from(0u8)),
            Some(one.clone()),
            min.clone(),
            xmin.as_ref().map(|bound| bound + &one),
            max.clone(),
            xmax.as_ref().map(|bound| bound - &one),
        ]
        .into_iter()
        .flatten()
        .find(|value| allowed(value));
        let Some(least) = least else {
            return Vec::new();
        };
        let past: Whole = "9007199254740993".parse().unwrap_or_default();
        let mut made = vec![least.clone()];
        for value in [&least + &one, past] {
            if allowed(&value) && !made.contains(&value) {
                made.push(value);
            }
        }
        made.into_iter()
            .map(|value| json!({ "$bigint": value.to_string() }))
            .collect()
    }

    /// Values of the shape a schema describes. `first` takes one id where there are several.
    fn values(&mut self, shape: &Json, place: &str, field: &str, first: bool) -> Vec<Json> {
        match shape.get("k").and_then(Json::as_str).unwrap_or("") {
            "string" => self.texts(shape, place, field, first),
            "number" => self.numbers(shape, place, field),
            "bigint" => self.bigints(shape, place),
            // A decimal: nothing, one, and a half, each made as the library makes one.
            "decimal" => {
                if let Some(examples) = examples(shape) {
                    return examples;
                }
                if shape.get("opaque").is_some() {
                    self.note(format!(
                        "{place} is held to something no value is made for, and nothing with it is sent: give its schema `examples`, and they are what is tried"
                    ));
                    return Vec::new();
                }
                [("0", 0), ("1", 0), ("5", 1)]
                    .into_iter()
                    .map(|(digits, scale)| json!({ "$library": ["BigDecimal", "make"], "args": [{ "$bigint": digits }, scale] }))
                    .collect()
            }
            "boolean" => vec![json!(false), json!(true)],
            "null" => vec![Json::Null],
            "literal" => shape.get("value").cloned().into_iter().collect(),
            "union" => {
                let mut made: Vec<Json> = Vec::new();
                for (at, inner) in shape
                    .get("of")
                    .and_then(Json::as_array)
                    .into_iter()
                    .flatten()
                    .enumerate()
                {
                    // Each member that is a record is a place of its own: its fields are its.
                    let inner_place = match inner.get("tag").and_then(Json::as_str) {
                        Some(tag) => format!("{place}:{tag}"),
                        None => format!("{place}:{at}"),
                    };
                    let inner_place = if inner.get("k").and_then(Json::as_str) == Some("struct") {
                        inner_place
                    } else {
                        place.to_string()
                    };
                    for value in self.values(inner, &inner_place, field, first) {
                        if !made.contains(&value) {
                            made.push(value);
                        }
                    }
                }
                made
            }
            "struct" => {
                let mut made: Vec<serde_json::Map<String, Json>> = vec![serde_json::Map::new()];
                for part in shape.get("fields").and_then(Json::as_array).into_iter().flatten() {
                    let (Some(name), Some(inner)) =
                        (part.get("name").and_then(Json::as_str), part.get("type"))
                    else {
                        continue;
                    };
                    let values = self.values(inner, &format!("{place}.{name}"), name, first);
                    // A part nothing can be made for is left out where it may be.
                    if values.is_empty() && part.get("optional").and_then(Json::as_bool) == Some(true) {
                        continue;
                    }
                    made = made
                        .into_iter()
                        .flat_map(|record| {
                            values.iter().map(move |value| {
                                let mut record = record.clone();
                                record.insert(name.to_string(), value.clone());
                                record
                            })
                        })
                        .take(MOST)
                        .collect();
                }
                made.into_iter().map(Json::Object).collect()
            }
            "array" => {
                let elements: Vec<&Json> = shape
                    .get("elements")
                    .and_then(Json::as_array)
                    .into_iter()
                    .flatten()
                    .collect();
                let mut made: Vec<Vec<Json>> = vec![Vec::new()];
                for (at, inner) in elements.iter().enumerate() {
                    let values = self.values(inner, &format!("{place}.{at}"), field, first);
                    made = made
                        .into_iter()
                        .flat_map(|list| {
                            values.iter().map(move |value| {
                                let mut list = list.clone();
                                list.push(value.clone());
                                list
                            })
                        })
                        .take(MOST)
                        .collect();
                }
                // A list of any length: with nothing more, with one more, with two that are as
                // unlike as any two are, and with one twice.
                if let Some(rest) = shape.get("rest").filter(|rest| !rest.is_null()) {
                    let more = self.values(rest, &format!("{place}.rest"), field, first);
                    let longer: Vec<Vec<Json>> = made
                        .iter()
                        .flat_map(|list| {
                            more.iter().take(2).map(move |value| {
                                let mut list = list.clone();
                                list.push(value.clone());
                                list
                            })
                        })
                        .collect();
                    let two = more.first().and_then(|one| {
                        let other = more.iter().rev().max_by_key(|other| texts_apart(one, other))?;
                        // And the same twice, where which text it holds matters.
                        (texts_apart(one, other) > 0).then_some([[one, other], [one, one]])
                    });
                    let both: Vec<Vec<Json>> = two
                        .iter()
                        .flatten()
                        .flat_map(|two| {
                            made.iter()
                                .map(|list| list.iter().chain(two.iter().copied()).cloned().collect())
                        })
                        .collect();
                    made.extend(longer);
                    made.extend(both);
                    made.truncate(MOST);
                }
                made.into_iter().map(Json::Array).collect()
            }
            "record" => vec![json!({})],
            "template" => {
                let mut made: Vec<String> = vec![String::new()];
                for (at, part) in shape
                    .get("parts")
                    .and_then(Json::as_array)
                    .into_iter()
                    .flatten()
                    .enumerate()
                {
                    let values = self.values(part, &format!("{place}.{at}"), field, first);
                    made = made
                        .into_iter()
                        .flat_map(|text| {
                            values.iter().map(move |value| match value {
                                Json::String(part) => format!("{text}{part}"),
                                other => format!("{text}{other}"),
                            })
                        })
                        .take(MOST)
                        .collect();
                }
                made.into_iter().map(Json::String).collect()
            }
            "undefined" => Vec::new(),
            _ => {
                if let Some(examples) = examples(shape) {
                    return examples;
                }
                self.note(format!(
                    "{place} is of a schema no value is made for: give it `examples`, and they are what is tried"
                ));
                Vec::new()
            }
        }
    }

    /// Give every field of everything a caller or an operator sends its values.
    fn fill(&mut self, request: &mut Request) {
        // A field the request names values for keeps them: the rest are made.
        let fields = |plan: &mut Plan,
                      owner: &str,
                      shape: &BTreeMap<String, Json>,
                      named: &BTreeMap<String, Vec<Json>>| {
            let fixed = plan
                .fixed
                .entry(owner.to_string())
                .or_insert_with(|| named.clone())
                .clone();
            shape
                .iter()
                .map(|(name, shape)| match fixed.get(name) {
                    Some(values) => (name.clone(), values.clone()),
                    None => (
                        name.clone(),
                        plan.values(shape, &format!("{owner}.{name}"), name, false),
                    ),
                })
                .collect::<BTreeMap<String, Vec<Json>>>()
        };
        for aggregate in &mut request.aggregates {
            for command in aggregate.commands.iter_mut().filter(|one| one.caller) {
                if let Some(shape) = &command.shape {
                    command.fields = fields(self, &command.name, shape, &command.fields);
                }
            }
        }
        for decision in request.decisions.iter_mut().filter(|one| one.command.caller) {
            if let Some(shape) = &decision.command.shape {
                decision.command.fields =
                    fields(self, &decision.command.name, shape, &decision.command.fields);
            }
        }
        for rewrite in &mut request.rewrites {
            if let Some(shape) = &rewrite.shape {
                rewrite.fields = fields(self, &rewrite.name, shape, &rewrite.fields);
            }
        }
        // One caller of each kind: who they are is held against what the model keeps.
        for (name, shape) in &request.context_shapes {
            let values = self.values(shape, name, name, true);
            request.contexts.insert(name.clone(), values);
        }
        for (system, operations) in &request.external_shapes {
            for (operation, shapes) in operations {
                let place = format!("{system}.{operation}");
                let answers = AnswersRequest {
                    success: match &shapes.success {
                        Some(shape) => self.values(shape, &place, operation, false),
                        None => Vec::new(),
                    },
                    errors: match &shapes.error {
                        Some(shape) => self.values(shape, &format!("{place}!"), operation, false),
                        None => Vec::new(),
                    },
                };
                request
                    .externals
                    .entry(system.clone())
                    .or_default()
                    .insert(operation.clone(), answers);
            }
        }
        for saga in &request.start_sagas {
            let keys = self
                .texts(&json!({ "k": "string" }), &format!("{saga}.key"), "key", false)
                .into_iter()
                .filter_map(|key| key.as_str().map(str::to_string))
                .collect();
            request.starts.insert(saga.clone(), keys);
        }
    }

    /// What a search of fields that each stand for themselves showed of them.
    fn learn(&mut self, seen: &Watched<String>) {
        for (field, against, above) in &seen.weighed {
            let Some(name) = self.counted.get(*field) else {
                continue;
            };
            let against = f64::from_bits(*against);
            // The last a field is on one side at, and the first on the other.
            let each = match above {
                Some(true) => vec![against, against + 1.0],
                Some(false) => vec![against - 1.0, against],
                None => vec![against],
            };
            let held = self.numbers.entry(name.clone()).or_default();
            for value in each {
                if numbered(value).is_none() && !held.contains(&value) {
                    held.push(value);
                }
            }
            held.sort_by(|a, b| a.total_cmp(b));
        }
        for (left, right) in &seen.compared {
            match (marked(left), marked(right)) {
                (Some(left), Some(right)) if left == right && left < self.leaves.len() => {
                    let root = self.root(left);
                    self.held.insert(root);
                }
                (Some(left), Some(right)) if left < self.leaves.len() && right < self.leaves.len() => {
                    self.join(left, right)
                }
                (Some(at), None) | (None, Some(at)) if at < self.leaves.len() => {
                    let other = if marked(left).is_some() { right } else { left };
                    // An id of an instance: the field is held against what names one.
                    let named = self
                        .pools
                        .iter()
                        .find(|(_, ids)| ids.contains(other))
                        .map(|(root, _)| *root);
                    if let Some(root) = named {
                        self.join(root, at);
                        continue;
                    }
                    // What is made of a field is no text the code names.
                    if !other.contains(MARK)
                        && self.leaves[at].literals.len() < 3
                        && !self.leaves[at].literals.contains(other)
                    {
                        self.leaves[at].literals.push(other.clone());
                    }
                }
                _ => {}
            }
        }
        for (aggregate, id) in &seen.addressed {
            if let Some(at) = marked(id).filter(|at| *at < self.leaves.len()) {
                let root = self.root(at);
                self.roles.entry(root).or_default().insert(aggregate.clone());
            }
        }
        // Fields that name instances of one aggregate are one kind.
        let mut first: BTreeMap<String, usize> = BTreeMap::new();
        let roles: Vec<(usize, String)> = self
            .roles
            .iter()
            .flat_map(|(root, roles)| roles.iter().map(move |role| (*root, role.clone())))
            .collect();
        for (root, role) in roles {
            match first.get(&role) {
                Some(other) => {
                    let held: Vec<usize> = self.held.iter().copied().collect();
                    self.join(*other, root);
                    // Naming the same aggregate holds neither against the other.
                    self.held = held.into_iter().map(|at| self.root(at)).collect();
                }
                None => {
                    first.insert(role, root);
                }
            }
        }
        // Fields of one name are one kind, where nothing says more of them.
        for at in 0..self.leaves.len() {
            if self.roles.contains_key(&self.root(at)) {
                continue;
            }
            let other = (0..self.leaves.len())
                .filter(|other| *other != at && self.leaves[*other].field == self.leaves[at].field)
                .min_by_key(|other| (!self.roles.contains_key(&self.root(*other)), *other));
            if let Some(other) = other {
                let held: Vec<usize> = self.held.iter().copied().collect();
                self.join(other, at);
                self.held = held.into_iter().map(|at| self.root(at)).collect();
            }
        }
        let mut taken: BTreeSet<String> = BTreeSet::new();
        for at in 0..self.leaves.len() {
            let root = self.root(at);
            if self.pools.contains_key(&root) {
                continue;
            }
            let roles = self.roles.get(&root);
            let mut name = roles
                .and_then(|roles| roles.iter().min_by_key(|role| (role.len(), (*role).clone())))
                .map(|role| role.to_lowercase())
                .unwrap_or_else(|| self.leaves[root].field.clone());
            while !taken.insert(name.clone()) {
                name.push('x');
            }
            // Two where which one matters: an instance's id, or what is held against another.
            let count = if roles.is_some() || self.held.contains(&root) {
                2
            } else {
                1
            };
            self.pools
                .insert(root, (1..=count).map(|at| format!("{name}-{at}")).collect());
        }
    }

    /// Add the ids a reaction made that no field was given: whether there were any.
    fn grow(&mut self, seen: &Watched<String>) -> bool {
        let mut grew = false;
        for (aggregate, id) in &seen.made {
            if id.contains(MARK) {
                continue;
            }
            let Some(root) = self
                .roles
                .iter()
                .find(|(_, roles)| roles.contains(aggregate))
                .map(|(root, _)| *root)
            else {
                continue;
            };
            let pool = self.pools.entry(root).or_default();
            if !pool.contains(id) && pool.len() < IDS {
                pool.push(id.clone());
                grew = true;
            }
        }
        grew
    }

    /// Drop the ids nothing was ever recorded under, where others of their kind were.
    fn prune(&mut self, seen: &Watched<String>) {
        for (root, roles) in &self.roles {
            let Some(pool) = self.pools.get_mut(root) else {
                continue;
            };
            let lives = |id: &String| {
                roles
                    .iter()
                    .any(|role| seen.made.contains(&(role.clone(), id.clone())))
            };
            if pool.iter().any(lives) {
                pool.retain(lives);
            }
        }
    }
}

/// How many texts of two values, each in one place of both, are not the same.
fn texts_apart(one: &Json, other: &Json) -> usize {
    match (one, other) {
        (Json::String(one), Json::String(other)) => usize::from(one != other),
        (Json::Object(one), Json::Object(other)) => one
            .iter()
            .filter_map(|(key, value)| Some(texts_apart(value, other.get(key)?)))
            .sum(),
        _ => 0,
    }
}

fn examples(shape: &Json) -> Option<Vec<Json>> {
    shape
        .get("examples")
        .and_then(Json::as_array)
        .filter(|examples| !examples.is_empty())
        .cloned()
}

/// A term the solver is given, read back: a name or a number, or a list of terms.
enum Term {
    Atom(String),
    List(Vec<Term>),
}

fn term(text: &str) -> Option<Term> {
    fn read(chars: &mut std::iter::Peekable<std::str::Chars>) -> Option<Term> {
        while chars.peek().is_some_and(|next| next.is_whitespace()) {
            chars.next();
        }
        match chars.peek()? {
            '(' => {
                chars.next();
                let mut items = Vec::new();
                loop {
                    while chars.peek().is_some_and(|next| next.is_whitespace()) {
                        chars.next();
                    }
                    if chars.peek()? == &')' {
                        chars.next();
                        return Some(Term::List(items));
                    }
                    items.push(read(chars)?);
                }
            }
            '"' => {
                let mut text = String::from(chars.next()?);
                for next in chars.by_ref() {
                    text.push(next);
                    if next == '"' {
                        break;
                    }
                }
                Some(Term::Atom(text))
            }
            _ => {
                let mut text = String::new();
                while chars
                    .peek()
                    .is_some_and(|next| !next.is_whitespace() && *next != '(' && *next != ')')
                {
                    text.push(chars.next()?);
                }
                Some(Term::Atom(text))
            }
        }
    }
    read(&mut text.chars().peekable())
}

/// The fields of a command a term reads, by name, and the numbers written in it.
fn parts(term: &Term, fields: &mut Vec<String>, numbers: &mut Vec<f64>) {
    match term {
        Term::Atom(atom) => {
            if let Some(rest) = atom.strip_prefix("command.") {
                let path = rest.split('!').next().unwrap_or(rest);
                let name = path.rsplit('.').next().unwrap_or(path).to_string();
                if !fields.contains(&name) {
                    fields.push(name);
                }
            } else if let Ok(number) = atom.parse::<f64>() {
                numbers.push(number);
            }
        }
        Term::List(items) => {
            // `(- 5)` is a number below nothing.
            if let [Term::Atom(minus), Term::Atom(number)] = items.as_slice()
                && let (true, Ok(number)) = (minus == "-", number.parse::<f64>())
            {
                numbers.push(-number);
                return;
            }
            for item in items {
                parts(item, fields, numbers);
            }
        }
    }
}

/// The numbers each side of what a guard holds a command's field against, by the field.
fn turns(term: &Term, found: &mut BTreeMap<String, Vec<f64>>) {
    let Term::List(items) = term else { return };
    if let [Term::Atom(operator), left, right] = items.as_slice()
        && matches!(operator.as_str(), ">" | ">=" | "<" | "<=" | "=")
    {
        let (mut left_fields, mut left_numbers) = (Vec::new(), Vec::new());
        let (mut right_fields, mut right_numbers) = (Vec::new(), Vec::new());
        parts(left, &mut left_fields, &mut left_numbers);
        parts(right, &mut right_fields, &mut right_numbers);
        let mut add = |fields: &[String], numbers: &[f64], above: Option<bool>| {
            for field in fields {
                let held = found.entry(field.clone()).or_default();
                for number in numbers {
                    // The last a field is on one side at, and the first on the other.
                    let each = match above {
                        Some(true) => vec![*number, number + 1.0],
                        Some(false) => vec![number - 1.0, *number],
                        None => vec![*number],
                    };
                    for value in each {
                        if !held.contains(&value) {
                            held.push(value);
                        }
                    }
                }
            }
        };
        // `(> field n)` and `(<= field n)` turn between n and the next: the others before.
        let above = match operator.as_str() {
            ">" | "<=" => Some(true),
            ">=" | "<" => Some(false),
            _ => None,
        };
        add(&left_fields, &right_numbers, above);
        add(&right_fields, &left_numbers, above.map(|above| !above));
        add(&left_fields, &left_numbers, None);
        add(&right_fields, &right_numbers, None);
        return;
    }
    for item in items {
        turns(item, found);
    }
}

/// Run a short search and say what it did with the texts it was given.
fn look(request: &Request) -> Result<Watched<String>, String> {
    let model = Model::load(request)?;
    if let Ok(mut held) = WATCHED.lock() {
        *held = Some(Watched::default());
    }
    WATCH.store(true, Ordering::Relaxed);
    let began = std::time::Instant::now();
    let report = crate::engine::explicit::Explicit.check(&model);
    WATCH.store(false, Ordering::Relaxed);
    if std::env::var_os("SYMBOLIC_SCOPE").is_some() {
        eprintln!("; looked at {} models in {:?}", report.states, began.elapsed());
    }
    let seen = WATCHED
        .lock()
        .ok()
        .and_then(|mut held| held.take())
        .unwrap_or_default();
    let names = &model.program.names;
    let named = |set: BTreeSet<(Sym, String)>| {
        set.into_iter()
            .map(|(aggregate, id)| (names.text(aggregate).to_string(), id))
            .collect()
    };
    Ok(Watched {
        addressed: named(seen.addressed),
        made: named(seen.made),
        compared: seen.compared,
        weighed: seen.weighed,
        leads: seen
            .leads
            .into_iter()
            .map(|(from, to)| (names.text(from).to_string(), names.text(to).to_string()))
            .collect(),
    })
}

/// Give the request the values to try: what it is searched with after is what it names.
pub fn derive(request: &mut Request) -> Result<(), String> {
    let kept = (
        request.depth,
        request.limit,
        request.faults,
        request.run_rewrites,
        request.open,
    );
    let mut plan = Plan {
        marking: true,
        ..Plan::default()
    };
    plan.fill(request);
    // The numbers the handlers turn on, from every way through each.
    {
        let model = Model::load(request)?;
        for path in crate::prove::guarded(&model) {
            for guard in path {
                if let Some(read) = term(&guard) {
                    turns(&read, &mut plan.numbers);
                }
            }
        }
        for numbers in plan.numbers.values_mut() {
            numbers.sort_by(|a, b| a.total_cmp(b));
        }
    }
    request.depth = 2;
    request.limit = LOOK;
    request.faults = Faults {
        redeliver: false,
        rerun: false,
    };
    // What an operator runs is run: a saga only they start reads and sends as any other.
    request.run_rewrites = true;
    request.open = false;
    plan.fill(request);
    let seen = look(request)?;
    plan.learn(&seen);
    // Each command had an id of its own, so no two were sent one instance: what one field put
    // there was held against no other. Once more, with what names an instance known.
    let named: Vec<usize> = plan.roles.keys().copied().collect();
    plan.pools.retain(|root, _| named.contains(root));
    plan.fill(request);
    let seen = look(request)?;
    plan.learn(&seen);
    plan.marking = false;
    // The ids reactions make of the ones given, until there are no more.
    let mut last = Watched::default();
    let mut leads: BTreeSet<(String, String)> = BTreeSet::new();
    for _ in 0..3 {
        plan.fill(request);
        last = look(request)?;
        leads.extend(last.leads.iter().cloned());
        if !plan.grow(&last) {
            break;
        }
    }
    plan.prune(&last);
    plan.fill(request);
    request.leads = Some(leads.into_iter().collect());
    (
        request.depth,
        request.limit,
        request.faults,
        request.run_rewrites,
        request.open,
    ) = kept;
    request.notes = plan.notes;
    // For whoever is finding out what a search was run with: said only where asked for.
    if std::env::var_os("SYMBOLIC_SCOPE").is_some() {
        for command in request
            .aggregates
            .iter()
            .flat_map(|aggregate| &aggregate.commands)
            .chain(request.decisions.iter().map(|decision| &decision.command))
        {
            eprintln!("; {} {}", command.name, json!(command.fields));
        }
        eprintln!("; contexts {}", json!(request.contexts));
        eprintln!("; starts {}", json!(request.starts));
    }
    Ok(())
}
