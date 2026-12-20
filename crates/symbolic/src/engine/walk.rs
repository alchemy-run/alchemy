//! Long sequences, picked at random.
//!
//! The search that reaches every model runs out of room as sequences grow.
//! This one keeps nothing: it follows one thing that can happen after
//! another, for as many commands as it is asked, many times over. What it
//! finds broken is broken, by the sequence it shows. What it does not find
//! says only that these walks did not come across it.

use super::Engine;
use super::explicit::{Search, State};
use crate::model::{Model, Report};
use rayon::prelude::*;
use std::sync::Arc;
use std::time::Instant;

pub struct Walk;

/// The sequence that led somewhere, as the labels of its steps.
type Trace = Vec<Arc<str>>;

/// What one walk came across: each rule, and the sequence that led to it.
struct Found {
    broken: Vec<Option<Trace>>,
    strayed: Vec<Option<Trace>>,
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
            found.broken[index].get_or_insert_with(|| trace.clone());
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
        for (rule, place) in &out.broke {
            if *place == picked {
                found.strayed[*rule].get_or_insert_with(|| trace.clone());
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
        let shortest = |of: &dyn Fn(&Found) -> &Vec<Option<Trace>>, rules: usize| {
            (0..rules)
                .map(|rule| {
                    walks
                        .iter()
                        .filter_map(|found| of(found)[rule].as_ref())
                        .min_by_key(|trace| trace.len())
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
        let trace = |labels: &Trace| labels.iter().map(|label| label.to_string()).collect();
        Report {
            engine: self.name().to_string(),
            depth: model.depth,
            millis: began.elapsed().as_millis() as u64,
            states: walks.iter().map(|found| found.steps).sum(),
            settled: walks.iter().map(|found| found.settled).sum(),
            transitions: walks.iter().map(|found| found.transitions).sum(),
            // A walk reaches what it happens on: it is never all there is.
            complete: false,
            rules: search.reports(&broken, &strayed, &trace),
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
            watched: Vec::new(),
            questions: None,
            tried: serde_json::Value::Null,
            samples: Vec::new(),
            reach: None,
            reached: Vec::new(),
        }
    }
}
