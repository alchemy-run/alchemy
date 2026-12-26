//! What a proof knows of a list it does not know the items of.
//!
//! A state holds a list, and a proof takes any list its schema allows. What code asks of
//! one is a question of its items: whether any is so, how many are, what they add up to.
//! Each such question is a name the solver knows, and what is said of the names is what is
//! true of every list there is:
//!
//! - where some item is so, there is one: a witness, with fields of its own;
//! - what holds of every item holds of each witness, and each counts for one;
//! - two sums over one list that differ, differ at an item: at one alone, by what that
//!   one gives each, or at two that are not the same item.
//!
//! Nothing is said for all items at once. Each fact is of a witness that has a name, so a
//! question stays one the solver decides. A fact left out leaves a rule unproved, and
//! never proves one that is not so.
//!
//! A question is asked of an item that stands for any: its fields are slots, `s~3~0` the
//! first field of the item bound by 3. Asked of a witness, each slot is the witness's.

use rustc_hash::FxHashMap;

/// What is asked of the items of a list.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum What {
    /// Whether any is so.
    Any,
    /// How many are so.
    Count,
    /// What a whole number made of each adds up to.
    Sum,
}

/// A list of which nothing is known but what its schema says of each item.
#[derive(Clone)]
pub struct Base {
    /// The sort of each field of an item.
    pub slots: Vec<&'static str>,
    /// What the schema says of an item, over the slots bound by 0.
    pub facts: Vec<String>,
    /// The slot that says which kind an item is, where there are several.
    pub kind: Option<usize>,
}

#[derive(Clone)]
struct Asked {
    what: What,
    base: usize,
    /// What binds the slots of the item it is asked of.
    own: usize,
    body: String,
    /// The other items its body speaks of: it is one question for each.
    free: Vec<usize>,
}

#[derive(Clone, Default)]
pub struct Lists {
    bases: Vec<Base>,
    asked: Vec<Asked>,
    known: FxHashMap<(What, usize, String), usize>,
    freed: FxHashMap<usize, usize>,
    bound: usize,
}

/// The most witnesses one question to the solver is given: past them, nothing more is said.
const WITNESSES: usize = 24;
/// The most numbers taken to hold that each number asked about is set beside.
const PARTNERS: usize = 3;
/// The most counts that two witnesses are said to come to two of.
const COUNTS: usize = 10;

/// An item that is there, or would be: its fields, its place, and whether it is there.
#[derive(Clone)]
struct Witness {
    id: String,
    base: usize,
}

impl Witness {
    fn slot(&self, at: usize) -> String {
        format!("{}~{at}", self.id)
    }
    fn there(&self) -> String {
        format!("{}~in", self.id)
    }
    fn place(&self) -> String {
        format!("{}~at", self.id)
    }
}

/// A term with each of its names given to `change`: what is quoted is no name.
fn renamed(term: &str, change: &mut dyn FnMut(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(term.len());
    let mut rest = term;
    while let Some(first) = rest.chars().next() {
        if first == '"' {
            // Two quotes in a row inside a text are one quote of it, which closing and
            // opening again comes to as well.
            let end = rest[1..].find('"').map_or(rest.len(), |at| at + 2);
            out.push_str(&rest[..end]);
            rest = &rest[end..];
        } else if matches!(first, '(' | ')') || first.is_whitespace() {
            out.push(first);
            rest = &rest[first.len_utf8()..];
        } else {
            let end = rest
                .find(|c: char| matches!(c, '(' | ')' | '"') || c.is_whitespace())
                .unwrap_or(rest.len());
            match change(&rest[..end]) {
                Some(name) => out.push_str(&name),
                None => out.push_str(&rest[..end]),
            }
            rest = &rest[end..];
        }
    }
    out
}

/// The names in a term.
fn names(term: &str) -> Vec<String> {
    let mut found = Vec::new();
    renamed(term, &mut |name| {
        found.push(name.to_string());
        None
    });
    found
}

/// Whether a term speaks of a name.
pub fn speaks(term: &str, of: &str) -> bool {
    names(term).iter().any(|name| name == of)
}

pub fn slot(bound: usize, at: usize) -> String {
    format!("s~{bound}~{at}")
}

fn slot_of(name: &str) -> Option<(usize, usize)> {
    let (bound, at) = name.strip_prefix("s~")?.split_once('~')?;
    Some((bound.parse().ok()?, at.parse().ok()?))
}

fn asked_of(name: &str) -> Option<usize> {
    ["any~", "count~", "sum~"]
        .iter()
        .find_map(|kind| name.strip_prefix(kind))
        .and_then(|at| at.parse().ok())
}

/// Whether a term asks anything of a list.
pub fn asks(term: &str) -> bool {
    names(term)
        .iter()
        .any(|name| asked_of(name).or_else(|| witnessed(name)).is_some())
}

/// The question a name is, where what it comes to is a number: whether any item is so is a
/// truth, and is not added up.
fn number_asked(name: &str) -> Option<usize> {
    asked_of(name).filter(|_| !name.starts_with("any~"))
}

/// The question a witness's field is of.
fn witnessed(name: &str) -> Option<usize> {
    name.strip_prefix("m~")?.split('~').next()?.parse().ok()
}

/// The parts of `(operator a b c)`.
fn parts(term: &str) -> Option<Vec<&str>> {
    let inner = term.strip_prefix('(')?.strip_suffix(')')?;
    let (mut depth, mut quoted, mut from) = (0i32, false, 0);
    let mut found = Vec::new();
    for (at, next) in inner.char_indices() {
        match next {
            '"' => quoted = !quoted,
            '(' if !quoted => depth += 1,
            ')' if !quoted => depth -= 1,
            ' ' if !quoted && depth == 0 => {
                found.push(&inner[from..at]);
                from = at + 1;
            }
            _ => {}
        }
    }
    found.push(&inner[from..]);
    Some(found)
}

/// What a term adds to `sum`, where that is all it does with it: `(+ sum x)` adds `x`.
pub fn added(term: &str, sum: &str) -> Option<String> {
    if term == sum {
        return Some("0".to_string());
    }
    let parts = parts(term)?;
    let made = match parts.as_slice() {
        ["+", a, b] if !speaks(b, sum) => format!("(+ {} {b})", added(a, sum)?),
        ["+", a, b] if !speaks(a, sum) => format!("(+ {a} {})", added(b, sum)?),
        ["-", a, b] if !speaks(b, sum) => format!("(- {} {b})", added(a, sum)?),
        ["ite", test, a, b] if !speaks(test, sum) => {
            format!("(ite {test} {} {})", added(a, sum)?, added(b, sum)?)
        }
        _ => return None,
    };
    Some(
        match made.strip_prefix("(+ 0 ").and_then(|rest| rest.strip_suffix(')')) {
            Some(alone) => alone.to_string(),
            None => made,
        },
    )
}

/// Two numbers a term sets one against the other, wherever in it.
fn compared(term: &str, out: &mut Vec<(String, String)>) {
    let Some(parts) = parts(term) else { return };
    match parts.as_slice() {
        ["=" | "<" | "<=" | ">" | ">=", a, b] => out.push((a.to_string(), b.to_string())),
        [_, rest @ ..] => rest.iter().for_each(|part| compared(part, out)),
        _ => {}
    }
}

/// A term as so many of each sum in it, and whatever else: nothing, where a sum is in it
/// some other way. A number that is taken to be what a sum comes to, by `same`, is that sum.
fn linear(term: &str, by: i64, same: &[(String, String)], out: &mut Vec<(usize, i64)>) -> Option<()> {
    if let Some(at) = number_asked(term) {
        match out.iter_mut().find(|(known, _)| *known == at) {
            Some((_, times)) => *times = times.checked_add(by)?,
            None => out.push((at, by)),
        }
        return Some(());
    }
    if let Some((_, sum)) = same.iter().find(|(known, _)| known == term) {
        return linear(sum, by, &[], out);
    }
    if !asks(term) && !same.iter().any(|(known, _)| speaks(term, known)) {
        return Some(());
    }
    match parts(term)?.as_slice() {
        ["+", rest @ ..] => rest.iter().try_for_each(|part| linear(part, by, same, out)),
        ["-", one] => linear(one, by.checked_neg()?, same, out),
        ["-", first, rest @ ..] => {
            linear(first, by, same, out)?;
            rest.iter()
                .try_for_each(|part| linear(part, by.checked_neg()?, same, out))
        }
        ["*", a, b] => match (a.parse::<i64>(), b.parse::<i64>()) {
            (Ok(times), _) => linear(b, by.checked_mul(times)?, same, out),
            (_, Ok(times)) => linear(a, by.checked_mul(times)?, same, out),
            _ => None,
        },
        _ => None,
    }
}

fn whole(value: i64) -> String {
    if value < 0 {
        format!("(- {})", value.unsigned_abs())
    } else {
        value.to_string()
    }
}

/// Everything a term says at once.
fn said_at_once<'a>(term: &'a str, out: &mut Vec<&'a str>) {
    match parts(term).as_deref() {
        Some(["and", rest @ ..]) => rest.iter().for_each(|part| said_at_once(part, out)),
        _ => out.push(term),
    }
}

/// Whether two terms are never both so, by what they say: one says what the other says is
/// not, or that one thing is two numbers. Two that are not told apart may be both.
pub fn never_both(a: &str, b: &str) -> bool {
    let (mut one, mut other) = (Vec::new(), Vec::new());
    said_at_once(a, &mut one);
    said_at_once(b, &mut other);
    let is = |term: &str| -> Option<(String, i64)> {
        match parts(term)?.as_slice() {
            ["=", of, number] => Some((of.to_string(), number.parse().ok()?)),
            _ => None,
        }
    };
    let not = |term: &str, of: &str| matches!(parts(term).as_deref(), Some(["not", inner]) if *inner == of);
    one.iter().any(|x| {
        other.iter().any(|y| {
            not(x, y)
                || not(y, x)
                || matches!((is(x), is(y)), (Some((a, m)), Some((b, n))) if a == b && m != n)
        })
    })
}

/// Every one of these: one of them alone, as it is.
pub fn all(terms: &[String]) -> String {
    let terms: Vec<&str> = terms
        .iter()
        .map(String::as_str)
        .filter(|term| *term != "true")
        .collect();
    match terms.as_slice() {
        [] => "true".to_string(),
        [one] => one.to_string(),
        many => format!("(and {})", many.join(" ")),
    }
}

/// Some one of these.
pub fn some(terms: &[String]) -> String {
    match terms {
        [] => "false".to_string(),
        [one] => one.clone(),
        many if many.iter().any(|term| term == "true") => "true".to_string(),
        many => format!("(or {})", many.join(" ")),
    }
}

impl Lists {
    pub fn clear(&mut self) {
        *self = Lists::default();
    }

    pub fn list(&mut self, base: Base) -> usize {
        self.bases.push(base);
        self.bases.len() - 1
    }

    /// The same list, with nothing known of any whole number an item holds: one for each,
    /// however often it is asked for. Nothing where nothing was known of one.
    pub fn unbounded(&mut self, at: usize) -> Option<usize> {
        if let Some(known) = self.freed.get(&at) {
            return Some(*known);
        }
        let mut base = self.bases[at].clone();
        let numbers: Vec<String> = (0..base.slots.len())
            .filter(|slot| base.slots[*slot] == "Int" && base.kind != Some(*slot))
            .map(|at| slot(0, at))
            .collect();
        let had = base.facts.len();
        base.facts
            .retain(|fact| !numbers.iter().any(|name| speaks(fact, name)));
        if base.facts.len() == had {
            return None;
        }
        let made = self.list(base);
        self.freed.insert(at, made);
        Some(made)
    }

    /// What binds the slots of one more item that stands for any.
    pub fn bind(&mut self) -> usize {
        self.bound += 1;
        self.bound
    }

    /// The items a term speaks of that nothing in it binds.
    fn free(&self, term: &str) -> Vec<usize> {
        let mut found = Vec::new();
        for name in names(term) {
            let of = match (slot_of(&name), asked_of(&name)) {
                (Some((bound, _)), _) => vec![bound],
                (_, Some(at)) => self.asked[at].free.clone(),
                _ => continue,
            };
            for one in of {
                if !found.contains(&one) {
                    found.push(one);
                }
            }
        }
        found
    }

    /// Whether a term speaks of an item that stands for any.
    pub fn open(&self, term: &str) -> bool {
        !self.free(term).is_empty()
    }

    /// Whether a term speaks of a name, or asks anything that does.
    pub fn speaks_of(&self, term: &str, of: &str) -> bool {
        names(term).iter().any(|name| {
            name == of || asked_of(name).is_some_and(|at| self.speaks_of(&self.asked[at].body, of))
        })
    }

    /// A term with the item bound by `from` made another: each question it asks that
    /// speaks of that item is then another question.
    pub fn given(&mut self, term: &str, from: usize, to: &dyn Fn(usize) -> String) -> String {
        renamed(term, &mut |name| {
            if let Some((bound, at)) = slot_of(name) {
                return (bound == from).then(|| to(at));
            }
            let at = asked_of(name)?;
            if !self.asked[at].free.contains(&from) {
                return None;
            }
            let one = self.asked[at].clone();
            let body = self.given(&one.body, from, to);
            Some(self.ask(one.what, one.base, one.own, body))
        })
    }

    /// A body as it is whatever binds its slots: two questions that say the same are one.
    fn said(&self, body: &str, bound: &mut Vec<usize>) -> String {
        renamed(body, &mut |name| {
            if let Some((of, at)) = slot_of(name) {
                let depth = bound.iter().position(|one| *one == of)?;
                return Some(format!("o~{depth}~{at}"));
            }
            let one = &self.asked[asked_of(name)?];
            if !one.free.iter().any(|of| bound.contains(of)) {
                return None;
            }
            bound.push(one.own);
            let inner = self.said(&one.body, bound);
            bound.pop();
            Some(format!("[{:?} {} {inner}]", one.what, one.base))
        })
    }

    /// The name of what is asked of a list: of each item, bound by `own`, `body` is a truth,
    /// or a whole number to add up.
    pub fn ask(&mut self, what: What, base: usize, own: usize, body: String) -> String {
        match (what, body.as_str()) {
            (What::Any, "false") => return "false".to_string(),
            (What::Count, "false") | (What::Sum, "0") => return "0".to_string(),
            _ => {}
        }
        let key = (what, base, self.said(&body, &mut vec![own]));
        let at = match self.known.get(&key) {
            Some(at) => *at,
            None => {
                let mut free = self.free(&body);
                free.retain(|one| *one != own);
                self.asked.push(Asked {
                    what,
                    base,
                    own,
                    body,
                    free,
                });
                self.known.insert(key, self.asked.len() - 1);
                self.asked.len() - 1
            }
        };
        self.name(at)
    }

    fn name(&self, at: usize) -> String {
        match self.asked[at].what {
            What::Any => format!("any~{at}"),
            What::Count => format!("count~{at}"),
            What::Sum => format!("sum~{at}"),
        }
    }

    /// The field of the item a question is so of, where it is so of any: the first, as
    /// `find` has it. Nothing where it is a question for each of some other items.
    pub fn first(&self, name: &str) -> Option<impl Fn(usize) -> String + use<>> {
        let at = asked_of(name)?;
        if !self.asked[at].free.is_empty() {
            return None;
        }
        let one = self.witness(at, 0);
        Some(move |field| one.slot(field))
    }

    fn witness(&self, of: usize, role: usize) -> Witness {
        Witness {
            id: format!("m~{of}~{role}"),
            base: self.asked[of].base,
        }
    }

    /// Every question these terms ask, and each those ask in turn, that is one question.
    fn asked_in(&self, terms: &[&str]) -> Vec<usize> {
        let mut found: Vec<usize> = Vec::new();
        let mut open: Vec<String> = terms.iter().flat_map(|term| names(term)).collect();
        let mut met: Vec<usize> = Vec::new();
        while let Some(name) = open.pop() {
            let Some(at) = asked_of(&name).or_else(|| witnessed(&name)) else {
                continue;
            };
            if met.contains(&at) || at >= self.asked.len() {
                continue;
            }
            met.push(at);
            if self.asked[at].free.is_empty() {
                found.push(at);
            }
            open.extend(names(&self.asked[at].body));
        }
        found.sort_unstable();
        found
    }

    /// What is asked of a witness: its truth, or its number.
    fn of(&mut self, at: usize, one: &Witness) -> String {
        let asked = self.asked[at].clone();
        self.given(&asked.body, asked.own, &|field| one.slot(field))
    }

    /// The number a witness counts for.
    fn worth(&mut self, at: usize, one: &Witness) -> String {
        let made = self.of(at, one);
        match self.asked[at].what {
            What::Sum => made,
            _ => format!("(ite {made} 1 0)"),
        }
    }

    /// What is true of everything asked of lists where `path` is taken to hold and `goal` is
    /// asked: what to declare, and what holds. Only so much is said, and what bears on the
    /// goal is said first.
    pub fn facts(mut self, path: &[&str], goal: &str) -> (Vec<String>, Vec<String>) {
        let told = self.tell(path, goal);
        (told.declared, told.held)
    }

    fn tell(&mut self, path: &[&str], goal: &str) -> Told {
        let mut told = Told::default();
        let asked = self.asked_in(&[goal]);
        let taken: Vec<usize> = self
            .asked_in(path)
            .into_iter()
            .filter(|at| !asked.contains(at))
            .collect();
        let mut together: Vec<usize> = Vec::new();
        // What each item adds to several numbers made of one list that are asked about at once,
        // as `at most nine for each` is, is one number more.
        {
            let mut sides = Vec::new();
            compared(goal, &mut sides);
            // What a state keeps and says is what its list comes to: `total === sum of lines`.
            let mut same: Vec<(String, String)> = Vec::new();
            for term in path {
                if let Some(["=", a, b]) = parts(term).as_deref()
                    && !a.starts_with('(')
                    && !asks(a)
                    && asks(b)
                {
                    same.push((a.to_string(), b.to_string()));
                }
            }
            for (a, b) in sides {
                let mut sums = Vec::new();
                if linear(&a, 1, &same, &mut sums).is_none() || linear(&b, -1, &same, &mut sums).is_none() {
                    continue;
                }
                sums.retain(|(_, times)| *times != 0);
                let Some((one, _)) = sums.first() else { continue };
                let base = self.asked[*one].base;
                if sums.len() < 2
                    || sums
                        .iter()
                        .any(|(at, _)| self.asked[*at].base != base || !self.asked[*at].free.is_empty())
                {
                    continue;
                }
                let own = self.bind();
                let mut each = Vec::new();
                let mut every = Vec::new();
                for (at, times) in &sums {
                    let asked = self.asked[*at].clone();
                    let body = self.given(&asked.body, asked.own, &|field| slot(own, field));
                    let body = match asked.what {
                        What::Sum => body,
                        _ => format!("(ite {body} 1 0)"),
                    };
                    each.push(format!("(* {} {body})", whole(*times)));
                    every.push(format!("(* {} {})", whole(*times), self.name(*at)));
                }
                let name = self.ask(What::Sum, base, own, format!("(+ {})", each.join(" ")));
                told.held.push(format!("(= {name} (+ {}))", every.join(" ")));
                if let Some(at) = asked_of(&name).filter(|at| !together.contains(at)) {
                    self.witnessed(at, &mut told);
                    together.push(at);
                }
            }
        }
        if asked.is_empty() && taken.is_empty() {
            return told;
        }
        for at in &asked {
            self.witnessed(*at, &mut told);
        }
        // An item the code has in hand, as what `find` gave, is one to look at first.
        let mut in_hand: Vec<usize> = Vec::new();
        for term in path.iter().chain([&goal]) {
            in_hand.extend(names(term).iter().filter_map(|name| witnessed(name)));
        }
        for at in &taken {
            if in_hand.contains(at) || path.contains(&self.name(*at).as_str()) {
                self.witnessed(*at, &mut told);
            }
        }
        let mut near: Vec<(usize, usize)> = Vec::new();
        for (place, a) in asked.iter().enumerate() {
            near.extend(asked[..place].iter().map(|b| (*a, *b)));
        }
        // The numbers taken to hold that are most like it: the same, before the step.
        for a in &asked {
            let mut like: Vec<(usize, usize)> = taken.iter().map(|b| (self.unlike(*a, *b), *b)).collect();
            like.sort_unstable();
            near.extend(
                like.iter()
                    .filter(|(_, b)| self.numbers(*a, *b))
                    .take(PARTNERS)
                    .map(|(_, b)| (*a, *b)),
            );
        }
        for (a, b) in near {
            self.apart(a, b, &mut told);
        }
        let mut first: Vec<usize> = asked.iter().chain(&taken).copied().collect();
        first.extend(together.iter().filter(|at| !asked.contains(at)));
        let first = first;
        let mut second: Vec<usize> = Vec::new();
        let met = told.there.len();
        self.about(0..met, &first, &mut second, &mut told);
        // One that is taken to be so of no item needs no witness: it says so of each there is.
        for at in &taken {
            let none = format!("(not {})", self.name(*at));
            let plain = path.iter().any(|term| *term == none);
            if told.named.contains(at) {
                continue;
            }
            if !plain && told.there.len() < WITNESSES {
                self.witnessed(*at, &mut told);
            } else {
                self.declare(*at, &mut told);
            }
        }
        let now = told.there.len();
        self.about(met..now, &first, &mut second, &mut told);
        let mut every = first.clone();
        every.extend(&second);
        let counts: Vec<usize> = asked
            .iter()
            .chain(&second)
            .chain(&taken)
            .copied()
            .filter(|at| self.asked[*at].what == What::Count)
            .take(COUNTS)
            .collect();
        let every_one = told.there.clone();
        for one in &every_one {
            for at in &every {
                self.told_of(*at, one, &mut told);
            }
        }
        // What asking that of the last of them named is counted, and is asked no further.
        let mut last: Vec<usize> = told
            .held
            .iter()
            .flat_map(|fact| names(fact))
            .filter_map(|name| asked_of(&name))
            .filter(|at| !told.named.contains(at))
            .collect();
        last.sort_unstable();
        last.dedup();
        for at in &last {
            self.declare(*at, &mut told);
        }
        let had = self.asked.len();
        for one in &every_one {
            for at in &last {
                let mark = told.held.len();
                self.told_of(*at, one, &mut told);
                // One that would name something more is not said.
                if self.asked.len() > had {
                    told.held.truncate(mark);
                    self.forget(had);
                }
            }
        }
        for (place, one) in every_one.iter().enumerate() {
            for other in &every_one[..place] {
                if one.base != other.base {
                    continue;
                }
                let both = format!("{} {}", one.there(), other.there());
                let (here, there) = (one.place(), other.place());
                let same: Vec<String> = (0..self.bases[one.base].slots.len())
                    .map(|at| format!("(= {} {})", one.slot(at), other.slot(at)))
                    .collect();
                told.held
                    .push(format!("(=> (and {both} (= {here} {there})) {})", all(&same)));
                for at in &counts {
                    if self.asked[*at].base != one.base {
                        continue;
                    }
                    let had = self.asked.len();
                    let (a, b) = (self.of(*at, one), self.of(*at, other));
                    if self.asked.len() > had {
                        self.forget(had);
                        continue;
                    }
                    told.held.push(format!(
                        "(=> (and {both} {a} {b} (not (= {here} {there}))) (>= {} 2))",
                        self.name(*at)
                    ));
                }
            }
        }
        // Whatever is named by now and was asked nothing of is named all the same.
        let mut left: Vec<usize> = Vec::new();
        for fact in &told.held {
            left.extend(names(fact).iter().filter_map(|name| asked_of(name)));
        }
        for at in left {
            self.declare(at, &mut told);
        }
        told
    }

    fn declare(&self, at: usize, told: &mut Told) {
        if told.named.contains(&at) {
            return;
        }
        told.named.push(at);
        let name = self.name(at);
        let sort = if self.asked[at].what == What::Any {
            "Bool"
        } else {
            "Int"
        };
        told.declared.push(format!("(declare-const {name} {sort})"));
        if self.asked[at].what == What::Count {
            told.held.push(format!("(>= {name} 0)"));
        }
    }

    /// One more item that could be there, with what the schema says of it if it is.
    fn meet(&mut self, one: &Witness, told: &mut Told) {
        if told.there.iter().any(|known| known.id == one.id) {
            return;
        }
        let base = self.bases[one.base].clone();
        for (at, sort) in base.slots.iter().enumerate() {
            told.declared
                .push(format!("(declare-const {} {sort})", one.slot(at)));
        }
        told.declared
            .push(format!("(declare-const {} Bool)", one.there()));
        told.declared.push(format!("(declare-const {} Int)", one.place()));
        let facts: Vec<String> = base
            .facts
            .iter()
            .map(|fact| self.given(fact, 0, &|field| one.slot(field)))
            .collect();
        if !facts.is_empty() {
            told.held.push(format!("(=> {} {})", one.there(), all(&facts)));
        }
        told.there.push(one.clone());
    }

    /// Where a question is so of any item, or adds up to anything, there is an item it is so of.
    fn witnessed(&mut self, at: usize, told: &mut Told) {
        self.declare(at, told);
        // Its fields may be named by what is asked, so the first is always there.
        let one = self.witness(at, 0);
        self.meet(&one, told);
        let (name, there, made) = (self.name(at), one.there(), self.of(at, &one));
        match self.asked[at].what {
            What::Any => told.held.push(format!("(=> {name} (and {there} {made}))")),
            What::Count => told.held.push(format!("(=> (> {name} 0) (and {there} {made}))")),
            What::Sum => {
                told.held
                    .push(format!("(=> (> {name} 0) (and {there} (> {made} 0)))"));
                told.held
                    .push(format!("(=> (< {name} 0) (and {there} (< {made} 0)))"));
                // And where an item is worth more than all of them, one is worth less than
                // nothing: where one is worth less, one is worth more.
                if told.there.len() + 1 < WITNESSES {
                    self.meet(&self.witness(at, 1), told);
                    self.meet(&self.witness(at, 2), told);
                }
            }
        }
    }

    /// What an item that is there says of a question: it is one it is so of, or it is not.
    fn told_of(&mut self, at: usize, one: &Witness, told: &mut Told) {
        if self.asked[at].base != one.base || told.said.contains(&(at, one.id.clone())) {
            return;
        }
        told.said.push((at, one.id.clone()));
        let (name, there, made) = (self.name(at), one.there(), self.of(at, one));
        match self.asked[at].what {
            What::Any => told.held.push(format!("(=> (and {there} {made}) {name})")),
            What::Count => told.held.push(format!("(=> (and {there} {made}) (>= {name} 1))")),
            What::Sum => {
                for (role, less) in [(1, "<"), (2, ">")] {
                    let other = self.witness(at, role);
                    if told.there.iter().any(|known| known.id == other.id) {
                        let worth = self.of(at, &other);
                        told.held.push(format!(
                            "(=> (and {there} ({less} {name} {made})) (and {} ({less} {worth} 0)))",
                            other.there()
                        ));
                    }
                }
            }
        }
    }

    /// Take back every question named since there were this many.
    fn forget(&mut self, had: usize) {
        self.asked.truncate(had);
        self.known.retain(|_, known| *known < had);
    }

    /// Whether these are two numbers made of one list.
    fn numbers(&self, a: usize, b: usize) -> bool {
        let (a, b) = (&self.asked[a], &self.asked[b]);
        a.what != What::Any && b.what != What::Any && a.base == b.base
    }

    /// How many names one of two questions has that the other has not.
    fn unlike(&self, a: usize, b: usize) -> usize {
        let said = |at: usize| names(&self.said(&self.asked[at].body, &mut vec![self.asked[at].own]));
        let (a, b) = (said(a), said(b));
        a.iter().filter(|name| !b.contains(name)).count() + b.iter().filter(|name| !a.contains(name)).count()
    }

    /// What is asked of a witness can be about that witness, as `how many others are like it`
    /// is: those are asked too, and what they are so of is one more witness.
    fn about(
        &mut self,
        of: std::ops::Range<usize>,
        first: &[usize],
        second: &mut Vec<usize>,
        told: &mut Told,
    ) {
        let of: Vec<Witness> = told.there[of].to_vec();
        for one in of {
            // One that only tells two numbers apart is asked what is asked already.
            if one.id.starts_with("d~") {
                continue;
            }
            let mut mine: Vec<usize> = Vec::new();
            for at in first {
                if self.asked[*at].base != one.base {
                    continue;
                }
                let made = self.of(*at, &one);
                for more in names(&made).iter().filter_map(|name| asked_of(name)) {
                    if !told.named.contains(&more) && !first.contains(&more) && !mine.contains(&more) {
                        mine.push(more);
                    }
                }
            }
            for at in &mine {
                if told.there.len() < WITNESSES {
                    self.witnessed(*at, told);
                }
            }
            for (place, a) in mine.iter().enumerate() {
                for b in &mine[..place] {
                    self.apart(*a, *b, told);
                }
            }
            second.extend(mine);
        }
    }

    /// Two numbers made of one list are the same, or differ at an item: at one alone, and
    /// then by what that one is worth to each, or at another too.
    fn apart(&mut self, a: usize, b: usize, told: &mut Told) {
        let near: Vec<Witness> = told
            .there
            .iter()
            .filter(|one| one.id.starts_with("m~"))
            .cloned()
            .collect();
        if !self.numbers(a, b) || told.there.len() + 2 > WITNESSES {
            return;
        }
        let made = |role: usize| Witness {
            id: format!("d~{a}~{b}~{role}"),
            base: self.asked[a].base,
        };
        let (one, two) = (made(0), made(1));
        self.meet(&one, told);
        self.meet(&two, told);
        let (x, y) = (self.name(a), self.name(b));
        let (p, q) = (self.worth(a, &one), self.worth(b, &one));
        let (r, s) = (self.worth(a, &two), self.worth(b, &two));
        for less in ["<", ">"] {
            told.held.push(format!(
                "(=> ({less} {x} {y}) (and {} ({less} {p} {q})))",
                one.there()
            ));
        }
        let two_differ = format!(
            "(and {} {} (not (= {p} {q})) (not (= {r} {s})) (not (= {} {})))",
            one.there(),
            two.there(),
            one.place(),
            two.place()
        );
        // An item that is worth another number to each, and not by all they differ by,
        // is not the only one.
        for item in near.iter().chain([&one]) {
            if item.base != one.base {
                continue;
            }
            let had = self.asked.len();
            let (p, q) = (self.worth(a, item), self.worth(b, item));
            if self.asked.len() > had {
                self.forget(had);
                continue;
            }
            told.held.push(format!(
                "(=> (and {} (not (= {p} {q})) (not (= (- {x} {y}) (- {p} {q})))) {two_differ})",
                item.there()
            ));
        }
    }
}

/// What is said to the solver so far.
#[derive(Default)]
struct Told {
    declared: Vec<String>,
    held: Vec<String>,
    named: Vec<usize>,
    there: Vec<Witness>,
    said: Vec<(usize, String)>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_step_adds_to_a_sum_is_read_off_it() {
        assert_eq!(added("acc", "acc").as_deref(), Some("0"));
        assert_eq!(added("(+ acc (* a b))", "acc").as_deref(), Some("(* a b)"));
        assert_eq!(added("(+ a acc)", "acc").as_deref(), Some("(+ a 0)"));
        assert_eq!(
            added("(ite (= k \"a b\") (+ acc x) acc)", "acc").as_deref(),
            Some("(ite (= k \"a b\") x 0)")
        );
        assert_eq!(added("(* acc 2)", "acc"), None);
        assert_eq!(added("(+ acc acc)", "acc"), None);
        assert_eq!(added("(ite (> acc 3) acc (+ acc 1))", "acc"), None);
    }

    #[test]
    fn a_truth_is_no_number_to_add_up() {
        let mut lists = Lists::default();
        let base = lists.list(Base {
            slots: vec!["Int"],
            facts: Vec::new(),
            kind: None,
        });
        let own = lists.bind();
        let some = lists.ask(What::Any, base, own, format!("(> {} 1)", slot(own, 0)));
        let other = lists.ask(What::Any, base, own, format!("(> {} 2)", slot(own, 0)));
        assert_eq!(linear(&some, 1, &[], &mut Vec::new()), None);
        let had = lists.asked.len();
        lists.tell(&[], &format!("(= {some} {other})"));
        assert_eq!(lists.asked.len(), had, "nothing is added up");
    }

    #[test]
    fn two_ways_are_told_apart_by_what_they_say() {
        assert!(never_both("(and (= k 0) (> x 1))", "(= k 1)"));
        assert!(never_both("(and a (not (= x \"a b\")))", "(= x \"a b\")"));
        assert!(!never_both("(= k 0)", "(= k 0)"));
        assert!(!never_both("(= k 0)", "(= j 1)"));
        assert!(!never_both("true", "(> x 1)"));
    }

    #[test]
    fn a_name_in_a_text_is_no_name() {
        assert!(!speaks("(= x \"s~0~0 \"\" s~0~0\")", "s~0~0"));
        assert!(speaks("(= x s~0~0)", "s~0~0"));
    }

    #[test]
    fn two_questions_that_say_the_same_are_one() {
        let mut lists = Lists::default();
        let base = lists.list(Base {
            slots: vec!["Int"],
            facts: Vec::new(),
            kind: None,
        });
        let (a, b) = (lists.bind(), lists.bind());
        let one = lists.ask(What::Any, base, a, format!("(> {} 0)", slot(a, 0)));
        let two = lists.ask(What::Any, base, b, format!("(> {} 0)", slot(b, 0)));
        assert_eq!(one, two);
        assert!(!lists.open(&one));
    }

    #[test]
    fn a_question_about_another_item_is_one_for_each() {
        let mut lists = Lists::default();
        let base = lists.list(Base {
            slots: vec!["String"],
            facts: Vec::new(),
            kind: None,
        });
        let (outer, inner) = (lists.bind(), lists.bind());
        let like = lists.ask(
            What::Count,
            base,
            inner,
            format!("(= {} {})", slot(inner, 0), slot(outer, 0)),
        );
        assert!(lists.open(&like));
        let twice = lists.ask(What::Any, base, outer, format!("(not (= {like} 1))"));
        assert!(!lists.open(&twice));
        let (x, y) = (
            lists.given(&like, outer, &|_| "x".to_string()),
            lists.given(&like, outer, &|_| "y".to_string()),
        );
        assert_ne!(x, y);
        assert_eq!(x, lists.given(&like, outer, &|_| "x".to_string()));
    }

    /// A number for each step, the same every run.
    struct Dice(u64);
    impl Dice {
        fn below(&mut self, of: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((self.0 >> 33) as usize) % of
        }
    }

    /// Something asked of the item bound by `own`, of the others where `deep`.
    fn body(lists: &mut Lists, dice: &mut Dice, base: usize, own: usize, deep: bool) -> String {
        let (key, n) = (slot(own, 0), slot(own, 1));
        let plain = match dice.below(6) {
            0 => format!("(= {key} \"a\")"),
            1 => format!("(not (= {key} \"b\"))"),
            2 => format!("(> {n} {})", dice.below(3)),
            3 => format!("(< {n} 0)"),
            4 => slot(own, 2),
            _ => format!("(or (= {key} \"a\") (= {n} 1))"),
        };
        if !deep || dice.below(2) == 0 {
            return plain;
        }
        let other = lists.bind();
        let same = format!("(= {} {key})", slot(other, 0));
        match dice.below(3) {
            0 => {
                let like = lists.ask(What::Count, base, other, same);
                format!("(not (= {like} 1))")
            }
            1 => {
                let inner = body(lists, dice, base, other, false);
                lists.ask(What::Any, base, other, format!("(and {same} {inner})"))
            }
            _ => {
                let sum = lists.ask(
                    What::Sum,
                    base,
                    other,
                    format!("(ite {same} {} 0)", slot(other, 1)),
                );
                format!("(> {sum} {n})")
            }
        }
    }

    /// Something said of these questions, each a truth or a number: any way terms are put
    /// together, whatever a rule would make of them.
    fn formula(dice: &mut Dice, names: &[(String, bool)], deep: usize) -> String {
        fn number(dice: &mut Dice, names: &[(String, bool)], deep: usize) -> String {
            let numbers: Vec<&String> = names
                .iter()
                .filter(|(_, truth)| !truth)
                .map(|(name, _)| name)
                .collect();
            if numbers.is_empty() || dice.below(5) == 0 {
                return whole(dice.below(7) as i64 - 3);
            }
            let one = numbers[dice.below(numbers.len())].clone();
            if deep == 0 {
                return one;
            }
            let other = number(dice, names, deep - 1);
            match dice.below(6) {
                0 => format!("(+ {one} {other})"),
                1 => format!("(- {one} {other})"),
                2 => format!("(* {} {other})", whole(dice.below(5) as i64 - 2)),
                3 => format!("(- {other})"),
                4 => format!("(ite {} {one} {other})", formula(dice, names, deep - 1)),
                _ => one,
            }
        }
        let truths: Vec<&String> = names
            .iter()
            .filter(|(_, truth)| *truth)
            .map(|(name, _)| name)
            .collect();
        if deep > 0 && dice.below(3) == 0 {
            let (a, b) = (formula(dice, names, deep - 1), formula(dice, names, deep - 1));
            return match dice.below(5) {
                0 => format!("(and {a} {b})"),
                1 => format!("(or {a} {b})"),
                2 => format!("(not {a})"),
                3 => format!("(=> {a} {b})"),
                // Two truths can be the same, as two numbers can.
                _ => format!("(= {a} {b})"),
            };
        }
        // As much is said of a truth as of a number: that it is so, or the same as another.
        if !truths.is_empty() && dice.below(names.len()) < truths.len() {
            let one = truths[dice.below(truths.len())].clone();
            return match dice.below(2) {
                0 => one,
                _ => format!("(= {one} {})", truths[dice.below(truths.len())]),
            };
        }
        let how = ["=", "<", "<=", ">", ">="][dice.below(5)];
        format!(
            "({how} {} {})",
            number(dice, names, deep),
            number(dice, names, deep)
        )
    }

    /// A term with everything it asks of a list worked out over these items.
    fn worked_out(lists: &Lists, term: &str, items: &[[String; 3]]) -> String {
        renamed(term, &mut |name| {
            let one = &lists.asked[asked_of(name)?];
            let each: Vec<String> = items
                .iter()
                .map(|item| {
                    // What is asked of it inside is asked of the same list: the item is put in
                    // once that is worked out too.
                    let inner = worked_out(lists, &one.body, items);
                    let made = renamed(&inner, &mut |name| {
                        let (bound, at) = slot_of(name)?;
                        (bound == one.own).then(|| item[at].clone())
                    });
                    match one.what {
                        What::Any | What::Sum => made,
                        What::Count => format!("(ite {made} 1 0)"),
                    }
                })
                .collect();
            Some(match one.what {
                What::Any => format!("(or false {})", each.join(" ")),
                _ => format!("(+ 0 {})", each.join(" ")),
            })
        })
    }

    /// What is said to the solver is so of every list there is. Here a list is written out, and
    /// everything asked of it is what it really comes to: were something said that is not so of
    /// it, no items could be found for the witnesses that agree with it.
    #[test]
    fn what_is_said_of_lists_is_so_of_each() {
        let mut script = String::new();
        let mut asked = Vec::new();
        for seed in 0..400u64 {
            let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
            let mut lists = Lists::default();
            let base = lists.list(Base {
                slots: vec!["String", "Int", "Bool"],
                facts: vec![format!("(<= (- 2) {} 3)", slot(0, 1))],
                kind: None,
            });
            let mut names = Vec::new();
            for _ in 0..2 + dice.below(3) {
                let own = lists.bind();
                let so = body(&mut lists, &mut dice, base, own, true);
                names.push(match dice.below(4) {
                    0 => (lists.ask(What::Any, base, own, so), true),
                    1 => (lists.ask(What::Count, base, own, so), false),
                    2 => (lists.ask(What::Sum, base, own, slot(own, 1)), false),
                    _ => (
                        lists.ask(What::Sum, base, own, format!("(ite {so} {} 0)", slot(own, 1))),
                        false,
                    ),
                });
            }
            let terms: Vec<String> = (0..2 + dice.below(3))
                .map(|_| formula(&mut dice, &names, 2))
                .collect();
            let (goal, path) = terms.split_last().unwrap();
            let path: Vec<&str> = path.iter().map(String::as_str).collect();
            let told = lists.tell(&path, goal);
            if told.there.is_empty() {
                continue;
            }
            let items: Vec<[String; 3]> = (0..dice.below(4))
                .map(|_| {
                    [
                        ["\"a\"", "\"b\"", "\"c\""][dice.below(3)].to_string(),
                        whole(dice.below(6) as i64 - 2),
                        (dice.below(2) == 0).to_string(),
                    ]
                })
                .collect();
            script.push_str("(push)\n");
            for line in &told.declared {
                script.push_str(&format!("{line}\n"));
            }
            for one in &told.there {
                let is: Vec<String> = items
                    .iter()
                    .enumerate()
                    .map(|(at, item)| {
                        let same: Vec<String> = (0..3)
                            .map(|field| format!("(= {} {})", one.slot(field), item[field]))
                            .collect();
                        format!("(and (= {} {at}) {})", one.place(), same.join(" "))
                    })
                    .collect();
                script.push_str(&format!(
                    "(assert (=> {} (or false {})))\n",
                    one.there(),
                    is.join(" ")
                ));
            }
            for at in &told.named {
                let name = lists.name(*at);
                script.push_str(&format!(
                    "(assert (= {name} {}))\n",
                    worked_out(&lists, &name, &items)
                ));
            }
            for fact in &told.held {
                script.push_str(&format!("(assert {fact})\n"));
            }
            // Read too, and not said: these may well not be so of this list.
            for term in &terms {
                script.push_str(&format!("(assert (or true {term}))\n"));
            }
            script.push_str("(check-sat)\n(pop)\n");
            asked.push((seed, items));
        }
        let said = crate::prove::solved("z3", script).expect("the solver runs");
        let said: Vec<&str> = said.lines().collect();
        assert_eq!(
            said.len(),
            asked.len(),
            "one answer each: {:?}",
            said.iter().find(|line| line.starts_with("(error"))
        );
        let wrong: Vec<_> = asked
            .iter()
            .zip(&said)
            .filter(|(_, said)| **said != "sat")
            .collect();
        assert!(
            wrong.is_empty(),
            "{} of {} are said what is not so of them: {:?}",
            wrong.len(),
            asked.len(),
            &wrong[..wrong.len().min(3)]
        );
    }

    /// Two things said of an item that are taken never to be so at once are so of no item at
    /// once: what is kept by both is counted once for it.
    #[test]
    fn what_is_never_both_is_so_of_no_item() {
        let mut script = String::from(
            "(declare-const s~1~0 String)\n(declare-const s~1~1 Int)\n(declare-const s~1~2 Bool)\n",
        );
        let mut taken = 0;
        for seed in 0..4_000u64 {
            let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
            let mut lists = Lists::default();
            let mut kept = || {
                let mut all_of: Vec<String> = Vec::new();
                for _ in 0..1 + dice.below(3) {
                    let so = match dice.below(3) {
                        0 => format!("(= {} {})", slot(1, 1), dice.below(3)),
                        _ => body(&mut lists, &mut dice, 0, 1, false),
                    };
                    all_of.push(if dice.below(2) == 0 {
                        so
                    } else {
                        format!("(not {so})")
                    });
                }
                all(&all_of)
            };
            let (a, b) = (kept(), kept());
            if never_both(&a, &b) {
                taken += 1;
                script.push_str(&format!(
                    "(push)\n(assert {a})\n(assert {b})\n(check-sat)\n(pop)\n"
                ));
            }
        }
        assert!(taken > 200, "{taken} are told apart");
        let said = crate::prove::solved("z3", script).expect("the solver runs");
        assert_eq!(
            said.lines().filter(|line| *line == "unsat").count(),
            taken,
            "{said:.400}"
        );
    }
}
