//! Long sequences, picked at random.
//!
//! The search that reaches every model runs out of room as sequences grow.
//! This one keeps nothing: it follows one thing that can happen after
//! another, for as many commands as it is asked, many times over. What it
//! finds broken is broken, by the sequence it shows. What it does not find
//! says only that these walks did not come across it.

use super::Engine;
use super::explicit::{Search, State};
use crate::model::{Fault, Model, Report};
use rayon::prelude::*;
use std::sync::Arc;
use std::time::Instant;

pub struct Walk;

/// The sequence that led somewhere, as the labels of its steps.
pub type Trace = Vec<Arc<str>>;

/// A sequence that breaks a rule, and what the rule is false of there.
type Broken = (Trace, Fault);

/// What one walk came across: each rule, and the sequence that led to it.
struct Found {
    broken: Vec<Option<Broken>>,
    strayed: Vec<Option<Broken>>,
    steps: usize,
    settled: usize,
    transitions: usize,
    unread: Vec<String>,
}

/// Numbers that look picked at random, the same for the same seed.
struct Picks(u64);

impl Picks {
    fn below(&mut self, of: usize) -> usize {
        // xorshift64*, which is enough to pick a way on.
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 33) as usize % of
    }
}

/// How long a walk of `swarm` goes on: the commands a caller sends in it, at most.
pub const LONGEST: u32 = 10;
/// How many walks share one choice of what is sent.
const TOGETHER: u64 = 16;

/// Look for sequences longer than a search of every one has room for: many walks, every few
/// of them with a few of the commands and of the values, picked at random. For each rule not
/// settled that some walk broke, or reached, the shortest sequence that did.
///
/// The same model gets the same walks, so a report says the same every time.
pub fn swarm(model: &Model, walks: u64) -> Vec<(usize, Broken)> {
    let whole = Search::new(model);
    let settled = |at: usize| model.settled.get(at).copied().unwrap_or(false);
    let rules = whole.rules.len();
    let first = rules;
    let found: Vec<(usize, Broken)> = (0..walks / TOGETHER)
        .into_par_iter()
        .flat_map_iter(|group| {
            let mut picks = Picks((group + 1).wrapping_mul(0xD6E8_FEB8_6659_FD93) | 1);
            let search = whole.some(|of| picks.below(of));
            let mut all: Vec<(usize, Broken)> = Vec::new();
            for at in 0..TOGETHER {
                let found = walk(&search, model, group * TOGETHER + at);
                all.extend(
                    found
                        .broken
                        .into_iter()
                        .enumerate()
                        .filter_map(|(at, found)| Some((at, found?))),
                );
                // The rules aggregates declare come after the model's, in a report's order.
                let declared = model
                    .checks
                    .iter()
                    .zip(found.strayed)
                    .filter(|(check, _)| check.lifted.is_none() && !check.helper);
                all.extend(
                    declared
                        .enumerate()
                        .filter_map(|(at, (_, found))| Some((first + at, found?))),
                );
            }
            all.retain(|(at, _)| !settled(*at));
            all
        })
        .collect();
    let mut shortest: Vec<(usize, Broken)> = Vec::new();
    for (at, trace) in found {
        match shortest.iter_mut().find(|(known, _)| *known == at) {
            Some((_, known)) if known.0.len() <= trace.0.len() => {}
            Some((_, known)) => *known = trace,
            None => shortest.push((at, trace)),
        }
    }
    shortest.sort_by_key(|(at, _)| *at);
    shortest
}

fn walk(search: &Search, model: &Model, seed: u64) -> Found {
    let mut found = Found {
        broken: search.rules.iter().map(|_| None).collect(),
        strayed: model.checks.iter().map(|_| None).collect(),
        steps: 0,
        settled: 0,
        transitions: 0,
        unread: Vec::new(),
    };
    // Any seed but nothing: the generator stays at nothing once it is there.
    let mut picks = Picks(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut state = State::default();
    let mut trace: Trace = Vec::new();
    let mut used = 0u32;
    // A reaction that never stops reacting ends the walk, not the engine.
    let most = (model.depth as usize)
        .saturating_add(1)
        .saturating_mul(64)
        .min(1_000_000);
    while found.steps < most {
        let skip: Vec<bool> = found.broken.iter().map(Option::is_some).collect();
        let mut out = search.expand(&state, used, &skip);
        found.steps += 1;
        found.settled += usize::from(out.settled);
        found.transitions += out.transitions;
        for index in out.broken {
            found.broken[index].get_or_insert_with(|| (trace.clone(), search.held(&state, index)));
        }
        for text in out.unread {
            if !found.unread.contains(&text) {
                found.unread.push(text);
            }
        }
        if out.next.is_empty() {
            break;
        }
        let picked = picks.below(out.next.len());
        let (next, label, costs) = out.next.swap_remove(picked);
        trace.push(label);
        // What broke on the way to the picked one is what is kept.
        for (rule, place, fault) in &out.broke {
            if *place == picked {
                found.strayed[*rule].get_or_insert_with(|| (trace.clone(), fault.clone()));
            }
        }
        state = next;
        used += u32::from(costs);
    }
    found
}

impl Engine for Walk {
    fn name(&self) -> &'static str {
        "walk"
    }

    fn check(&self, model: &Model) -> Report {
        let began = Instant::now();
        let search = Search::new(model);
        let walks: Vec<Found> = (0..model.walks as u64)
            .into_par_iter()
            .map(|at| walk(&search, model, model.seed.wrapping_add(at)))
            .collect();
        // The shortest sequence any walk found for each rule, and the first walk's among equals.
        let shortest = |of: &dyn Fn(&Found) -> &Vec<Option<Broken>>, rules: usize| {
            (0..rules)
                .map(|rule| {
                    walks
                        .iter()
                        .filter_map(|found| of(found)[rule].as_ref())
                        .min_by_key(|(trace, _)| trace.len())
                })
                .collect::<Vec<_>>()
        };
        let broken = shortest(&|found| &found.broken, search.rules.len());
        let strayed = shortest(&|found| &found.strayed, model.checks.len());
        let mut unread = model.unbuilt.clone();
        for text in walks.iter().flat_map(|found| &found.unread) {
            if !unread.contains(text) {
                unread.push(text.clone());
            }
        }
        let of = |found: &[Option<&Broken>]| -> Vec<Option<Fault>> {
            found
                .iter()
                .map(|one| one.map(|(_, fault)| fault.clone()))
                .collect()
        };
        let trace = |(labels, _): &Broken| labels.iter().map(|label| label.to_string()).collect();
        Report {
            engine: self.name().to_string(),
            depth: model.depth,
            millis: began.elapsed().as_millis() as u64,
            states: walks.iter().map(|found| found.steps).sum(),
            settled: walks.iter().map(|found| found.settled).sum(),
            transitions: walks.iter().map(|found| found.transitions).sum(),
            // A walk reaches what it happens on: it is never all there is.
            complete: false,
            rules: search.reports(&broken, &strayed, (&of(&broken), &of(&strayed)), &trace),
            unread: {
                for note in super::explicit::unran_notes() {
                    if !unread.contains(&note) {
                        unread.push(note);
                    }
                }
                unread
            },
            left: model.left.clone(),
            not_run: Vec::new(),
            assumed: Vec::new(),
            refuted: Vec::new(),
            alone: Default::default(),
            watched: Vec::new(),
            questions: None,
            tried: serde_json::Value::Null,
            samples: Vec::new(),
            reach: None,
            reached: Vec::new(),
        }
    }
}
