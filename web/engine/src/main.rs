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
//! {"op":"raptorq"}    encode, drop symbols, decode
//! ```
//!
//! Every mechanism is asupersync's own; this file arranges workloads and serializes what the runtime
//! reports. Times in responses are integer nanoseconds of virtual time since the run started (`t`,
//! `*_ns`, ...). Keys ending in `_ms` are milliseconds: the request's own inputs, echoed (virtual
//! time), and `engine_ms`, `explore_ms`, `replay_ms`, `sweep_ms`, `encode_ms` and `decode_ms`, the
//! only wall-clock values; everything else is the same on every run of the same request.
//!
//! Every input is checked. A missing field takes its default; anything else outside its stated range
//! is refused with `{"error": "..."}`, except the hero's `cancel_ms`, which is clamped and echoed as
//! run, so a response always describes the run that was made. The ranges also bound each run's time
//! and memory. A panic aborts the module
//! (wasm32-wasip1 has no unwinding), so nothing here relies on catching one.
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
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard as StdMutexGuard, PoisonError};
use std::task::Poll;
use std::time::{Duration, Instant};

use asupersync::channel::{mpsc, oneshot};
use asupersync::cx::{ChildRegion, ChildRegionSpec, Cx, RaceFactory, Scope, ScopedRaceAllStop};
use asupersync::lab::runtime::{
    ForcedSchedule, ForcedScheduleDecodeLimits, ForcedScheduleLimits, ForcedScheduleReport,
};
use asupersync::lab::{
    ExactScheduleExplorer, ExactScheduleLimits, ExplorerConfig, LabConfig, LabRunReport,
    LabRuntime, ScheduleExplorer,
};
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
use asupersync::time::{SleepError, sleep_cx};
use asupersync::trace::{TraceData, TraceEvent};
use asupersync::types::policy::FailFast;
use asupersync::types::{Budget, CancelReason, ObligationId, Outcome, RegionId, TaskId, Time};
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

fn row<'a, R: Default>(rows: &'a mut Vec<(String, R)>, id: String) -> &'a mut R {
    let i = match rows.iter().position(|(k, _)| *k == id) {
        Some(i) => i,
        None => {
            rows.push((id, R::default()));
            rows.len() - 1
        }
    };
    &mut rows[i].1
}

/// The reason the lab gives a closing owned child region's leftover tasks
/// (`owned_region_close_reason` in asupersync's lab/runtime.rs). Closing a region emits a
/// `region_cancelled` event with it even when nothing is left to cancel; that is the close, not a
/// cancel request.
const OWNED_REGION_CLOSE: &str = "owned child region body finished";

fn tables(events: &[TraceEvent]) -> Tables {
    let mut t = Tables { regions: Vec::new(), tasks: Vec::new(), obligations: Vec::new() };
    for e in events {
        let at = Some(rel(e.time));
        match (e.kind.to_string().as_str(), &e.data) {
            ("region_created", TraceData::Region { region, parent }) => {
                let r = row(&mut t.regions, rid(*region));
                r.parent = parent.map(rid);
                r.opened = r.opened.or(at);
            }
            ("region_cancelled", TraceData::RegionCancel { region, reason }) => {
                let r = row(&mut t.regions, rid(*region));
                if reason.message.as_deref() != Some(OWNED_REGION_CLOSE) {
                    r.cancel_requested = r.cancel_requested.or(at);
                }
            }
            ("region_close_begin", TraceData::Region { region, .. }) => {
                let r = row(&mut t.regions, rid(*region));
                r.close_begin = r.close_begin.or(at);
            }
            ("region_close_complete", TraceData::Region { region, .. }) => {
                row(&mut t.regions, rid(*region)).closed = at;
            }
            ("spawn", TraceData::Task { task, region }) => {
                let r = row(&mut t.tasks, tid(*task));
                r.region = rid(*region);
                r.spawned = r.spawned.or(at);
            }
            ("cancel_request", TraceData::Cancel { task, region, reason }) => {
                let r = row(&mut t.tasks, tid(*task));
                if r.cancel_requested.is_none() {
                    r.cancel_requested = at;
                    r.cancel_kind = Some(debug_kind(reason));
                }
                if r.region.is_empty() {
                    r.region = rid(*region);
                }
            }
            ("complete", TraceData::Task { task, region }) => {
                let r = row(&mut t.tasks, tid(*task));
                r.completed = at;
                if r.region.is_empty() {
                    r.region = rid(*region);
                }
            }
            (kind, TraceData::Obligation { obligation, task, kind: ok, abort_reason, .. }) => {
                let r = row(&mut t.obligations, oid(*obligation));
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

/* ========== raptorq ========== */

/// The most source symbols a request may ask for. Decoding cost grows faster than linearly (1024
/// takes about 1.5 s in a desktop browser; 4096 over a minute), and asupersync's decoder accepts at
/// most 56 403.
const MAX_SOURCE_SYMBOLS: usize = 1024;

fn raptorq(request: &Value) -> Out {
    let size = uint(request, "bytes", 16 * 1024, 1..=1 << 20)? as usize;
    let symbol_size = uint(request, "symbol_size", 1024, 16..=8192)? as usize;
    let k = size.div_ceil(symbol_size);
    if k > MAX_SOURCE_SYMBOLS {
        return Err(Fail(format!("bytes / symbol_size makes {k} source symbols; the most is {MAX_SOURCE_SYMBOLS}")));
    }
    let repair = uint(request, "repair", 8, 0..=MAX_SOURCE_SYMBOLS as u64)? as usize;
    let drop_n = uint(request, "drop", 6, 0..=(k + repair) as u64)? as usize;
    let seed = seed_of(request, 42)?;

    // A payload and a drop pattern from a seeded generator (no ambient entropy).
    let mut rng = asupersync::util::DetRng::new(seed);
    let payload: Vec<u8> = (0..size).map(|_| (rng.next_u64() & 0xff) as u8).collect();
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
    let (ok, detail, stats) = match decoded {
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
            (same, if same { "decoded" } else { "decoded, but the bytes differ" }.to_string(), stats)
        }
        Err(e) => (false, format!("{e:?}"), Value::Null),
    };
    let params = decoder.params();
    Ok(json!({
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
    }))
}
