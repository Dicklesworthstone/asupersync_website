#![forbid(unsafe_code)]
//! The website's engine: asupersync's deterministic lab runtime behind a JSON pipe.
//!
//! Built as a WASI command (wasm32-wasip1) against a release tag of asupersync (see build.sh). The
//! page writes one request to stdin, runs the module once, and reads one response from stdout:
//!
//! ```text
//! {"op":"ping"}       {"ok":true}: lets the page instantiate (warm) the module before a real run
//! {"op":"hero"}       a server region with two request regions; the visitor cancels one region
//! {"op":"race"}       race_all_scoped over replicas, each with a child holding an obligation
//! {"op":"explore"}    every schedule of a lost update, the failing ones, and a replay from a receipt
//! {"op":"seeds"}      one program under N seeds: interleavings, fingerprints, replay from a receipt
//! {"op":"leak"}       a cancel path that forgets an obligation, caught by the oracles, and the fix
//! {"op":"budget"}     nested deadlines and poll quotas: the tighter one wins
//! {"op":"supervise"}  a managed supervisor restarting a failing child with backoff
//! {"op":"raptorq"}    encode, drop symbols, decode (a seeded payload, or the page's own bytes)
//! {"op":"storm"}      a busy server, one region per request, cancelled mid-storm
//! {"op":"hedge"}      the same requests unhedged and hedged: tail latency, losers drained
//! {"op":"breaker"}    a circuit breaker in front of a service through an outage
//! {"op":"actors"}     a supervised GenServer and its callers: a crash, a DOWN, a restart
//! {"op":"words"}      a text sent word by word against a ticking timer: dropped sends, then reserved
//! {"op":"sweep"}      seed after seed of a small server under chaos, every oracle on every run
//! ```
//!
//! Every mechanism is asupersync's own; this file arranges workloads and serializes what the runtime
//! reports. Times in responses are integer nanoseconds of virtual time since the run started (`t`,
//! `*_ns`, ...). Keys ending in `_ms` are milliseconds: the request's own inputs and the engine's
//! fixed settings, echoed (virtual time), and `engine_ms`, `explore_ms`, `replay_ms`, `sweep_ms`,
//! `encode_ms` and `decode_ms`, the only wall-clock values; everything else is the same on every run
//! of the same request.
//!
//! Every input is checked. A missing field takes its default; anything else outside its stated range
//! is refused with `{"error": "..."}`, except the hero's and the storm's `cancel_ms`, which are
//! clamped and echoed as run, so a response always describes the run that was made. The ranges also
//! bound each run's time and memory. A panic aborts the module (wasm32-wasip1 has no unwinding), so
//! nothing here relies on catching one.
//!
//! The page shows some of this code verbatim: the lines between `// site:begin <name>` and
//! `// site:end`, without those between `// site:skip` and `// site:resume`.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Display;
use std::future::Future;
use std::io::{Read, Write};
use std::ops::RangeInclusive;
use std::pin::{Pin, pin};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard as StdMutexGuard, PoisonError};
use std::task::Poll;
use std::time::{Duration, Instant};

use asupersync::channel::{mpsc, oneshot, watch};
use asupersync::combinator::{
    CircuitBreaker, CircuitBreakerMetrics, CircuitBreakerPolicy, Either, Select, State as BreakerState, commit_section,
};
use asupersync::cx::{
    ChildRegion, ChildRegionSpec, Cx, RaceFactory, Scope, ScopedHedgeBranch, ScopedHedgeStop, ScopedHedgeTask,
    ScopedRaceAllStop, ScopedTimeoutStop, ScopedTimeoutTask,
};
use asupersync::gen_server::{self, CallError, GenServer, GenServerRef, SystemMsg};
use asupersync::lab::chaos::ChaosConfig;
use asupersync::lab::runtime::{
    ForcedSchedule, ForcedScheduleDecodeLimits, ForcedScheduleLimits, ForcedScheduleReport,
};
use asupersync::lab::{
    ExactScheduleExplorer, ExactScheduleLimits, ExplorerConfig, LabConfig, LabRunReport,
    LabRuntime, ScheduleExplorer,
};
use asupersync::monitor::DownReason;
use asupersync::raptorq::decoder::{InactivationDecoder, ReceivedSymbol};
use asupersync::raptorq::systematic::SystematicEncoder;
use asupersync::record::{ObligationAbortReason, ObligationKind};
use asupersync::runtime::obligation_mailbox::ObligationAdmissionError;
use asupersync::runtime::spawn_mailbox::SPAWN_ID_GENERATION_TAG;
use asupersync::runtime::{JoinError, RuntimeState, SpawnError, TaskHandle, yield_now};
use asupersync::supervision::{
    BackoffStrategy, ChildSpec, ManagedChildBinding, ManagedGeneration, ManagedRestartMode,
    RestartPolicy, SupervisionConfig, SupervisorBuilder,
};
use asupersync::sync::{Mutex, OwnedMutexGuard};
use asupersync::time::{SleepError, sleep_cx, sleep_until_cx};
use asupersync::trace::{TraceData, TraceEvent};
use asupersync::types::policy::FailFast;
use asupersync::types::{Budget, CancelKind, CancelReason, ObligationId, Outcome, RegionId, TaskId, Time};
use asupersync::util::DetRng;
use serde_json::{Value, json};

/// Any engine error, as the message the page shows.
struct Fail(String);
impl<E: Display> From<E> for Fail {
    fn from(e: E) -> Self {
        Self(e.to_string())
    }
}
type Out = Result<Value, Fail>;

fn main() {
    let mut input = String::new();
    let response = match std::io::stdin().read_to_string(&mut input) {
        Ok(_) => match serde_json::from_str::<Value>(&input) {
            Ok(request) => {
                let t = Instant::now();
                run(&request).map(|mut v| {
                    v["engine_ms"] = json!(t.elapsed().as_secs_f64() * 1e3);
                    v
                })
            }
            Err(e) => Err(Fail(format!("bad request: {e}"))),
        },
        Err(e) => Err(Fail(format!("stdin: {e}"))),
    };
    let body = response.unwrap_or_else(|Fail(message)| json!({ "error": message }));
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(body.to_string().as_bytes());
    let _ = stdout.flush();
}

fn run(request: &Value) -> Out {
    let Some(op) = request.get("op").and_then(Value::as_str) else {
        return Err(Fail("a request is a JSON object with an \"op\" string".into()));
    };
    match op {
        "ping" => Ok(json!({ "ok": true })),
        "hero" => hero(request),
        "race" => race(request),
        "explore" => explore(request),
        "seeds" => seeds(request),
        "leak" => leak(request),
        "budget" => budget(request),
        "supervise" => supervise(request),
        "raptorq" => raptorq(request),
        "storm" => storm(request),
        "hedge" => hedge(request),
        "breaker" => breaker(request),
        "actors" => actors(request),
        "words" => words(request),
        "sweep" => sweep(request),
        other => Err(Fail(format!("unknown op {other:?}"))),
    }
}

/* ---------- inputs ---------- */

/// The largest whole number a page can send exactly (JavaScript's `Number.MAX_SAFE_INTEGER`).
const MAX_EXACT: u64 = (1 << 53) - 1;

/// A whole-number field: `default` when absent, otherwise a number in `range`.
fn uint(request: &Value, key: &str, default: u64, range: RangeInclusive<u64>) -> Result<u64, Fail> {
    match request.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(value) => value.as_u64().filter(|n| range.contains(n)).ok_or_else(|| {
            Fail(format!("{key} must be a whole number from {} to {}, not {value}", range.start(), range.end()))
        }),
    }
}

/// A whole-number field clamped into `range`: `default` when absent; anything but a whole number is
/// refused. The response must echo the clamped value, the one the run used.
fn clamped(request: &Value, key: &str, default: u64, range: RangeInclusive<u64>) -> Result<u64, Fail> {
    match request.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(value) => match (value.as_u64(), value.as_i64()) {
            (Some(n), _) => Ok(n.clamp(*range.start(), *range.end())),
            (None, Some(_below_zero)) => Ok(*range.start()),
            _ => Err(Fail(format!("{key} must be a whole number, not {value}"))),
        },
    }
}

/// The run's seed: any whole number the page can send exactly.
fn seed_of(request: &Value, default: u64) -> Result<u64, Fail> {
    uint(request, "seed", default, 0..=MAX_EXACT)
}

/// A true/false field: `default` when absent.
fn flag(request: &Value, key: &str, default: bool) -> Result<bool, Fail> {
    match request.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Bool(b)) => Ok(*b),
        Some(value) => Err(Fail(format!("{key} must be true or false, not {value}"))),
    }
}

/// A field that names one of `allowed`; the first is the default.
fn choice(request: &Value, key: &str, allowed: &[&'static str]) -> Result<&'static str, Fail> {
    match request.get(key) {
        None | Some(Value::Null) => Ok(allowed[0]),
        Some(value) => value
            .as_str()
            .and_then(|s| allowed.iter().copied().find(|a| *a == s))
            .ok_or_else(|| Fail(format!("{key} must be one of {}, not {value}", allowed.join(", ")))),
    }
}

/* ---------- small helpers ---------- */

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

fn lock<T>(m: &StdMutex<T>) -> StdMutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn debug_kind(reason: &CancelReason) -> String {
    format!("{:?}", reason.kind)
}

/// Every run's trace buffer. The input ranges keep the busiest run (a 10 000-poll quota) well inside
/// it, so the tables below always see the whole trace.
const TRACE_CAPACITY: usize = 1 << 16;

/// A lab configuration for the timed scenarios: virtual time jumps to the next timer when idle.
fn timed(seed: u64) -> LabConfig {
    LabConfig::new(seed).with_auto_advance().trace_capacity(TRACE_CAPACITY)
}

/// A lab configuration for the crowded scenarios (storm, hedge, breaker): hundreds to thousands of
/// tasks at once, and a trace buffer of `capacity` events (it grows only as needed).
///
/// The lab's futurelock detector is off here. It flags a task that holds an obligation and has not
/// been polled for 10 000 scheduler steps, and no run in these ranges does that (with it on, the
/// largest storm, hedge and breaker all pass). But once a run has taken 10 000 steps, as the larger
/// hedges and breakers do, it walks every pending obligation on every step, which triples the
/// largest hedge's time. A task that truly never finished would still be caught: every run here must
/// end quiescent, with every oracle passing and every obligation resolved.
fn crowded(seed: u64, capacity: usize) -> LabConfig {
    LabConfig::new(seed).with_auto_advance().trace_capacity(capacity).futurelock_max_idle_steps(0)
}

/// Virtual time starts here instead of at zero, and every response reports times relative to it.
/// Some cancel reasons the runtime builds itself (`CancelReason::user`, and the lab's close reason
/// for owned child regions) carry a placeholder stamp of 1 s, "never earlier than" which the lab
/// stamps them; starting at 1 s makes every stamp in the trace a real virtual time.
const ORIGIN_NS: u64 = 1_000_000_000;

/// Labels for runtime ids: asupersync's own `T4` / `R2` / `O1`, plus `.g` when the arena slot has
/// been reused (generation g > 0), so a recycled slot never merges two tasks into one row. A task
/// still in the spawn mailbox has a provisional id whose generation carries
/// `SPAWN_ID_GENERATION_TAG`; it is labelled `T~n`, since its index is a mailbox counter, not a slot.
fn label(prefix: char, (index, generation): (u32, u32)) -> String {
    if generation & SPAWN_ID_GENERATION_TAG != 0 {
        format!("{prefix}~{index}")
    } else if generation == 0 {
        format!("{prefix}{index}")
    } else {
        format!("{prefix}{index}.{generation}")
    }
}
/// An id's (index, generation): `as_u64` packs the generation above the index.
fn parts(raw: u64) -> (u32, u32) {
    (raw as u32, (raw >> 32) as u32)
}
fn tid(id: TaskId) -> String {
    label('T', parts(id.as_u64()))
}
fn rid(id: RegionId) -> String {
    label('R', parts(id.as_u64()))
}
fn oid(id: ObligationId) -> String {
    label('O', parts(id.as_u64()))
}
/// A dispatch record's task (a `CompactTaskId`, whose `unpack` gives index and generation).
fn dispatch_tid(index_generation: (u32, u32)) -> String {
    label('T', index_generation)
}

fn rel(t: Time) -> u64 {
    t.as_nanos().saturating_sub(ORIGIN_NS)
}

/// A user cancellation stamped with the caller's virtual time and identity. (`CancelReason::user`
/// alone carries the 1 s placeholder, and the cancel path stamps its trace events with the reason's
/// time.)
fn user_cancel(cx: &Cx, message: &'static str) -> CancelReason {
    CancelReason::user(message)
        .with_timestamp(cx.now())
        .with_region(cx.region_id())
        .with_task(cx.task_id())
}

/// Join several futures inside one task, polling each until all are done (plumbing, not a figure).
async fn join_all(mut futures: Vec<Pin<Box<dyn Future<Output = ()> + Send + '_>>>) {
    let mut done = vec![false; futures.len()];
    std::future::poll_fn(|task| {
        let mut all = true;
        for (future, done) in futures.iter_mut().zip(done.iter_mut()) {
            if !*done {
                *done = future.as_mut().poll(task).is_ready();
                all &= *done;
            }
        }
        if all { Poll::Ready(()) } else { Poll::Pending }
    })
    .await;
}

/// Run `work` to its end, polling `side` alongside it (first, at every wake); `side` is dropped if it
/// has not finished by then. Returns whether `side` finished (plumbing, not a figure).
async fn alongside(work: impl Future<Output = ()>, side: impl Future<Output = ()>) -> bool {
    let (mut work, mut side) = (pin!(work), pin!(side));
    let mut side_done = false;
    std::future::poll_fn(|task| {
        if !side_done {
            side_done = side.as_mut().poll(task).is_ready();
        }
        if work.as_mut().poll(task).is_ready() { Poll::Ready(side_done) } else { Poll::Pending }
    })
    .await
}

/// `future`, counting into `polls` each time the runtime polls it (plumbing, not a figure).
fn counting_polls<F: Future>(polls: Arc<AtomicU32>, future: F) -> impl Future<Output = F::Output> {
    let mut future = Box::pin(future);
    std::future::poll_fn(move |task| {
        polls.fetch_add(1, Ordering::SeqCst);
        future.as_mut().poll(task)
    })
}

/* ---------- the shared ledger: notes and names written from inside tasks ---------- */

#[derive(Default)]
struct Ledger {
    notes: StdMutex<Vec<Value>>,
    /// "T4" / "R2" -> the scenario's own name for that task or region.
    names: StdMutex<BTreeMap<String, String>>,
    /// Task -> how it ended: ok, err, cancelled or panicked.
    outcomes: StdMutex<BTreeMap<String, String>>,
    /// Region finalizers that ran: {id, region, name, start, end}.
    finalizers: StdMutex<Vec<Value>>,
    /// Supervised child generations: {name, generation, task, start, end, outcome}.
    generations: StdMutex<Vec<Value>>,
}

impl Ledger {
    fn note(&self, cx: &Cx, code: &str, detail: Option<String>) {
        self.note_at(cx.now(), tid(cx.task_id()), code, detail);
    }
    fn note_at(&self, t: Time, task: String, code: &str, detail: Option<String>) {
        let mut note = json!({ "t": rel(t), "task": task, "code": code });
        if let Some(detail) = detail {
            note["detail"] = json!(detail);
        }
        lock(&self.notes).push(note);
    }
    fn name(&self, id: String, name: &str) {
        lock(&self.names).insert(id, name.to_string());
    }
    /// A task names itself and notes its start (ids are known for certain only inside the task).
    fn start(&self, cx: &Cx, name: &str) {
        self.name(tid(cx.task_id()), name);
        self.note(cx, "start", None);
    }
    /// A task notes what it returns, and returns it. (Where a task is joined, `join_task` records
    /// the runtime's verdict as its outcome.)
    fn finish(&self, cx: &Cx, outcome: &'static str) -> &'static str {
        lock(&self.outcomes).insert(tid(cx.task_id()), outcome.to_string());
        self.note(cx, "done", Some(outcome.to_string()));
        outcome
    }
    fn notes(&self) -> Vec<Value> {
        std::mem::take(&mut *lock(&self.notes))
    }
    /// The notes, each with `label`: the name its task gave itself.
    fn labelled_notes(&self) -> Vec<Value> {
        let names = lock(&self.names).clone();
        self.notes()
            .into_iter()
            .map(|mut n| {
                n["label"] = json!(n["task"].as_str().and_then(|t| names.get(t)));
                n
            })
            .collect()
    }
    /// One supervised generation ends: record it, note it, and hand back its outcome.
    fn generation_end<E>(&self, cx: &Cx, name: &str, generation: u64, start: u64, outcome: Outcome<(), E>) -> Outcome<(), E> {
        let label = match &outcome {
            Outcome::Ok(()) => "ok",
            Outcome::Err(_) => "err",
            Outcome::Cancelled(_) => "cancelled",
            Outcome::Panicked(_) => "panicked",
        };
        self.note(cx, "done", Some(label.into()));
        lock(&self.generations).push(json!({
            "name": name, "generation": generation, "task": tid(cx.task_id()),
            "start": start, "end": rel(cx.now()), "outcome": label,
        }));
        outcome
    }
    fn name_of(&self, id: &str) -> Option<String> {
        lock(&self.names).get(id).cloned()
    }
}

/* ---------- running a body under the lab ---------- */

/// What one lab run leaves behind.
struct LabRun<T> {
    output: Option<T>,
    report: LabRunReport,
    events: Vec<TraceEvent>,
    schedule: Option<ForcedSchedule>,
    replayed: Option<ForcedScheduleReport>,
}

/// How `finish` drives the runtime.
enum Mode<'a> {
    /// Seeded scheduling, as in a test.
    Plain,
    /// Seeded scheduling, capturing every dispatch (`LabRuntime::start_forced_schedule_recording`).
    Record,
    /// No RNG at all: consume a recorded dispatch sequence (`LabRuntime::run_forced_schedule`).
    Replay(&'a ForcedSchedule),
}

/// Bounds for recording and replaying receipts: far above anything these workloads dispatch.
const MAX_DISPATCHES: usize = 1 << 16;
const FORCED_LIMITS: ForcedScheduleLimits = ForcedScheduleLimits::new(MAX_DISPATCHES, 1 << 20);
const DECODE_LIMITS: ForcedScheduleDecodeLimits = ForcedScheduleDecodeLimits::new(1 << 20, MAX_DISPATCHES, 1 << 22);

/// A fresh `LabRuntime` with `body` as its root task, the way
/// `lab::run_async_under_lab_with_config` sets one up, but without its panic-on-failure contract.
/// With `at_origin`, virtual time starts at `ORIGIN_NS`.
fn start_lab<T, F, Fut>(config: LabConfig, at_origin: bool, body: F) -> Result<(LabRuntime, TaskHandle<T>), Fail>
where
    F: FnOnce(Cx) -> Fut + Send + 'static,
    Fut: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    let mut lab = LabRuntime::new(config);
    if at_origin {
        lab.advance_time_to(Time::from_nanos(ORIGIN_NS));
    }
    let root = lab.state.create_root_region(Budget::INFINITE);
    let (task, handle) = lab
        .state
        .create_task(root, Budget::INFINITE, async move {
            let cx = Cx::current().expect("a lab task runs with a current Cx");
            body(cx).await
        })
        .map_err(|e| Fail(format!("spawn root: {e}")))?;
    lab.scheduler.lock().schedule(task, Budget::INFINITE.priority);
    Ok((lab, handle))
}

fn finish<T>(mut lab: LabRuntime, mut handle: TaskHandle<T>, mode: Mode<'_>) -> Result<LabRun<T>, Fail> {
    let mut schedule = None;
    let mut replayed = None;
    let report = match mode {
        Mode::Plain => lab.run_until_quiescent_with_report(),
        Mode::Record => {
            lab.start_forced_schedule_recording(MAX_DISPATCHES)
                .map_err(|e| Fail(format!("record: {e:?}")))?;
            let report = lab.run_until_quiescent_with_report();
            schedule = Some(
                lab.finish_forced_schedule_recording()
                    .map_err(|e| Fail(format!("record: {e:?}")))?,
            );
            report
        }
        Mode::Replay(recorded) => {
            replayed = Some(
                lab.run_forced_schedule(recorded, FORCED_LIMITS)
                    .map_err(|e| Fail(format!("replay: {e:?}")))?,
            );
            lab.report()
        }
    };
    let output = handle.try_join().ok().flatten();
    let events = lab.trace().snapshot();
    drop(handle);
    Ok(LabRun { output, report, events, schedule, replayed })
}

fn run_lab<T, F, Fut>(config: LabConfig, at_origin: bool, body: F) -> Result<LabRun<T>, Fail>
where
    F: FnOnce(Cx) -> Fut + Send + 'static,
    Fut: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    let (lab, handle) = start_lab(config, at_origin, body)?;
    finish(lab, handle, Mode::Plain)
}

/// More turns than any run here takes (a turn is one virtual instant, or one step within one).
const MAX_DRIVE_TURNS: usize = 1 << 22;

/// Run `lab` until it is quiescent, as `run_until_quiescent` does with auto-advance, but call
/// `between` each time the runtime has done everything it can at the current virtual instant,
/// before time moves on: the harness's turn to act on what the program did in that instant (for
/// the storm, to give each region the program just opened its finalizer). The runtime's own steps
/// do the work: `run_until_idle`, then, when nothing can run before the next timer,
/// `advance_time_to` it, and one `step_for_test` (the public form of the step
/// `run_until_quiescent` takes), which fires what is due.
fn drive(lab: &mut LabRuntime, mut between: impl FnMut(&mut LabRuntime)) -> Result<(), Fail> {
    for _ in 0..MAX_DRIVE_TURNS {
        lab.run_until_idle();
        between(lab);
        if lab.is_quiescent() {
            return Ok(());
        }
        let idle = lab.scheduler.lock().is_empty() && !lab.state.has_pending_obligation_posts();
        if idle && let Some(next) = lab.next_timer_deadline() {
            lab.advance_time_to(next);
        }
        lab.step_for_test();
    }
    Err(Fail("the run did not settle".into()))
}

/// The root task's value, or an error naming the scenario.
fn output<T, E: Display>(op: &str, output: Option<Result<T, E>>) -> Result<T, Fail> {
    match output {
        Some(Ok(v)) => Ok(v),
        Some(Err(e)) => Err(Fail(format!("{op}: {e}"))),
        None => Err(Fail(format!("{op}: the root task did not finish"))),
    }
}

fn report_json(report: &LabRunReport, origin: u64) -> Value {
    json!({
        "seed": report.seed,
        "steps": report.steps_total,
        "quiescent": report.quiescent,
        "now_ns": report.now_nanos.saturating_sub(origin),
        "trace_len": report.trace_len,
        "trace_fingerprint": format!("{:016x}", report.trace_fingerprint),
        "event_hash": format!("{:016x}", report.trace_certificate.event_hash),
        "schedule_hash": format!("{:016x}", report.trace_certificate.schedule_hash),
        "oracles_passed": report.oracle_report.all_passed(),
        "lab_test_passed": report.lab_test_passed(),
        "oracles": report.oracle_report.entries.iter().map(|e| {
            let mut o = json!({ "name": e.invariant, "passed": e.passed });
            if let Some(v) = &e.violation {
                o["violation"] = json!(rebase_times(v, origin));
            }
            o
        }).collect::<Vec<_>>(),
    })
}

/// Oracle text names virtual times as `Time(<n>ns)`; rewrite them relative to `origin`, the clock the
/// rest of the response uses. Nothing else in the text changes.
fn rebase_times(text: &str, origin: u64) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("Time(") {
        let (before, after) = rest.split_at(at + 5);
        out.push_str(before);
        let digits = after.bytes().take_while(u8::is_ascii_digit).count();
        match after[digits..].strip_prefix("ns)").and_then(|_| after[..digits].parse::<u64>().ok()) {
            Some(n) => {
                out.push_str(&format!("{}ns)", n.saturating_sub(origin)));
                rest = &after[digits + 3..];
            }
            None => rest = after,
        }
    }
    out.push_str(rest);
    out
}

/// One trace event, flattened, with time relative to `origin`.
fn event_json(e: &TraceEvent, origin: u64) -> Value {
    let mut o = json!({ "seq": e.seq, "t": e.time.as_nanos().saturating_sub(origin), "kind": e.kind.to_string() });
    match &e.data {
        TraceData::Task { task, region } => {
            o["task"] = json!(tid(*task));
            o["region"] = json!(rid(*region));
        }
        TraceData::Region { region, parent } => {
            o["region"] = json!(rid(*region));
            o["parent"] = json!(parent.map(rid));
        }
        TraceData::Obligation { obligation, task, region, kind, state, duration_ns, abort_reason } => {
            o["obligation"] = json!(oid(*obligation));
            o["task"] = json!(tid(*task));
            o["region"] = json!(rid(*region));
            o["obligation_kind"] = json!(kind.as_str());
            o["state"] = json!(format!("{state:?}").to_lowercase());
            o["held_ns"] = json!(duration_ns);
            o["reason"] = json!(abort_reason.map(|r| r.as_str()));
        }
        TraceData::Cancel { task, region, reason } => {
            o["task"] = json!(tid(*task));
            o["region"] = json!(rid(*region));
            o["reason"] = json!(debug_kind(reason));
        }
        TraceData::RegionCancel { region, reason } => {
            o["region"] = json!(rid(*region));
            o["reason"] = json!(debug_kind(reason));
        }
        TraceData::Timer { timer_id, deadline } => {
            o["timer"] = json!(timer_id);
            o["deadline"] = json!(deadline.map(|d| d.as_nanos().saturating_sub(origin)));
        }
        TraceData::Message(message) => o["message"] = json!(message),
        _ => {}
    }
    o
}

/// The lifecycle kinds a figure draws; scheduling and timer bookkeeping are left out.
fn lifecycle_kind(kind: &str) -> bool {
    !matches!(kind, "poll" | "schedule" | "wake" | "yield" | "timer_scheduled" | "timer_fired" | "timer_cancelled")
}

fn lifecycle_events(events: &[TraceEvent]) -> Vec<Value> {
    events
        .iter()
        .filter(|e| lifecycle_kind(&e.kind.to_string()))
        .map(|e| event_json(e, ORIGIN_NS))
        .collect()
}

/* ---------- tables derived from the trace ---------- */

#[derive(Default)]
struct RegionRow {
    parent: Option<String>,
    opened: Option<u64>,
    cancel_requested: Option<u64>,
    close_begin: Option<u64>,
    closed: Option<u64>,
}

#[derive(Default)]
struct TaskRow {
    region: String,
    spawned: Option<u64>,
    cancel_requested: Option<u64>,
    cancel_kind: Option<String>,
    completed: Option<u64>,
}

#[derive(Default)]
struct ObligationRow {
    kind: String,
    task: String,
    reserved: Option<u64>,
    resolved: Option<u64>,
    state: String,
    reason: Option<String>,
}

/// Regions, tasks and obligations as the runtime's trace saw them, in order of first appearance.
struct Tables {
    regions: Vec<(String, RegionRow)>,
    tasks: Vec<(String, TaskRow)>,
    obligations: Vec<(String, ObligationRow)>,
}

/// The row for `id`, added at the end if it is new; `index` finds rows by id (a storm's trace has
/// thousands of tasks).
fn row<'a, R: Default>(rows: &'a mut Vec<(String, R)>, index: &mut BTreeMap<String, usize>, id: String) -> &'a mut R {
    let i = *index.entry(id).or_insert_with_key(|id| {
        rows.push((id.clone(), R::default()));
        rows.len() - 1
    });
    &mut rows[i].1
}

/// The reason the lab gives a closing owned child region's leftover tasks
/// (`owned_region_close_reason` in asupersync's lab/runtime.rs). Closing a region emits a
/// `region_cancelled` event with it even when nothing is left to cancel; that is the close, not a
/// cancel request.
const OWNED_REGION_CLOSE: &str = "owned child region body finished";

fn tables(events: &[TraceEvent]) -> Tables {
    let mut t = Tables { regions: Vec::new(), tasks: Vec::new(), obligations: Vec::new() };
    let (mut regions, mut tasks, mut obligations) = (BTreeMap::new(), BTreeMap::new(), BTreeMap::new());
    for e in events {
        let at = Some(rel(e.time));
        match (e.kind.to_string().as_str(), &e.data) {
            ("region_created", TraceData::Region { region, parent }) => {
                let r = row(&mut t.regions, &mut regions, rid(*region));
                r.parent = parent.map(rid);
                r.opened = r.opened.or(at);
            }
            ("region_cancelled", TraceData::RegionCancel { region, reason }) => {
                let r = row(&mut t.regions, &mut regions, rid(*region));
                if reason.message.as_deref() != Some(OWNED_REGION_CLOSE) {
                    r.cancel_requested = r.cancel_requested.or(at);
                }
            }
            ("region_close_begin", TraceData::Region { region, .. }) => {
                let r = row(&mut t.regions, &mut regions, rid(*region));
                r.close_begin = r.close_begin.or(at);
            }
            ("region_close_complete", TraceData::Region { region, .. }) => {
                row(&mut t.regions, &mut regions, rid(*region)).closed = at;
            }
            ("spawn", TraceData::Task { task, region }) => {
                let r = row(&mut t.tasks, &mut tasks, tid(*task));
                r.region = rid(*region);
                r.spawned = r.spawned.or(at);
            }
            ("cancel_request", TraceData::Cancel { task, region, reason }) => {
                let r = row(&mut t.tasks, &mut tasks, tid(*task));
                if r.cancel_requested.is_none() {
                    r.cancel_requested = at;
                    r.cancel_kind = Some(debug_kind(reason));
                }
                if r.region.is_empty() {
                    r.region = rid(*region);
                }
            }
            ("complete", TraceData::Task { task, region }) => {
                let r = row(&mut t.tasks, &mut tasks, tid(*task));
                r.completed = at;
                if r.region.is_empty() {
                    r.region = rid(*region);
                }
            }
            (kind, TraceData::Obligation { obligation, task, kind: ok, abort_reason, .. }) => {
                let r = row(&mut t.obligations, &mut obligations, oid(*obligation));
                r.kind = ok.as_str().to_string();
                r.task = tid(*task);
                match kind {
                    "obligation_reserve" => {
                        r.reserved = at;
                        r.state = "reserved".into();
                    }
                    "obligation_commit" => {
                        r.resolved = at;
                        r.state = "committed".into();
                    }
                    "obligation_abort" => {
                        r.resolved = at;
                        r.state = "aborted".into();
                        r.reason = abort_reason.map(|a| a.as_str().to_string());
                    }
                    "obligation_leak" => {
                        r.resolved = at;
                        r.state = "leaked".into();
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    t
}

fn obligations_json(t: &Tables) -> Vec<Value> {
    t.obligations
        .iter()
        .map(|(id, o)| json!({
            "id": id, "kind": o.kind, "task": o.task, "reserved": o.reserved,
            "resolved": o.resolved, "state": o.state, "reason": o.reason,
        }))
        .collect()
}

/* ========== hero: a server, two requests, one cancel ========== */

/// Which region the visitor cancels.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Target {
    None,
    Server,
    Request1,
    Request2,
}

/// Each region's finalizer: what it does and how long it works (virtual ms). It runs whenever the
/// region finalizes, cancelled or not.
const FINALIZERS: [(&str, &str, u64); 3] = [
    ("request-1", "release resources", 10),
    ("request-2", "flush partial upload", 30),
    ("server", "close listeners", 15),
];

fn hero(request: &Value) -> Out {
    let seed = seed_of(request, 7)?;
    // Clamped, like a slider; `cancel_ms` in the response is the time the run used.
    let cancel_ms = clamped(request, "cancel_ms", 120, 0..=2_000)?;
    let cancel = choice(request, "cancel", &["request-2", "request-1", "server", "none"])?;
    let target = match cancel {
        "server" => Target::Server,
        "request-1" => Target::Request1,
        "request-2" => Target::Request2,
        _ => Target::None,
    };
    let ledger = Arc::new(Ledger::default());
    let requests: Requests = Arc::default();
    let (ready, ready_rx) = oneshot::channel::<()>();
    let (l, r) = (Arc::clone(&ledger), Arc::clone(&requests));
    let (mut lab, handle) = start_lab(timed(seed), true, move |cx| hero_body(cx, l, r, ready_rx, target, cancel_ms))?;

    // Run the opening instant: the program opens its regions, spawns its tasks (each starts its work
    // and waits on a timer), and waits for `ready`. Then give each region an async finalizer with
    // `RuntimeState::register_async_finalizer`, the call `Scope::defer_async` makes, and let the
    // program go on, so even a cancel at 0 ms finds them in place. The runtime runs a finalizer when
    // its region finalizes, after its tasks have drained: masked, in a task of its own, under the
    // finalizer budget. This is the timed part of cleanup in asupersync's protocol (request, drain,
    // finalize); a cancelled task's own drain resolves its obligation at once, and its region's close
    // waits for both.
    lab.run_until_idle();
    let attached = attach_finalizers(&mut lab, &ledger, &lock(&requests));
    match &attached {
        Ok(()) => {
            let _ = ready.send_blocking(());
        }
        // Dropping `ready` ends the program; the run still drains, so nothing is left open.
        Err(_) => drop(ready),
    }
    let run = finish(lab, handle, Mode::Plain)?;
    attached?;
    output("hero", run.output)?;

    let t = tables(&run.events);
    let name = |id: &str| ledger.name_of(id);
    let outcomes = lock(&ledger.outcomes).clone();
    let finalizers = lock(&ledger.finalizers).clone();
    // Finalizers run as runtime tasks of their own; they are reported apart from the program's tasks.
    let is_finalizer = |id: &str| finalizers.iter().any(|f| f["id"] == id);
    Ok(json!({
        "op": "hero",
        "seed": seed,
        "cancel": cancel,
        "cancel_ms": cancel_ms,
        "regions": t.regions.iter().map(|(id, r)| json!({
            "id": id, "name": name(id), "parent": r.parent, "opened": r.opened,
            "cancel_requested": r.cancel_requested, "close_begin": r.close_begin, "closed": r.closed,
        })).collect::<Vec<_>>(),
        "tasks": t.tasks.iter().filter(|(id, _)| !is_finalizer(id)).map(|(id, r)| json!({
            "id": id, "name": name(id), "region": r.region, "spawned": r.spawned,
            "cancel_requested": r.cancel_requested, "cancel_kind": r.cancel_kind,
            "completed": r.completed, "outcome": outcomes.get(id),
        })).collect::<Vec<_>>(),
        "finalizers": finalizers,
        "obligations": obligations_json(&t),
        "notes": ledger.notes(),
        // Lifecycle events in trace order: within one instant, `seq` is the order things happened.
        "order": lifecycle_events(&run.events),
        "events_count": run.events.len(),
        "report": report_json(&run.report, ORIGIN_NS),
    }))
}

/// The regions the program opened, for the harness to give finalizers.
type Requests = Arc<StdMutex<Vec<(&'static str, RegionId)>>>;

fn attach_finalizers(lab: &mut LabRuntime, ledger: &Arc<Ledger>, opened: &[(&'static str, RegionId)]) -> Result<(), Fail> {
    if opened.len() != FINALIZERS.len() {
        return Err(Fail("hero: the program did not open its regions".into()));
    }
    for &(region_name, region) in opened {
        let &(_, what, finalize_ms) = FINALIZERS
            .iter()
            .find(|(name, ..)| *name == region_name)
            .ok_or_else(|| Fail(format!("hero: no finalizer for {region_name}")))?;
        let ledger = Arc::clone(ledger);
        let registered = lab.state.register_async_finalizer(region, async move {
            let Some(cx) = Cx::current() else { return };
            let start = rel(cx.now());
            ledger.note(&cx, "finalizer", Some("start".into()));
            let _ = sleep_cx(&cx, ms(finalize_ms)).await;
            ledger.note(&cx, "finalizer", Some("end".into()));
            lock(&ledger.finalizers).push(json!({
                "id": tid(cx.task_id()), "region": rid(cx.region_id()), "name": what,
                "start": start, "end": rel(cx.now()),
            }));
        });
        if !registered {
            return Err(Fail(format!("hero: {region_name} refused its finalizer")));
        }
    }
    Ok(())
}

async fn hero_body(cx: Cx, ledger: Arc<Ledger>, requests: Requests, mut ready: oneshot::Receiver<()>, target: Target, cancel_ms: u64) -> Result<(), String> {
    let err = |e: &dyn Display| e.to_string();
    ledger.name(rid(cx.region_id()), "root");
    ledger.name(tid(cx.task_id()), "main");
    let stop_at = cx.now() + ms(350);
    let (tx, _responses) = mpsc::channel::<u32>(8);

    // The server region and its two long-lived tickers.
    let server = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| err(&e))?;
    ledger.name(rid(server.region_id()), "server");
    let scx = server.cx().clone();
    let mut listener = spawn(&scx, &ledger, move |cx, l| ticker(cx, l, "listener", 25, stop_at))?;

    // request-1 finishes on its own unless the visitor cancels it (or the server) early.
    let req1 = scx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| err(&e))?;
    ledger.name(rid(req1.region_id()), "request-1");
    let t1 = tx.clone();
    let mut r1_handler = spawn(req1.cx(), &ledger, move |cx, l| handler(cx, l, t1, 30))?;
    let mut r1_db = spawn(req1.cx(), &ledger, move |cx, l| {
        worker(cx, l, "db", ObligationKind::Transaction, 90)
    })?;

    // request-2 runs long enough to be mid-flight when the visitor cancels.
    let req2 = scx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| err(&e))?;
    ledger.name(rid(req2.region_id()), "request-2");
    let t2 = tx.clone();
    let mut r2_handler = spawn(req2.cx(), &ledger, move |cx, l| handler(cx, l, t2, 260))?;
    let mut r2_upload = spawn(req2.cx(), &ledger, move |cx, l| {
        worker(cx, l, "upload", ObligationKind::IoOp, 300)
    })?;
    let mut metrics = spawn(&scx, &ledger, move |cx, l| ticker(cx, l, "metrics", 40, stop_at))?;
    drop(tx);
    lock(&requests).extend([
        ("request-1", req1.region_id()),
        ("request-2", req2.region_id()),
        ("server", server.region_id()),
    ]);
    // The harness gives each region its finalizer while this waits (see `hero`).
    ready.recv(&cx).await.map_err(|e| format!("hero: not started: {e}"))?;

    // Each region closes once its own work is done; the visitor's cancel can cut in until then.
    let slots = [StdMutex::new(Some(req1)), StdMutex::new(Some(req2)), StdMutex::new(Some(server))];
    let [req1_slot, req2_slot, server_slot] = &slots;
    let canceller = async {
        let (slot, name) = match target {
            Target::None => return,
            Target::Server => (server_slot, "server"),
            Target::Request1 => (req1_slot, "request-1"),
            Target::Request2 => (req2_slot, "request-2"),
        };
        let _ = sleep_cx(&cx, ms(cancel_ms)).await;
        let guard = lock(slot);
        match guard.as_ref() {
            Some(region) => {
                ledger.note(&cx, "cancel", Some(format!("{name} {}", rid(region.region_id()))));
                let _ = region.cancel(user_cancel(&cx, "visitor pressed cancel"));
            }
            None => ledger.note(&cx, "cancel", Some(format!("{name} already closed"))),
        }
    };
    let request_1 = async {
        join_task(&cx, &ledger, &mut r1_handler, "handler").await;
        join_task(&cx, &ledger, &mut r1_db, "db").await;
        close_slot(&cx, &ledger, req1_slot, "request-1").await;
    };
    let request_2 = async {
        join_task(&cx, &ledger, &mut r2_handler, "handler").await;
        join_task(&cx, &ledger, &mut r2_upload, "upload").await;
        close_slot(&cx, &ledger, req2_slot, "request-2").await;
    };
    let server_work = async {
        join_task(&cx, &ledger, &mut listener, "listener").await;
        join_task(&cx, &ledger, &mut metrics, "metrics").await;
    };
    // The server closes after both requests have closed and its own tasks have finished.
    let work = async {
        join_all(vec![Box::pin(request_1), Box::pin(request_2), Box::pin(server_work)]).await;
        close_slot(&cx, &ledger, server_slot, "server").await;
    };
    // A cancel that falls due after everything has closed is never sent, and holds nothing open.
    if !alongside(work, canceller).await {
        ledger.note(&cx, "cancel", Some(format!("not sent: everything closed before {cancel_ms} ms")));
    }
    ledger.finish(&cx, "ok");
    Ok(())
}

/// Close a region (if nobody closed it yet) and wait until it is closed: drained and finalized.
async fn close_slot(cx: &Cx, ledger: &Ledger, slot: &StdMutex<Option<ChildRegion>>, name: &str) {
    let region = lock(slot).take();
    if let Some(region) = region {
        let id = rid(region.region_id());
        ledger.note(cx, "close", Some(format!("{name} {id}")));
        match region.close().await {
            Ok(()) => ledger.note(cx, "closed", Some(format!("{name} {id}"))),
            Err(e) => ledger.note(cx, "closed", Some(format!("{name} {id}: {e}"))),
        }
    }
}

/// Wait for a task to finish, and record its name and the runtime's verdict as its outcome: the value
/// it returned, or the `JoinError` that took its place (cancelled before it could return, say).
async fn join_task(cx: &Cx, ledger: &Ledger, handle: &mut TaskHandle<&'static str>, name: &str) {
    let outcome = match handle.join(cx).await {
        Ok(value) => value,
        Err(JoinError::Cancelled(_)) => "cancelled",
        Err(JoinError::Panicked(_)) => "panicked",
        Err(_) => "err",
    };
    let id = tid(handle.task_id());
    ledger.name(id.clone(), name);
    lock(&ledger.outcomes).insert(id, outcome.to_string());
}

/// Spawn `body` into `cx`'s region.
fn spawn<F, Fut>(cx: &Cx, ledger: &Arc<Ledger>, body: F) -> Result<TaskHandle<&'static str>, String>
where
    F: FnOnce(Cx, Arc<Ledger>) -> Fut + Send + 'static,
    Fut: Future<Output = &'static str> + Send + 'static,
{
    let l = Arc::clone(ledger);
    cx.spawn(move |cx| body(cx, l)).map_err(|e| e.to_string())
}

fn cancel_detail(e: &SleepError) -> Option<String> {
    match e {
        SleepError::Cancelled(reason) => Some(debug_kind(reason)),
        other => Some(other.to_string()),
    }
}

/// A request handler: reserve a send permit (two-phase send), work, send. Cancelled, its cleanup
/// branch drops the permit, whose `Drop` aborts the reservation with `ObligationAbortReason::Cancel`.
async fn handler(cx: Cx, ledger: Arc<Ledger>, tx: mpsc::Sender<u32>, work_ms: u64) -> &'static str {
    ledger.start(&cx, "handler");
    let Ok(permit) = tx.reserve(&cx).await else {
        return ledger.finish(&cx, "cancelled");
    };
    ledger.note(&cx, "reserve", Some("send_permit".into()));
    match sleep_cx(&cx, ms(work_ms)).await {
        Ok(()) => {
            let _ = permit.send(1);
            ledger.note(&cx, "commit", Some("send_permit".into()));
            ledger.finish(&cx, "ok")
        }
        Err(e) => {
            ledger.note(&cx, "cancel_seen", cancel_detail(&e));
            ledger.note(&cx, "cleanup_start", Some("give back the send permit".into()));
            drop(permit); // aborts the reservation with reason `cancel`
            ledger.note(&cx, "abort", Some("send_permit".into()));
            ledger.note(&cx, "cleanup_end", None);
            ledger.finish(&cx, "cancelled")
        }
    }
}

/// A worker holding a checked obligation of `kind` while it works: commits it, or, cancelled, aborts
/// it with reason `cancel` in its cleanup branch.
async fn worker(cx: Cx, ledger: Arc<Ledger>, name: &'static str, kind: ObligationKind, work_ms: u64) -> &'static str {
    ledger.start(&cx, name);
    let token = match cx.try_register_obligation_checked(kind, cx.task_id()) {
        Ok(Some(token)) => token,
        other => {
            ledger.note(&cx, "done", Some(format!("no obligation: {other:?}")));
            return ledger.finish(&cx, "err");
        }
    };
    ledger.note(&cx, "reserve", Some(kind.as_str().into()));
    match sleep_cx(&cx, ms(work_ms)).await {
        Ok(()) => {
            token.commit();
            ledger.note(&cx, "commit", Some(kind.as_str().into()));
            ledger.finish(&cx, "ok")
        }
        Err(e) => {
            ledger.note(&cx, "cancel_seen", cancel_detail(&e));
            ledger.note(&cx, "cleanup_start", Some(format!("abort the {}", kind.as_str())));
            token.abort(ObligationAbortReason::Cancel);
            ledger.note(&cx, "abort", Some(kind.as_str().into()));
            ledger.note(&cx, "cleanup_end", None);
            ledger.finish(&cx, "cancelled")
        }
    }
}

/// Ticks every `every_ms` until `stop_at`, or until cancelled.
async fn ticker(cx: Cx, ledger: Arc<Ledger>, name: &'static str, every_ms: u64, stop_at: Time) -> &'static str {
    ledger.start(&cx, name);
    loop {
        if cx.now() >= stop_at {
            return ledger.finish(&cx, "ok");
        }
        if let Err(e) = sleep_cx(&cx, ms(every_ms)).await {
            ledger.note(&cx, "cancel_seen", cancel_detail(&e));
            return ledger.finish(&cx, "cancelled");
        }
        ledger.note(&cx, "tick", None);
    }
}

/* ========== race: first replica wins; losers and their children are drained ========== */

fn race(request: &Value) -> Out {
    let seed = seed_of(request, 1)?;
    let finish_ms: Vec<u64> = match request.get("finish_ms") {
        None | Some(Value::Null) => vec![80, 40, 120],
        Some(Value::Array(values)) if (1..=8).contains(&values.len()) => values
            .iter()
            .map(|v| v.as_u64().filter(|n| (1..=10_000).contains(n)))
            .collect::<Option<_>>()
            .ok_or_else(|| Fail(format!("finish_ms entries must be whole numbers from 1 to 10000, not {}", request["finish_ms"])))?,
        Some(other) => return Err(Fail(format!("finish_ms must be a list of 1 to 8 times, not {other}"))),
    };
    let ledger = Arc::new(Ledger::default());
    let l = Arc::clone(&ledger);
    let times = finish_ms.clone();
    let run = run_lab(timed(seed), true, move |cx| race_body(cx, l, times))?;
    let body = output("race", run.output)?;
    let t = tables(&run.events);
    let task_row = |id: &str| t.tasks.iter().find(|(k, _)| k == id).map(|(_, r)| r);
    let region_row = |id: &str| t.regions.iter().find(|(k, _)| k == id).map(|(_, r)| r);
    let notes = ledger.notes();
    // A branch's cancel comes from its trace's cancel_request event when the trace has one; the race
    // publishes it through each branch's region close, so otherwise the branch's own observation (its
    // cancel_seen note: when, and the CancelKind it saw) is used.
    let seen = |task: &str| notes.iter().find(|n| n["task"] == task && n["code"] == "cancel_seen");
    let branches: Vec<Value> = body["branches"].as_array().cloned().unwrap_or_default().iter().map(|b| {
        let task = b["task"].as_str().unwrap_or("");
        let child = b["child"].as_str().unwrap_or("");
        let row = task_row(task);
        let obligation = t.obligations.iter().find(|(_, o)| o.task == child).map(|(_, o)| o.state.clone());
        json!({
            "name": b["name"], "task": task, "finish_ms": b["finish_ms"],
            "child": { "task": child, "obligation_state": obligation },
            "cancel_requested": row.and_then(|r| r.cancel_requested).map(Value::from)
                .or_else(|| seen(task).map(|n| n["t"].clone())),
            "cancel_kind": row.and_then(|r| r.cancel_kind.clone()).map(Value::from)
                .or_else(|| seen(task).map(|n| n["detail"].clone())),
            "drained_at": b["region"].as_str().and_then(region_row).and_then(|r| r.closed),
        })
    }).collect();
    let winner_task = body["winner_task"].as_str().unwrap_or("");
    Ok(json!({
        "op": "race",
        "seed": seed,
        "branches": branches,
        "winner": body["winner"],
        "winner_done_ns": task_row(winner_task).and_then(|r| r.completed),
        "returned_ns": body["returned_ns"],
        "notes": notes,
        "report": report_json(&run.report, ORIGIN_NS),
    }))
}

/// What a replica's fetch returns.
type Fetched = &'static str;

/// One replica of the race, with the bookkeeping the page reads.
struct Replica {
    finish_ms: u64,
    index: usize,
    name: String,
    ledger: Arc<Ledger>,
    /// Branch index -> (branch task, its prefetch child).
    tasks: Arc<StdMutex<BTreeMap<usize, (String, String)>>>,
}

type RaceError = Box<dyn std::error::Error + Send + Sync>;

async fn race_body(cx: Cx, ledger: Arc<Ledger>, finish_ms: Vec<u64>) -> Result<Value, RaceError> {
    let names: Vec<String> = (0..finish_ms.len()).map(|i| format!("replica-{}", char::from(b'a' + i as u8))).collect();
    let tasks: Arc<StdMutex<BTreeMap<usize, (String, String)>>> = Arc::default();
    let replicas = finish_ms.iter().enumerate().map(|(index, &finish_ms)| Replica {
        finish_ms,
        index,
        name: names[index].clone(),
        ledger: Arc::clone(&ledger),
        tasks: Arc::clone(&tasks),
    });
    // site:begin race
    // Each replica runs in a private region. The first to finish wins, and before race_all_scoped
    // returns, every other branch, and anything it spawned, is cancelled and drained.
    let branches: Vec<RaceFactory<Fetched>> = replicas
        .map(|replica| -> RaceFactory<Fetched> {
            Box::new(move |cx| Box::pin(fetch_from_replica(cx, replica)))
        })
        .collect();
    let report = cx.race_all_scoped(branches).await?;
    let ScopedRaceAllStop::Winner { index: winner } = report.stop else {
        return Err("no replica won".into());
    };
    // site:end
    let returned = rel(cx.now());
    ledger.note(&cx, "done", Some(format!("{} won", names[winner])));
    let tasks = lock(&tasks).clone();
    let branches: Vec<Value> = finish_ms.iter().enumerate().map(|(i, &f)| {
        let (task, child) = tasks.get(&i).cloned().unwrap_or_default();
        json!({
            "name": names[i], "task": task, "child": child, "finish_ms": f,
            "region": report.attempts[i].region_id.map(rid),
        })
    }).collect();
    Ok(json!({
        "branches": branches,
        "winner": names[winner],
        "winner_task": tasks.get(&winner).map(|t| t.0.clone()),
        "returned_ns": returned,
    }))
}

/// One replica: start a "prefetch" child that holds a lease while it works (three quarters of the
/// replica's own time), then do the replica's own work.
async fn fetch_from_replica(cx: Cx, replica: Replica) -> Fetched {
    let Replica { finish_ms, index, name, ledger, tasks } = replica;
    ledger.start(&cx, &name);
    lock(&tasks).entry(index).or_default().0 = tid(cx.task_id());
    let (l, t) = (Arc::clone(&ledger), Arc::clone(&tasks));
    let prefetch_ms = finish_ms * 3 / 4;
    // The child runs in this branch's private region, so the race drains it with the branch.
    let _prefetch = cx.spawn(move |cx| async move {
        l.start(&cx, "prefetch");
        lock(&t).entry(index).or_default().1 = tid(cx.task_id());
        let Ok(Some(lease)) = cx.try_register_obligation_checked(ObligationKind::Lease, cx.task_id()) else {
            return l.finish(&cx, "err");
        };
        l.note(&cx, "reserve", Some("lease".into()));
        match sleep_cx(&cx, ms(prefetch_ms)).await {
            Ok(()) => {
                lease.commit();
                l.note(&cx, "commit", Some("lease".into()));
                l.finish(&cx, "ok")
            }
            Err(e) => {
                l.note(&cx, "cancel_seen", cancel_detail(&e));
                lease.abort(ObligationAbortReason::Cancel);
                l.note(&cx, "abort", Some("lease".into()));
                l.finish(&cx, "cancelled")
            }
        }
    });
    match sleep_cx(&cx, ms(finish_ms)).await {
        Ok(()) => {
            ledger.finish(&cx, "ok");
            "fetched"
        }
        Err(e) => {
            ledger.note(&cx, "cancel_seen", cancel_detail(&e));
            ledger.finish(&cx, "cancelled");
            "cancelled"
        }
    }
}

/* ========== explore: every schedule of a lost update ========== */

/// One step a task took, for the page's narrative.
#[derive(Clone)]
struct Action {
    task: String,
    act: &'static str,
    value: Option<u32>,
}

type ActionLog = Arc<StdMutex<Vec<Action>>>;

fn act(log: &ActionLog, cx: &Cx, act: &'static str, value: Option<u32>) {
    lock(log).push(Action { task: tid(cx.task_id()), act, value });
}

async fn increment(cx: Cx, counter: Arc<AtomicU32>, log: ActionLog) {
    // site:begin explore-bug
    let seen = counter.load(Ordering::SeqCst);
    // site:skip
    act(&log, &cx, "read", Some(seen));
    // site:resume
    yield_now().await; // another task can run here...
    counter.store(seen + 1, Ordering::SeqCst); // ...and its update is overwritten
    // site:skip
    act(&log, &cx, "write", Some(seen + 1));
    // site:resume
    // site:end
}

async fn increment_locked(cx: Cx, counter: Arc<Mutex<u32>>, log: ActionLog) {
    // site:begin explore-fixed
    let Ok(mut value) = OwnedMutexGuard::lock(counter, &cx).await else { return };
    // site:skip
    act(&log, &cx, "lock", None);
    // site:resume
    let seen = *value;
    // site:skip
    act(&log, &cx, "read", Some(seen));
    // site:resume
    yield_now().await; // others can run, but none can take the lock
    *value = seen + 1;
    // site:skip
    act(&log, &cx, "write", Some(seen + 1));
    act(&log, &cx, "unlock", None);
    // site:resume
    // site:end
}

/// One run's shared state, so the run can be judged after it finishes.
struct ExploreRun {
    atomic: Arc<AtomicU32>,
    locked: Arc<Mutex<u32>>,
    log: ActionLog,
}

impl ExploreRun {
    /// The counter after the run, or `None` if the run ended with the lock still held.
    fn final_value(&self, fixed: bool) -> Option<u32> {
        if fixed {
            self.locked.try_lock().ok().map(|v| *v)
        } else {
            Some(self.atomic.load(Ordering::SeqCst))
        }
    }
    fn actions(&self) -> Vec<Value> {
        lock(&self.log)
            .iter()
            .map(|a| json!({ "task": a.task, "act": a.act, "value": a.value }))
            .collect()
    }
}

fn explore(request: &Value) -> Out {
    let workers = uint(request, "workers", 3, 2..=4)? as u32;
    let fixed = flag(request, "fixed", false)?;
    let seed = seed_of(request, 1)?;
    let max_runs = uint(request, "max_runs", 3_000, 1..=20_000)? as usize;
    let limit = uint(request, "limit", 12, 0..=200)? as usize;
    let sweep_seeds = uint(request, "sweep", 32, 1..=1_000)? as usize;
    let passing_shown = 3.min(limit.max(1));

    // A fresh workload per run; each run's shared state is kept to judge it afterwards. Every
    // explorer below calls the factory exactly once per run, in run order, so run i's state is
    // `runs[i]` (counting on from where each explorer started).
    let runs: RefCell<Vec<ExploreRun>> = RefCell::new(Vec::new());
    let factory = |lab: &mut LabRuntime| {
        let region = lab.state.create_root_region(Budget::INFINITE);
        let state = ExploreRun { atomic: Arc::default(), locked: Arc::new(Mutex::new(0)), log: Arc::default() };
        for _ in 0..workers {
            let (atomic, locked, log) = (Arc::clone(&state.atomic), Arc::clone(&state.locked), Arc::clone(&state.log));
            let spawned = lab.state.create_task(region, Budget::INFINITE, async move {
                let cx = Cx::current().expect("lab task Cx");
                if fixed {
                    increment_locked(cx, locked, log).await;
                } else {
                    increment(cx, atomic, log).await;
                }
            });
            if let Ok((task, _join)) = spawned {
                lab.scheduler.lock().schedule(task, 0);
            }
        }
        runs.borrow_mut().push(state);
    };

    let limits = ExactScheduleLimits::new(max_runs, 100_000, 512, 100_000, 64);
    let explorer = ExactScheduleExplorer::new(LabConfig::new(seed), limits);
    let t = Instant::now();
    let report = explorer.explore(&factory).map_err(|e| Fail(format!("explore: {e:?}")))?;
    let explore_ms = t.elapsed().as_secs_f64() * 1e3;
    if runs.borrow().len() != report.runs.len() {
        return Err(Fail(format!("explore: {} workloads for {} runs", runs.borrow().len(), report.runs.len())));
    }
    let finals: Vec<Option<u32>> = runs.borrow().iter().map(|r| r.final_value(fixed)).collect();
    let ok = |i: usize| finals[i] == Some(workers);
    let outcomes: String = (0..report.runs.len()).map(|i| if ok(i) { 'P' } else { 'F' }).collect();
    let failing = outcomes.matches('F').count();

    // The detailed schedules: the first `limit` failures and the first few passes, by index.
    let mut shown: Vec<usize> = (0..report.runs.len()).filter(|&i| !ok(i)).take(limit).collect();
    shown.extend((0..report.runs.len()).filter(|&i| ok(i)).take(passing_shown));
    shown.sort_unstable();
    let schedules: Vec<Value> = shown.iter().map(|&i| {
        let run = &report.runs[i];
        json!({
            "index": i,
            "final": finals[i],
            "ok": ok(i),
            "dispatches": run.execution.decisions().iter()
                .map(|d| dispatch_tid(d.selected().task().unpack())).collect::<Vec<_>>(),
            "enabled_sizes": run.execution.decisions().iter().map(|d| d.enabled().len()).collect::<Vec<_>>(),
            "actions": runs.borrow()[i].actions(),
            "trace_fingerprint": format!("{:016x}", run.lab.trace_fingerprint),
            "termination": format!("{:?}", run.termination),
            "receipt": run.schedule.is_some(),
        })
    }).collect();

    // Replay the first failing schedule from its receipt: the run's `ForcedSchedule`, encoded to its
    // canonical bytes, decoded again, and forced on a fresh runtime with no RNG fallback.
    let first_failing = (0..report.runs.len()).find(|&i| !ok(i) && report.runs[i].schedule.is_some());
    let replay = match first_failing {
        Some(i) => {
            let source = &report.runs[i];
            let receipt = source.schedule.as_ref().ok_or_else(|| Fail("explore: no receipt".into()))?;
            let bytes = receipt.to_canonical_bytes().map_err(|e| Fail(format!("encode: {e:?}")))?;
            let decoded = ForcedSchedule::try_from_canonical_bytes(&bytes, DECODE_LIMITS)
                .map_err(|e| Fail(format!("decode: {e:?}")))?;
            let before = runs.borrow().len();
            let t = Instant::now();
            // The explorer's own runtime: the same configuration, with task-level causality.
            let mut lab = LabRuntime::new_with_task_causality(LabConfig::new(seed));
            factory(&mut lab);
            let forced = lab.run_forced_schedule(&decoded, FORCED_LIMITS);
            let fingerprint = lab.report().trace_fingerprint;
            let replay_ms = t.elapsed().as_secs_f64() * 1e3;
            let value = runs.borrow().get(before).and_then(|r| r.final_value(fixed));
            let same_fingerprint = fingerprint == source.lab.trace_fingerprint;
            json!({
                "index": i,
                "final": value,
                // The same counter value, the same trace class, and every dispatch exactly as recorded
                // (`run_forced_schedule` refuses any divergence).
                "reproduced": forced.is_ok() && value == finals[i] && same_fingerprint,
                "same_fingerprint": same_fingerprint,
                "dispatches": forced.as_ref().ok().map(|r| r.dispatches),
                "failure": forced.as_ref().err().map(|e| format!("{e:?}")),
                "actions": runs.borrow().get(before).map(ExploreRun::actions),
                "receipt_bytes": bytes.len(),
                "replay_ms": replay_ms,
            })
        }
        None => Value::Null,
    };

    // For contrast: plain seed sweeping (ScheduleExplorer) over the same workload.
    let sweep_start = runs.borrow().len();
    let t = Instant::now();
    let mut sweeper = ScheduleExplorer::new(ExplorerConfig::new(seed, sweep_seeds));
    let sweep = sweeper.explore(|lab| {
        factory(lab);
        lab.run_until_quiescent();
    });
    let sweep_ms = t.elapsed().as_secs_f64() * 1e3;
    if runs.borrow().len() - sweep_start != sweep.runs.len() {
        return Err(Fail(format!("explore: {} workloads for {} seeds", runs.borrow().len() - sweep_start, sweep.runs.len())));
    }
    let sweep_failing: Vec<u64> = sweep.runs.iter().enumerate()
        .filter(|(k, _)| runs.borrow()[sweep_start + k].final_value(fixed) != Some(workers))
        .map(|(_, r)| r.seed)
        .collect();

    Ok(json!({
        "op": "explore",
        "workers": workers,
        "fixed": fixed,
        "expected": workers,
        "search": format!("{:?}", report.termination),
        "schedules_explored": report.runs.len(),
        "completed": report.completed_schedules(),
        "failing": failing,
        "passing": report.runs.len() - failing,
        "pending": report.pending_prefixes.len(),
        "omitted": report.omitted_prefixes,
        "outcomes": outcomes,
        "limit": limit,
        "schedules": schedules,
        "replay": replay,
        "explore_ms": explore_ms,
        "seed_sweep": {
            "seeds": sweep.total_runs,
            "classes": sweep.unique_classes,
            "failing_seeds": sweep_failing,
            "sweep_ms": sweep_ms,
        },
    }))
}

/* ========== seeds: one program, many interleavings, exact replay ========== */

/// Three producers each push A/B/C 0..3 into a shared log, yielding between pushes; the root joins them.
fn producers(log: Arc<StdMutex<Vec<String>>>) -> impl FnOnce(Cx) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + 'static {
    move |cx: Cx| {
        Box::pin(async move {
            let mut handles = Vec::new();
            for name in ["A", "B", "C"] {
                let l = Arc::clone(&log);
                if let Ok(h) = cx.spawn(move |_cx| async move {
                    for i in 0..3 {
                        lock(&l).push(format!("{name}{i}"));
                        yield_now().await;
                    }
                }) {
                    handles.push(h);
                }
            }
            for mut h in handles {
                let _ = h.join(&cx).await;
            }
        })
    }
}

struct SeedRun {
    order: Vec<String>,
    report: LabRunReport,
    schedule: Option<ForcedSchedule>,
    replayed: Option<ForcedScheduleReport>,
}

fn seeds_run(seed: u64, mode: Mode<'_>) -> Result<SeedRun, Fail> {
    let log: Arc<StdMutex<Vec<String>>> = Arc::default();
    let (lab, handle) = start_lab(LabConfig::new(seed), false, producers(Arc::clone(&log)))?;
    let run = finish(lab, handle, mode)?;
    let order = lock(&log).clone();
    Ok(SeedRun { order, report: run.report, schedule: run.schedule, replayed: run.replayed })
}

/// The dispatch sequence as task labels: which task the scheduler polled at each step.
fn lanes(schedule: &ForcedSchedule) -> Vec<String> {
    schedule.dispatches().iter().map(|d| dispatch_tid(d.task().unpack())).collect()
}

const MAX_SEED_COUNT: u64 = 64;

fn seeds(request: &Value) -> Out {
    let first = uint(request, "first", 1, 0..=MAX_EXACT - MAX_SEED_COUNT)?;
    let count = uint(request, "count", 8, 1..=MAX_SEED_COUNT)?;
    let mut runs = Vec::new();
    let t = Instant::now();
    for seed in first..first + count {
        let r = seeds_run(seed, Mode::Record)?;
        runs.push(json!({
            "seed": seed,
            "order": r.order,
            "dispatches": r.schedule.as_ref().map(lanes),
            "trace_fingerprint": format!("{:016x}", r.report.trace_fingerprint),
            "schedule_hash": format!("{:016x}", r.report.trace_certificate.schedule_hash),
            "event_hash": format!("{:016x}", r.report.trace_certificate.event_hash),
            "steps": r.report.steps_total,
            "lab_test_passed": r.report.lab_test_passed(),
        }));
    }
    let sweep_ms = t.elapsed().as_secs_f64() * 1e3;

    // Replay 1: the same seed again. Replay 2: serialize the recorded dispatch receipt, decode it,
    // and force a fresh runtime (same config; the receipt is bound to it) through exactly those
    // dispatches, with no RNG fallback.
    let a = seeds_run(first, Mode::Record)?;
    let b = seeds_run(first, Mode::Record)?;
    let recorded = a.schedule.as_ref().ok_or_else(|| Fail("no schedule recorded".into()))?;
    let bytes = recorded.to_canonical_bytes().map_err(|e| Fail(format!("encode: {e:?}")))?;
    let decoded = ForcedSchedule::try_from_canonical_bytes(&bytes, DECODE_LIMITS)
        .map_err(|e| Fail(format!("decode: {e:?}")))?;
    let forced = seeds_run(first, Mode::Replay(&decoded))?;
    let forced_receipt = forced.replayed;
    let distinct = |key: &str| runs.iter().map(|r| r[key].to_string()).collect::<BTreeSet<_>>().len();
    Ok(json!({
        "op": "seeds",
        "program": "three producers each push A/B/C 0..3 into a shared log, yielding between pushes",
        "runs": runs,
        "distinct_orders": distinct("order"),
        "distinct_schedule_hashes": distinct("schedule_hash"),
        "distinct_fingerprints": distinct("trace_fingerprint"),
        "replay_same_seed": {
            "seed": first,
            "same_order": a.order == b.order,
            "same_dispatches": a.schedule.as_ref().map(lanes) == b.schedule.as_ref().map(lanes),
            "same_fingerprint": a.report.trace_fingerprint == b.report.trace_fingerprint,
            "same_schedule_hash": a.report.trace_certificate.schedule_hash == b.report.trace_certificate.schedule_hash,
            "same_event_hash": a.report.trace_certificate.event_hash == b.report.trace_certificate.event_hash,
        },
        "replay_from_receipt": {
            "receipt_bytes": bytes.len(),
            "dispatches": forced_receipt.map(|r| r.dispatches),
            "quiescent": forced_receipt.map(|r| r.quiescent),
            "same_order": forced.order == a.order,
            "same_schedule_hash": forced_receipt.map(|r| r.schedule_hash) == Some(a.report.trace_certificate.schedule_hash),
        },
        "sweep_ms": sweep_ms,
    }))
}

/* ========== leak: one forgotten line on the cancel path ========== */

async fn worker_correct(cx: Cx, ledger: Arc<Ledger>) -> Result<(), ObligationAdmissionError> {
    // site:begin leak-correct
    let lease = cx
        .try_register_obligation_checked(ObligationKind::Lease, cx.task_id())?
        .expect("lab tasks carry a runtime");
    // site:skip
    ledger.note(&cx, "reserve", Some("lease".into()));
    // site:resume
    if sleep_cx(&cx, Duration::from_millis(100)).await.is_ok() {
        lease.commit();
    } else {
        // site:skip
        ledger.note(&cx, "cancel_seen", None);
        // site:resume
        // Cancelled mid-work: give the lease back before returning.
        lease.abort(ObligationAbortReason::Cancel);
        // site:skip
        ledger.note(&cx, "abort", Some("lease".into()));
        // site:resume
    }
    // site:end
    ledger.note(&cx, "done", None);
    Ok(())
}

async fn worker_leaky(cx: Cx, ledger: Arc<Ledger>) -> Result<(), ObligationAdmissionError> {
    // site:begin leak-leaky
    let lease = cx
        .try_register_obligation_checked(ObligationKind::Lease, cx.task_id())?
        .expect("lab tasks carry a runtime");
    // site:skip
    ledger.note(&cx, "reserve", Some("lease".into()));
    // site:resume
    if sleep_cx(&cx, Duration::from_millis(100)).await.is_ok() {
        lease.commit();
    } else {
        // site:skip
        ledger.note(&cx, "cancel_seen", None);
        ledger.note(&cx, "done", Some("returned without resolving the lease".into()));
        // site:resume
        // Cancelled mid-work: return early. The lease is dropped, never resolved.
        return Ok(());
    }
    // site:end
    ledger.note(&cx, "done", None);
    Ok(())
}

fn leak(request: &Value) -> Out {
    let seed = seed_of(request, 5)?;
    let correct = choice(request, "variant", &["leaky", "correct"])? == "correct";
    let ledger = Arc::new(Ledger::default());
    let l = Arc::clone(&ledger);
    // The lab panics on a leak by default (right for tests; a panic aborts this module), so report instead.
    let config = timed(seed)
        .panic_on_leak(false)
        .panic_on_futurelock(false)
        .with_cancellation_oracle_warnings();
    let run = run_lab(config, true, move |cx| async move {
        let region = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| e.to_string())?;
        let l2 = Arc::clone(&l);
        region
            .cx()
            .spawn(move |cx| async move {
                l2.note(&cx, "start", None);
                let result = if correct { worker_correct(cx.clone(), Arc::clone(&l2)).await } else { worker_leaky(cx.clone(), Arc::clone(&l2)).await };
                if let Err(e) = result {
                    l2.note(&cx, "done", Some(format!("lease refused: {e:?}")));
                }
            })
            .map_err(|e| e.to_string())?;
        let _ = sleep_cx(&cx, ms(30)).await;
        let id = rid(region.region_id());
        l.note(&cx, "cancel", Some(id.clone()));
        region.cancel(user_cancel(&cx, "shutdown")).map_err(|e| e.to_string())?;
        region.close().await.map_err(|e| e.to_string())?;
        l.note(&cx, "closed", Some(id));
        Ok::<(), String>(())
    })?;
    output("leak", run.output)?;
    let t = tables(&run.events);
    Ok(json!({
        "op": "leak",
        "variant": if correct { "correct" } else { "leaky" },
        "notes": ledger.notes(),
        "obligations": obligations_json(&t),
        "invariant_violations": run.report.invariant_violations,
        "report": report_json(&run.report, ORIGIN_NS),
        "events": lifecycle_events(&run.events),
    }))
}

/* ========== budget: nested deadlines and poll quotas ========== */

/// The largest poll quota a request may set: the spinning worker stops there whatever happens.
const MAX_POLL_QUOTA: u32 = 10_000;

fn budget(request: &Value) -> Out {
    let seed = seed_of(request, 3)?;
    let outer_ms = uint(request, "outer_ms", 100, 1..=10_000)?;
    let inner_ms = uint(request, "inner_ms", 300, 1..=10_000)?;
    let work_ms = uint(request, "work_ms", 500, 0..=10_000)?;
    let poll_quota = uint(request, "poll_quota", 0, 0..=u64::from(MAX_POLL_QUOTA))? as u32;
    let ledger = Arc::new(Ledger::default());
    let l = Arc::clone(&ledger);
    let run = run_lab(timed(seed), true, move |cx| async move {
        let start = cx.now();
        let outer_budget = Budget::new().with_deadline(start + ms(outer_ms));
        let outer = cx
            .open_child_region(ChildRegionSpec::inherit().with_budget(outer_budget))
            .await
            .map_err(|e| e.to_string())?;
        let mut inner_budget = Budget::new().with_deadline(start + ms(inner_ms));
        if poll_quota > 0 {
            inner_budget = inner_budget.with_poll_quota(poll_quota);
        }
        let inner = outer
            .cx()
            .open_child_region(ChildRegionSpec::inherit().with_budget(inner_budget))
            .await
            .map_err(|e| e.to_string())?;
        let l2 = Arc::clone(&l);
        // How many times the runtime polls the worker, counted around its body.
        let polls = Arc::new(AtomicU32::new(0));
        let counted = Arc::clone(&polls);
        let mut h = inner
            .cx()
            .spawn(move |cx| counting_polls(counted, async move {
                let b = cx.budget();
                l2.note(&cx, "start", None);
                let completed = if poll_quota > 0 {
                    // Spin cooperatively: every yield costs one more poll against the quota.
                    loop {
                        if cx.checkpoint().is_err() {
                            break false;
                        }
                        if polls.load(Ordering::SeqCst) > MAX_POLL_QUOTA {
                            break true;
                        }
                        yield_now().await;
                    }
                } else {
                    sleep_cx(&cx, ms(work_ms)).await.is_ok()
                };
                let kind = cx.cancel_reason().map(|r| debug_kind(&r));
                if !completed {
                    l2.note(&cx, "cancel_seen", kind.clone());
                }
                l2.note(&cx, "done", Some(if completed { "ok" } else { "cancelled" }.into()));
                json!({
                    "effective_deadline_ns": b.deadline.map(rel),
                    // The quota as the worker's first poll saw it (that poll already counted); none
                    // without one, though the runtime still counts down from u32::MAX.
                    "effective_poll_quota": (poll_quota > 0).then_some(b.poll_quota),
                    "polls": polls.load(Ordering::SeqCst),
                    "ended_ns": rel(cx.now()),
                    "completed": completed,
                    "cancel_kind": kind,
                })
            }))
            .map_err(|e| e.to_string())?;
        let worker = h.join(&cx).await.map_err(|e| format!("join: {e}"))?;
        let _ = inner.close().await;
        let _ = outer.close().await;
        let meet = outer_budget.meet(inner_budget);
        Ok::<Value, String>(json!({
            "start_ns": rel(start),
            "outer_deadline_ns": rel(start + ms(outer_ms)),
            "inner_deadline_ns": rel(start + ms(inner_ms)),
            "meet": {
                "deadline_ns": meet.deadline.map(rel),
                "poll_quota": (meet.poll_quota != u32::MAX).then_some(meet.poll_quota),
            },
            "worker": worker,
        }))
    })?;
    let body = output("budget", run.output)?;
    Ok(json!({
        "op": "budget",
        "outer_ms": outer_ms,
        "inner_ms": inner_ms,
        "work_ms": work_ms,
        "poll_quota": poll_quota,
        "body": body,
        "notes": ledger.notes(),
        "report": report_json(&run.report, ORIGIN_NS),
        "events": lifecycle_events(&run.events),
    }))
}

/* ========== supervise: restarts with backoff, in virtual time ========== */

/// `ChildSpec` still names a legacy state-threaded start function; managed bindings replace it,
/// so this is never called.
fn unused_legacy_start(_: &Scope<'static, FailFast>, _: &mut RuntimeState, _: &Cx) -> Result<TaskId, SpawnError> {
    Err(SpawnError::RuntimeUnavailable)
}

fn supervise(request: &Value) -> Out {
    let seed = seed_of(request, 11)?;
    let failures = uint(request, "failures", 2, 0..=100)?;
    let max_restarts = uint(request, "max_restarts", 3, 0..=100)? as u32;
    let backoff_ms = uint(request, "backoff_ms", 50, 0..=10_000)?;
    let policy_name = choice(request, "policy", &["one_for_one", "one_for_all"])?;
    let policy = if policy_name == "one_for_all" { RestartPolicy::OneForAll } else { RestartPolicy::OneForOne };
    let ledger = Arc::new(Ledger::default());
    let l = Arc::clone(&ledger);
    let run = run_lab(timed(seed), true, move |cx| async move {
        let lf = Arc::clone(&l);
        let flaky = ManagedChildBinding::new("flaky", ManagedRestartMode::Transient, move |cx: Cx, generation: ManagedGeneration| {
            let l = Arc::clone(&lf);
            async move {
                let (n, start) = (generation.number, rel(cx.now()));
                l.name(tid(cx.task_id()), "flaky");
                l.note(&cx, "start", Some(format!("generation {n}")));
                if let Err(e) = sleep_cx(&cx, ms(40)).await {
                    l.note(&cx, "cancel_seen", cancel_detail(&e));
                    let reason = cx.cancel_reason().unwrap_or_else(|| CancelReason::user("cancelled"));
                    return l.generation_end(&cx, "flaky", n, start, Outcome::Cancelled(reason));
                }
                let outcome = if n <= failures { Outcome::Err("flaky failure") } else { Outcome::Ok(()) };
                l.generation_end(&cx, "flaky", n, start, outcome)
            }
        });
        let ls = Arc::clone(&l);
        let steady = ManagedChildBinding::new("steady", ManagedRestartMode::Transient, move |cx: Cx, generation: ManagedGeneration| {
            let l = Arc::clone(&ls);
            async move {
                let (n, start) = (generation.number, rel(cx.now()));
                l.name(tid(cx.task_id()), "steady");
                l.note(&cx, "start", Some(format!("generation {n}")));
                for _ in 0..12 {
                    if let Err(e) = sleep_cx(&cx, ms(25)).await {
                        l.note(&cx, "cancel_seen", cancel_detail(&e));
                        let reason = cx.cancel_reason().unwrap_or_else(|| CancelReason::user("cancelled"));
                        return l.generation_end(&cx, "steady", n, start, Outcome::Cancelled(reason));
                    }
                }
                l.generation_end(&cx, "steady", n, start, Outcome::Ok(()))
            }
        });
        let supervisor = SupervisorBuilder::new("demo")
            .with_restart_policy(policy)
            .child(ChildSpec::new("flaky", unused_legacy_start))
            .child(ChildSpec::new("steady", unused_legacy_start))
            .compile()
            .map_err(|e| format!("compile: {e:?}"))?
            .bind_managed(
                vec![flaky, steady],
                SupervisionConfig::new(max_restarts, Duration::from_secs(60))
                    .with_restart_policy(policy)
                    .with_backoff(BackoffStrategy::Fixed(ms(backoff_ms))),
            )
            .map_err(|e| format!("bind: {e:?}"))?;
        let mut handle = supervisor.spawn(&cx).map_err(|e| format!("spawn: {e}"))?;
        let report = handle.join().await.map_err(|e| format!("join: {e}"))?;
        Ok::<Value, String>(json!({
            "outcome": format!("{:?}", report.outcome),
            "started": report.started,
            "joined": report.joined,
            "restart_batches": report.restart_batches,
            "escalations": report.escalations,
            "restart_storm_detected": report.restart_storm_detected,
            "children": report.children.iter().map(|c| json!({
                "name": c.name.to_string(),
                "generation": c.generation.number,
                "task": tid(c.generation.task),
                "region": rid(c.generation.region),
                "outcome": format!("{:?}", c.outcome),
                "completed_ns": rel(c.completed_at),
            })).collect::<Vec<_>>(),
        }))
    })?;
    let mut body = output("supervise", run.output)?;
    // Every generation of every child, in start order (ties: child name, then generation). Each one
    // the supervisor started ran its body (the managed binding builds and polls it in one step), so
    // each left a record; a gap would make the figure wrong, so it is an error.
    let mut generations = lock(&ledger.generations).clone();
    if Some(generations.len() as u64) != body["started"].as_u64() {
        return Err(Fail(format!("supervise: {} generations recorded, {} started", generations.len(), body["started"])));
    }
    let key = |g: &Value| (g["start"].as_u64(), g["name"].as_str().map(str::to_owned), g["generation"].as_u64());
    generations.sort_by_key(key);
    body["generations"] = json!(generations);
    Ok(json!({
        "op": "supervise",
        "policy": policy_name,
        "failures": failures,
        "max_restarts": max_restarts,
        "backoff_ms": backoff_ms,
        "body": body,
        "notes": ledger.labelled_notes(),
        "report": report_json(&run.report, ORIGIN_NS),
        "events": lifecycle_events(&run.events),
    }))
}

/* ========== storm: a busy server, cancelled mid-storm ========== */

/// Requests arrive across this window (virtual ms).
const STORM_WINDOW_MS: u64 = 320;
const MAX_STORM_REQUESTS: u64 = 400;
/// How many polls a cancelled task's cleanup may run with the cancel masked (`commit_section`). A
/// timed cleanup takes two: one to start its timer, one when the timer fires.
const CLEANUP_POLLS: u32 = 4;
/// Room for the trace of the largest storm (400 requests, none cancelled: 13 144 events); the buffer
/// grows only as needed. A run that outgrew it would fail rather than report a partial trace.
const STORM_TRACE_CAPACITY: usize = 1 << 16;
/// The server region's finalizer, "close the listener socket" (virtual ms).
const SERVER_FINALIZE_MS: u64 = 4;

/// What one of a request's tasks does: its work, and, should it be cancelled, its cleanup.
#[derive(Clone, Copy)]
struct Work {
    ms: u64,
    cleanup_ms: u64,
}

/// One request of the storm, drawn from the seed. `arrival` is nanoseconds since the run started
/// and always odd, while a cancel falls on a whole millisecond, so no request arrives in the very
/// instant of a cancel: each accepted request's region has its finalizer before anything can close
/// it. Work is whole milliseconds, so no task's natural end shares an instant with a cancel either.
#[derive(Clone, Copy)]
struct StormRequest {
    index: usize,
    arrival: u64,
    handler: Work,
    db: Work,
    upload: Option<Work>,
    finalize_ms: u64,
}

/// A whole number from `lo` to `hi`.
fn uniform(rng: &mut DetRng, lo: u64, hi: u64) -> u64 {
    lo + rng.next_u64() % (hi - lo + 1)
}

/// From `lo` to `hi`, short values likelier: the smaller of two draws.
fn skewed(rng: &mut DetRng, lo: u64, hi: u64) -> u64 {
    uniform(rng, lo, hi).min(uniform(rng, lo, hi))
}

/// `n` requests across the window: most arrive uniformly at random (a Poisson process, given how
/// many arrive), a quarter crowd into three short bursts. Sorted by arrival.
fn storm_plan(n: usize, seed: u64) -> Vec<StormRequest> {
    const MS: u64 = 1_000_000;
    let mut rng = DetRng::new(seed);
    let window = STORM_WINDOW_MS * MS;
    let bursts: Vec<(u64, u64)> = (0..3).map(|_| (uniform(&mut rng, 20, 290) * MS, uniform(&mut rng, 3, 10) * MS)).collect();
    let mut arrivals: Vec<u64> = (0..n)
        .map(|_| {
            if rng.next_usize(4) == 0 {
                let (center, width) = bursts[rng.next_usize(bursts.len())];
                // Around the burst's centre: the sum of two draws peaks there.
                let offset = rng.next_u64() % width + rng.next_u64() % width;
                (center + offset).saturating_sub(width).min(window - 1)
            } else {
                rng.next_u64() % window
            }
        })
        .collect();
    arrivals.sort_unstable();
    arrivals
        .into_iter()
        .enumerate()
        .map(|(index, arrival)| StormRequest {
            index,
            arrival: arrival | 1,
            handler: Work { ms: skewed(&mut rng, 10, 120), cleanup_ms: uniform(&mut rng, 1, 6) },
            db: Work { ms: skewed(&mut rng, 20, 220), cleanup_ms: uniform(&mut rng, 4, 18) },
            upload: (rng.next_usize(3) == 0).then(|| Work { ms: uniform(&mut rng, 60, 300), cleanup_ms: uniform(&mut rng, 2, 10) }),
            finalize_ms: uniform(&mut rng, 1, 3),
        })
        .collect()
}

/// A request's arrival as a virtual time.
fn arrives(req: &StormRequest) -> Time {
    Time::from_nanos(ORIGIN_NS + req.arrival)
}

/// How one of a request's tasks ended, as it tells whoever joins it.
#[derive(Clone, Copy, Debug)]
enum Ended {
    /// It did its work and committed its obligation.
    Done,
    /// It saw the cancel, cleaned up, and aborted its obligation. `cleaned_up` is when the cleanup
    /// ended (`None`: the masked polls ran out first).
    Cancelled { cleaned_up: Option<Time> },
    /// It could not take its obligation.
    NoObligation,
}

/// What the storm's connection tasks and the harness write down as the run goes.
#[derive(Default)]
struct StormLog {
    /// A request's task -> how it ended, as its connection task joined it.
    ended: StdMutex<BTreeMap<String, Result<Ended, String>>>,
    /// A region -> its request (`None`: the server).
    regions: StdMutex<BTreeMap<String, Option<usize>>>,
    /// Regions opened since the harness last looked, which need their finalizers.
    unfinalized: StdMutex<Vec<(Option<usize>, RegionId, u64)>>,
    /// Finalizers that ran: (request or server, start, end).
    finalizers: StdMutex<Vec<(Option<usize>, u64, u64)>>,
    /// The tasks the runtime ran those finalizers in (each in its region).
    finalizer_tasks: StdMutex<BTreeSet<String>>,
    /// Anything that did not go as the program intends; any at all fails the run.
    problems: StdMutex<Vec<String>>,
}

impl StormLog {
    fn opened(&self, request: Option<usize>, region: RegionId, finalize_ms: u64) {
        lock(&self.regions).insert(rid(region), request);
        lock(&self.unfinalized).push((request, region, finalize_ms));
    }
    fn problem(&self, text: String) {
        lock(&self.problems).push(text);
    }
}

/// The handler: reserves a send permit on the response channel (a two-phase send), works, sends
/// the response. Cancelled, it writes a 503 to the client (real work after the cancel, masked as
/// in `storm_work`), then gives the permit back.
async fn storm_handler(cx: Cx, tx: mpsc::Sender<u16>, work: Work) -> Ended {
    let Ok(permit) = tx.reserve(&cx).await else {
        return Ended::NoObligation;
    };
    match sleep_cx(&cx, ms(work.ms)).await {
        Ok(()) => {
            let _ = permit.send(200);
            Ended::Done
        }
        Err(_) => {
            let wrote_503 = commit_section(&cx, CLEANUP_POLLS, sleep_cx(&cx, ms(work.cleanup_ms))).await;
            drop(permit); // aborts the reservation with reason `cancel`
            Ended::Cancelled { cleaned_up: wrote_503.ok().map(|()| cx.now()) }
        }
    }
}

/// The database call and the upload: each holds an obligation of `kind` (a transaction, an I/O
/// operation) while it works, and commits it when done.
async fn storm_work(cx: Cx, kind: ObligationKind, work: Work) -> Ended {
    let Ok(Some(token)) = cx.try_register_obligation_checked(kind, cx.task_id()) else {
        return Ended::NoObligation;
    };
    // site:begin storm-work
    match sleep_cx(&cx, ms(work.ms)).await {
        Ok(()) => {
            token.commit();
            Ended::Done
        }
        Err(_) => {
            // Cancelled: roll back the transaction, or tell the peer the upload is off. That is
            // real work after the cancel, which every checkpoint now refuses; commit_section runs
            // it with the cancel masked, for a few polls at most. Then give the obligation back.
            let cleaned = commit_section(&cx, CLEANUP_POLLS, sleep_cx(&cx, ms(work.cleanup_ms))).await;
            token.abort(ObligationAbortReason::Cancel);
            Ended::Cancelled { cleaned_up: cleaned.ok().map(|()| cx.now()) }
        }
    }
    // site:end
}

/// The listener, in the server's region: a region for each request it accepts, until the server is
/// cancelled. Then it stops accepting, and waits for every request it accepted to drain.
async fn storm_listener(cx: Cx, log: Arc<StormLog>, plan: Vec<StormRequest>, tx: mpsc::Sender<u16>) -> &'static str {
    let mut conns = Vec::new();
    // site:begin storm
    for req in plan {
        // Wait for the next request. Once the server is cancelled, the wait fails: stop accepting.
        if sleep_until_cx(&cx, arrives(&req)).await.is_err() {
            break;
        }
        // Each request it accepts gets a region of its own, inside the server's.
        let Ok(region) = cx.open_child_region(ChildRegionSpec::inherit()).await else {
            // site:skip
            log.problem(format!("request {}: no region", req.index));
            // site:resume
            break;
        };
        // site:skip
        log.opened(Some(req.index), region.region_id(), req.finalize_ms);
        let conn_log = Arc::clone(&log);
        // site:resume
        let (rcx, tx) = (region.cx(), tx.clone());
        let mut tasks = vec![
            rcx.spawn(move |cx| storm_handler(cx, tx, req.handler)),
            rcx.spawn(move |cx| storm_work(cx, ObligationKind::Transaction, req.db)),
        ];
        if let Some(upload) = req.upload {
            tasks.push(rcx.spawn(move |cx| storm_work(cx, ObligationKind::IoOp, upload)));
        }
        // A connection task in the server's region waits for them, then closes the request's region.
        conns.push(cx.spawn(move |cx| async move {
            // site:skip
            if tasks.iter().any(Result::is_err) {
                conn_log.problem(format!("request {}: a task was not admitted", req.index));
            }
            // site:resume
            for task in tasks.iter_mut().flatten() {
                let ended = task.join(&cx).await;
                // site:skip
                lock(&conn_log.ended).insert(tid(task.task_id()), ended.map_err(|e| e.to_string()));
                // site:resume
            }
            let closed = region.close().await;
            // site:skip
            if let Err(e) = closed {
                conn_log.problem(format!("request {}: close: {e}", req.index));
            }
            // site:resume
        }));
    }
    // Stop accepting, and wait for every request accepted to drain.
    for conn in conns.iter_mut().flatten() {
        let _ = conn.join(&cx).await;
    }
    // site:end
    if conns.iter().any(Result::is_err) {
        log.problem("a connection task was not admitted".into());
    }
    if cx.is_cancel_requested() { "cancelled" } else { "ok" }
}

async fn storm_body(cx: Cx, log: Arc<StormLog>, plan: Vec<StormRequest>, mut ready: oneshot::Receiver<()>, cancel_at: Option<u64>) -> Result<(), String> {
    let server = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| e.to_string())?;
    log.opened(None, server.region_id(), SERVER_FINALIZE_MS);
    // A permit for every request: no handler ever waits for one.
    let (tx, _responses) = mpsc::channel::<u16>(plan.len().max(1));
    let l = Arc::clone(&log);
    let mut listener = server.cx().spawn(move |cx| storm_listener(cx, l, plan, tx)).map_err(|e| e.to_string())?;
    // The harness gives the server its finalizer while this waits (see `storm`), so even a cancel
    // at 0 ms finds it in place.
    ready.recv(&cx).await.map_err(|e| format!("storm: not started: {e}"))?;

    let slot = StdMutex::new(Some(server));
    let canceller = async {
        let Some(at_ms) = cancel_at else { return };
        let _ = sleep_cx(&cx, ms(at_ms)).await;
        if let Some(server) = lock(&slot).as_ref() {
            let _ = server.cancel(user_cancel(&cx, "shutdown"));
        }
    };
    // The server closes once its listener has finished, and with it every request it accepted.
    let work = async {
        let _ = listener.join(&cx).await;
        let server = lock(&slot).take();
        if let Some(server) = server
            && let Err(e) = server.close().await
        {
            log.problem(format!("server close: {e}"));
        }
    };
    // A cancel that falls due after the server closed is never sent.
    alongside(work, canceller).await;
    Ok(())
}

/// Give a region its finalizer: `finalize_ms` of work ("flush the access log", "close the listener
/// socket"), which the runtime runs once the region's tasks have drained, masked, in a task of its own.
fn storm_finalizer(lab: &mut LabRuntime, log: &Arc<StormLog>, request: Option<usize>, region: RegionId, finalize_ms: u64) -> bool {
    let log = Arc::clone(log);
    lab.state.register_async_finalizer(region, async move {
        let Some(cx) = Cx::current() else {
            log.problem("a finalizer ran without a context".into());
            return;
        };
        let start = rel(cx.now());
        lock(&log.finalizer_tasks).insert(tid(cx.task_id()));
        if let Err(e) = sleep_cx(&cx, ms(finalize_ms)).await {
            log.problem(format!("finalizer {request:?}: {e}"));
        }
        lock(&log.finalizers).push((request, start, rel(cx.now())));
    })
}

fn storm(request: &Value) -> Out {
    let n = uint(request, "requests", 96, 1..=MAX_STORM_REQUESTS)? as usize;
    // Clamped, like a slider; `cancel_ms` in the response is the time the run used.
    let cancel_ms = clamped(request, "cancel_ms", 160, 0..=1_000)?;
    let cancel = choice(request, "cancel", &["server", "none"])?;
    let seed = seed_of(request, 7)?;
    let plan = storm_plan(n, seed);
    let log = Arc::new(StormLog::default());
    let (ready, ready_rx) = oneshot::channel::<()>();
    let cancel_at = (cancel == "server").then_some(cancel_ms);
    let (l, p) = (Arc::clone(&log), plan.clone());
    let config = crowded(seed, STORM_TRACE_CAPACITY);
    let (mut lab, handle) = start_lab(config, true, move |cx| storm_body(cx, l, p, ready_rx, cancel_at))?;

    // Whenever the program has opened regions, give them their finalizers before time moves on.
    // The server's comes first, in the opening instant; then the program may go on.
    let mut ready = Some(ready);
    drive(&mut lab, |lab| {
        let opened = std::mem::take(&mut *lock(&log.unfinalized));
        for (request, region, finalize_ms) in opened {
            if !storm_finalizer(lab, &log, request, region, finalize_ms) {
                log.problem(format!("{} refused its finalizer", rid(region)));
            }
        }
        if let Some(ready) = ready.take_if(|_| lock(&log.regions).values().any(Option::is_none)) {
            let _ = ready.send_blocking(());
        }
    })?;
    let run = finish(lab, handle, Mode::Plain)?;
    output("storm", run.output)?;
    if let Some(problem) = lock(&log.problems).first() {
        return Err(Fail(format!("storm: {problem}")));
    }
    if run.events.len() >= STORM_TRACE_CAPACITY {
        return Err(Fail("storm: the trace overflowed its buffer".into()));
    }

    let t = tables(&run.events);
    let regions = lock(&log.regions).clone();
    let ended = lock(&log.ended).clone();
    let finalizer_tasks = lock(&log.finalizer_tasks).clone();
    // Each request task holds one obligation, whose kind names the task.
    let held: BTreeMap<&str, &str> = t.obligations.iter().map(|(_, o)| (o.task.as_str(), o.kind.as_str())).collect();
    // The request tasks (those in a request's region, apart from its finalizer), in the order the
    // trace first saw them; each request lists its own. Their outcomes are what they told their
    // connection task.
    let mut index_of = BTreeMap::new();
    let mut per_request: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut tasks = Vec::new();
    for (id, row) in &t.tasks {
        let Some(&Some(r)) = regions.get(&row.region) else { continue };
        if finalizer_tasks.contains(id) {
            continue;
        }
        let kind = match held.get(id.as_str()) {
            Some(&"send_permit") => "handler",
            Some(&"transaction") => "db",
            Some(&"io_op") => "upload",
            other => return Err(Fail(format!("storm: request task {id} holds {other:?}"))),
        };
        let (outcome, cleanup_ns) = match ended.get(id) {
            Some(Ok(Ended::Done)) => ("ok", None),
            Some(Ok(Ended::Cancelled { cleaned_up: Some(at) })) => ("cancelled", Some(rel(*at))),
            other => return Err(Fail(format!("storm: request task {id} ended {other:?}"))),
        };
        index_of.insert(id.clone(), tasks.len());
        per_request[r].push(tasks.len());
        tasks.push(json!({
            "r": r, "kind": kind, "spawned": row.spawned, "cancel_requested": row.cancel_requested,
            "cleanup_ns": cleanup_ns, "completed": row.completed, "outcome": outcome,
        }));
    }
    if tasks.len() != ended.len() {
        return Err(Fail(format!("storm: the trace shows {} request tasks, their connections joined {}", tasks.len(), ended.len())));
    }
    let mut obligations = Vec::new();
    for (id, o) in &t.obligations {
        let Some(&task) = index_of.get(&o.task) else {
            return Err(Fail(format!("storm: obligation {id} is held by {}, not a request task", o.task)));
        };
        obligations.push(json!({
            "r": tasks[task]["r"], "task": task, "kind": o.kind,
            "reserved": o.reserved, "resolved": o.resolved, "state": o.state,
        }));
    }
    let region_of = |request: Option<usize>| {
        let id = regions.iter().find(|(_, r)| **r == request).map(|(id, _)| id.as_str())?;
        t.regions.iter().find(|(k, _)| k == id).map(|(_, row)| row)
    };
    let by_request: BTreeMap<usize, &RegionRow> = regions
        .iter()
        .filter_map(|(id, r)| Some((((*r)?), t.regions.iter().find(|(k, _)| k == id).map(|(_, row)| row)?)))
        .collect();
    let requests: Vec<Value> = plan
        .iter()
        .map(|req| {
            let region = by_request.get(&req.index);
            json!({
                "arrival": req.arrival,
                "accepted": region.is_some(),
                "opened": region.and_then(|r| r.opened),
                "cancel_requested": region.and_then(|r| r.cancel_requested),
                "close_begin": region.and_then(|r| r.close_begin),
                "closed": region.and_then(|r| r.closed),
                "tasks": per_request[req.index],
            })
        })
        .collect();
    let server = region_of(None).ok_or_else(|| Fail("storm: the trace has no server region".into()))?;
    let mut finalizers = lock(&log.finalizers).clone();
    finalizers.sort_by_key(|&(r, start, end)| (start, end, r));

    let accepted = by_request.len();
    let outcome_count = |want: &str| tasks.iter().filter(|k| k["outcome"] == want).count();
    let state_count = |want: &str| obligations.iter().filter(|o| o["state"] == want).count();
    Ok(json!({
        "op": "storm",
        "seed": seed,
        "cancel": cancel,
        "cancel_ms": cancel_ms,
        "requests": requests,
        "tasks": tasks,
        "obligations": obligations,
        "finalizers": finalizers.iter().map(|&(r, start, end)| json!({ "r": r, "start": start, "end": end })).collect::<Vec<_>>(),
        "server": {
            "opened": server.opened, "cancel_requested": server.cancel_requested,
            "close_begin": server.close_begin, "closed": server.closed,
        },
        "totals": {
            "requests": n, "accepted": accepted, "refused": n - accepted, "tasks": tasks.len(),
            "ok": outcome_count("ok"), "cancelled": outcome_count("cancelled"),
            "obligations": obligations.len(), "committed": state_count("committed"),
            "aborted": state_count("aborted"), "leaked": state_count("leaked"),
        },
        "events_count": run.events.len(),
        "report": report_json(&run.report, ORIGIN_NS),
    }))
}

/* ========== hedge: tail latency, hedged requests, losers drained ========== */

/// What a replica call ended with.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Reply {
    Answered,
    Cancelled,
    NoLease,
}

/// One call to a replica: it holds a lease on the replica while the call is open, and commits it
/// with the answer. Cancelled (it lost the hedge), it aborts the lease.
async fn replica(cx: Cx, latency_ns: u64) -> Reply {
    let Ok(Some(lease)) = cx.try_register_obligation_checked(ObligationKind::Lease, cx.task_id()) else {
        return Reply::NoLease;
    };
    match sleep_cx(&cx, Duration::from_nanos(latency_ns)).await {
        Ok(()) => {
            lease.commit();
            Reply::Answered
        }
        Err(_) => {
            lease.abort(ObligationAbortReason::Cancel);
            Reply::Cancelled
        }
    }
}

/// A replica's latency: usually fast, 6 to 30 ms, skewed long like a log-normal (the mean of three
/// uniform draws, taken in log space); `slow_pct` percent of the time slow, 180 to 600 ms, a GC
/// pause or a sick node.
fn replica_latency(rng: &mut DetRng, slow_pct: u64) -> u64 {
    if (rng.next_usize(100) as u64) < slow_pct {
        return uniform(rng, 180_000_000, 600_000_000);
    }
    let unit = |rng: &mut DetRng| (rng.next_u64() >> 11) as f64 / (1u64 << 53) as f64;
    let x = (unit(rng) + unit(rng) + unit(rng)) / 3.0;
    (6.0e6 * 5.0f64.powf(x)) as u64
}

/// One hedged request, as it went.
#[derive(Clone, Copy, Default)]
struct HedgedCall {
    latency: u64,
    backup_started: bool,
    backup_won: bool,
    /// The losing call was cancelled, gave back its lease, and its region closed before the hedge
    /// returned.
    loser_drained: bool,
}

/// Per-request results, written by the request tasks.
type Slots<T> = Arc<StdMutex<Vec<Option<T>>>>;

async fn hedged_request(cx: Cx, primary: u64, backup: u64, hedge: Duration) -> Result<HedgedCall, String> {
    // site:begin hedge
    // Call the primary; if it has not answered within `hedge`, call a backup too. The first answer
    // wins. Before hedge_scoped returns, the loser is cancelled and drained: its lease given back,
    // its region closed.
    let start = cx.now();
    let report = cx
        .hedge_scoped(hedge, move |cx| replica(cx, primary), move |cx| replica(cx, backup))
        .await
        .map_err(|e| e.to_string())?;
    let latency = cx.now().duration_since(start);
    let ScopedHedgeStop::Winner(winner) = report.stop else {
        return Err(format!("no winner: {:?}", report.stop));
    };
    // site:end
    let answered = |task: &ScopedHedgeTask<Reply>| matches!(task, ScopedHedgeTask::Joined(Ok(Reply::Answered)));
    let cancelled = |task: &ScopedHedgeTask<Reply>| matches!(task, ScopedHedgeTask::Joined(Ok(Reply::Cancelled)));
    let backup_won = winner == ScopedHedgeBranch::Backup;
    let (won, lost) = if backup_won { (&report.backup, &report.primary) } else { (&report.primary, &report.backup) };
    if !answered(&won.task) {
        return Err(format!("the winner did not answer: {:?}", won.task));
    }
    if !closed(&report.primary.close) || !closed(&report.backup.close) {
        return Err("a hedge branch's region did not close cleanly".into());
    }
    Ok(HedgedCall {
        latency,
        backup_started: report.backup_started,
        backup_won,
        loser_drained: report.backup_started && cancelled(&lost.task) && closed(&lost.close),
    })
}

/// A private region's close receipt says it closed: drained, finalized, quiescent.
fn closed<C, E>(close: &Option<Result<C, E>>) -> bool {
    close.as_ref().is_some_and(Result::is_ok)
}

/// The latency at percentile `p` (nearest rank) of sorted latencies.
fn percentile(sorted: &[u64], p: u64) -> u64 {
    let rank = (sorted.len() as u64 * p).div_ceil(100).max(1);
    sorted[(rank - 1) as usize]
}

fn latency_json(latencies: &[u64]) -> Value {
    let mut sorted = latencies.to_vec();
    sorted.sort_unstable();
    json!({
        "latency_ns": latencies,
        "p50": percentile(&sorted, 50), "p95": percentile(&sorted, 95),
        "p99": percentile(&sorted, 99), "max": sorted.last(),
    })
}

/// Room for the trace of the busiest hedged run (2 000 requests, every one hedged: 64 001 events); it
/// grows only as needed. A run that outgrew it would fail rather than report a partial trace.
const HEDGE_TRACE_CAPACITY: usize = 1 << 18;

/// Committed, aborted and leaked obligations in a trace.
fn obligation_counts(events: &[TraceEvent]) -> Value {
    let count = |kind: &str| events.iter().filter(|e| e.kind.to_string() == kind).count();
    json!({
        "committed": count("obligation_commit"),
        "aborted": count("obligation_abort"),
        "leaked": count("obligation_leak"),
    })
}

/// The hedge's requests arrive one per virtual millisecond, a steady 1 000 a second.
const HEDGE_ARRIVAL_MS: u64 = 1;

/// Run `n` requests, each its own task with `call(i)` its body, request `i` arriving at `i *
/// every`; collect what each returns.
fn run_requests<T, F, Fut>(seed: u64, capacity: usize, n: usize, every: Duration, call: F) -> Result<(Vec<T>, LabRun<Result<(), String>>), Fail>
where
    T: Send + 'static,
    F: Fn(Cx, usize) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<T, String>> + Send + 'static,
{
    let slots: Slots<T> = Arc::new(StdMutex::new((0..n).map(|_| None).collect()));
    let s = Arc::clone(&slots);
    let config = crowded(seed, capacity);
    let run = run_lab(config, true, move |cx| async move {
        let call = Arc::new(call);
        let origin = cx.now();
        let mut handles = Vec::with_capacity(n);
        for i in 0..n {
            sleep_until_cx(&cx, origin + every * i as u32).await.map_err(|e| e.to_string())?;
            let (call, s) = (Arc::clone(&call), Arc::clone(&s));
            let handle = cx
                .spawn(move |cx| async move {
                    let result = (*call)(cx, i).await;
                    match result {
                        Ok(value) => {
                            lock(&s)[i] = Some(value);
                            Ok(())
                        }
                        Err(e) => Err(format!("request {i}: {e}")),
                    }
                })
                .map_err(|e| e.to_string())?;
            handles.push(handle);
        }
        for mut handle in handles {
            handle.join(&cx).await.map_err(|e| e.to_string())??;
        }
        Ok::<(), String>(())
    })?;
    if run.events.len() >= capacity {
        return Err(Fail("the trace overflowed its buffer".into()));
    }
    let values = std::mem::take(&mut *lock(&slots));
    let values = values.into_iter().collect::<Option<Vec<T>>>().ok_or_else(|| Fail("a request did not finish".into()))?;
    Ok((values, run))
}

fn hedge(request: &Value) -> Out {
    let n = uint(request, "requests", 800, 10..=2_000)? as usize;
    let hedge_ms = uint(request, "hedge_ms", 40, 1..=500)?;
    let slow_pct = uint(request, "slow_pct", 6, 0..=50)?;
    let seed = seed_of(request, 11)?;
    // Each request's primary and backup latencies, the same in both runs. The primary's are odd
    // nanoseconds and the backup's even, while arrivals and the hedge delay are whole milliseconds,
    // so a primary never answers in the very instant its backup starts or answers: every hedge has
    // one winner and one loser that is cancelled.
    let mut rng = DetRng::new(seed);
    let latencies: Arc<Vec<(u64, u64)>> = Arc::new(
        (0..n).map(|_| (replica_latency(&mut rng, slow_pct) | 1, replica_latency(&mut rng, slow_pct) & !1)).collect(),
    );

    // The baseline: the primary alone.
    let l = Arc::clone(&latencies);
    let (baseline, base_run) = run_requests(seed, HEDGE_TRACE_CAPACITY, n, ms(HEDGE_ARRIVAL_MS), move |cx, i| {
        let primary = l[i].0;
        async move {
            let start = cx.now();
            match replica(cx.clone(), primary).await {
                Reply::Answered => Ok(cx.now().duration_since(start)),
                other => Err(format!("{other:?}")),
            }
        }
    })
    .map_err(|Fail(e)| Fail(format!("hedge, baseline: {e}")))?;
    output("hedge", base_run.output)?;

    // Hedged: a backup after `hedge_ms`, first answer wins, the loser drained.
    let l = Arc::clone(&latencies);
    let delay = ms(hedge_ms);
    let (hedged, run) = run_requests(seed, HEDGE_TRACE_CAPACITY, n, ms(HEDGE_ARRIVAL_MS), move |cx, i| {
        let (primary, backup) = l[i];
        hedged_request(cx, primary, backup, delay)
    })
    .map_err(|Fail(e)| Fail(format!("hedge, hedged: {e}")))?;
    output("hedge", run.output)?;

    let hedges = hedged.iter().filter(|h| h.backup_started).count();
    let mut hedged_json = latency_json(&hedged.iter().map(|h| h.latency).collect::<Vec<_>>());
    hedged_json["hedges"] = json!(hedges);
    hedged_json["backup_wins"] = json!(hedged.iter().filter(|h| h.backup_won).count());
    hedged_json["losers_drained"] = json!(hedged.iter().filter(|h| h.loser_drained).count());
    // Extra replica calls, as a share of requests (two decimals).
    hedged_json["extra_load_pct"] = json!((hedges as f64 * 10_000.0 / n as f64).round() / 100.0);
    hedged_json["obligations"] = obligation_counts(&run.events);
    let mut baseline_json = latency_json(&baseline);
    baseline_json["obligations"] = obligation_counts(&base_run.events);
    // The baseline's own run, in brief: every oracle passed and the lab's own test passed.
    baseline_json["oracles_passed"] = json!(base_run.report.oracle_report.all_passed() && base_run.report.lab_test_passed());
    Ok(json!({
        "op": "hedge",
        "seed": seed,
        "requests": n,
        "hedge_ms": hedge_ms,
        "slow_pct": slow_pct,
        "arrival_ms": HEDGE_ARRIVAL_MS,
        "baseline": baseline_json,
        "hedged": hedged_json,
        "report": report_json(&run.report, ORIGIN_NS),
    }))
}

/* ========== breaker: a circuit breaker through an outage ========== */

/// A call's deadline: past it, the call is cancelled and drained, and counts as a failure.
const CALL_TIMEOUT_MS: u64 = 300;
/// How long a call to a service that is down hangs, if nothing stops it (virtual ms).
const HANG_MS: u64 = 3_600_000;
const BUCKET_NS: u64 = 50_000_000;
/// Room for the trace of the busiest breaker run (2 400 calls, 4 s of outage, no breaker: 48 001
/// events); it grows only as needed. A run that outgrew it would fail rather than report a partial trace.
const BREAKER_TRACE_CAPACITY: usize = 1 << 18;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum CallResult {
    Ok,
    Failed,
    Rejected,
}

/// The downstream service. It holds a connection lease while a call is open. Up, it answers after
/// `answer_ns`; down (`None`), it hangs. A call the caller cancels aborts the lease.
async fn downstream(cx: Cx, answer_ns: Option<u64>) -> bool {
    let Ok(Some(lease)) = cx.try_register_obligation_checked(ObligationKind::Lease, cx.task_id()) else {
        return false;
    };
    let wait = answer_ns.map_or(ms(HANG_MS), Duration::from_nanos);
    if sleep_cx(&cx, wait).await.is_ok() {
        lease.commit();
        true
    } else {
        lease.abort(ObligationAbortReason::Cancel);
        false
    }
}

async fn breaker_call(cx: Cx, breaker: Option<Arc<CircuitBreaker>>, answer_ns: Option<u64>) -> Result<CallResult, String> {
    // site:begin breaker
    // With a breaker, ask it first: while it is open the call fails at once, without waiting.
    let permit = match &breaker {
        Some(breaker) => match breaker.acquire_guarded(cx.now()) {
            Ok(permit) => Some(permit),
            Err(_) => return Ok(CallResult::Rejected),
        },
        None => None,
    };
    // The call runs in a region of its own under a 300 ms timeout. Past it, the call is cancelled
    // and drained (its connection lease given back) before timeout_scoped returns.
    let report = cx
        .timeout_scoped(ms(CALL_TIMEOUT_MS), move |cx| downstream(cx, answer_ns))
        .await
        .map_err(|e| e.to_string())?;
    let answered = matches!(report.stop, ScopedTimeoutStop::TaskFinished)
        && matches!(report.task, ScopedTimeoutTask::Joined(Ok(true)));
    // The breaker counts each answer and each failure; enough failures in a row open it.
    match permit {
        Some(permit) if answered => permit.record_success(cx.now()),
        Some(permit) => permit.record_failure("timed out", cx.now()),
        None => {}
    }
    // site:end
    if !report.close.as_ref().is_some_and(Result::is_ok) {
        return Err("the call's region did not close cleanly".into());
    }
    Ok(if answered { CallResult::Ok } else { CallResult::Failed })
}

fn breaker_state_name(state: BreakerState) -> &'static str {
    match state {
        BreakerState::Closed { .. } => "closed",
        BreakerState::Open { .. } => "open",
        BreakerState::HalfOpen { .. } => "half_open",
    }
}

fn breaker(request: &Value) -> Out {
    let rps = uint(request, "rps", 120, 20..=400)?;
    let duration_ms = uint(request, "duration_ms", 3_000, 500..=6_000)?;
    let outage_start_ms = uint(request, "outage_start_ms", 800, 0..=6_000)?;
    let outage_ms = uint(request, "outage_ms", 1_100, 0..=4_000)?;
    let threshold = uint(request, "threshold", 5, 1..=50)? as u32;
    let cooldown_ms = uint(request, "cooldown_ms", 400, 20..=3_000)?;
    let use_breaker = flag(request, "breaker", true)?;
    let seed = seed_of(request, 21)?;

    // Requests at a fixed rate; each one's answer time if the service is up when it calls.
    let n = (duration_ms * rps / 1_000) as usize;
    let (outage_start, outage_end) = (outage_start_ms * 1_000_000, (outage_start_ms + outage_ms) * 1_000_000);
    let mut rng = DetRng::new(seed);
    let plan: Arc<Vec<(u64, Option<u64>)>> = Arc::new(
        (0..n as u64)
            .map(|i| {
                let arrival = i * 1_000_000_000 / rps;
                let answer = skewed(&mut rng, 8_000_000, 25_000_000);
                let down = (outage_start..outage_end).contains(&arrival);
                (arrival, (!down).then_some(answer))
            })
            .collect(),
    );

    // asupersync's CircuitBreaker: open after `threshold` failures in a row; after `cooldown_ms`,
    // let one probe through (half-open); two good probes close it. Every change of state is noted
    // with the virtual time of the call that caused it.
    let states: Arc<StdMutex<Vec<(u64, &'static str)>>> = Arc::new(StdMutex::new(vec![(0, "closed")]));
    let breaker = use_breaker.then(|| {
        let states = Arc::clone(&states);
        let mut policy = CircuitBreakerPolicy {
            name: "downstream".into(),
            failure_threshold: threshold,
            success_threshold: 2,
            open_duration: ms(cooldown_ms),
            half_open_max_probes: 1,
            ..Default::default()
        };
        policy.on_state_change = Some(Arc::new(move |_from: BreakerState, to: BreakerState, _metrics: &CircuitBreakerMetrics| {
            let t = Cx::current().map_or(u64::MAX, |cx| rel(cx.now()));
            lock(&states).push((t, breaker_state_name(to)));
        }));
        Arc::new(CircuitBreaker::new(policy))
    });

    let calls: Slots<(u64, u64, CallResult)> = Arc::new(StdMutex::new(vec![None; n]));
    let (p, b, c) = (Arc::clone(&plan), breaker.clone(), Arc::clone(&calls));
    let config = crowded(seed, BREAKER_TRACE_CAPACITY);
    let run = run_lab(config, true, move |cx| async move {
        let origin = cx.now();
        let mut handles = Vec::with_capacity(p.len());
        for (i, &(arrival, answer)) in p.iter().enumerate() {
            sleep_until_cx(&cx, origin + Duration::from_nanos(arrival)).await.map_err(|e| e.to_string())?;
            let (b, c) = (b.clone(), Arc::clone(&c));
            let handle = cx
                .spawn(move |cx| async move {
                    let start = rel(cx.now());
                    let result = breaker_call(cx.clone(), b, answer).await?;
                    lock(&c)[i] = Some((start, rel(cx.now()), result));
                    Ok::<(), String>(())
                })
                .map_err(|e| e.to_string())?;
            handles.push(handle);
        }
        for mut handle in handles {
            handle.join(&cx).await.map_err(|e| e.to_string())??;
        }
        Ok::<(), String>(())
    })?;
    output("breaker", run.output)?;
    if run.events.len() >= BREAKER_TRACE_CAPACITY {
        return Err(Fail("breaker: the trace overflowed its buffer".into()));
    }
    let calls = std::mem::take(&mut *lock(&calls))
        .into_iter()
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| Fail("breaker: a call did not finish".into()))?;
    let states = lock(&states).clone();
    if states.iter().any(|&(t, _)| t == u64::MAX) {
        return Err(Fail("breaker: a state change outside any task".into()));
    }

    // 50 ms buckets, from the first call to the last answer. Offered and rejected calls count where
    // they arrive; answers and failures where they end, with the p95 of those calls' latencies;
    // in_flight is the most calls open at once with the service during the bucket.
    let last_end = calls.iter().map(|c| c.1).max().unwrap_or(0);
    let buckets = ((duration_ms + CALL_TIMEOUT_MS) * 1_000_000).max(last_end + 1).div_ceil(BUCKET_NS) as usize;
    let bucket = |t: u64| ((t / BUCKET_NS) as usize).min(buckets - 1);
    let (mut offered, mut ok, mut failed, mut rejected) = (vec![0u32; buckets], vec![0u32; buckets], vec![0u32; buckets], vec![0u32; buckets]);
    let mut ended: Vec<Vec<u64>> = vec![Vec::new(); buckets];
    // Calls open with the service: +1 when one starts, -1 when it ends (ends first at a tie).
    let mut changes: Vec<(u64, i32)> = Vec::new();
    for &(start, end, result) in &calls {
        offered[bucket(start)] += 1;
        match result {
            CallResult::Rejected => rejected[bucket(start)] += 1,
            CallResult::Ok | CallResult::Failed => {
                if result == CallResult::Ok { ok[bucket(end)] += 1 } else { failed[bucket(end)] += 1 }
                ended[bucket(end)].push(end - start);
                changes.extend([(start, 1), (end, -1)]);
            }
        }
    }
    changes.sort_unstable_by_key(|&(t, d)| (t, d));
    let mut in_flight = vec![0i32; buckets];
    let (mut open, mut next) = (0i32, 0usize);
    for (b, peak) in in_flight.iter_mut().enumerate() {
        // A call that ends at the bucket's first instant is not open in it: let it go before the
        // count starts (a timeout that started on a bucket boundary ends on one).
        let first = b as u64 * BUCKET_NS;
        while next < changes.len() && changes[next] == (first, -1) {
            open -= 1;
            next += 1;
        }
        *peak = open;
        let end = first + BUCKET_NS;
        while next < changes.len() && (changes[next].0 < end || b == buckets - 1) {
            open += changes[next].1;
            *peak = (*peak).max(open);
            next += 1;
        }
    }
    let p95: Vec<Option<u64>> = ended
        .iter_mut()
        .map(|l| {
            l.sort_unstable();
            (!l.is_empty()).then(|| percentile(l, 95))
        })
        .collect();
    let count = |want: CallResult| calls.iter().filter(|c| c.2 == want).count();
    let waiting: u64 = calls.iter().filter(|c| c.2 == CallResult::Failed).map(|c| c.1 - c.0).sum();
    Ok(json!({
        "op": "breaker",
        "seed": seed,
        "rps": rps,
        "duration_ms": duration_ms,
        "outage_start_ms": outage_start_ms,
        "outage_ms": outage_ms,
        "threshold": threshold,
        "cooldown_ms": cooldown_ms,
        "breaker": use_breaker,
        "timeout_ms": CALL_TIMEOUT_MS,
        "buckets": {
            "t_ns": (0..buckets as u64).map(|b| b * BUCKET_NS).collect::<Vec<_>>(),
            "offered": offered, "ok": ok, "failed": failed, "rejected": rejected,
            "in_flight": in_flight, "p95_ns": p95,
        },
        "states": if use_breaker {
            states.iter().map(|&(t, state)| json!({ "t": t, "state": state })).collect::<Vec<_>>()
        } else {
            Vec::new()
        },
        "totals": {
            "offered": n, "ok": count(CallResult::Ok), "failed": count(CallResult::Failed),
            "rejected": count(CallResult::Rejected), "time_waiting_on_failures_ns": waiting,
        },
        "obligations": obligation_counts(&run.events),
        "report": report_json(&run.report, ORIGIN_NS),
    }))
}

/* ========== actors: a supervised GenServer, its callers, a crash and a restart ========== */

/// The supervisor's pause before it restarts a failed ledger (virtual ms).
const LEDGER_BACKOFF_MS: u64 = 20;
/// The ledger's mailbox: room for every client's call and cast at once, so no sender waits for a slot.
const LEDGER_MAILBOX: usize = 64;
const AUDIT_NOTES: [&str; 5] = ["limit check", "statement run", "fraud screen", "reconcile", "kyc refresh"];

/// A call to the ledger. The reply is the balance (after the deposit).
#[derive(Clone, Copy)]
enum Request {
    Deposit(u64),
    Balance,
}

/// A cast to the ledger: an audit note, fire and forget.
struct Audit(&'static str);

/// What a client sends at one step of its plan.
#[derive(Clone, Copy)]
enum Msg {
    Call(Request),
    Cast(&'static str),
}

/// One step of a client's plan: think, then send.
#[derive(Clone, Copy)]
struct Step {
    think_ms: u64,
    msg: Msg,
}

/// A message as the figure labels it.
fn msg_label(msg: Msg) -> String {
    match msg {
        Msg::Call(Request::Deposit(n)) => format!("deposit {n}"),
        Msg::Call(Request::Balance) => "balance".into(),
        Msg::Cast(note) => format!("audit: {note}"),
    }
}

/// Each client's plan, drawn from the seed: `calls` calls (two in three a deposit of 1 to 20, else a
/// balance), and between calls, one time in three, an audit cast; 2 to 15 ms of thinking before
/// each. A plan ends with a call, so by the time every client has its last answer, the ledger has
/// handled every cast sent to it (its mailbox is first in, first out).
fn actor_plans(clients: usize, calls: usize, seed: u64) -> Vec<Vec<Step>> {
    let mut rng = DetRng::new(seed);
    (0..clients)
        .map(|_| {
            let mut plan = Vec::new();
            for i in 0..calls {
                if i > 0 && rng.next_usize(3) == 0 {
                    let note = AUDIT_NOTES[rng.next_usize(AUDIT_NOTES.len())];
                    plan.push(Step { think_ms: uniform(&mut rng, 2, 15), msg: Msg::Cast(note) });
                }
                let request = if rng.next_usize(3) == 0 { Request::Balance } else { Request::Deposit(uniform(&mut rng, 1, 20)) };
                plan.push(Step { think_ms: uniform(&mut rng, 2, 15), msg: Msg::Call(request) });
            }
            plan
        })
        .collect()
}

/// The ledger generation clients call. Each generation publishes itself here once its server is up.
#[derive(Clone)]
struct Live {
    generation: u64,
    server: GenServerRef<LedgerServer>,
    /// The server's task (its runtime id), which the monitor watches.
    task: TaskId,
}

/// What every generation of the ledger shares.
struct LedgerShared {
    /// Calls handled by every generation, counted together: the `crash_at`-th one fails (0: none).
    calls: Arc<AtomicU64>,
    crash_at: u64,
    seed: u64,
    directory: watch::Sender<Option<Live>>,
    log: Arc<ActorLog>,
}

/// The ledger: a GenServer holding a balance. Each generation starts from 0.
struct LedgerServer {
    generation: u64,
    balance: u64,
    calls: Arc<AtomicU64>,
    crash_at: u64,
    crashed: bool,
    /// Told the server's task id once the server has run its init.
    started: Option<oneshot::Sender<TaskId>>,
    /// How long each message takes, drawn per generation.
    rng: DetRng,
    log: Arc<ActorLog>,
}

impl LedgerServer {
    /// 1 to 4 ms of work for one message.
    fn work(&mut self) -> Duration {
        ms(uniform(&mut self.rng, 1, 4))
    }
}

/// What a GenServer's handlers return.
type Handler<'a> = Pin<Box<dyn Future<Output = ()> + Send + 'a>>;

// site:begin actors
impl GenServer for LedgerServer {
    type Call = Request;
    type Reply = u64;
    type Cast = Audit; // handle_cast files the note: 1 to 4 ms of work
    // site:skip
    type Info = SystemMsg;
    // site:resume

    fn handle_call(&mut self, cx: &Cx, request: Request, reply: gen_server::Reply<u64>) -> Handler<'_> {
        let cx = cx.clone();
        Box::pin(async move {
            // site:skip
            let k = self.log.handled(self.generation, msg_label(Msg::Call(request)), &cx);
            // site:resume
            let crash = self.calls.fetch_add(1, Ordering::SeqCst) + 1 == self.crash_at;
            let _ = sleep_cx(&cx, self.work()).await; // 1 to 4 ms of work
            if crash {
                // Fail before applying it: give up the reply (the call fails; its obligation is
                // aborted) and cancel this server, whose loop stops and aborts the calls queued.
                let _ = reply.abort();
                self.crashed = true;
                cx.cancel_with(CancelKind::User, Some("ledger crashed"));
                // site:skip
                self.log.finished(self.generation, k, None, true, &cx);
                // site:resume
                return;
            }
            if let Request::Deposit(amount) = request {
                self.balance += amount;
            }
            let _ = reply.send(self.balance);
            // site:skip
            self.log.finished(self.generation, k, Some(self.balance), false, &cx);
            // site:resume
        })
    }
    // site:skip

    fn handle_cast(&mut self, cx: &Cx, audit: Audit) -> Handler<'_> {
        let cx = cx.clone();
        Box::pin(async move {
            let k = self.log.handled(self.generation, msg_label(Msg::Cast(audit.0)), &cx);
            let _ = sleep_cx(&cx, self.work()).await; // file the note
            self.log.finished(self.generation, k, None, false, &cx);
        })
    }

    /// Tell the generation that spawned this server that it is up (its start waits for this, as
    /// OTP's start_link waits for init), with the server's task id.
    fn on_start(&mut self, cx: &Cx) -> Handler<'_> {
        if let Some(started) = self.started.take() {
            let _ = started.send(cx, cx.task_id());
        }
        Box::pin(async {})
    }
    // site:resume
}

// site:skip
/// A client: think, then call or cast, step by step. A call that fails waits for the ledger's next
/// generation, and goes again.
// site:resume
async fn ledger_client(cx: Cx, me: Lane, mut ledger: watch::Receiver<Option<Live>>, plan: Vec<Step>) {
    // site:skip
    me.started(&cx);
    // site:resume
    let mut failed = 0; // the last generation a call of ours failed on
    for step in plan {
        let _ = sleep_cx(&cx, ms(step.think_ms)).await;
        loop {
            // The generation the supervisor has up (after a failure, a newer one).
            let up = ledger.wait_for(&cx, |l| l.as_ref().is_some_and(|l| l.generation > failed)).await;
            let Ok(Some(live)) = up.map(|l| l.clone_inner()) else { return };
            // site:skip
            let row = me.sent(live.generation, step.msg, &cx);
            // site:resume
            match step.msg {
                // Fire and forget: a note cast to a ledger that is down is lost.
                Msg::Cast(note) => {
                    let _ = live.server.cast(&cx, Audit(note)).await;
                }
                Msg::Call(request) => {
                    let answer = live.server.call(&cx, request).await;
                    // site:skip
                    me.answered(row, &answer, &cx);
                    // site:resume
                    if answer.is_err() {
                        failed = live.generation; // it went down: wait for the restart, and go again
                        continue;
                    }
                }
            }
            break;
        }
    }
}
// site:end

/// One generation of the supervised child `ledger`: spawn the server in this generation's region,
/// wait for its init (as OTP's start_link does), publish it, and wait for it to stop. A crash is
/// this child's failure, `Outcome::Err`, which the supervisor restarts after its backoff; a stop at
/// shutdown is a cancellation, which it does not.
async fn ledger_generation(cx: Cx, managed: ManagedGeneration, shared: Arc<LedgerShared>) -> Outcome<(), &'static str> {
    let (generation, start) = (managed.number, rel(cx.now()));
    let log = &shared.log;
    let (started, mut up) = oneshot::channel::<TaskId>();
    let server = LedgerServer {
        generation,
        balance: 0,
        calls: Arc::clone(&shared.calls),
        crash_at: shared.crash_at,
        crashed: false,
        started: Some(started),
        rng: DetRng::new(shared.seed ^ generation.wrapping_mul(0x9E37_79B9_7F4A_7C15)),
        log: Arc::clone(log),
    };
    let mut server = match cx.spawn_gen_server(server, LEDGER_MAILBOX) {
        Ok(server) => server,
        Err(e) => {
            log.problem(format!("generation {generation}: spawn: {e}"));
            return Outcome::Err("the ledger could not start");
        }
    };
    let task = up.recv(&cx).await.ok();
    let up_at = task.map(|_| (rel(cx.now()), log.next()));
    if let Some(task) = task {
        let _ = shared.directory.send(Some(Live { generation, server: server.server_ref(), task }));
    } else {
        log.problem(format!("generation {generation}: the server never started"));
    }
    // Until the server stops: it crashed, or the application is stopping.
    let stopped = server.join(&cx).await;
    let outcome = match &stopped {
        Ok(ledger) if ledger.crashed => Outcome::Err("ledger crashed"),
        _ => match cx.cancel_reason() {
            Some(reason) => Outcome::Cancelled(reason),
            None => Outcome::Ok(()),
        },
    };
    let label = match &outcome {
        Outcome::Ok(()) => "ok",
        Outcome::Err(_) => "err",
        Outcome::Cancelled(_) => "cancelled",
        Outcome::Panicked(_) => "panicked",
    };
    let end = (rel(cx.now()), log.next());
    lock(&log.generations).push(GenerationRecord {
        generation,
        task,
        start,
        up: up_at,
        end,
        outcome: label,
        balance: stopped.as_ref().ok().map(|ledger| ledger.balance),
    });
    outcome
}

/// The monitor: it watches each generation of the ledger the supervisor starts. When the watched
/// server's task ends, for any reason, the runtime sends it one DOWN with the reason.
async fn ledger_monitor(cx: Cx, mut ledger: watch::Receiver<Option<Live>>, log: Arc<ActorLog>) {
    let mut watched = 0;
    loop {
        let up = ledger.wait_for(&cx, |l| l.as_ref().is_some_and(|l| l.generation > watched)).await;
        let Ok(Some(live)) = up.map(|l| l.clone_inner()) else { return };
        watched = live.generation;
        let monitor = match cx.monitor(live.task).await {
            Ok(monitor) => monitor,
            Err(e) => return log.problem(format!("monitor generation {}: {e}", live.generation)),
        };
        // Cancelled at shutdown, before the ledger is: it stops watching.
        let Ok(down) = monitor.down(&cx).await else { return };
        let reason = match &down.reason {
            DownReason::Normal => "normal".to_string(),
            DownReason::Error(e) => format!("error: {e}"),
            DownReason::Cancelled(r) => format!("cancelled ({r})"),
            DownReason::Panicked(p) => format!("panicked: {p}"),
        };
        let received = (rel(cx.now()), log.next());
        lock(&log.downs).push(DownRecord { generation: live.generation, task: down.monitored, received, reason, normal: down.reason.is_normal() });
    }
}

async fn actors_body(cx: Cx, shared: Arc<LedgerShared>, live: watch::Receiver<Option<Live>>, plans: Vec<Vec<Step>>) -> Result<Value, String> {
    let err = |e: &dyn Display| e.to_string();
    // The ledger, the only child of a one-for-one supervisor that restarts it 20 ms after it fails.
    let ledger_region = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| err(&e))?;
    let s = Arc::clone(&shared);
    let ledger = ManagedChildBinding::new("ledger", ManagedRestartMode::Transient, move |cx: Cx, generation: ManagedGeneration| {
        ledger_generation(cx, generation, Arc::clone(&s))
    });
    let policy = RestartPolicy::OneForOne;
    let mut supervisor = SupervisorBuilder::new("ledger_sup")
        .with_restart_policy(policy)
        .child(ChildSpec::new("ledger", unused_legacy_start))
        .compile()
        .map_err(|e| format!("compile: {e:?}"))?
        .bind_managed(
            vec![ledger],
            SupervisionConfig::new(3, Duration::from_secs(60))
                .with_restart_policy(policy)
                .with_backoff(BackoffStrategy::Fixed(ms(LEDGER_BACKOFF_MS))),
        )
        .map_err(|e| format!("bind: {e:?}"))?
        .spawn(ledger_region.cx())
        .map_err(|e| format!("spawn: {e}"))?;

    // The monitor, then the clients, each in a region of their own. (A call's reply obligation is
    // its caller's, and an obligation may not live in the root region.)
    let monitor_region = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| err(&e))?;
    let (rx, l) = (live.clone(), Arc::clone(&shared.log));
    let mut monitor = monitor_region.cx().spawn(move |cx| ledger_monitor(cx, rx, l)).map_err(|e| err(&e))?;
    let clients_region = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| err(&e))?;
    let mut clients = Vec::with_capacity(plans.len());
    for (i, plan) in plans.into_iter().enumerate() {
        let (me, rx) = (Lane { index: i + 1, log: Arc::clone(&shared.log) }, live.clone());
        clients.push(clients_region.cx().spawn(move |cx| ledger_client(cx, me, rx, plan)).map_err(|e| err(&e))?);
    }
    drop(live);
    for client in &mut clients {
        client.join(&cx).await.map_err(|e| err(&e))?;
    }
    clients_region.close().await.map_err(|e| err(&e))?;

    // Every client is done: stop the application, the last started first (as an OTP application
    // stops its children): the monitor, then the supervisor with the ledger. Each region is
    // cancelled, drained, finalized and closed.
    let shutdown = CancelReason::shutdown().with_timestamp(cx.now()).with_region(cx.region_id()).with_task(cx.task_id());
    monitor_region.cancel(shutdown.clone()).map_err(|e| err(&e))?;
    let _ = monitor.join(&cx).await;
    monitor_region.close().await.map_err(|e| err(&e))?;
    ledger_region.cancel(shutdown).map_err(|e| err(&e))?;
    let report = supervisor.join().await.map_err(|e| format!("supervisor: {e}"))?;
    ledger_region.close().await.map_err(|e| err(&e))?;
    Ok(json!({
        "outcome": format!("{:?}", report.outcome),
        "started": report.started,
        "restart_batches": report.restart_batches,
    }))
}

/// How a client's send ended, as it saw it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Answer {
    /// A call's reply: the balance.
    Reply(u64),
    /// The call reached the ledger, which never replied: its reply was aborted (`CallError::NoReply`).
    NoReply,
    /// The ledger had stopped: the call was refused before it reached the mailbox.
    Stopped,
    /// A cast: fire and forget. Whether the ledger handled it is read off what it handled.
    Cast,
}

/// A call or cast a client sent.
struct SentRecord {
    seq: u64,
    lane: usize,
    generation: u64,
    msg: Msg,
    sent: u64,
    /// When the client had its answer (a cast returns at once).
    done: Option<u64>,
    answer: Option<Answer>,
}

/// A message the ledger took from its mailbox: when, and when it was done with it (and its order
/// within that instant).
struct HandledRecord {
    label: String,
    start: u64,
    end: Option<(u64, u64)>,
    /// A call's reply.
    balance: Option<u64>,
    crashed: bool,
}

struct GenerationRecord {
    generation: u64,
    task: Option<TaskId>,
    start: u64,
    /// When its server had run its init and was published to the clients.
    up: Option<(u64, u64)>,
    end: (u64, u64),
    outcome: &'static str,
    /// The server's balance when it stopped.
    balance: Option<u64>,
}

struct DownRecord {
    generation: u64,
    task: TaskId,
    received: (u64, u64),
    reason: String,
    normal: bool,
}

/// What the actors scenario's tasks write down as the run goes (bookkeeping, not a figure).
#[derive(Default)]
struct ActorLog {
    /// Orders what happens within one virtual instant.
    seq: AtomicU64,
    sends: StdMutex<Vec<SentRecord>>,
    /// Per generation, the messages its server took, in order.
    handled: StdMutex<BTreeMap<u64, Vec<HandledRecord>>>,
    generations: StdMutex<Vec<GenerationRecord>>,
    downs: StdMutex<Vec<DownRecord>>,
    /// Each client's task, by lane.
    clients: StdMutex<BTreeMap<usize, String>>,
    /// Anything that did not go as the program intends; any at all fails the run.
    problems: StdMutex<Vec<String>>,
}

impl ActorLog {
    fn next(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::SeqCst)
    }
    fn problem(&self, text: String) {
        lock(&self.problems).push(text);
    }
    /// The server of `generation` took a message; returns its place in that generation's order.
    fn handled(&self, generation: u64, label: String, cx: &Cx) -> usize {
        let mut handled = lock(&self.handled);
        let list = handled.entry(generation).or_default();
        list.push(HandledRecord { label, start: rel(cx.now()), end: None, balance: None, crashed: false });
        list.len() - 1
    }
    fn finished(&self, generation: u64, k: usize, balance: Option<u64>, crashed: bool, cx: &Cx) {
        let end = (rel(cx.now()), self.next());
        if let Some(h) = lock(&self.handled).get_mut(&generation).and_then(|list| list.get_mut(k)) {
            h.end = Some(end);
            h.balance = balance;
            h.crashed = crashed;
        }
    }
}

/// A client's lane in the figure, and where it writes what it sends.
struct Lane {
    index: usize,
    log: Arc<ActorLog>,
}

impl Lane {
    fn started(&self, cx: &Cx) {
        lock(&self.log.clients).insert(self.index, tid(cx.task_id()));
    }
    fn sent(&self, generation: u64, msg: Msg, cx: &Cx) -> usize {
        let sent = rel(cx.now());
        let cast = matches!(msg, Msg::Cast(_));
        let (done, answer) = if cast { (Some(sent), Some(Answer::Cast)) } else { (None, None) };
        let record = SentRecord { seq: self.log.next(), lane: self.index, generation, msg, sent, done, answer };
        let mut sends = lock(&self.log.sends);
        sends.push(record);
        sends.len() - 1
    }
    fn answered(&self, row: usize, answer: &Result<u64, CallError>, cx: &Cx) {
        let answer = match answer {
            Ok(balance) => Answer::Reply(*balance),
            Err(CallError::NoReply) => Answer::NoReply,
            Err(CallError::ServerStopped) => Answer::Stopped,
            Err(e) => {
                self.log.problem(format!("client-{}: call: {e}", self.index));
                Answer::Stopped
            }
        };
        let mut sends = lock(&self.log.sends);
        sends[row].done = Some(rel(cx.now()));
        sends[row].answer = Some(answer);
    }
}

/// One row of the figure's message log, with its place in time.
struct MessageRow {
    kind: &'static str,
    from: usize,
    to: usize,
    sent: u64,
    handled: Option<u64>,
    done: Option<u64>,
    label: String,
    ok: bool,
    generation: u64,
    /// Sorts rows: time, then the order things happened within that instant.
    order: (u64, u64, usize),
}

fn actors(request: &Value) -> Out {
    let clients = uint(request, "clients", 4, 2..=6)? as usize;
    let calls = uint(request, "calls", 5, 2..=12)? as usize;
    let crash_at = uint(request, "crash_at", 7, 0..=72)?;
    let seed = seed_of(request, 5)?;
    let plans = actor_plans(clients, calls, seed);
    let log = Arc::new(ActorLog::default());
    let (directory, live) = watch::channel::<Option<Live>>(None);
    let shared = Arc::new(LedgerShared { calls: Arc::new(AtomicU64::new(0)), crash_at, seed, directory, log: Arc::clone(&log) });
    let run = run_lab(timed(seed), true, move |cx| actors_body(cx, shared, live, plans))?;
    let supervisor = output("actors", run.output)?;
    if run.events.len() >= TRACE_CAPACITY {
        return Err(Fail("actors: the trace overflowed its buffer".into()));
    }
    let problem = |text: String| Fail(format!("actors: {text}"));
    if let Some(p) = lock(&log.problems).first() {
        return Err(problem(p.clone()));
    }

    let sends = std::mem::take(&mut *lock(&log.sends));
    let handled = std::mem::take(&mut *lock(&log.handled));
    let mut generations = std::mem::take(&mut *lock(&log.generations));
    generations.sort_by_key(|g| g.generation);
    let downs = std::mem::take(&mut *lock(&log.downs));
    let client_tasks = lock(&log.clients).clone();
    if Some(generations.len() as u64) != supervisor["started"].as_u64() {
        return Err(problem(format!("{} generations recorded, {} started", generations.len(), supervisor["started"])));
    }
    if sends.iter().any(|s| s.answer.is_none()) {
        return Err(problem("a send has no answer".into()));
    }

    // What each generation's server handled. Its mailbox is first in, first out, and a client's send
    // reaches the mailbox in the same step it is written down, so the k-th message a generation took
    // is the k-th one enqueued to it. (A cast is fire and forget, so whether it reached the mailbox
    // is not known; one refused by a stopped server was sent after every message that server
    // handled, so it can only fall in the unhandled tail.) Replaying each generation's balance
    // through them checks the match against every reply its clients received, and its final balance.
    let enqueued = |s: &SentRecord| matches!(s.answer, Some(Answer::Reply(_) | Answer::NoReply | Answer::Cast));
    let mut took: Vec<Option<&HandledRecord>> = vec![None; sends.len()];
    let no_handled = Vec::new();
    for g in &generations {
        let list = handled.get(&g.generation).unwrap_or(&no_handled);
        let queue: Vec<usize> = (0..sends.len()).filter(|&i| sends[i].generation == g.generation && enqueued(&sends[i])).collect();
        if list.len() > queue.len() {
            return Err(problem(format!("generation {} handled {} messages, {} were sent to it", g.generation, list.len(), queue.len())));
        }
        let mut balance = 0;
        for (h, &i) in list.iter().zip(&queue) {
            let s = &sends[i];
            if msg_label(s.msg) != h.label || h.end.is_none() {
                return Err(problem(format!("generation {} handled {:?}, expected {:?}", g.generation, h.label, msg_label(s.msg))));
            }
            took[i] = Some(h);
            if let Msg::Call(request) = s.msg {
                let expected = if h.crashed {
                    Answer::NoReply
                } else {
                    if let Request::Deposit(n) = request {
                        balance += n;
                    }
                    Answer::Reply(balance)
                };
                if s.answer != Some(expected) || (!h.crashed && h.balance != Some(balance)) {
                    return Err(problem(format!("client-{} {:?} answered {:?}, expected {expected:?}", s.lane, h.label, s.answer)));
                }
            }
        }
        // Still queued when the server stopped: calls aborted unanswered, casts dropped.
        for &i in &queue[list.len()..] {
            if matches!(sends[i].msg, Msg::Call(_)) && sends[i].answer != Some(Answer::NoReply) {
                return Err(problem(format!("client-{} {} was never handled, yet answered", sends[i].lane, msg_label(sends[i].msg))));
            }
        }
        if g.balance != Some(balance) {
            return Err(problem(format!("generation {} stopped with {:?}, its replies add up to {balance}", g.generation, g.balance)));
        }
    }

    // The reply obligations, from the runtime's trace. A call that reached the mailbox reserved two
    // in its client's task, in this order: the mailbox slot (committed as the call is enqueued) and
    // the reply (committed with the reply, or aborted). A refused call reserved none.
    let t = tables(&run.events);
    let mut reply_of: BTreeMap<usize, &ObligationRow> = BTreeMap::new();
    for (&lane, task) in &client_tasks {
        let held: Vec<&ObligationRow> = t.obligations.iter().filter(|(_, o)| &o.task == task).map(|(_, o)| o).collect();
        let reached: Vec<usize> = (0..sends.len())
            .filter(|&i| sends[i].lane == lane && matches!(sends[i].answer, Some(Answer::Reply(_) | Answer::NoReply)))
            .collect();
        if held.len() != 2 * reached.len() {
            return Err(problem(format!("client-{lane} holds {} obligations for {} calls", held.len(), reached.len())));
        }
        for (pair, &i) in held.chunks(2).zip(&reached) {
            let (slot, reply, s) = (pair[0], pair[1], &sends[i]);
            let answered = matches!(s.answer, Some(Answer::Reply(_)));
            let fits = slot.kind == "send_permit"
                && reply.kind == "send_permit"
                && slot.state == "committed"
                && slot.reserved == Some(s.sent)
                && slot.resolved == Some(s.sent)
                && reply.reserved == Some(s.sent)
                && reply.resolved.is_some_and(|r| r >= s.sent && Some(r) <= s.done)
                && reply.state == if answered { "committed" } else { "aborted" };
            if !fits {
                return Err(problem(format!("client-{lane}'s {} does not match its obligations", msg_label(s.msg))));
            }
            if answered && took[i].and_then(|h| h.end).map(|e| e.0) != reply.resolved {
                return Err(problem(format!("client-{lane}'s reply to {} was not committed when sent", msg_label(s.msg))));
            }
            reply_of.insert(i, reply);
        }
    }

    // The message log.
    const LEDGER: usize = 0;
    let monitor_lane = clients + 1;
    let mut rows: Vec<MessageRow> = Vec::new();
    let mut row_of_send = vec![0usize; sends.len()];
    let push = |rows: &mut Vec<MessageRow>, mut row: MessageRow| {
        row.order.2 = rows.len();
        rows.push(row);
        rows.len() - 1
    };
    let crash = handled
        .iter()
        .flat_map(|(generation, list)| list.iter().map(move |h| (*generation, h)))
        .find(|(_, h)| h.crashed)
        .map(|(generation, h)| (generation, h.end.unwrap_or_default()));
    // The crash first: within its instant, it comes before the errors it causes.
    if let Some((generation, end)) = crash {
        let label = handled[&generation].iter().find(|h| h.crashed).map(|h| format!("crash: {}", h.label)).unwrap_or_default();
        let done = generations.iter().find(|g| g.generation == generation).map(|g| g.end.0);
        let row = MessageRow { kind: "crash", from: LEDGER, to: LEDGER, sent: end.0, handled: None, done, label, ok: false, generation, order: (end.0, end.1, 0) };
        push(&mut rows, row);
    }
    for (i, s) in sends.iter().enumerate() {
        let h = took[i];
        let label = msg_label(s.msg);
        let is_call = matches!(s.msg, Msg::Call(_));
        let (done, ok) = if is_call {
            (s.done, matches!(s.answer, Some(Answer::Reply(_))))
        } else {
            (h.and_then(|h| h.end).map(|e| e.0), h.is_some())
        };
        let kind = if is_call { "call" } else { "cast" };
        let row = MessageRow { kind, from: s.lane, to: LEDGER, sent: s.sent, handled: h.map(|h| h.start), done, label, ok, generation: s.generation, order: (s.sent, s.seq, 0) };
        row_of_send[i] = push(&mut rows, row);
        let base = MessageRow { kind: "reply", from: LEDGER, to: s.lane, sent: 0, handled: s.done, done: None, label: String::new(), ok: false, generation: s.generation, order: (0, 0, 0) };
        match s.answer {
            Some(Answer::Reply(balance)) => {
                let at = h.and_then(|h| h.end).unwrap_or_default();
                push(&mut rows, MessageRow { sent: at.0, label: format!("balance {balance}"), ok: true, order: (at.0, at.1, 0), ..base });
            }
            Some(Answer::NoReply) => {
                // When the runtime saw the reply given up: the crash, or the drain that followed it.
                let at = reply_of.get(&i).and_then(|o| o.resolved).unwrap_or_default();
                let why = if h.is_some_and(|h| h.crashed) { "error: ledger crashed" } else { "error: aborted in drain" };
                let seq = crash.filter(|(generation, _)| *generation == s.generation).map_or(s.seq, |(_, end)| end.1);
                push(&mut rows, MessageRow { kind: "error", sent: at, label: why.into(), order: (at, seq, 0), ..base });
            }
            Some(Answer::Stopped) => {
                push(&mut rows, MessageRow { kind: "error", sent: s.sent, label: "error: server stopped".into(), order: (s.sent, s.seq, 0), ..base });
            }
            _ => {}
        }
    }
    for pair in generations.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        let label = format!("restart: generation {}", after.generation);
        let row = MessageRow {
            kind: "restart", from: LEDGER, to: LEDGER, sent: before.end.0, handled: Some(after.start), done: after.up.map(|u| u.0),
            label, ok: true, generation: after.generation, order: (before.end.0, before.end.1, 0),
        };
        push(&mut rows, row);
    }
    for d in &downs {
        // Sent when the server's task ended, as the runtime's trace has it.
        let ended = t.tasks.iter().find(|(id, _)| *id == tid(d.task)).and_then(|(_, r)| r.completed);
        let Some(ended) = ended else {
            return Err(problem(format!("the trace has no end for {}", tid(d.task))));
        };
        let row = MessageRow {
            kind: "down", from: LEDGER, to: monitor_lane, sent: ended, handled: Some(d.received.0), done: None,
            label: format!("DOWN: {}", d.reason), ok: d.normal, generation: d.generation, order: (ended, d.received.1, 0),
        };
        push(&mut rows, row);
    }
    let mut order: Vec<usize> = (0..rows.len()).collect();
    order.sort_by_key(|&r| rows[r].order);
    let mut index = vec![0usize; rows.len()];
    for (at, &r) in order.iter().enumerate() {
        index[r] = at;
    }
    for r in &rows {
        if r.handled.is_some_and(|h| h < r.sent) || r.done.is_some_and(|d| d < r.handled.unwrap_or(r.sent)) {
            return Err(problem(format!("{} {:?} is out of order", r.kind, r.label)));
        }
    }

    let obligations: Vec<Value> = reply_of
        .iter()
        .map(|(&i, o)| json!({ "call": index[row_of_send[i]], "reserved": o.reserved, "resolved": o.resolved, "state": o.state }))
        .collect();
    let messages: Vec<Value> = order
        .iter()
        .map(|&r| {
            let m = &rows[r];
            json!({
                "kind": m.kind, "from": m.from, "to": m.to, "sent": m.sent, "handled": m.handled,
                "done": m.done, "label": m.label, "ok": m.ok, "gen": m.generation,
            })
        })
        .collect();
    let count = |kind: &str, ok: Option<bool>| rows.iter().filter(|r| r.kind == kind && ok.is_none_or(|ok| r.ok == ok)).count();
    let state_count = |state: &str| reply_of.values().filter(|o| o.state == state).count();
    // A retry: a call right after a failed call of the same client (it goes again before moving on).
    let retries = (1..sends.len())
        .filter(|&i| {
            let prev = (0..i).rev().find(|&j| sends[j].lane == sends[i].lane);
            prev.is_some_and(|j| matches!(sends[j].answer, Some(Answer::NoReply | Answer::Stopped)))
        })
        .count();
    let mut lanes = vec!["ledger".to_string()];
    lanes.extend((1..=clients).map(|c| format!("client-{c}")));
    lanes.push("monitor".into());
    Ok(json!({
        "op": "actors",
        "seed": seed,
        "clients": clients,
        "calls": calls,
        "crash_at": crash_at,
        "backoff_ms": LEDGER_BACKOFF_MS,
        "lanes": lanes,
        "messages": messages,
        "generations": generations.iter().map(|g| json!({
            "gen": g.generation, "start": g.start, "up": g.up.map(|u| u.0), "end": g.end.0, "outcome": g.outcome,
            "task": g.task.map(tid), "balance": g.balance,
        })).collect::<Vec<_>>(),
        "obligations": obligations,
        "totals": {
            "calls": count("call", None), "calls_ok": count("call", Some(true)), "calls_failed": count("call", Some(false)),
            "retries": retries, "casts": count("cast", None), "replies": count("reply", None),
            "restarts": supervisor["restart_batches"], "downs": count("down", None),
            "committed": state_count("committed"), "aborted": state_count("aborted"), "leaked": state_count("leaked"),
        },
        "events_count": run.events.len(),
        "report": report_json(&run.report, ORIGIN_NS),
    }))
}

/* ========== raptorq ========== */

/// The most source symbols a request may ask for. Decoding cost grows faster than linearly (1024
/// takes about 1.5 s in a desktop browser; 4096 over a minute), and asupersync's decoder accepts at
/// most 56 403.
const MAX_SOURCE_SYMBOLS: usize = 1024;

/// The largest payload a page may send to encode (decoded bytes).
const MAX_PAYLOAD: usize = 256 * 1024;

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 (RFC 4648, with padding).
fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, &b)| n | u32::from(b) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { char::from(BASE64[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' });
        }
    }
    out
}

/// Strict standard base64: the alphabet above, padded to a multiple of four with `=`, and no stray
/// bits in the last character. Anything else is `None`.
fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let text = text.as_bytes();
    if text.len() % 4 != 0 {
        return None;
    }
    let value = |c: u8| BASE64.iter().position(|&a| a == c).map(|v| v as u32);
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    for (q, quad) in text.chunks(4).enumerate() {
        let last = q == text.len() / 4 - 1;
        let pad = quad.iter().rev().take_while(|&&c| c == b'=').count();
        if pad > 2 || (pad > 0 && !last) {
            return None;
        }
        let mut n = 0u32;
        for (i, &c) in quad[..4 - pad].iter().enumerate() {
            n |= value(c)? << (18 - 6 * i);
        }
        let kept = 3 - pad;
        // The bits below the last whole byte must be zero (`QQ==` is "A"; `QR==` is not base64).
        if n & ((1 << (8 * (3 - kept))) - 1) != 0 {
            return None;
        }
        out.extend((0..kept).map(|i| (n >> (16 - 8 * i)) as u8));
    }
    Some(out)
}

/// The page's own bytes to encode, if it sent any (`payload`, base64).
fn payload_of(request: &Value) -> Result<Option<Vec<u8>>, Fail> {
    match request.get("payload") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => {
            if text.len() > MAX_PAYLOAD.div_ceil(3) * 4 {
                return Err(Fail(format!("payload must be at most {MAX_PAYLOAD} bytes")));
            }
            let bytes = base64_decode(text).ok_or_else(|| Fail("payload must be standard base64, padded".into()))?;
            if bytes.is_empty() || bytes.len() > MAX_PAYLOAD {
                return Err(Fail(format!("payload must be 1 to {MAX_PAYLOAD} bytes, not {}", bytes.len())));
            }
            Ok(Some(bytes))
        }
        Some(other) => Err(Fail(format!("payload must be a base64 string, not {other}"))),
    }
}

fn raptorq(request: &Value) -> Out {
    let given = payload_of(request)?;
    let size = match &given {
        // `bytes`, if also sent, must agree with the payload.
        Some(bytes) => uint(request, "bytes", bytes.len() as u64, bytes.len() as u64..=bytes.len() as u64)? as usize,
        None => uint(request, "bytes", 16 * 1024, 1..=1 << 20)? as usize,
    };
    let return_bytes = flag(request, "return_bytes", false)?;
    let symbol_size = uint(request, "symbol_size", 1024, 16..=8192)? as usize;
    let k = size.div_ceil(symbol_size);
    if k > MAX_SOURCE_SYMBOLS {
        return Err(Fail(format!("bytes / symbol_size makes {k} source symbols; the most is {MAX_SOURCE_SYMBOLS}")));
    }
    let repair = uint(request, "repair", 8, 0..=MAX_SOURCE_SYMBOLS as u64)? as usize;
    let drop_n = uint(request, "drop", 6, 0..=(k + repair) as u64)? as usize;
    let seed = seed_of(request, 42)?;

    // A payload and a drop pattern from a seeded generator (no ambient entropy). The page's own
    // payload replaces the generated one; the generator still makes it, so the same seed and size
    // drop the same symbols either way.
    let mut rng = DetRng::new(seed);
    let generated: Vec<u8> = (0..size).map(|_| (rng.next_u64() & 0xff) as u8).collect();
    let payload = given.unwrap_or(generated);
    let source: Vec<Vec<u8>> = (0..k)
        .map(|i| {
            let mut s = payload[i * symbol_size..((i + 1) * symbol_size).min(size)].to_vec();
            s.resize(symbol_size, 0);
            s
        })
        .collect();

    let t = Instant::now();
    let mut encoder = SystematicEncoder::new(&source, symbol_size, seed).ok_or_else(|| Fail("encoder setup failed".into()))?;
    let systematic = encoder.emit_systematic();
    let repair_symbols = encoder.emit_repair(repair);
    let encode_ms = t.elapsed().as_secs_f64() * 1e3;

    // Every symbol that was sent, then a seeded subset dropped "in transit".
    let mut sent: Vec<(u32, bool, Vec<u8>)> = systematic
        .iter()
        .chain(repair_symbols.iter())
        .map(|s| (s.esi, s.is_source, s.data.clone()))
        .collect();
    let all: Vec<(u32, bool)> = sent.iter().map(|s| (s.0, s.1)).collect();
    let total = sent.len();
    let mut dropped = Vec::new();
    for _ in 0..drop_n.min(total) {
        let i = (rng.next_u64() % sent.len() as u64) as usize;
        dropped.push(sent.remove(i).0);
    }
    dropped.sort_unstable();

    let t = Instant::now();
    let decoder = InactivationDecoder::new(k, symbol_size, seed);
    let mut received = decoder.constraint_symbols();
    for (esi, is_source, data) in &sent {
        if *is_source {
            received.push(ReceivedSymbol::source(*esi, data.clone()));
        } else {
            let (columns, coefficients) = decoder.repair_equation(*esi).map_err(|e| Fail(format!("repair equation: {e:?}")))?;
            received.push(ReceivedSymbol::repair(*esi, columns, coefficients, data.clone()));
        }
    }
    let rank = decoder.rank_status(&received).map_err(|e| Fail(format!("rank: {e:?}")))?;
    let decoded = decoder.decode(&received);
    let decode_ms = t.elapsed().as_secs_f64() * 1e3;
    let (ok, detail, stats, recovered) = match decoded {
        Ok(result) => {
            let mut bytes: Vec<u8> = result.source.concat();
            bytes.truncate(size);
            let stats = json!({
                "peeled": result.stats.peeled,
                "inactivated": result.stats.inactivated,
                "gauss_ops": result.stats.gauss_ops,
                "dense_core": [result.stats.dense_core_rows, result.stats.dense_core_cols],
            });
            // Recovered means byte for byte: the decoder's word alone is not taken for it.
            let same = bytes == payload;
            (same, if same { "decoded" } else { "decoded, but the bytes differ" }.to_string(), stats, same.then_some(bytes))
        }
        Err(e) => (false, format!("{e:?}"), Value::Null, None),
    };
    let params = decoder.params();
    let mut response = json!({
        "op": "raptorq",
        "seed": seed,
        "bytes": size,
        "symbol_size": symbol_size,
        "k": k,
        "intermediate_l": params.l,
        "repair": repair_symbols.len(),
        "sent": total,
        "dropped": dropped,
        "symbols": all.iter().map(|&(esi, source)| json!({
            "esi": esi, "source": source, "dropped": dropped.binary_search(&esi).is_ok(),
        })).collect::<Vec<_>>(),
        "received": sent.len(),
        "received_source": sent.iter().filter(|s| s.1).count(),
        "received_repair": sent.iter().filter(|s| !s.1).count(),
        "rank": { "rank": rank.rank, "columns": rank.columns, "deficit": rank.deficit },
        "recovered": ok,
        "detail": detail,
        "stats": stats,
        "encode_ms": encode_ms,
        "decode_ms": decode_ms,
    });
    // The recovered bytes themselves, when asked for and recovered (equal to the payload, checked above).
    if return_bytes && let Some(bytes) = recovered {
        response["decoded"] = json!(base64_encode(&bytes));
    }
    Ok(response)
}

/* ========== words: a message raced against a timer, dropped or reserved ========== */

/// The most words a request may send, and the longest word: they bound the run's time and memory.
const MAX_WORDS: usize = 240;
const MAX_WORD_CHARS: usize = 40;
/// The channel holds this many words: the writer waits for room almost every time.
const WORDS_CAPACITY: usize = 1;

fn words_of(request: &Value) -> Result<Vec<String>, Fail> {
    let Some(list) = request.get("words").and_then(Value::as_array) else {
        return Err(Fail("words must be a list of words".into()));
    };
    if list.is_empty() || list.len() > MAX_WORDS {
        return Err(Fail(format!("words must hold from 1 to {MAX_WORDS} words, not {}", list.len())));
    }
    list.iter()
        .map(|w| match w.as_str() {
            Some(s) if !s.is_empty() && s.chars().count() <= MAX_WORD_CHARS => Ok(s.to_string()),
            _ => Err(Fail(format!("each word must be text of 1 to {MAX_WORD_CHARS} characters, not {w}"))),
        })
        .collect()
}

/// What one run did with each word: when it arrived, or when the writer lost it.
#[derive(Default)]
struct WordsLog {
    arrived: StdMutex<Vec<(u32, u64)>>,
    lost: StdMutex<Vec<(u32, u64)>>,
    ticks: AtomicU32,
    mismatched: AtomicU32,
}

/// The select! way: each round races a one-step `send`, which owns the word, against the tick.
/// When the tick wins, `Select` drops the losing future, and the word inside it goes with it.
async fn write_dropped(cx: &Cx, tx: &mpsc::Sender<(u32, String)>, words: Vec<String>, tick: Duration, log: &WordsLog) {
    // site:begin words-dropped
    for (i, word) in words.into_iter().enumerate() {
        // site:skip
        let i = i as u32;
        // site:resume
        let send = Box::pin(tx.send(cx, (i, word)));
        let tick = Box::pin(sleep_cx(cx, tick));
        match Select::new(send, tick).await {
            Ok(Either::Left(_sent)) => {}
            // The tick won. The send future was dropped, and the word it owned with it.
            _ => {
                // site:skip
                log.ticks.fetch_add(1, Ordering::SeqCst);
                lock(&log.lost).push((i, rel(cx.now())));
                // site:resume
            }
        }
    }
    // site:end
}

/// The two-phase way: race `reserve` against the tick instead. When the tick wins, nothing was
/// moved: the word is still in hand, and the next round tries it again. Once a slot is reserved,
/// `send` commits it without waiting.
async fn write_reserved(cx: &Cx, tx: &mpsc::Sender<(u32, String)>, words: Vec<String>, tick: Duration, log: &WordsLog) {
    // site:begin words-reserved
    for (i, word) in words.into_iter().enumerate() {
        // site:skip
        let i = i as u32;
        // site:resume
        loop {
            let reserve = Box::pin(tx.reserve(cx));
            let tick = Box::pin(sleep_cx(cx, tick));
            match Select::new(reserve, tick).await {
                Ok(Either::Left(Ok(permit))) => {
                    let _ = permit.send((i, word));
                    break;
                }
                // The tick won. The reserve was dropped; the word is still here. Try again.
                _ => {
                    // site:skip
                    log.ticks.fetch_add(1, Ordering::SeqCst);
                    // site:resume
                }
            }
        }
    }
    // site:end
}

/// The reader takes one word at a time and works on each for a while, seeded: mostly 50 to 100% of
/// `read`, but one word in five it stalls for 2 to 4 times `read` (a slow disk, a busy peer).
async fn read_words(cx: Cx, mut rx: mpsc::Receiver<(u32, String)>, words: Arc<Vec<String>>, read: Duration, seed: u64, log: Arc<WordsLog>) {
    let mut rng = DetRng::new(seed);
    let base = read.as_micros() as u64;
    while let Ok((i, word)) = rx.recv(&cx).await {
        if words.get(i as usize) != Some(&word) {
            log.mismatched.fetch_add(1, Ordering::SeqCst);
        }
        lock(&log.arrived).push((i, rel(cx.now())));
        let stall = uniform(&mut rng, 0, 4) == 0;
        let pace = Duration::from_micros(if stall { uniform(&mut rng, base * 2, base * 4) } else { uniform(&mut rng, base / 2, base) });
        if sleep_cx(&cx, pace).await.is_err() {
            break;
        }
    }
}

fn words_run(words: &[String], reserved: bool, tick_ms: u64, read_ms: u64, seed: u64) -> Result<Value, Fail> {
    let log = Arc::new(WordsLog::default());
    let all = Arc::new(words.to_vec());
    let (l, w) = (Arc::clone(&log), Arc::clone(&all));
    let config = timed(seed).panic_on_leak(false).panic_on_futurelock(false);
    let run = run_lab(config, true, move |cx| async move {
        let (tx, rx) = mpsc::channel::<(u32, String)>(WORDS_CAPACITY);
        let region = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| e.to_string())?;
        let (rl, rw) = (Arc::clone(&l), Arc::clone(&w));
        let mut reader = region
            .cx()
            .spawn(move |cx| read_words(cx, rx, rw, ms(read_ms), seed, rl))
            .map_err(|e| e.to_string())?;
        let words = w.as_ref().clone();
        if reserved {
            write_reserved(&cx, &tx, words, ms(tick_ms), &l).await;
        } else {
            write_dropped(&cx, &tx, words, ms(tick_ms), &l).await;
        }
        // The writer is done: the reader drains what is left, sees the channel close, and returns.
        drop(tx);
        reader.join(&cx).await.map_err(|e| e.to_string())?;
        region.close().await.map_err(|e| e.to_string())?;
        Ok::<(), String>(())
    })?;
    output("words", run.output)?;
    let arrived = lock(&log.arrived).clone();
    let lost = lock(&log.lost).clone();
    if log.mismatched.load(Ordering::SeqCst) != 0 {
        return Err(Fail("words: a word arrived under another word's number".into()));
    }
    Ok(json!({
        "arrived": arrived.iter().map(|&(i, t)| json!([i, t])).collect::<Vec<_>>(),
        "lost": lost.iter().map(|&(i, t)| json!([i, t])).collect::<Vec<_>>(),
        "ticks": log.ticks.load(Ordering::SeqCst),
        "in_order": arrived.windows(2).all(|p| p[0].0 < p[1].0),
        "end_ns": run.report.now_nanos.saturating_sub(ORIGIN_NS),
        "oracles_passed": run.report.oracle_report.all_passed(),
        "oracles": run.report.oracle_report.entries.len(),
    }))
}

fn words(request: &Value) -> Out {
    let seed = seed_of(request, 11)?;
    let list = words_of(request)?;
    let tick_ms = uint(request, "tick_ms", 6, 1..=50)?;
    let read_ms = uint(request, "read_ms", 4, 1..=50)?;
    Ok(json!({
        "op": "words",
        "seed": seed,
        "count": list.len(),
        "tick_ms": tick_ms,
        "read_ms": read_ms,
        "capacity": WORDS_CAPACITY,
        "dropped": words_run(&list, false, tick_ms, read_ms, seed)?,
        "reserved": words_run(&list, true, tick_ms, read_ms, seed)?,
    }))
}

/* ========== sweep: many seeds under chaos, every oracle on every run ========== */

/// Requests per run, the chance that the chaos task cancels any one of them, and the most seeds one
/// request may sweep.
const SWEEP_REQUESTS: usize = 6;
const SWEEP_CANCEL_PCT: u64 = 20;
const MAX_SWEEP_COUNT: u64 = 64;

#[derive(Clone, Copy)]
struct SweepPlan {
    read_us: u64,
    reply_us: u64,
    cancel_at_us: Option<u64>,
}

/// Each seed draws its own requests: how long each reads and replies, and whether and when the
/// chaos task cancels it.
fn sweep_plan(seed: u64) -> Vec<SweepPlan> {
    let mut rng = DetRng::new(seed ^ 0x5157_EE95);
    (0..SWEEP_REQUESTS)
        .map(|_| {
            let read_us = uniform(&mut rng, 1_000, 6_000);
            let reply_us = uniform(&mut rng, 200, 900);
            let cancel = uniform(&mut rng, 0, 99) < SWEEP_CANCEL_PCT;
            let at = uniform(&mut rng, 0, 8_000);
            SweepPlan { read_us, reply_us, cancel_at_us: cancel.then_some(at) }
        })
        .collect()
}

fn us(n: u64) -> Duration {
    Duration::from_micros(n)
}

/// A request handler: holds a lease while it reads, then a reply slot too while it writes back.
async fn sweep_handler(cx: Cx, plan: SweepPlan, buggy: bool) -> &'static str {
    let Ok(Some(lease)) = cx.try_register_obligation_checked(ObligationKind::Lease, cx.task_id()) else {
        return "refused";
    };
    if sleep_cx(&cx, us(plan.read_us)).await.is_err() {
        lease.abort(ObligationAbortReason::Cancel);
        return "cancelled";
    }
    let Ok(Some(reply)) = cx.try_register_obligation_checked(ObligationKind::SendPermit, cx.task_id()) else {
        lease.abort(ObligationAbortReason::Cancel);
        return "refused";
    };
    // site:begin sweep-reply
    if sleep_cx(&cx, us(plan.reply_us)).await.is_err() {
        // Cancelled while writing the reply: give back both.
        reply.abort(ObligationAbortReason::Cancel);
        // site:skip
        if buggy {
            // The planted bug: this one line is missing, so the lease is dropped unresolved.
            return "cancelled";
        }
        // site:resume
        lease.abort(ObligationAbortReason::Cancel);
        return "cancelled";
    }
    reply.commit();
    lease.commit();
    // site:end
    "ok"
}

struct SweepSeed {
    seed: u64,
    passed: bool,
    failed: Vec<String>,
    violations: Vec<(String, String)>,
    fingerprint: String,
    cancels: u32,
    leaked: usize,
    steps: u64,
    oracles: usize,
}

fn sweep_seed(seed: u64, buggy: bool) -> Result<SweepSeed, Fail> {
    let plans = sweep_plan(seed);
    let cancels = Arc::new(AtomicU32::new(0));
    let sent = Arc::clone(&cancels);
    // Real chaos from the lab as well: at a seeded 15% of polls it holds the task back by up to 0.8 ms
    // of virtual time, so no two seeds interleave alike.
    let chaos = ChaosConfig::new(seed.wrapping_add(0xC4A0_5EED) | 1)
        .with_delay_probability(0.15)
        .with_delay_range(Duration::ZERO..Duration::from_micros(800));
    let config = timed(seed)
        .panic_on_leak(false)
        .panic_on_futurelock(false)
        .with_cancellation_oracle_warnings()
        .with_chaos(chaos);
    let run = run_lab(config, true, move |cx| async move {
        let mut requests = Vec::new();
        for plan in plans {
            let region = cx.open_child_region(ChildRegionSpec::inherit()).await.map_err(|e| e.to_string())?;
            let handler = region.cx().spawn(move |cx| sweep_handler(cx, plan, buggy)).map_err(|e| e.to_string())?;
            requests.push((region, handler, plan.cancel_at_us));
        }
        // Each request is joined and its region closed; the chaos task cancels some first.
        let mut each: Vec<Pin<Box<dyn Future<Output = ()> + Send + '_>>> = Vec::new();
        for (region, mut handler, cancel_at) in requests {
            let (cx, sent) = (cx.clone(), Arc::clone(&sent));
            each.push(Box::pin(async move {
                let slot = StdMutex::new(Some(region));
                let chaos = async {
                    let Some(at) = cancel_at else { return };
                    let _ = sleep_cx(&cx, us(at)).await;
                    if let Some(region) = lock(&slot).as_ref()
                        && region.cancel(user_cancel(&cx, "chaos")).is_ok()
                    {
                        sent.fetch_add(1, Ordering::SeqCst);
                    }
                };
                let work = async {
                    let _ = handler.join(&cx).await;
                    let region = lock(&slot).take();
                    if let Some(region) = region {
                        let _ = region.close().await;
                    }
                };
                alongside(work, chaos).await;
            }));
        }
        join_all(each).await;
        Ok::<(), String>(())
    })?;
    output("sweep", run.output)?;
    let t = tables(&run.events);
    let leaked = t.obligations.iter().filter(|(_, o)| o.state == "leaked").count();
    let failed: Vec<_> = run.report.oracle_report.entries.iter().filter(|e| !e.passed).collect();
    Ok(SweepSeed {
        seed,
        passed: failed.is_empty(),
        failed: failed.iter().map(|e| e.invariant.to_string()).collect(),
        violations: failed
            .iter()
            .map(|e| (e.invariant.to_string(), e.violation.as_deref().map(|v| rebase_times(v, ORIGIN_NS)).unwrap_or_default()))
            .collect(),
        fingerprint: format!("{:016x}", run.report.trace_fingerprint),
        cancels: cancels.load(Ordering::SeqCst),
        leaked,
        steps: run.report.steps_total,
        oracles: run.report.oracle_report.entries.len(),
    })
}

fn sweep(request: &Value) -> Out {
    let buggy = choice(request, "variant", &["correct", "buggy"])? == "buggy";
    let from = uint(request, "from", 1, 1..=MAX_EXACT - MAX_SWEEP_COUNT)?;
    let count = uint(request, "count", 32, 1..=MAX_SWEEP_COUNT)?;
    let detail = flag(request, "detail", false)?;
    let t = Instant::now();
    let mut runs = Vec::new();
    for seed in from..from + count {
        let s = sweep_seed(seed, buggy)?;
        let mut run = json!({
            "seed": s.seed, "passed": s.passed, "failed": s.failed, "fingerprint": s.fingerprint,
            "cancels": s.cancels, "leaked": s.leaked, "steps": s.steps, "oracles": s.oracles,
        });
        if detail {
            run["violations"] = json!(s.violations.iter().map(|(n, v)| json!({ "name": n, "violation": v })).collect::<Vec<_>>());
        }
        runs.push(run);
    }
    Ok(json!({
        "op": "sweep",
        "variant": if buggy { "buggy" } else { "correct" },
        "from": from,
        "count": count,
        "requests": SWEEP_REQUESTS,
        "cancel_pct": SWEEP_CANCEL_PCT,
        "runs": runs,
        "sweep_ms": t.elapsed().as_secs_f64() * 1e3,
    }))
}
