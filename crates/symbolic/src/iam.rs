//! Whether two AWS IAM policies decide every request the same.
//!
//! A policy decides a request one of three ways: it denies it, where a `Deny` statement
//! matches; it allows it, where none does and an `Allow` statement matches; or it says
//! nothing. Two policies are the same where no request is decided differently. All three
//! are told apart, and not only what is allowed, because a role has several policies and
//! a `Deny` in one takes away what another allows.
//!
//! A request is an action, a resource, and whatever the conditions read. Actions and
//! resources are matched by patterns of `*` and `?`, which are regular languages, so what
//! is asked can be decided, and is, with no solver: every pattern of every statement of
//! both policies is run as one automaton, and each state it can end in is one kind of
//! string, told from the others by which patterns match it. One of each kind is all that
//! need be tried. (AWS's own checker came to the same: SMT string solvers do not always
//! answer a question that is only about patterns, and an automaton always does. See
//! Backes et al., "Semantic-based Automated Reasoning for AWS Access Policies using
//! SMT", FMCAD 2018.)
//!
//! What is not a pattern is not interpreted. A statement's condition, its principal, and
//! anything else it carries is taken as one fact that a request either meets or does
//! not, and two statements share a fact only where they write it the same. A pattern
//! with a policy variable in it (`${aws:username}`) is taken as a set of strings nothing
//! is known of. The policies are then compared for every way those facts could fall, so
//! `equivalent` holds whatever they mean. `different` is weaker: the request it names is
//! decided differently by the two as they are read here, which two conditions written
//! differently but meaning the same would also give.

use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

/// The most states the automaton of one side of a request is let reach.
const MOST_STATES: usize = 400_000;
/// The most pairs of an action's kind and a resource's kind that are compared.
const MOST_PAIRS: usize = 60_000_000;
/// The most patterns with a policy variable in them, among actions or among resources:
/// each one doubles the kinds of string there are.
const MOST_UNREAD: usize = 6;

/// What the engine prints for an `iam` request.
pub fn report(request: &Value) -> Value {
    let (Some(left), Some(right)) = (request.get("left"), request.get("right")) else {
        return json!({ "verdict": "unknown", "reason": "an iam request names a left and a right policy" });
    };
    match compare(left, right) {
        Verdict::Equivalent => json!({ "verdict": "equivalent" }),
        Verdict::Different(witness) => {
            // The request is read again the plain way, statement by statement, which shares
            // nothing with how it was found: the two readings must say the same of it.
            let taken = (
                witness.action_matches.as_slice(),
                witness.resource_matches.as_slice(),
            );
            let read = |policy| decide(policy, &witness.action, &witness.resource, taken, &witness.holds);
            if (read(left), read(right)) != (Ok(witness.left), Ok(witness.right)) {
                return json!({ "verdict": "unknown", "reason": "the two ways of reading a request disagree" });
            }
            json!({ "verdict": "different", "witness": witness.json() })
        }
        Verdict::Unknown(reason) => json!({ "verdict": "unknown", "reason": reason }),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// No request is decided differently.
    Equivalent,
    /// A request the two decide differently.
    Different(Witness),
    /// Something in a policy is not read here, or it is too large to decide.
    Unknown(String),
}

/// How a policy decides a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// No statement matches.
    Silent,
    Allow,
    Deny,
}

impl Outcome {
    fn name(self) -> &'static str {
        match self {
            Outcome::Silent => "silent",
            Outcome::Allow => "allow",
            Outcome::Deny => "deny",
        }
    }
}

/// A request two policies decide differently.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Witness {
    /// The action asked for.
    pub action: String,
    pub resource: String,
    /// The patterns with a policy variable in them that the action is taken to match: it
    /// is taken to match no other of them.
    pub action_matches: Vec<String>,
    pub resource_matches: Vec<String>,
    /// The conditions the request meets, each as its statement writes it. It meets no other.
    pub holds: Vec<String>,
    pub left: Outcome,
    pub right: Outcome,
}

impl Witness {
    fn json(&self) -> Value {
        json!({
            "action": self.action,
            "resource": self.resource,
            "actionMatches": self.action_matches,
            "resourceMatches": self.resource_matches,
            "holds": self.holds,
            "left": self.left.name(),
            "right": self.right.name(),
        })
    }
}

// ---------------------------------------------------------------------------------------
// Reading a policy
// ---------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Effect {
    Allow,
    Deny,
}

/// One side of a statement: the patterns it lists, and whether it is the ones listed or
/// every one but them (`NotAction`, `NotResource`).
#[derive(Debug, Clone)]
struct Side {
    patterns: Vec<String>,
    negated: bool,
}

#[derive(Debug, Clone)]
struct Statement {
    effect: Effect,
    actions: Side,
    resources: Side,
    /// Everything else it says, written one way: `None` where it says nothing else.
    fact: Option<String>,
}

/// A value written one way, whatever order its fields were given in.
fn canonical(value: &Value) -> Value {
    match value {
        Value::Object(fields) => {
            let mut keys: Vec<&String> = fields.keys().collect();
            keys.sort();
            let mut sorted = Map::new();
            for key in keys {
                sorted.insert(key.clone(), canonical(&fields[key]));
            }
            Value::Object(sorted)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
        other => other.clone(),
    }
}

fn side(statement: &Map<String, Value>, named: &str, at: usize) -> Result<Side, String> {
    let negated_name = format!("Not{named}");
    let (value, negated) = match (statement.get(named), statement.get(&negated_name)) {
        (Some(value), None) => (value, false),
        (None, Some(value)) => (value, true),
        (Some(_), Some(_)) => {
            return Err(format!("statement {at} has both {named} and {negated_name}"));
        }
        (None, None) => return Err(format!("statement {at} has no {named}")),
    };
    let patterns = match value {
        Value::String(one) => vec![one.clone()],
        Value::Array(many) if !many.is_empty() => many
            .iter()
            .map(|item| item.as_str().map(str::to_string))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| format!("statement {at} lists a {named} that is not a string"))?,
        _ => {
            return Err(format!(
                "statement {at} has a {named} that is not a string or a list of them"
            ));
        }
    };
    Ok(Side { patterns, negated })
}

fn statements(policy: &Value) -> Result<Vec<Statement>, String> {
    let listed = match policy {
        Value::Array(_) => policy,
        Value::Object(document) => {
            if let Some(other) = document
                .keys()
                .find(|key| !matches!(key.as_str(), "Version" | "Id" | "Statement"))
            {
                return Err(format!("a policy has a field that is not read: {other}"));
            }
            document.get("Statement").ok_or("a policy has no Statement")?
        }
        _ => return Err("a policy is a document or a list of statements".to_string()),
    };
    let listed: Vec<&Value> = match listed {
        Value::Array(many) => many.iter().collect(),
        one => vec![one],
    };
    let mut read = Vec::with_capacity(listed.len());
    for (at, statement) in listed.into_iter().enumerate() {
        let Value::Object(statement) = statement else {
            return Err(format!("statement {at} is not an object"));
        };
        let effect = match statement.get("Effect").and_then(Value::as_str) {
            Some("Allow") => Effect::Allow,
            Some("Deny") => Effect::Deny,
            _ => return Err(format!("statement {at} has an Effect that is not Allow or Deny")),
        };
        let mut actions = side(statement, "Action", at)?;
        let resources = side(statement, "Resource", at)?;
        // An action is matched whatever its case.
        for pattern in &mut actions.patterns {
            if !pattern.is_ascii() {
                return Err(format!("statement {at} has an action that is not ASCII"));
            }
            pattern.make_ascii_lowercase();
        }
        let mut rest = Map::new();
        for (key, value) in statement {
            if !matches!(
                key.as_str(),
                "Sid" | "Effect" | "Action" | "NotAction" | "Resource" | "NotResource"
            ) {
                rest.insert(key.clone(), value.clone());
            }
        }
        let fact = (!rest.is_empty()).then(|| canonical(&Value::Object(rest)).to_string());
        read.push(Statement {
            effect,
            actions,
            resources,
            fact,
        });
    }
    Ok(read)
}

// ---------------------------------------------------------------------------------------
// Patterns as one automaton
// ---------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Token {
    Is(char),
    /// `?`: any one character.
    One,
    /// `*`: any characters, or none.
    Many,
}

fn tokens(pattern: &str) -> Vec<Token> {
    let mut read = Vec::with_capacity(pattern.len());
    for character in pattern.chars() {
        let token = match character {
            '*' => Token::Many,
            '?' => Token::One,
            other => Token::Is(other),
        };
        if token == Token::Many && read.last() == Some(&Token::Many) {
            continue;
        }
        read.push(token);
    }
    read
}

/// A policy variable is filled in from the request, so what the pattern matches is not known.
fn unread(pattern: &str) -> bool {
    pattern.contains('$')
}

/// One kind of string: the patterns it matches, and one string of that kind.
struct Kind {
    /// The patterns matched, by their place among the ones read, in order.
    matched: Vec<u32>,
    example: String,
}

/// Every kind of string there is, told apart by which of `patterns` match it.
///
/// Each pattern is a row of places, one before each of its tokens and one after the last.
/// A string is somewhere in every pattern at once, and where it ends says which it matched.
fn kinds(patterns: &[&str]) -> Result<Vec<Kind>, String> {
    let read: Vec<Vec<Token>> = patterns.iter().map(|pattern| tokens(pattern)).collect();
    // A place is numbered across all patterns: `first[p] + at`.
    let mut first = Vec::with_capacity(read.len());
    let mut pattern_of = Vec::new();
    for (pattern, tokens) in read.iter().enumerate() {
        first.push(pattern_of.len() as u32);
        pattern_of.extend(std::iter::repeat_n(pattern as u32, tokens.len() + 1));
    }
    let token_at = |place: u32| -> Option<Token> {
        let pattern = pattern_of[place as usize] as usize;
        read[pattern].get((place - first[pattern]) as usize).copied()
    };
    // Before a `*`, a string is also past it.
    let close = |places: &mut Vec<u32>| {
        let mut at = 0;
        while at < places.len() {
            if token_at(places[at]) == Some(Token::Many) {
                places.push(places[at] + 1);
            }
            at += 1;
        }
        places.sort_unstable();
        places.dedup();
    };
    // A character no pattern names stands for every one that none does. `?` counts one
    // character, and whether that is a byte, a UTF-16 unit or a code point is not said by
    // IAM: the three agree where every named character is ASCII, and where there is no `?`.
    let named: FxHashSet<char> = read
        .iter()
        .flatten()
        .filter_map(|token| {
            if let Token::Is(character) = token {
                Some(*character)
            } else {
                None
            }
        })
        .collect();
    if named.iter().any(|character| !character.is_ascii())
        && read.iter().flatten().any(|token| *token == Token::One)
    {
        return Err("a pattern has `?` and another a character that is not ASCII".to_string());
    }
    let other = ('a'..='z')
        .chain('0'..='9')
        .chain("-_.~!@#%^&()+=".chars())
        .chain('\u{100}'..='\u{2ff}')
        .find(|candidate| !named.contains(candidate))
        .ok_or("no character is left to stand for the ones no pattern names")?;

    let mut start: Vec<u32> = first.clone();
    close(&mut start);
    let mut states: Vec<Vec<u32>> = vec![start.clone()];
    // How each state was first reached: the one before it, and the character read.
    let mut reached: Vec<Option<(u32, char)>> = vec![None];
    let mut seen: FxHashMap<Vec<u32>, u32> = FxHashMap::default();
    seen.insert(start, 0);
    let mut at = 0;
    while at < states.len() {
        let places = states[at].clone();
        // The characters some pattern expects here: any other reads as `other` does.
        let mut expected: Vec<char> = places
            .iter()
            .filter_map(|place| {
                if let Some(Token::Is(character)) = token_at(*place) {
                    Some(character)
                } else {
                    None
                }
            })
            .collect();
        expected.sort_unstable();
        expected.dedup();
        for (character, is_named) in expected.into_iter().map(|c| (c, true)).chain([(other, false)]) {
            let mut next: Vec<u32> = places
                .iter()
                .filter_map(|place| match token_at(*place)? {
                    Token::Is(expects) => (is_named && expects == character).then_some(place + 1),
                    Token::One => Some(place + 1),
                    Token::Many => Some(*place),
                })
                .collect();
            close(&mut next);
            if !seen.contains_key(&next) {
                if states.len() >= MOST_STATES {
                    return Err(format!("the patterns reach more than {MOST_STATES} states"));
                }
                seen.insert(next.clone(), states.len() as u32);
                states.push(next);
                reached.push(Some((at as u32, character)));
            }
        }
        at += 1;
    }

    let mut found: FxHashMap<Vec<u32>, usize> = FxHashMap::default();
    let mut kinds = Vec::new();
    for (state, places) in states.iter().enumerate() {
        let matched: Vec<u32> = places
            .iter()
            .filter(|place| token_at(**place).is_none())
            .map(|place| pattern_of[*place as usize])
            .collect();
        if found.contains_key(&matched) {
            continue;
        }
        let mut example = Vec::new();
        let mut back = state;
        while let Some((before, character)) = reached[back] {
            example.push(character);
            back = before as usize;
        }
        found.insert(matched.clone(), kinds.len());
        kinds.push(Kind {
            matched,
            example: example.into_iter().rev().collect(),
        });
    }
    Ok(kinds)
}

// ---------------------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------------------

/// A set of statements, of both policies: the left's first.
type Bits = Vec<u64>;

fn set(bits: &mut Bits, at: usize) {
    bits[at / 64] |= 1 << (at % 64);
}

/// One kind of action, or of resource: the statements it is matched by.
struct Class {
    statements: Bits,
    example: String,
    /// The patterns with a policy variable in them it is taken to match.
    taken: Vec<String>,
}

/// Every kind of string one side of a request can be, as the statements it is matched by.
fn classes(statements: &[Statement], side: impl Fn(&Statement) -> &Side) -> Result<Vec<Class>, String> {
    let mut known: Vec<&str> = Vec::new();
    let mut unknown: Vec<&str> = Vec::new();
    let mut place: FxHashMap<&str, (bool, u32)> = FxHashMap::default();
    for statement in statements {
        for pattern in &side(statement).patterns {
            if place.contains_key(pattern.as_str()) {
                continue;
            }
            let list = if unread(pattern) { &mut unknown } else { &mut known };
            place.insert(pattern, (unread(pattern), list.len() as u32));
            list.push(pattern);
        }
    }
    if unknown.len() > MOST_UNREAD {
        return Err(format!(
            "more than {MOST_UNREAD} patterns have a policy variable in them"
        ));
    }
    // The statements each pattern is listed by.
    let mut lists_known: Vec<Vec<u32>> = vec![Vec::new(); known.len()];
    let mut lists_unknown: Vec<Vec<u32>> = vec![Vec::new(); unknown.len()];
    let mut negated = Vec::new();
    for (at, statement) in statements.iter().enumerate() {
        for pattern in &side(statement).patterns {
            let (is_unknown, index) = place[pattern.as_str()];
            let lists = if is_unknown {
                &mut lists_unknown
            } else {
                &mut lists_known
            };
            lists[index as usize].push(at as u32);
        }
        if side(statement).negated {
            negated.push(at);
        }
    }
    let words = statements.len().div_ceil(64);
    let mut seen: FxHashSet<Bits> = FxHashSet::default();
    let mut classes = Vec::new();
    for kind in kinds(&known)? {
        // A pattern with a variable in it may match this kind of string or not, each on its own.
        for chosen in 0u32..(1 << unknown.len()) {
            let mut bits: Bits = vec![0; words];
            for pattern in &kind.matched {
                for statement in &lists_known[*pattern as usize] {
                    set(&mut bits, *statement as usize);
                }
            }
            let mut taken = Vec::new();
            for (index, pattern) in unknown.iter().enumerate() {
                if chosen & (1 << index) != 0 {
                    taken.push(pattern.to_string());
                    for statement in &lists_unknown[index] {
                        set(&mut bits, *statement as usize);
                    }
                }
            }
            for statement in &negated {
                bits[statement / 64] ^= 1 << (statement % 64);
            }
            if seen.insert(bits.clone()) {
                classes.push(Class {
                    statements: bits,
                    example: kind.example.clone(),
                    taken,
                });
            }
        }
    }
    Ok(classes)
}

/// How one policy decides a request that the statements in `hit` match, as the facts it
/// would deny on, and the ones it would allow on. `None` among them is a statement with
/// no condition: it holds of every request.
#[derive(Default)]
struct Decided {
    deny_always: bool,
    deny: BTreeSet<u32>,
    allow_always: bool,
    allow: BTreeSet<u32>,
}

impl Decided {
    fn outcome(&self, holds: Option<u32>) -> Outcome {
        if self.deny_always || holds.is_some_and(|fact| self.deny.contains(&fact)) {
            Outcome::Deny
        } else if self.allow_always || holds.is_some_and(|fact| self.allow.contains(&fact)) {
            Outcome::Allow
        } else {
            Outcome::Silent
        }
    }
}

/// Whether two policies decide every request the same.
pub fn compare(left: &Value, right: &Value) -> Verdict {
    let (left, right) = match (statements(left), statements(right)) {
        (Ok(left), Ok(right)) => (left, right),
        (Err(reason), _) | (_, Err(reason)) => return Verdict::Unknown(reason),
    };
    let lefts = left.len();
    let all: Vec<Statement> = left.into_iter().chain(right).collect();
    let mut facts: Vec<&str> = Vec::new();
    let mut fact_of: FxHashMap<&str, u32> = FxHashMap::default();
    let fact_at: Vec<Option<u32>> = all
        .iter()
        .map(|statement| {
            statement.fact.as_deref().map(|fact| {
                *fact_of.entry(fact).or_insert_with(|| {
                    facts.push(fact);
                    facts.len() as u32 - 1
                })
            })
        })
        .collect();
    let (actions, resources) = match (
        classes(&all, |statement| &statement.actions),
        classes(&all, |statement| &statement.resources),
    ) {
        (Ok(actions), Ok(resources)) => (actions, resources),
        (Err(reason), _) | (_, Err(reason)) => return Verdict::Unknown(reason),
    };
    if actions.len().saturating_mul(resources.len()) > MOST_PAIRS {
        return Verdict::Unknown(format!(
            "{} kinds of action by {} kinds of resource is more than is compared",
            actions.len(),
            resources.len()
        ));
    }
    for action in &actions {
        if action.statements.iter().all(|word| *word == 0) {
            continue;
        }
        for resource in &resources {
            let mut decided = [Decided::default(), Decided::default()];
            let mut any = false;
            for (word, (a, r)) in action.statements.iter().zip(&resource.statements).enumerate() {
                let mut hit = a & r;
                while hit != 0 {
                    let at = word * 64 + hit.trailing_zeros() as usize;
                    hit &= hit - 1;
                    any = true;
                    let policy = &mut decided[usize::from(at >= lefts)];
                    match (all[at].effect, fact_at[at]) {
                        (Effect::Deny, None) => policy.deny_always = true,
                        (Effect::Deny, Some(fact)) => {
                            policy.deny.insert(fact);
                        }
                        (Effect::Allow, None) => policy.allow_always = true,
                        (Effect::Allow, Some(fact)) => {
                            policy.allow.insert(fact);
                        }
                    }
                }
            }
            if !any {
                continue;
            }
            // Each fact only ever adds a deny or an allow, and a deny outranks an allow, so
            // two policies that agree where no fact holds and where each one alone does
            // agree however many hold: `propositions_are_settled_one_fact_at_a_time` tries it.
            let [one, two] = &decided;
            let tried = std::iter::once(None).chain(
                one.deny
                    .iter()
                    .chain(&one.allow)
                    .chain(&two.deny)
                    .chain(&two.allow)
                    .map(|fact| Some(*fact)),
            );
            for holds in tried {
                let (was, is) = (one.outcome(holds), two.outcome(holds));
                if was != is {
                    return Verdict::Different(Witness {
                        action: action.example.clone(),
                        resource: resource.example.clone(),
                        action_matches: action.taken.clone(),
                        resource_matches: resource.taken.clone(),
                        holds: holds
                            .map(|fact| facts[fact as usize].to_string())
                            .into_iter()
                            .collect(),
                        left: was,
                        right: is,
                    });
                }
            }
        }
    }
    Verdict::Equivalent
}

// ---------------------------------------------------------------------------------------
// Deciding one request, the plain way
// ---------------------------------------------------------------------------------------

/// Whether a pattern of `*` and `?` matches a string: read character by character, going
/// back to the last `*` where it stops matching. It shares nothing with the automaton
/// above, which is what makes it worth checking against.
pub fn matches(pattern: &str, string: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let string: Vec<char> = string.chars().collect();
    let (mut p, mut s) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while s < string.len() {
        if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, s));
            p += 1;
        } else if p < pattern.len() && (pattern[p] == '?' || pattern[p] == string[s]) {
            p += 1;
            s += 1;
        } else if let Some((star_p, star_s)) = star {
            p = star_p + 1;
            s = star_s + 1;
            star = Some((star_p, star_s + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|character| *character == '*')
}

/// How a policy decides one request, read statement by statement. A pattern with a policy
/// variable in it matches where it is in `taken`; a fact holds where it is in `holds`.
pub fn decide(
    policy: &Value,
    action: &str,
    resource: &str,
    taken: (&[String], &[String]),
    holds: &[String],
) -> Result<Outcome, String> {
    Ok(decide_read(&statements(policy)?, action, resource, taken, holds))
}

fn decide_read(
    statements: &[Statement],
    action: &str,
    resource: &str,
    taken: (&[String], &[String]),
    holds: &[String],
) -> Outcome {
    let action = action.to_ascii_lowercase();
    let on = |side: &Side, string: &str, taken: &[String]| {
        let listed = side.patterns.iter().any(|pattern| {
            if unread(pattern) {
                taken.contains(pattern)
            } else {
                matches(pattern, string)
            }
        });
        listed != side.negated
    };
    let mut outcome = Outcome::Silent;
    for statement in statements {
        if on(&statement.actions, &action, taken.0)
            && on(&statement.resources, resource, taken.1)
            && statement.fact.as_ref().is_none_or(|fact| holds.contains(fact))
        {
            match statement.effect {
                Effect::Deny => return Outcome::Deny,
                Effect::Allow => outcome = Outcome::Allow,
            }
        }
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allow(actions: &[&str], resources: &[&str]) -> Value {
        json!({ "Effect": "Allow", "Action": actions, "Resource": resources })
    }

    fn deny(actions: &[&str], resources: &[&str]) -> Value {
        json!({ "Effect": "Deny", "Action": actions, "Resource": resources })
    }

    fn same(left: Value, right: Value) {
        assert_eq!(compare(&left, &right), Verdict::Equivalent, "{left} and {right}");
        assert_eq!(compare(&right, &left), Verdict::Equivalent, "{right} and {left}");
    }

    /// The two differ, and the request named is one the plain reading decides as said.
    fn differ(left: Value, right: Value) -> Witness {
        let Verdict::Different(witness) = compare(&left, &right) else {
            panic!(
                "{left} and {right} are told apart by nothing: {:?}",
                compare(&left, &right)
            );
        };
        let taken = (
            witness.action_matches.as_slice(),
            witness.resource_matches.as_slice(),
        );
        assert_eq!(
            decide(&left, &witness.action, &witness.resource, taken, &witness.holds),
            Ok(witness.left),
            "{witness:?}"
        );
        assert_eq!(
            decide(&right, &witness.action, &witness.resource, taken, &witness.holds),
            Ok(witness.right),
            "{witness:?}"
        );
        assert_ne!(witness.left, witness.right);
        witness
    }

    #[test]
    fn statements_in_another_order_with_other_names_are_the_same_policy() {
        same(
            json!({ "Version": "2012-10-17", "Statement": [
                { "Sid": "A", "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::a/*" },
                { "Sid": "B", "Effect": "Deny", "Action": ["s3:*"], "Resource": ["arn:aws:s3:::a/secret"] },
            ] }),
            json!([
                deny(&["s3:*"], &["arn:aws:s3:::a/secret"]),
                allow(&["s3:GetObject"], &["arn:aws:s3:::a/*"]),
            ]),
        );
    }

    #[test]
    fn statements_merged_on_a_shared_side_are_the_same_policy() {
        same(
            json!([
                allow(&["a:x"], &["r1"]),
                allow(&["a:x"], &["r2"]),
                allow(&["a:y"], &["r1", "r2"])
            ]),
            json!([allow(&["a:x", "a:y"], &["r1", "r2"])]),
        );
    }

    #[test]
    fn a_merge_that_grants_a_pair_nobody_asked_for_is_told_apart() {
        let witness = differ(
            json!([allow(&["a:x"], &["r1"]), allow(&["a:y"], &["r2"])]),
            json!([allow(&["a:x", "a:y"], &["r1", "r2"])]),
        );
        assert_eq!((witness.left, witness.right), (Outcome::Silent, Outcome::Allow));
    }

    #[test]
    fn a_grant_a_wildcard_already_gives_can_be_left_out() {
        same(
            json!([allow(
                &["s3:Get*", "s3:GetObject"],
                &["arn:aws:s3:::b/*", "arn:aws:s3:::b/k"]
            )]),
            json!([allow(&["s3:Get*"], &["arn:aws:s3:::b/*"])]),
        );
        differ(
            json!([allow(&["s3:Get*", "s3:PutObject"], &["*"])]),
            json!([allow(&["s3:Get*"], &["*"])]),
        );
    }

    #[test]
    fn patterns_a_string_solver_does_not_settle_are_settled() {
        // The pair the Zelkova paper gives as one z3 and cvc4 did not answer.
        same(
            json!([allow(&["a"], &["ab*b*b*b", "a*b*b*b"])]),
            json!([allow(&["a"], &["a*b*b*b"])]),
        );
        let witness = differ(
            json!([allow(&["a"], &["a*b*b*b"])]),
            json!([allow(&["a"], &["ab*b*b*b"])]),
        );
        assert_eq!(witness.resource, "abbb");
        same(
            json!([allow(&["a"], &["*a*", "*b*"])]),
            json!([allow(&["a"], &["*b*", "*a*", "ab"])]),
        );
        same(json!([allow(&["a"], &["?*"])]), json!([allow(&["a"], &["*?"])]));
        differ(json!([allow(&["a"], &["?*"])]), json!([allow(&["a"], &["*"])]));
        differ(json!([allow(&["a"], &["a?c"])]), json!([allow(&["a"], &["a*c"])]));
        same(
            json!([allow(&["a"], &["a**c"])]),
            json!([allow(&["a"], &["a*c"])]),
        );
    }

    #[test]
    fn an_action_is_read_whatever_its_case_and_a_resource_is_not() {
        same(
            json!([allow(&["S3:getobject"], &["r"])]),
            json!([allow(&["s3:GetObject"], &["r"])]),
        );
        differ(json!([allow(&["a"], &["R"])]), json!([allow(&["a"], &["r"])]));
    }

    #[test]
    fn a_deny_that_takes_nothing_away_is_still_a_deny() {
        // What is allowed is the same: what another policy of the role allows is not.
        let witness = differ(
            json!([allow(&["a:x"], &["r"]), deny(&["a:y"], &["r"])]),
            json!([allow(&["a:x"], &["r"])]),
        );
        assert_eq!((witness.left, witness.right), (Outcome::Deny, Outcome::Silent));
        same(
            json!([
                allow(&["a:*"], &["r"]),
                deny(&["a:y"], &["r"]),
                deny(&["a:y"], &["r"])
            ]),
            json!([deny(&["a:y"], &["r"]), allow(&["a:*"], &["r"])]),
        );
    }

    #[test]
    fn every_action_but_some_is_read_as_that() {
        same(
            json!([{ "Effect": "Allow", "NotAction": ["a:x"], "Resource": "*" }, allow(&["a:x"], &["*"])]),
            json!([allow(&["*"], &["*"])]),
        );
        differ(
            json!([{ "Effect": "Allow", "NotAction": ["a:x"], "Resource": "*" }]),
            json!([allow(&["*"], &["*"])]),
        );
        same(
            json!([{ "Effect": "Deny", "Action": "*", "NotResource": ["r1", "r2"] }]),
            json!([{ "Effect": "Deny", "Action": "*", "NotResource": ["r2", "r1", "r1"] }]),
        );
    }

    #[test]
    fn a_condition_is_kept_to_the_statements_that_write_it() {
        let when = |value: &str, resources: &[&str]| {
            json!({ "Effect": "Allow", "Action": "a:x", "Resource": resources,
                "Condition": { "StringEquals": { "aws:RequestedRegion": value } } })
        };
        same(
            json!([when("us", &["r1"]), when("us", &["r2"])]),
            json!([when("us", &["r1", "r2"])]),
        );
        let witness = differ(
            json!([when("us", &["r1"]), when("eu", &["r2"])]),
            json!([when("us", &["r1", "r2"])]),
        );
        assert_eq!(witness.holds.len(), 1);
        differ(json!([when("us", &["r1"])]), json!([allow(&["a:x"], &["r1"])]));
        // Where a statement with none gives the same, one with a condition adds nothing.
        same(
            json!([when("us", &["r1"]), allow(&["a:x"], &["r1"])]),
            json!([allow(&["a:x"], &["r1"])]),
        );
        // Fields written in another order are the same condition.
        same(
            json!([{ "Effect": "Allow", "Action": "a", "Resource": "r", "Condition": { "A": { "k": "1" }, "B": { "k": "2" } } }]),
            json!([{ "Condition": { "B": { "k": "2" }, "A": { "k": "1" } }, "Resource": "r", "Action": "a", "Effect": "Allow" }]),
        );
    }

    #[test]
    fn a_pattern_with_a_policy_variable_is_a_set_nothing_is_known_of() {
        let home = "arn:aws:s3:::b/${aws:username}/*";
        same(
            json!([allow(&["a"], &[home]), allow(&["b"], &[home])]),
            json!([allow(&["a", "b"], &[home])]),
        );
        // It may be a string another pattern names, so a deny on it is not nothing.
        differ(
            json!([allow(&["a"], &["x"]), deny(&["a"], &[home])]),
            json!([allow(&["a"], &["x"])]),
        );
        // And it is within every string, whatever it is.
        same(
            json!([allow(&["a"], &["*", home])]),
            json!([allow(&["a"], &["*"])]),
        );
        let witness = differ(
            json!([allow(&["a"], &[home])]),
            json!([allow(&["a"], &["arn:aws:s3:::b/*"])]),
        );
        assert!(witness.resource.starts_with("arn:aws:s3:::b/") || !witness.resource_matches.is_empty());
    }

    #[test]
    fn what_is_not_read_is_said() {
        for policy in [
            json!([{ "Effect": "Maybe", "Action": "a", "Resource": "r" }]),
            json!([{ "Effect": "Allow", "Resource": "r" }]),
            json!([{ "Effect": "Allow", "Action": "a" }]),
            json!([{ "Effect": "Allow", "Action": "a", "NotAction": "b", "Resource": "r" }]),
            json!([{ "Effect": "Allow", "Action": [], "Resource": "r" }]),
            json!([{ "Effect": "Allow", "Action": [1], "Resource": "r" }]),
            json!([{ "Effect": "Allow", "Action": "é", "Resource": "r" }]),
            json!([{ "Effect": "Allow", "Action": "a", "Resource": ["é", "?"] }]),
            json!({ "Statement": [], "Other": 1 }),
            json!("policy"),
        ] {
            assert!(
                matches!(compare(&policy, &policy), Verdict::Unknown(_)),
                "{policy}"
            );
        }
        // A character that is not ASCII is read where no `?` counts characters.
        same(
            json!([allow(&["a"], &["é*", "éa"])]),
            json!([allow(&["a"], &["é*"])]),
        );
    }

    /// Numbers that are the same each run.
    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % limit as u64) as usize
        }

        fn pattern(&mut self, letters: &[char]) -> String {
            (0..self.below(if letters.contains(&'B') { 3 } else { 4 }))
                .map(|_| match self.below(6) {
                    0 | 1 => '*',
                    2 => '?',
                    _ => letters[self.below(letters.len())],
                })
                .collect()
        }

        fn policy(&mut self) -> Value {
            let conditions = [None, Some("c1"), Some("c2")];
            let statements: Vec<Value> = (0..self.below(4))
                .map(|_| {
                    let mut statement = Map::new();
                    statement.insert(
                        "Effect".into(),
                        json!(if self.below(4) == 0 { "Deny" } else { "Allow" }),
                    );
                    let actions: Vec<String> = (0..1 + self.below(2))
                        .map(|_| self.pattern(&['a', 'B']))
                        .collect();
                    let resources: Vec<String> = (0..1 + self.below(2))
                        .map(|_| {
                            if self.below(12) == 0 {
                                "${v}".to_string()
                            } else {
                                self.pattern(&['a', 'b'])
                            }
                        })
                        .collect();
                    statement.insert(
                        if self.below(8) == 0 { "NotAction" } else { "Action" }.into(),
                        json!(actions),
                    );
                    statement.insert(
                        if self.below(8) == 0 {
                            "NotResource"
                        } else {
                            "Resource"
                        }
                        .into(),
                        json!(resources),
                    );
                    if let Some(condition) = conditions[self.below(3)] {
                        statement.insert("Condition".into(), json!({ "Bool": { condition: "true" } }));
                    }
                    Value::Object(statement)
                })
                .collect();
            json!(statements)
        }
    }

    /// Every string of up to `most` of the letters.
    fn strings(letters: &[char], most: usize) -> Vec<String> {
        let mut all = vec![String::new()];
        let mut last = vec![String::new()];
        for _ in 0..most {
            last = last
                .iter()
                .flat_map(|string| letters.iter().map(move |letter| format!("{string}{letter}")))
                .collect();
            all.extend(last.iter().cloned());
        }
        all
    }

    fn subsets(of: &[String]) -> Vec<Vec<String>> {
        (0..1u32 << of.len())
            .map(|chosen| {
                of.iter()
                    .enumerate()
                    .filter(|(at, _)| chosen & (1 << at) != 0)
                    .map(|(_, item)| item.clone())
                    .collect()
            })
            .collect()
    }

    /// A request the two decide differently, found by trying every one there is of short strings.
    fn told_apart_by_trying(left: &Value, right: &Value, actions: &[String], resources: &[String]) -> bool {
        let (left, right) = (
            statements(left).expect("it is read"),
            statements(right).expect("it is read"),
        );
        let facts: BTreeSet<String> = left
            .iter()
            .chain(&right)
            .filter_map(|statement| statement.fact.clone())
            .collect();
        let facts: Vec<String> = facts.into_iter().collect();
        let variable = vec!["${v}".to_string()];
        for holds in subsets(&facts) {
            for taken in subsets(&variable) {
                for action in actions {
                    for resource in resources {
                        let was = decide_read(&left, action, resource, (&[], &taken), &holds);
                        let is = decide_read(&right, action, resource, (&[], &taken), &holds);
                        if was != is {
                            return true;
                        }
                    }
                }
            }
        }
        false
    }

    #[test]
    fn random_policies_are_judged_as_trying_every_short_request_judges_them() {
        // `z` is a letter no pattern names: it stands for all of those.
        let actions = strings(&['a', 'b', 'z'], 3);
        let resources = strings(&['a', 'b', 'z'], 4);
        let mut random = Random(0x9E37_79B9_7F4A_7C15);
        let (mut equivalent, mut different) = (0, 0);
        for round in 0..1200 {
            let left = random.policy();
            // Half the time the right is the left changed a little, so many are the same.
            let right = if round % 2 == 0 {
                random.policy()
            } else {
                let mut statements = left.as_array().expect("a list").clone();
                statements.reverse();
                if let Some(first) = statements.first().cloned() {
                    statements.push(first);
                }
                if random.below(3) == 0 {
                    statements.extend(random.policy().as_array().expect("a list").iter().cloned());
                }
                json!(statements)
            };
            let tried = told_apart_by_trying(&left, &right, &actions, &resources);
            match compare(&left, &right) {
                Verdict::Equivalent => {
                    equivalent += 1;
                    assert!(
                        !tried,
                        "said to be the same, and a request tells them apart: {left} and {right}"
                    );
                }
                Verdict::Different(witness) => {
                    different += 1;
                    let taken = (
                        witness.action_matches.as_slice(),
                        witness.resource_matches.as_slice(),
                    );
                    let (action, resource) = (witness.action.as_str(), witness.resource.as_str());
                    assert_eq!(
                        decide(&left, action, resource, taken, &witness.holds),
                        Ok(witness.left),
                        "{left} and {right}: {witness:?}"
                    );
                    assert_eq!(
                        decide(&right, action, resource, taken, &witness.holds),
                        Ok(witness.right),
                        "{left} and {right}: {witness:?}"
                    );
                    // Patterns of three tokens are told apart by strings of four, if by any.
                    assert!(
                        tried,
                        "said to differ, and no short request tells them apart: {left} and {right}: {witness:?}"
                    );
                }
                Verdict::Unknown(reason) => panic!("{left} and {right}: {reason}"),
            }
        }
        assert!(
            equivalent > 100 && different > 100,
            "{equivalent} the same, {different} not"
        );
    }

    #[test]
    fn the_plain_matcher_and_the_automaton_agree_on_every_short_string() {
        let mut random = Random(42);
        let all = strings(&['a', 'b', 'z'], 5);
        for _ in 0..300 {
            let patterns: Vec<String> = (0..1 + random.below(4))
                .map(|_| random.pattern(&['a', 'b']))
                .collect();
            let borrowed: Vec<&str> = patterns.iter().map(String::as_str).collect();
            let kinds = kinds(&borrowed).expect("few states");
            let known: FxHashSet<Vec<u32>> = kinds.iter().map(|kind| kind.matched.clone()).collect();
            // The string each kind is shown by is of that kind.
            for kind in &kinds {
                let matched: Vec<u32> = (0..patterns.len() as u32)
                    .filter(|at| matches(&patterns[*at as usize], &kind.example))
                    .collect();
                assert_eq!(matched, kind.matched, "{patterns:?} on {:?}", kind.example);
            }
            // And every string is of a kind that was found.
            for string in &all {
                let matched: Vec<u32> = (0..patterns.len() as u32)
                    .filter(|at| matches(&patterns[*at as usize], string))
                    .collect();
                assert!(
                    known.contains(&matched),
                    "{patterns:?} on {string:?} matches {matched:?}, a kind not found"
                );
            }
        }
    }

    #[test]
    fn propositions_are_settled_one_fact_at_a_time() {
        // Every policy of up to three facts, each denied on, allowed on, or neither: two
        // that agree where no fact or one fact holds agree where any of them do.
        let policies: Vec<Decided> = (0..2 * 2 * 27)
            .map(|code: u32| {
                let mut decided = Decided {
                    deny_always: code % 2 == 1,
                    allow_always: (code / 2) % 2 == 1,
                    ..Decided::default()
                };
                let mut rest = code / 4;
                for fact in 0..3 {
                    match rest % 3 {
                        1 => drop(decided.deny.insert(fact)),
                        2 => drop(decided.allow.insert(fact)),
                        _ => {}
                    }
                    rest /= 3;
                }
                decided
            })
            .collect();
        let whole = |decided: &Decided, holds: u32| {
            let held = |facts: &BTreeSet<u32>| facts.iter().any(|fact| holds & (1 << fact) != 0);
            if decided.deny_always || held(&decided.deny) {
                Outcome::Deny
            } else if decided.allow_always || held(&decided.allow) {
                Outcome::Allow
            } else {
                Outcome::Silent
            }
        };
        for one in &policies {
            for two in &policies {
                let singly = std::iter::once(None)
                    .chain((0..3).map(Some))
                    .all(|holds| one.outcome(holds) == two.outcome(holds));
                let wholly = (0..8).all(|holds| whole(one, holds) == whole(two, holds));
                assert_eq!(singly, wholly);
            }
        }
    }

    #[test]
    fn a_policy_of_thousands_of_statements_is_compared_in_a_moment() {
        let each: Vec<Value> = (0..3000)
            .map(|at| {
                allow(
                    &["dynamodb:GetItem", "dynamodb:PutItem"],
                    &[&format!("arn:aws:dynamodb:us-east-1:123456789012:table/t{at}")],
                )
            })
            .collect();
        let resources: Vec<String> = (0..3000)
            .map(|at| format!("arn:aws:dynamodb:us-east-1:123456789012:table/t{at}"))
            .collect();
        let merged = json!([{ "Effect": "Allow", "Action": ["dynamodb:PutItem", "dynamodb:GetItem"], "Resource": resources }]);
        let began = std::time::Instant::now();
        assert_eq!(compare(&json!(each), &merged), Verdict::Equivalent);
        let mut fewer = resources.clone();
        fewer.pop();
        let narrowed = json!([{ "Effect": "Allow", "Action": ["dynamodb:PutItem", "dynamodb:GetItem"], "Resource": fewer }]);
        assert!(matches!(compare(&json!(each), &narrowed), Verdict::Different(_)));
        assert!(
            began.elapsed() < std::time::Duration::from_secs(20),
            "{:?}",
            began.elapsed()
        );
    }
}
