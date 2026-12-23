use std::io::{self, Write};
use std::process::{ChildStdin, ExitStatus};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::system::job::KillOnCloseJob;
use crate::system::journal::Journal;
use crate::system::launch::{
    BackendAddress, LaunchPlan, PORT_DEADLINE, RunningBackend, exit_detail, launch,
};
use crate::system::master_key::MasterKey;
use crate::system::tree_end::{TREE_END_EXIT_CODE, TreeEnd, end_tree};
use crate::tools::failure::{FailureCode, LaunchFailure};
use crate::tools::program::BackendProgram;

// The backend's reader of its standard input knows this line.
pub const STOP_LINE: &[u8] = b"stop\n";
// The limits of the backend's own steps, 5 s for its listener, 20 s for the queue's loop and 20 s
// for its database, the 2 s of its last line, and 3 s more. It counts from the stop's call, so a
// stop that begins during a start leaves the backend less.
pub const STOP_LIMIT: Duration = Duration::from_secs(50);
// A pipe that breaks means a backend that is ending: its exit shows a moment later.
pub const EXIT_SEEN_LIMIT: Duration = Duration::from_secs(2);
pub const LEFTOVER_GRACE: Duration = Duration::from_secs(5);
pub const TREE_END_LIMIT: Duration = Duration::from_secs(10);
pub const STOPPED_MARGIN: Duration = Duration::from_secs(5);
// The page stops waiting for the address after 40 s. The command answers before that: at the
// latest after the port's 30 s and this margin.
pub const SETTLE_MARGIN: Duration = Duration::from_secs(5);
// How long one question of the window for the next state may wait for a change.
pub const STATE_WAIT_LIMIT: Duration = Duration::from_secs(25);
pub const STOP_ASKED_NOTE: &str = "the backend was asked to stop";
pub const STOPPED_IN_ORDER_NOTE: &str = "the backend stopped in order";
const BACKEND_THREAD: &str = "backend";
const FORCED_END_PAUSE: Duration = Duration::from_millis(100);

pub struct LaunchParts {
    pub program: BackendProgram,
    pub journal: Arc<Journal>,
    pub window_origin: String,
    pub master_key: MasterKey,
    pub service_folder: String,
    pub program_folder: String,
}

// Run anew at every start, so that nothing of an earlier start, the master key least of all, is
// kept between two.
pub type Prepare = Box<dyn Fn() -> Result<LaunchParts, LaunchFailure> + Send + Sync>;

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub port: Duration,
    pub stop: Duration,
    pub leftover_grace: Duration,
    pub tree_end: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            port: PORT_DEADLINE,
            stop: STOP_LIMIT,
            leftover_grace: LEFTOVER_GRACE,
            tree_end: TREE_END_LIMIT,
        }
    }
}

impl Limits {
    // From the backend's exit until its whole tree is gone and the launch is over.
    fn after_exit(&self) -> Duration {
        self.leftover_grace + self.tree_end + STOPPED_MARGIN
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Starting,
    Running,
    Stopping,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendState {
    pub revision: u64,
    pub phase: Phase,
    pub failure: Option<LaunchFailure>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopOutcome {
    // Nothing was running to stop, or what ran had ended by itself and its tree is gone.
    NothingRan,
    // Asked, exit code 0, no process left.
    InOrder,
    // It ended by itself with another code, or before it could be asked, or left processes that
    // were then ended.
    NotInOrder { detail: String },
    // The deadline passed or the ask failed while it lived; what there was of the tree was ended
    // and none is left. The detail begins with that cause.
    Ended { detail: String },
    // The stop could not see everything gone in time: processes still alive, a count not read, or
    // a start that had not settled.
    NotEnded { detail: String },
}

// Keeps the one backend of the program: starts it, notices its end and stops it in order. Stopped
// means that its own process is over, or did not end by force in time. What a launch left may live
// on after it, so a new start is taken only when a count finds none of its tree.
#[derive(Clone)]
pub struct Backend {
    keeper: Arc<Keeper>,
}

impl Backend {
    pub fn new(prepare: Prepare, limits: Limits) -> Self {
        Self {
            keeper: Arc::new(Keeper {
                prepare,
                limits,
                launch: Mutex::default(),
                changed: Condvar::new(),
                stops: Mutex::new(()),
            }),
        }
    }

    // Only begins a start: the state tells how it goes. It is taken only when no stop is under way,
    // the launch before it is over, and a count finds no process of that launch left. A start or a
    // backend that nobody has asked to stop is left as it is.
    pub fn start(&self) -> Result<(), LaunchFailure> {
        let mut launch = self.keeper.lock();
        if launch.is_stopping {
            return Err(stopped("the backend is being stopped"));
        }
        match launch.stage {
            Stage::Starting | Stage::Running(_) if !launch.is_stop_asked => return Ok(()),
            Stage::Starting | Stage::Running(_) | Stage::Stopping => {
                return Err(launch.failure_or("the backend is stopping"));
            }
            Stage::Stopped => {}
        }
        if let Some(detail) = self.keeper.left_of_last(&mut launch) {
            return Err(launch_failure(FailureCode::Job, detail));
        }
        // Under the lock, so that no other call sees a start whose thread never came to be.
        let keeper = Arc::clone(&self.keeper);
        let spawned = thread::Builder::new()
            .name(BACKEND_THREAD.to_owned())
            .spawn(move || keeper.run());
        if let Err(error) = spawned {
            let detail = format!("the backend's thread could not start: {error}");
            let failure = launch_failure(FailureCode::Start, detail);
            self.keeper
                .change(&mut launch, Stage::Stopped, Some(failure.clone()));
            return Err(failure);
        }
        *launch = Launch {
            revision: launch.revision,
            journal: launch.journal.take(),
            ..Launch::default()
        };
        self.keeper.change(&mut launch, Stage::Starting, None);
        Ok(())
    }

    pub fn state(&self) -> BackendState {
        self.keeper.lock().state()
    }

    // The state as soon as its revision is not the one seen, or as it is when the limit has
    // passed. It waits, so it is called from a thread that may block.
    pub fn state_after(&self, seen: Option<u64>, limit: Duration) -> BackendState {
        let launch = self.keeper.wait_until(self.keeper.lock(), limit, |launch| {
            Some(launch.revision) != seen
        });
        launch.state()
    }

    // Waits for a start under way, so it is called from a thread that may block.
    pub fn address(&self) -> Result<BackendAddress, LaunchFailure> {
        let limit = self.keeper.limits.port + SETTLE_MARGIN;
        let launch = self.keeper.wait_until(self.keeper.lock(), limit, |launch| {
            launch.phase() != Phase::Starting
        });
        match &launch.stage {
            Stage::Running(address) => Ok(address.clone()),
            Stage::Starting => Err(launch_failure(FailureCode::Silent, not_settled(limit))),
            Stage::Stopping => Err(launch.failure_or("the backend is stopping")),
            Stage::Stopped => Err(launch.failure_or("the backend is stopped")),
        }
    }

    // One stop at a time: a second caller waits its turn, and then finds what the first one left.
    // No start is taken until it returns: it reads what became of its own launch to the end.
    pub fn stop(&self) -> StopOutcome {
        let _turn = enter(self.keeper.stops.lock());
        let _under_way = StopUnderWay::begin(&self.keeper);
        let outcome = self.keeper.stop_in_turn();
        self.keeper.tell(&outcome);
        outcome
    }

    // The journal of the last start whose preparation succeeded.
    pub fn journal(&self) -> Option<Arc<Journal>> {
        self.keeper.lock().journal.clone()
    }
}

// Refuses every start while it lives. It is dropped when the stop returns, also on a panic.
struct StopUnderWay<'a> {
    keeper: &'a Keeper,
}

impl<'a> StopUnderWay<'a> {
    fn begin(keeper: &'a Keeper) -> Self {
        keeper.lock().is_stopping = true;
        Self { keeper }
    }
}

impl Drop for StopUnderWay<'_> {
    fn drop(&mut self) {
        self.keeper.lock().is_stopping = false;
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
enum Stage {
    Starting,
    Running(BackendAddress),
    Stopping,
    #[default]
    Stopped,
}

#[derive(Debug, Clone)]
struct BackendExit {
    detail: String,
    is_clean: bool,
}

// What is known of the launch under way, or of the last one.
#[derive(Default)]
struct Launch {
    revision: u64,
    stage: Stage,
    failure: Option<LaunchFailure>,
    // There before the backend is spawned, so that a stop which gives up on a start can end
    // whatever the start has spawned by then. It stays after a launch whose tree is not known to
    // be gone, to be counted and ended again.
    job: Option<Arc<KillOnCloseJob>>,
    input: Option<ChildStdin>,
    journal: Option<Arc<Journal>>,
    is_stop_asked: bool,
    // From the turn of a stop until it returns.
    is_stopping: bool,
    is_forced: bool,
    exit: Option<BackendExit>,
    tree: Option<TreeEnd>,
}

impl Launch {
    fn phase(&self) -> Phase {
        match self.stage {
            Stage::Starting => Phase::Starting,
            Stage::Running(_) => Phase::Running,
            Stage::Stopping => Phase::Stopping,
            Stage::Stopped => Phase::Stopped,
        }
    }

    fn state(&self) -> BackendState {
        BackendState {
            revision: self.revision,
            phase: self.phase(),
            failure: self.failure.clone(),
        }
    }

    fn is_stopped(&self) -> bool {
        self.stage == Stage::Stopped
    }

    // Why there is no backend: the failure of the state, or else that it was stopped on purpose.
    fn failure_or(&self, detail: &str) -> LaunchFailure {
        self.failure.clone().unwrap_or_else(|| stopped(detail))
    }
}

// What the stop's own ends met, read before each end that succeeded.
#[derive(Default)]
struct Forced {
    // The most processes one count found.
    found: u32,
    // The error of the last count that failed.
    unread: Option<String>,
}

impl Forced {
    // An empty job takes the end without an error too, so the count before it tells whether there
    // was anything to end. That it ended is told by the tree's count afterwards.
    fn end(&mut self, job: &KillOnCloseJob) -> io::Result<()> {
        let counted = job.active_processes();
        job.end_all(TREE_END_EXIT_CODE)?;
        match counted {
            Ok(count) => self.found = self.found.max(count),
            Err(error) => self.unread = Some(error.to_string()),
        }
        Ok(())
    }
}

struct Keeper {
    prepare: Prepare,
    limits: Limits,
    // Never held over a write to the backend's pipe or a wait for a process or its tree.
    launch: Mutex<Launch>,
    changed: Condvar,
    // The stops' turn. Taken before the launch's lock, never after it.
    stops: Mutex<()>,
}

// The launch's thread: one for each launch, and it alone owns the backend's process.
impl Keeper {
    fn run(&self) {
        let parts = match (self.prepare)() {
            Ok(parts) => parts,
            Err(failure) => return self.settle(None, Some(failure)),
        };
        let journal = Arc::clone(&parts.journal);
        let Some(job) = self.open_launch(&journal) else {
            return;
        };
        let launched = launch(&LaunchPlan {
            program: &parts.program,
            job: &job,
            journal: &journal,
            window_origin: &parts.window_origin,
            master_key: &parts.master_key,
            service_folder: &parts.service_folder,
            program_folder: &parts.program_folder,
            port_deadline: self.limits.port,
        });
        // The master key is among them, and it is kept nowhere after the launch.
        drop(parts);
        match launched {
            Ok(backend) => self.watch(backend, &job, &journal),
            Err(failure) => {
                note_failed_launch(&journal, &failure);
                let tree = self.end_leftovers(&job, Duration::ZERO, &journal);
                // A backend that a stop has ended did not fail to start.
                let is_forced = self.lock().is_forced;
                let reason = if is_forced { None } else { Some(failure) };
                self.settle(Some(tree), reason);
            }
        }
    }

    fn open_launch(&self, journal: &Arc<Journal>) -> Option<Arc<KillOnCloseJob>> {
        let mut launch = self.lock();
        launch.journal = Some(Arc::clone(journal));
        if launch.is_stop_asked {
            self.change(&mut launch, Stage::Stopped, None);
            return None;
        }
        match KillOnCloseJob::create() {
            Ok(job) => {
                let job = Arc::new(job);
                launch.job = Some(Arc::clone(&job));
                Some(job)
            }
            Err(error) => {
                let detail = format!("the job object could not be created: {error}");
                let failure = launch_failure(FailureCode::Job, detail);
                note_failed_launch(journal, &failure);
                self.change(&mut launch, Stage::Stopped, Some(failure));
                None
            }
        }
    }

    fn watch(&self, backend: RunningBackend, job: &KillOnCloseJob, journal: &Journal) {
        let RunningBackend {
            address,
            mut child,
            stdin,
        } = backend;
        let is_forced = self.take_in(address, stdin);
        if is_forced {
            let tree = self.end_leftovers(job, Duration::ZERO, journal);
            // A wait for a backend that is still alive would hold this thread.
            if alive_text(&tree).is_none() {
                journal.note(&backend_exit(child.wait()).detail);
            }
            return self.settle(Some(tree), None);
        }
        let exit = backend_exit(child.wait());
        journal.note(&exit.detail);
        let (reason, grace) = self.record_exit(exit);
        let tree = self.end_leftovers(job, grace, journal);
        self.settle(Some(tree), reason);
    }

    // The backend has given its port. Its address is told only while no stop is asked. Says
    // whether a stop has already given up on the start; the input is held then too, so that the
    // backend does not see it end before its tree is ended.
    fn take_in(&self, address: BackendAddress, stdin: ChildStdin) -> bool {
        let mut launch = self.lock();
        launch.input = Some(stdin);
        if launch.is_forced {
            return true;
        }
        let stage = if launch.is_stop_asked {
            Stage::Stopping
        } else {
            Stage::Running(address)
        };
        self.change(&mut launch, stage, None);
        false
    }

    // Gives the failure of an exit nobody asked for, which the state tells at once, and how long
    // the processes it left may take to end by themselves: only an exit in order is given any time.
    fn record_exit(&self, exit: BackendExit) -> (Option<LaunchFailure>, Duration) {
        let mut launch = self.lock();
        let is_asked = launch.phase() != Phase::Running;
        let has_grace = is_asked && exit.is_clean && !launch.is_forced;
        let ended = (!is_asked).then(|| launch_failure(FailureCode::Ended, exit.detail.clone()));
        launch.exit = Some(exit);
        if ended.is_some() {
            launch.input = None;
            self.change(&mut launch, Stage::Stopping, ended.clone());
        }
        self.changed.notify_all();
        let grace = if has_grace {
            self.limits.leftover_grace
        } else {
            Duration::ZERO
        };
        (ended, grace)
    }

    fn end_leftovers(&self, job: &KillOnCloseJob, grace: Duration, journal: &Journal) -> TreeEnd {
        let tree = end_tree(job, grace, self.limits.tree_end);
        if let Some(text) = tree_text(&tree) {
            journal.note(&format!("the backend's process tree: {text}"));
        }
        tree
    }

    // The launch is over. A tree that is not gone is a failure whatever else the launch ended with,
    // and its job is kept: no new launch begins before a count of it finds nothing.
    fn settle(&self, tree: Option<TreeEnd>, reason: Option<LaunchFailure>) {
        let alive = tree.as_ref().and_then(alive_text).map(|text| {
            let detail = format!("the backend's process tree did not end: {text}");
            launch_failure(FailureCode::Job, detail)
        });
        let mut launch = self.lock();
        launch.tree = tree;
        if alive.is_none() {
            launch.job = None;
        }
        launch.input = None;
        self.change(&mut launch, Stage::Stopped, alive.or(reason));
    }

    // Counts anew what a launch that is over has left. None when nothing is: its job is forgotten
    // then, and so is the failure that told of it. What is left is ended once more, but this call
    // still refuses: Windows only begins the end, and nothing is waited for under the lock. The
    // next start or stop counts first and finds what came of it.
    fn left_of_last(&self, launch: &mut Launch) -> Option<String> {
        let job = launch.job.as_ref()?;
        let counted = job.active_processes();
        if matches!(counted, Ok(0)) {
            launch.job = None;
            let failure = launch.failure.as_ref();
            if failure.is_some_and(|failure| failure.code == FailureCode::Job) {
                self.change(launch, Stage::Stopped, None);
            }
            return None;
        }
        let end_error = job.end_all(TREE_END_EXIT_CODE).err();
        let detail = last_left_text(&counted, end_error.as_ref());
        let failure = launch_failure(FailureCode::Job, detail.clone());
        self.change(launch, Stage::Stopped, Some(failure));
        Some(detail)
    }

    // What a stop answers when the launch is over without it.
    fn settled(&self, launch: &mut Launch) -> StopOutcome {
        match self.left_of_last(launch) {
            Some(detail) => StopOutcome::NotEnded { detail },
            None => StopOutcome::NothingRan,
        }
    }
}

// The stop, on its caller's thread.
impl Keeper {
    fn stop_in_turn(&self) -> StopOutcome {
        let mut launch = self.lock();
        if launch.is_stopped() {
            return self.settled(&mut launch);
        }
        if launch.is_forced {
            let outcome = self.force_end(launch, "an earlier stop gave up on the backend");
            return match outcome {
                StopOutcome::Ended { .. } => StopOutcome::NothingRan,
                not_ended => not_ended,
            };
        }
        launch.is_stop_asked = true;
        let has_waited_for_start = launch.phase() == Phase::Starting;
        let deadline = Instant::now() + self.limits.stop;
        let mut launch = self.wait_until(launch, self.limits.stop, |launch| {
            launch.phase() != Phase::Starting
        });
        if launch.phase() == Phase::Starting {
            return self.force_end(launch, &not_settled(self.limits.stop));
        }
        if launch.is_stopped() {
            return self.settled(&mut launch);
        }
        let Some(input) = launch.input.take() else {
            return self.wait_for_ended(launch);
        };
        self.change(&mut launch, Stage::Stopping, None);
        drop(launch);
        self.ask(input, deadline, has_waited_for_start)
    }

    // The backend has ended by itself, and its thread is ending what it left.
    fn wait_for_ended(&self, launch: MutexGuard<'_, Launch>) -> StopOutcome {
        let limit = self.limits.after_exit();
        let mut launch = self.wait_until(launch, limit, Launch::is_stopped);
        if launch.is_stopped() {
            return self.settled(&mut launch);
        }
        let detail = format!("the backend had ended; {}", not_gone(limit));
        StopOutcome::NotEnded { detail }
    }

    // Our end of the pipe stays open until the outcome is known: the end of its input would tell
    // the backend a second, different thing while it stops.
    fn ask(
        &self,
        mut input: ChildStdin,
        deadline: Instant,
        has_waited_for_start: bool,
    ) -> StopOutcome {
        self.note(STOP_ASKED_NOTE);
        let refusal = input.write_all(STOP_LINE).err();
        let (limit, cause) = match &refusal {
            None => {
                let given = deadline.saturating_duration_since(Instant::now());
                let cause = not_stopped(given, self.limits.stop, has_waited_for_start);
                (given, cause)
            }
            Some(error) => {
                let cause = format!("the backend could not be asked to stop: {error}");
                (EXIT_SEEN_LIMIT, cause)
            }
        };
        let launch = self.wait_until(self.lock(), limit, |launch| launch.exit.is_some());
        let Some(exit) = launch.exit.clone() else {
            return self.force_end(launch, &cause);
        };
        let detail = match refusal {
            None => exit.detail,
            Some(_) => format!("the backend had ended before it was asked: {}", exit.detail),
        };
        let is_in_order = exit.is_clean && refusal.is_none();
        self.outcome_after_exit(launch, detail, is_in_order)
    }

    fn outcome_after_exit(
        &self,
        launch: MutexGuard<'_, Launch>,
        exit_detail: String,
        is_in_order: bool,
    ) -> StopOutcome {
        let limit = self.limits.after_exit();
        let launch = self.wait_until(launch, limit, Launch::is_stopped);
        if !launch.is_stopped() {
            let detail = format!("{exit_detail}; {}", not_gone(limit));
            return StopOutcome::NotEnded { detail };
        }
        let tree = launch.tree.as_ref();
        if let Some(text) = tree.and_then(alive_text) {
            let detail = format!("{exit_detail}; {text}");
            return StopOutcome::NotEnded { detail };
        }
        match tree.and_then(tree_text) {
            None if is_in_order => StopOutcome::InOrder,
            None => StopOutcome::NotInOrder {
                detail: exit_detail,
            },
            Some(text) => StopOutcome::NotInOrder {
                detail: format!("{exit_detail}; {text}"),
            },
        }
    }

    // Ends the tree until the launch is over. Repeated, because the start may still be about to
    // spawn the backend or to put it into the job.
    fn force_end(&self, mut launch: MutexGuard<'_, Launch>, cause: &str) -> StopOutcome {
        launch.is_forced = true;
        let deadline = Instant::now() + self.limits.tree_end + STOPPED_MARGIN;
        let mut forced = Forced::default();
        let mut last_error = None;
        while !launch.is_stopped() && Instant::now() < deadline {
            if let Some(job) = &launch.job
                && let Err(error) = forced.end(job)
            {
                last_error = Some(error.to_string());
            }
            launch = self.wait_until(launch, FORCED_END_PAUSE, Launch::is_stopped);
        }
        if !launch.is_stopped() {
            let left = left_text(&launch, last_error.as_deref());
            let detail = format!("{cause}; {left}");
            return StopOutcome::NotEnded { detail };
        }
        let tree = launch.tree.as_ref();
        let detail = format!("{cause}; {}", end_text(tree, &forced));
        match tree.and_then(alive_text) {
            Some(_) => StopOutcome::NotEnded { detail },
            None => StopOutcome::Ended { detail },
        }
    }

    fn tell(&self, outcome: &StopOutcome) {
        match outcome {
            StopOutcome::NothingRan => {}
            StopOutcome::InOrder => self.note(STOPPED_IN_ORDER_NOTE),
            StopOutcome::NotInOrder { detail }
            | StopOutcome::Ended { detail }
            | StopOutcome::NotEnded { detail } => {
                self.note(&format!("the backend's stop: {detail}"));
            }
        }
        let StopOutcome::NotEnded { detail } = outcome else {
            return;
        };
        let mut launch = self.lock();
        if launch.is_stopped() {
            return;
        }
        // The stage stays, so that no new start races the thread that still waits.
        let stage = launch.stage.clone();
        let failure = launch_failure(FailureCode::Job, detail.clone());
        self.change(&mut launch, stage, Some(failure));
    }

    fn note(&self, text: &str) {
        let journal = self.lock().journal.clone();
        if let Some(journal) = journal {
            journal.note(text);
        }
    }
}

impl Keeper {
    fn lock(&self) -> MutexGuard<'_, Launch> {
        enter(self.launch.lock())
    }

    // Waits at most the limit; whether the condition holds is read from the launch afterwards.
    fn wait_until<'a>(
        &self,
        launch: MutexGuard<'a, Launch>,
        limit: Duration,
        is_met: impl Fn(&Launch) -> bool,
    ) -> MutexGuard<'a, Launch> {
        let waited = self
            .changed
            .wait_timeout_while(launch, limit, |launch| !is_met(launch));
        let (launch, _) = enter(waited);
        launch
    }

    fn change(&self, launch: &mut Launch, stage: Stage, failure: Option<LaunchFailure>) {
        if launch.stage == stage && launch.failure == failure {
            return;
        }
        launch.stage = stage;
        launch.failure = failure;
        launch.revision += 1;
        self.changed.notify_all();
    }
}

// A thread that panicked with the lock keeps no other from it. A launch whose own thread panicked
// stays as it was: no later call ends it.
fn enter<T>(entered: Result<T, PoisonError<T>>) -> T {
    entered.unwrap_or_else(PoisonError::into_inner)
}

fn backend_exit(waited: io::Result<ExitStatus>) -> BackendExit {
    match waited {
        Ok(status) => BackendExit {
            detail: exit_detail(status),
            is_clean: status.success(),
        },
        Err(error) => BackendExit {
            detail: format!("the backend's exit could not be read: {error}"),
            is_clean: false,
        },
    }
}

pub fn note_failed_launch(journal: &Journal, failure: &LaunchFailure) {
    let LaunchFailure { code, detail } = failure;
    journal.note(&format!("launch failed: {code:?}: {detail}"));
}

// None when nothing was left to end.
fn tree_text(tree: &TreeEnd) -> Option<String> {
    match tree {
        TreeEnd::Empty => None,
        TreeEnd::Ended { found } => Some(format!("processes left and ended: {found}")),
        TreeEnd::NotEnded { left, error } => Some(alive(*left, error.as_deref())),
        TreeEnd::Unread { detail } => Some(detail.clone()),
    }
}

fn alive(left: u32, error: Option<&str>) -> String {
    match error {
        Some(error) => format!("processes still alive: {left}; {error}"),
        None => format!("processes still alive: {left}"),
    }
}

// None when the tree is known to be gone.
fn alive_text(tree: &TreeEnd) -> Option<String> {
    match tree {
        TreeEnd::Empty | TreeEnd::Ended { .. } => None,
        TreeEnd::NotEnded { .. } | TreeEnd::Unread { .. } => tree_text(tree),
    }
}

// What became of the tree of a launch that is over, after a forced end.
fn end_text(tree: Option<&TreeEnd>, forced: &Forced) -> String {
    // A launch that had a job always settles with a tree: no tree means no job and no end.
    let Some(tree) = tree else {
        return "nothing had been started".to_owned();
    };
    if let Some(text) = alive_text(tree) {
        return text;
    }
    let found_after = match tree {
        TreeEnd::Ended { found } => *found,
        TreeEnd::Empty | TreeEnd::NotEnded { .. } | TreeEnd::Unread { .. } => 0,
    };
    let ended = found_after.max(forced.found);
    if ended > 0 {
        return format!("processes ended by force: {ended}");
    }
    match &forced.unread {
        Some(error) => format!(
            "a forced end was made, and the processes before it could not be counted: {error}"
        ),
        None => "no process of it was left".to_owned(),
    }
}

// What a count of the last launch's job and the end after it say, when something may be left.
fn last_left_text(counted: &io::Result<u32>, end_error: Option<&io::Error>) -> String {
    let end_error = end_error.map(ToString::to_string);
    match counted {
        Ok(left) => {
            let text = alive(*left, end_error.as_deref());
            format!("the last backend's process tree has not ended: {text}")
        }
        Err(error) => {
            let text = format!("the last backend's processes could not be counted: {error}");
            match end_error {
                Some(error) => format!("{text}; they could not be ended: {error}"),
                None => text,
            }
        }
    }
}

// What a forced end leaves behind when its time is up.
fn left_text(launch: &Launch, last_error: Option<&str>) -> String {
    let Some(job) = &launch.job else {
        return "no process tree was held yet".to_owned();
    };
    match job.active_processes() {
        Ok(left) => alive(left, last_error),
        Err(error) => format!("the processes could not be counted: {error}"),
    }
}

// The stop's limit counts from its call. A backend asked only after a wait for its start had less,
// and the text names what it had.
fn not_stopped(given: Duration, limit: Duration, has_waited_for_start: bool) -> String {
    let whole = limit.as_secs_f64();
    if !has_waited_for_start {
        return format!("the backend did not stop within {whole} s");
    }
    let given = given.as_secs_f64();
    format!(
        "the backend did not stop within the {given:.1} s that its start left of the stop's {whole} s"
    )
}

fn not_settled(limit: Duration) -> String {
    format!("the start had not settled within {} s", limit.as_secs_f64())
}

fn not_gone(limit: Duration) -> String {
    let seconds = limit.as_secs_f64();
    format!("its process tree was not gone within {seconds} s")
}

fn stopped(detail: &str) -> LaunchFailure {
    launch_failure(FailureCode::Stopped, detail.to_owned())
}

fn launch_failure(code: FailureCode, detail: String) -> LaunchFailure {
    LaunchFailure { code, detail }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::windows::io::{AsHandle, OwnedHandle};
    use std::process::Child;
    use std::thread::JoinHandle;

    use serde_json::{Value, json};

    use super::*;
    use crate::system::launch::PROCESS_NOTE;
    use crate::test::test_backend::{
        EXIT_WITHOUT_PORT, HELPER_NOTE, journal_text, noted_process, stand_in_parts,
    };
    use crate::test::test_folder::TestFolder;
    use crate::test::test_http::health_status;
    use crate::test::test_process::{end_process, has_ended_within, open_process};
    use crate::test::test_stand_in::start_stand_in;
    use crate::test::test_wait::holds_within;
    use crate::tools::program::development_program;

    // A stand-in is a node process, whose start takes seconds on a loaded machine.
    const START_LIMIT: Duration = Duration::from_secs(60);
    const END_LIMIT: Duration = Duration::from_secs(10);
    // For the limits a test expects to pass.
    const SHORT_LIMIT: Duration = Duration::from_millis(300);
    const TURN_PAUSE: Duration = Duration::from_millis(200);
    // A port that comes after more than half of the stop's limit: what is left then differs from
    // what has passed. The 5 s left are for the stand-in's poll and its port line, and for the two
    // threads of the keeper to wake.
    const LATE_ASK_LIMIT: Duration = Duration::from_secs(12);
    const LATE_PORT_PAUSE: Duration = Duration::from_secs(7);
    // Over twice what the keeper's default limits allow two stops in turn.
    const JOINED_LIMIT: Duration = Duration::from_secs(300);
    const KILLED: u32 = 77;
    const GO: &str = "go";
    const NEVER: &str = "never";

    // A backend over the stand-in, with its journal and the files it waits for in one folder. The
    // backend is dropped first, so nothing of it holds the folder when that is removed.
    struct Trial {
        backend: Backend,
        folder: TestFolder,
    }

    impl Trial {
        fn new(plan: Value, limits: Limits) -> Self {
            let folder = TestFolder::new();
            let path = folder.path().to_owned();
            let prepare = move || Ok(stand_in_parts(&path, &plan));
            let backend = Backend::new(Box::new(prepare), limits);
            Self { backend, folder }
        }

        fn running(plan: Value, limits: Limits) -> Self {
            let trial = Self::new(plan, limits);
            trial.backend.start().expect("the start was refused");
            trial.wait_for(Phase::Running, START_LIMIT);
            trial
        }

        fn wait_for(&self, phase: Phase, limit: Duration) -> BackendState {
            let has_come = holds_within(limit, || self.backend.state().phase == phase);
            let state = self.backend.state();
            assert!(has_come, "no {phase:?} within {limit:?}: {state:?}");
            state
        }

        fn make(&self, file: &str) {
            fs::write(self.folder.path().join(file), b"").expect("the file could not be made");
        }

        fn journal(&self) -> String {
            journal_text(self.folder.path())
        }

        fn process(&self) -> u32 {
            noted_process(self.folder.path(), PROCESS_NOTE)
        }

        fn helper(&self) -> OwnedHandle {
            open_process(noted_process(self.folder.path(), HELPER_NOTE))
        }

        fn stop_on_thread(&self) -> JoinHandle<StopOutcome> {
            let backend = self.backend.clone();
            thread::spawn(move || backend.stop())
        }

        // The state that follows the one seen, and how long it took to come.
        fn next_state_on_thread(&self, seen: u64) -> JoinHandle<(BackendState, Duration)> {
            let backend = self.backend.clone();
            thread::spawn(move || {
                let asked = Instant::now();
                let state = backend.state_after(Some(seen), START_LIMIT);
                (state, asked.elapsed())
            })
        }

        fn is_stop_asked(&self) -> bool {
            self.backend.keeper.lock().is_stop_asked
        }

        fn wait_for_the_ask(&self) {
            let is_asked = holds_within(END_LIMIT, || self.is_stop_asked());
            assert!(is_asked, "the stop was not asked");
        }

        fn wait_for_the_force(&self) {
            let is_forced = holds_within(END_LIMIT, || self.backend.keeper.lock().is_forced);
            assert!(is_forced, "the stop did not give up");
        }

        // Puts a job into the keeper, as a launch does before it spawns the backend.
        fn put_job(&self) -> Arc<KillOnCloseJob> {
            let job = KillOnCloseJob::create().expect("the job could not be created");
            let job = Arc::new(job);
            self.backend.keeper.lock().job = Some(Arc::clone(&job));
            job
        }

        // A process that lives in the keeper's job. It is kept whole, with its input: a stand-in
        // whose input closes leaves by itself, and that would prove nothing.
        fn put_survivor(&self) -> Child {
            let survivor = start_stand_in();
            self.put_job()
                .hold(survivor.as_handle())
                .expect("the job did not take the stand-in");
            survivor
        }

        // For the end of a test that has started a backend for its answer only: nothing of it may
        // hold the folder when that is removed.
        fn end(&self) {
            self.backend.stop();
            self.wait_for(Phase::Stopped, END_LIMIT);
        }

        // The backend is stopped, and with no failure.
        fn assert_stopped(&self) {
            let state = self.backend.state();
            assert_eq!((state.phase, state.failure), (Phase::Stopped, None));
        }

        // What a launch leaves would also end with its job's handle, a moment after the state says
        // stopped. The note tells that it was ended and counted before that.
        fn assert_leftovers_noted(&self) {
            let note = "[shell] the backend's process tree: processes left and ended: ";
            assert!(self.journal().contains(note), "{}", self.journal());
        }
    }

    // Holds a preparation until the test opens it.
    #[derive(Default)]
    struct Gate {
        is_open: Mutex<bool>,
        opened: Condvar,
    }

    impl Gate {
        fn pass(&self) {
            let is_open = self.is_open.lock().unwrap();
            drop(self.opened.wait_while(is_open, |is_open| !*is_open));
        }

        fn open(&self) {
            *self.is_open.lock().unwrap() = true;
            self.opened.notify_all();
        }
    }

    fn held_in_preparation(limits: Limits) -> (Trial, Arc<Gate>) {
        let folder = TestFolder::new();
        let path = folder.path().to_owned();
        let gate = Arc::new(Gate::default());
        let held = Arc::clone(&gate);
        let prepare = move || {
            held.pass();
            Ok(stand_in_parts(&path, &json!({})))
        };
        let backend = Backend::new(Box::new(prepare), limits);
        backend.start().expect("the start was refused");
        (Trial { backend, folder }, gate)
    }

    #[track_caller]
    fn joined<T>(thread: JoinHandle<T>) -> T {
        let has_finished = holds_within(JOINED_LIMIT, || thread.is_finished());
        assert!(
            has_finished,
            "a thread of the test did not end within {JOINED_LIMIT:?}"
        );
        thread.join().expect("a thread of the test panicked")
    }

    fn address_of_a_test() -> BackendAddress {
        BackendAddress {
            port: 1,
            token: "a".repeat(43),
        }
    }

    fn assert_exited(survivor: &mut Child) {
        let has_exited = holds_within(END_LIMIT, || {
            let exit = survivor.try_wait();
            exit.expect("the survivor could not be polled").is_some()
        });
        assert!(has_exited, "the survivor lives on");
    }

    // No exact number: the backend's console host may be counted beside its processes.
    fn assert_forced(detail: &str, cause: &str) {
        let ended = detail
            .strip_prefix(cause)
            .and_then(|rest| rest.strip_prefix("processes ended by force: "))
            .and_then(|count| count.parse::<u32>().ok());
        assert!(ended.is_some_and(|ended| ended >= 1), "{detail}");
    }

    fn assert_ended(process: &OwnedHandle, what: &str) {
        assert!(has_ended_within(process, END_LIMIT), "{what} lives on");
    }

    #[test]
    fn a_backend_that_obeys_the_line_stops_in_order() {
        let trial = Trial::running(json!({}), Limits::default());

        let outcome = trial.backend.stop();

        assert_eq!(outcome, StopOutcome::InOrder);
        trial.assert_stopped();
        let journal = trial.journal();
        for note in [STOP_ASKED_NOTE, STOPPED_IN_ORDER_NOTE] {
            assert!(journal.contains(&format!("[shell] {note}\n")), "{journal}");
        }
    }

    #[test]
    fn the_real_backend_knows_the_line_and_stops_in_order() {
        let folder = TestFolder::new();
        let path = folder.path().to_owned();
        let prepare = move || {
            Ok(LaunchParts {
                program: development_program(),
                service_folder: path.join("service").display().to_string(),
                program_folder: path.join("program").display().to_string(),
                ..stand_in_parts(&path, &json!({}))
            })
        };
        let limits = Limits {
            port: START_LIMIT,
            ..Limits::default()
        };
        let backend = Backend::new(Box::new(prepare), limits);
        backend.start().expect("the start was refused");
        let trial = Trial { backend, folder };
        trial.wait_for(Phase::Running, START_LIMIT);
        let BackendAddress { port, token } = trial.backend.address().expect("no address");
        let with_token = health_status(port, Some(&token)).expect("no answer with the token");
        let without_token = health_status(port, None).expect("no answer without the token");

        let outcome = trial.backend.stop();

        assert_eq!((with_token, without_token), (200, 401));
        let journal = trial.journal();
        assert_eq!(outcome, StopOutcome::InOrder, "{journal}");
        assert!(journal.contains("backend: stopped in order\n"), "{journal}");
    }

    #[test]
    fn a_backend_that_ignores_the_line_is_ended_with_its_tree() {
        let limits = Limits {
            stop: SHORT_LIMIT,
            ..Limits::default()
        };
        let trial = Trial::running(json!({ "stopCode": null, "helper": NEVER }), limits);
        let helper = trial.helper();

        let outcome = trial.backend.stop();

        let StopOutcome::Ended { detail } = outcome else {
            panic!("{outcome:?}");
        };
        assert_forced(&detail, "the backend did not stop within 0.3 s; ");
        assert_ended(&helper, "the helper");
        trial.assert_stopped();
        let note = format!("[shell] the backend's stop: {detail}\n");
        assert!(trial.journal().contains(&note), "{}", trial.journal());
    }

    #[test]
    fn a_killed_backend_is_noticed_and_can_be_started_again() {
        // The stop at the end may come before the second helper, a node process, has even started.
        let limits = Limits {
            leftover_grace: Duration::from_secs(30),
            ..Limits::default()
        };
        let trial = Trial::running(json!({ "helper": GO }), limits);
        let first = trial.backend.address().expect("no address while running");
        let helper = trial.helper();

        end_process(trial.process(), KILLED);

        let state = trial.wait_for(Phase::Stopped, END_LIMIT);
        let failure = state.failure.expect("a killed backend left no failure");
        assert_eq!(failure.code, FailureCode::Ended);
        assert!(failure.detail.contains("code 77"), "{}", failure.detail);
        assert_ended(&helper, "the helper");
        trial.assert_leftovers_noted();
        assert_eq!(trial.backend.address(), Err(failure));

        // The next start's helper leaves at once.
        trial.make(GO);
        trial.backend.start().expect("the start was refused");
        let second = trial.backend.address().expect("no address after the start");
        assert!(second.token != first.token, "the token stayed the same");
        assert_eq!(trial.backend.stop(), StopOutcome::InOrder);
        trial.assert_stopped();
    }

    #[test]
    fn a_backend_that_died_is_told_as_ended_while_its_tree_is_being_ended() {
        let trial = Trial::new(json!({}), Limits::default());
        let keeper = &trial.backend.keeper;
        let mut stand_in = start_stand_in();
        let input = stand_in.stdin.take().expect("the stand-in's input");
        assert!(!keeper.take_in(address_of_a_test(), input));
        let detail = "the backend exited with code 77".to_owned();

        // What the launch's thread does before it ends the tree.
        keeper.record_exit(BackendExit {
            detail: detail.clone(),
            is_clean: false,
        });

        let ended = launch_failure(FailureCode::Ended, detail);
        let state = trial.backend.state();
        assert_eq!(
            (state.phase, state.failure),
            (Phase::Stopping, Some(ended.clone()))
        );
        assert_eq!(trial.backend.address(), Err(ended.clone()));
        assert_eq!(trial.backend.start(), Err(ended));
        stand_in.kill().expect("the stand-in could not be killed");
        stand_in
            .wait()
            .expect("the stand-in's exit could not be read");
    }

    #[test]
    fn a_start_that_fails_ends_what_it_left() {
        let plan = json!({ "portAfter": NEVER, "helper": NEVER, "exitAfter": GO });
        let trial = Trial::new(plan, Limits::default());
        trial.backend.start().expect("the start was refused");
        let helper = trial.helper();

        trial.make(GO);

        let state = trial.wait_for(Phase::Stopped, START_LIMIT);
        let failure = state.failure.expect("a start with no port left no failure");
        assert_eq!(failure.code, FailureCode::Exited);
        let code = format!("code {EXIT_WITHOUT_PORT}");
        assert!(failure.detail.contains(&code), "{}", failure.detail);
        assert_ended(&helper, "the helper");
        trial.assert_leftovers_noted();
        assert_eq!(trial.backend.start(), Ok(()));
        trial.wait_for(Phase::Stopped, START_LIMIT);
    }

    #[test]
    fn a_stop_during_a_start_waits_for_the_port_and_no_address_is_told() {
        let trial = Trial::new(json!({ "portAfter": GO }), Limits::default());
        trial.backend.start().expect("the start was refused");
        let backend = trial.backend.clone();
        let asking = thread::spawn(move || backend.address());
        trial.process();
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_ask();

        trial.make(GO);

        assert_eq!(joined(stopping), StopOutcome::InOrder);
        let refusal = joined(asking).expect_err("an address was told during a stop");
        assert_eq!(refusal.code, FailureCode::Stopped);
        trial.assert_stopped();
        // Starting, stopping, stopped: it was never running.
        assert_eq!(trial.backend.state().revision, 3);
    }

    #[test]
    fn no_start_is_taken_until_a_stop_has_returned() {
        let trial = Trial::new(json!({}), Limits::default());
        let keeper = &trial.backend.keeper;
        // A stop whose launch is over and which has not yet read what became of it.
        keeper.lock().is_stopping = true;

        let refused = trial.backend.start();

        assert_eq!(refused, Err(stopped("the backend is being stopped")));
        assert_eq!(trial.backend.state().phase, Phase::Stopped);
        keeper.lock().is_stopping = false;
        assert_eq!(trial.backend.start(), Ok(()));
        trial.end();
    }

    #[test]
    fn a_start_during_the_stop_of_a_start_is_refused_and_taken_after_it() {
        let trial = Trial::new(json!({ "portAfter": GO }), Limits::default());
        trial.backend.start().expect("the start was refused");
        // From here on there is a backend to ask; a stop before that finds nothing to stop.
        trial.process();
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_ask();

        let refused = trial.backend.start();

        assert_eq!(refused, Err(stopped("the backend is being stopped")));
        trial.make(GO);
        assert_eq!(joined(stopping), StopOutcome::InOrder);
        assert_eq!(trial.backend.start(), Ok(()));
        trial.wait_for(Phase::Running, START_LIMIT);
        assert_eq!(trial.backend.stop(), StopOutcome::InOrder);
    }

    #[test]
    fn a_stop_during_the_preparation_starts_nothing() {
        let (trial, gate) = held_in_preparation(Limits::default());
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_ask();

        gate.open();

        assert_eq!(joined(stopping), StopOutcome::NothingRan);
        trial.assert_stopped();
        assert!(trial.backend.journal().is_some());
        let journal = trial.journal();
        assert!(!journal.contains(PROCESS_NOTE), "{journal}");
    }

    #[test]
    fn a_stop_that_gives_up_on_the_preparation_is_a_failure_until_it_is_over() {
        let limits = Limits {
            stop: SHORT_LIMIT,
            tree_end: SHORT_LIMIT,
            ..Limits::default()
        };
        let (trial, gate) = held_in_preparation(limits);

        let outcome = trial.backend.stop();

        let detail =
            "the start had not settled within 0.3 s; no process tree was held yet".to_owned();
        let state = trial.backend.state();
        assert_eq!(state.phase, Phase::Starting);
        let failure = launch_failure(FailureCode::Job, detail.clone());
        assert_eq!(state.failure, Some(failure.clone()));
        assert_eq!(outcome, StopOutcome::NotEnded { detail });
        assert_eq!(trial.backend.start(), Err(failure));

        let second = trial.stop_on_thread();
        gate.open();
        assert_eq!(joined(second), StopOutcome::NothingRan);
        trial.assert_stopped();
        let journal = trial.journal();
        assert!(!journal.contains(PROCESS_NOTE), "{journal}");
        assert_eq!(trial.backend.start(), Ok(()));
        trial.end();
    }

    #[test]
    fn a_stop_that_gives_up_before_anything_ran_says_so() {
        let limits = Limits {
            stop: SHORT_LIMIT,
            ..Limits::default()
        };
        let (trial, gate) = held_in_preparation(limits);
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_force();

        gate.open();

        let detail = "the start had not settled within 0.3 s; nothing had been started".to_owned();
        assert_eq!(joined(stopping), StopOutcome::Ended { detail });
        trial.assert_stopped();
    }

    #[test]
    fn a_start_that_does_not_settle_is_ended() {
        let limits = Limits {
            port: START_LIMIT,
            stop: SHORT_LIMIT,
            ..Limits::default()
        };
        let trial = Trial::new(json!({ "portAfter": NEVER }), limits);
        trial.backend.start().expect("the start was refused");
        let process = open_process(trial.process());

        let outcome = trial.backend.stop();

        let StopOutcome::Ended { detail } = outcome else {
            panic!("{outcome:?}");
        };
        assert_forced(&detail, "the start had not settled within 0.3 s; ");
        trial.assert_stopped();
        assert_ended(&process, "the backend");
    }

    // The forced end's own deadline is far from every wait of the two rows below.
    fn limits_of_a_forced_end() -> Limits {
        Limits {
            stop: SHORT_LIMIT,
            tree_end: START_LIMIT,
            ..Limits::default()
        }
    }

    #[test]
    fn a_forced_end_names_the_processes_it_found() {
        let trial = Trial::new(json!({}), limits_of_a_forced_end());
        let keeper = &trial.backend.keeper;
        let mut survivor = trial.put_survivor();
        keeper.change(&mut keeper.lock(), Stage::Starting, None);
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_force();
        // Only the stop can have ended it.
        assert_exited(&mut survivor);
        // At least one more round, over a job that is empty by now.
        thread::sleep(TURN_PAUSE);

        keeper.settle(Some(TreeEnd::Empty), None);

        let detail =
            "the start had not settled within 0.3 s; processes ended by force: 1".to_owned();
        assert_eq!(joined(stopping), StopOutcome::Ended { detail });
        trial.assert_stopped();
    }

    #[test]
    fn a_forced_end_of_an_empty_job_says_that_nothing_was_left() {
        let trial = Trial::new(json!({}), limits_of_a_forced_end());
        let keeper = &trial.backend.keeper;
        trial.put_job();
        keeper.change(&mut keeper.lock(), Stage::Starting, None);
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_force();
        thread::sleep(TURN_PAUSE);

        keeper.settle(Some(TreeEnd::Empty), None);

        let detail = "the start had not settled within 0.3 s; no process of it was left".to_owned();
        assert_eq!(joined(stopping), StopOutcome::Ended { detail });
        trial.assert_stopped();
    }

    #[test]
    fn a_backend_asked_after_its_start_is_told_the_time_it_had() {
        let limits = Limits {
            port: START_LIMIT,
            stop: LATE_ASK_LIMIT,
            ..Limits::default()
        };
        let plan = json!({ "portAfter": GO, "stopCode": null, "helper": GO });
        let trial = Trial::new(plan, limits);
        trial.backend.start().expect("the start was refused");
        // The stand-in's script runs from here on: the start of node is outside the stop's limit.
        trial.helper();
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_ask();
        let asked = Instant::now();
        thread::sleep(LATE_PORT_PAUSE);
        let before_go = Instant::now();

        trial.make(GO);

        let outcome = joined(stopping);
        let StopOutcome::Ended { detail } = outcome else {
            panic!("{outcome:?}");
        };
        let given = detail
            .strip_prefix("the backend did not stop within the ")
            .and_then(|rest| rest.split_once(" s that its start left of the stop's 12 s; "))
            .and_then(|(given, _)| given.parse::<f64>().ok())
            .unwrap_or_else(|| panic!("no time left in {detail:?}"));
        let left = LATE_ASK_LIMIT.saturating_sub(before_go - asked);
        let rounding = 0.05;
        let is_true = given > 0.0 && given <= left.as_secs_f64() + rounding;
        assert!(is_true, "at most {left:?} were left: {detail}");
        trial.assert_stopped();
    }

    #[test]
    fn a_backend_whose_port_comes_after_the_stop_gave_up_is_ended_with_its_tree() {
        let plan = json!({ "portAfter": GO, "helper": NEVER });
        let trial = Trial::new(plan, Limits::default());
        trial.backend.start().expect("the start was refused");
        let helper = trial.helper();
        {
            let mut launch = trial.backend.keeper.lock();
            launch.is_stop_asked = true;
            launch.is_forced = true;
        }

        trial.make(GO);

        trial.wait_for(Phase::Stopped, START_LIMIT);
        trial.assert_stopped();
        assert_ended(&helper, "the helper");
        trial.assert_leftovers_noted();
        let exit = format!("[shell] the backend exited with code {TREE_END_EXIT_CODE}\n");
        assert!(trial.journal().contains(&exit), "{}", trial.journal());
    }

    #[test]
    fn the_input_of_a_backend_whose_start_was_given_up_stays_open_until_the_launch_is_over() {
        let trial = Trial::new(json!({}), Limits::default());
        let keeper = &trial.backend.keeper;
        keeper.lock().is_forced = true;
        let mut late = start_stand_in();
        let input = late.stdin.take().expect("the stand-in's input");

        assert!(keeper.take_in(address_of_a_test(), input));

        assert!(keeper.lock().input.is_some(), "its input was closed");
        keeper.settle(None, None);
        assert!(keeper.lock().input.is_none(), "its input is still held");
        late.kill().expect("the stand-in could not be killed");
        late.wait().expect("the stand-in's exit could not be read");
    }

    #[test]
    fn a_second_stop_waits_its_turn_and_finds_nothing_to_stop() {
        let trial = Trial::running(json!({ "stopAfter": GO }), Limits::default());
        let process = open_process(trial.process());
        // While the turn is another's, a stop does not even ask.
        let turn = enter(trial.backend.keeper.stops.lock());
        let first = trial.stop_on_thread();
        thread::sleep(TURN_PAUSE);
        assert!(!trial.is_stop_asked(), "a stop did not wait its turn");
        drop(turn);
        trial.wait_for(Phase::Stopping, END_LIMIT);
        let backend = trial.backend.clone();
        let second = thread::spawn(move || (backend.stop(), backend.state().phase));
        thread::sleep(TURN_PAUSE);

        trial.make(GO);

        assert_eq!(joined(second), (StopOutcome::NothingRan, Phase::Stopped));
        assert!(has_ended_within(&process, Duration::ZERO), "it lives on");
        assert_eq!(joined(first), StopOutcome::InOrder);
    }

    #[test]
    fn a_backend_never_started_has_nothing_to_stop_and_no_address() {
        let trial = Trial::new(json!({}), Limits::default());

        assert_eq!(trial.backend.stop(), StopOutcome::NothingRan);
        let refusal = trial.backend.address().expect_err("an address was told");
        assert_eq!(refusal.code, FailureCode::Stopped);
        assert_eq!(trial.backend.state().revision, 0);
    }

    #[test]
    fn a_start_changes_nothing_while_running_and_is_refused_while_stopping() {
        let trial = Trial::running(json!({ "stopCode": null }), Limits::default());
        let before = trial.backend.state();
        assert_eq!(trial.backend.start(), Ok(()));
        assert_eq!(trial.backend.state(), before);
        let stopping = trial.stop_on_thread();
        trial.wait_for(Phase::Stopping, END_LIMIT);

        let start = trial.backend.start().expect_err("a start during a stop");
        let address = trial.backend.address().expect_err("an address in a stop");

        assert_eq!(start.code, FailureCode::Stopped);
        assert_eq!(address.code, FailureCode::Stopped);
        end_process(trial.process(), KILLED);
        let outcome = joined(stopping);
        let is_told =
            matches!(&outcome, StopOutcome::NotInOrder { detail } if detail.contains("code 77"));
        assert!(is_told, "{outcome:?}");
        trial.assert_stopped();
    }

    #[test]
    fn a_process_left_after_an_exit_in_order_is_ended_and_told() {
        let limits = Limits {
            leftover_grace: SHORT_LIMIT,
            ..Limits::default()
        };
        let trial = Trial::running(json!({ "helper": NEVER }), limits);
        let helper = trial.helper();

        let outcome = trial.backend.stop();

        let StopOutcome::NotInOrder { detail } = outcome else {
            panic!("{outcome:?}");
        };
        // The backend's console host may outlive it for a moment and be counted beside the helper.
        let left = detail
            .strip_prefix("the backend exited with code 0; processes left and ended: ")
            .and_then(|count| count.parse::<u32>().ok());
        assert!(left.is_some_and(|left| left >= 1), "{detail}");
        assert_ended(&helper, "the helper");
        trial.assert_stopped();
    }

    // The exit has the stop's limit, and what it left a time of its own after it: the helper ends
    // later than the stop's limit and is not ended by force.
    #[test]
    fn what_an_exit_in_order_leaves_may_end_after_the_stop_s_limit() {
        let limits = Limits {
            stop: Duration::from_secs(10),
            leftover_grace: Duration::from_secs(30),
            ..Limits::default()
        };
        let trial = Trial::running(json!({ "helper": GO }), limits);
        let process = open_process(trial.process());
        let stopping = trial.stop_on_thread();
        trial.wait_for(Phase::Stopping, END_LIMIT);
        // Read after the stop has begun, so its own limit is over when this one is.
        let over_the_limit = Instant::now() + limits.stop + Duration::from_secs(1);
        assert_ended(&process, "the backend");
        thread::sleep(over_the_limit.saturating_duration_since(Instant::now()));
        assert!(!stopping.is_finished(), "the stop did not wait for it");

        trial.make(GO);

        assert_eq!(joined(stopping), StopOutcome::InOrder);
    }

    #[test]
    fn an_exit_with_another_code_is_not_in_order() {
        let trial = Trial::running(json!({ "stopCode": 75 }), Limits::default());

        let outcome = trial.backend.stop();

        let StopOutcome::NotInOrder { detail } = outcome else {
            panic!("{outcome:?}");
        };
        assert!(detail.contains("code 75"), "{detail}");
        trial.assert_stopped();
    }

    #[test]
    fn a_stop_right_after_a_kill_is_never_in_order_and_ends_nothing_by_force() {
        let trial = Trial::running(json!({ "helper": NEVER }), Limits::default());
        let helper = trial.helper();

        end_process(trial.process(), KILLED);
        let outcome = trial.backend.stop();

        let is_true = matches!(
            outcome,
            StopOutcome::NothingRan | StopOutcome::NotInOrder { .. }
        );
        assert!(is_true, "{outcome:?}");
        assert_eq!(trial.backend.state().phase, Phase::Stopped);
        assert_ended(&helper, "the helper");
    }

    #[test]
    fn a_backend_that_cannot_be_asked_is_ended_with_the_pipe_s_error() {
        let trial = Trial::running(json!({}), Limits::default());
        let mut dead = start_stand_in();
        let broken = dead.stdin.take().expect("the stand-in's input");
        dead.kill().expect("the stand-in could not be killed");
        dead.wait().expect("the stand-in's exit could not be read");
        // Held through the stop, so that the backend itself lives on.
        let _own_input = trial.backend.keeper.lock().input.replace(broken);

        let asked = Instant::now();
        let outcome = trial.backend.stop();
        let took = asked.elapsed();

        let StopOutcome::Ended { detail } = outcome else {
            panic!("{outcome:?}");
        };
        let cause = "the backend could not be asked to stop: ";
        assert!(detail.starts_with(cause), "{detail}");
        assert!(took < STOP_LIMIT, "it waited {took:?} for a refused line");
        trial.assert_stopped();
    }

    #[test]
    fn a_stop_beside_a_backend_that_ended_by_itself_waits_until_its_tree_is_gone() {
        let trial = Trial::new(json!({}), Limits::default());
        let keeper = &trial.backend.keeper;
        // What the launch's thread leaves in the state while it ends the tree.
        keeper.change(&mut keeper.lock(), Stage::Stopping, None);
        let stopping = trial.stop_on_thread();
        trial.wait_for_the_ask();
        thread::sleep(TURN_PAUSE);
        assert!(!stopping.is_finished(), "the stop did not wait");

        keeper.settle(Some(TreeEnd::Ended { found: 1 }), None);

        assert_eq!(joined(stopping), StopOutcome::NothingRan);
    }

    #[test]
    fn a_failed_preparation_is_the_state_s_failure() {
        let failure = launch_failure(FailureCode::MasterKey, "no key".to_owned());
        let given = failure.clone();
        let backend = Backend::new(Box::new(move || Err(given.clone())), Limits::default());

        assert_eq!(backend.start(), Ok(()));

        assert_eq!(backend.address(), Err(failure.clone()));
        let state = backend.state();
        assert_eq!(
            (state.phase, state.failure),
            (Phase::Stopped, Some(failure))
        );
        assert_eq!(backend.stop(), StopOutcome::NothingRan);
        assert!(backend.journal().is_none());
    }

    const SURVIVOR_COUNTED: &str =
        "the last backend's process tree has not ended: processes still alive: 1";

    // A launch that is over, and a process of it that outlived the end of its tree.
    fn over_with_a_survivor() -> (Trial, Child) {
        let trial = Trial::new(json!({}), Limits::default());
        let survivor = trial.put_survivor();
        let left = TreeEnd::NotEnded {
            left: 1,
            error: None,
        };
        trial.backend.keeper.settle(Some(left), None);
        (trial, survivor)
    }

    #[test]
    fn no_backend_is_started_while_a_process_of_the_last_one_is_counted() {
        let (trial, mut survivor) = over_with_a_survivor();
        let state = trial.backend.state();
        let code = state.failure.map(|failure| failure.code);
        assert_eq!(
            (state.phase, code),
            (Phase::Stopped, Some(FailureCode::Job))
        );

        let refused = trial.backend.start();

        let failure = launch_failure(FailureCode::Job, SURVIVOR_COUNTED.to_owned());
        assert_eq!(refused, Err(failure.clone()));
        assert_eq!(trial.backend.state().failure, Some(failure));
        // Only the refused start can have ended it. The job's count may trail its exit by a moment.
        assert_exited(&mut survivor);
        let is_taken = holds_within(END_LIMIT, || trial.backend.start() == Ok(()));
        assert!(is_taken, "{:?}", trial.backend.state());
        trial.wait_for(Phase::Running, START_LIMIT);
        assert_eq!(trial.backend.stop(), StopOutcome::InOrder);
        trial.assert_stopped();
    }

    #[test]
    fn a_stop_counts_what_the_last_backend_left_and_ends_it() {
        let (trial, mut survivor) = over_with_a_survivor();

        let outcome = trial.backend.stop();

        let detail = SURVIVOR_COUNTED.to_owned();
        assert_eq!(outcome, StopOutcome::NotEnded { detail });
        // Only that stop can have ended it. The job's count may trail its exit by a moment.
        assert_exited(&mut survivor);
        let is_over = holds_within(END_LIMIT, || {
            trial.backend.stop() == StopOutcome::NothingRan
        });
        assert!(is_over, "{:?}", trial.backend.state());
        trial.assert_stopped();
    }

    #[test]
    fn a_forced_end_is_told_by_the_tree_and_by_the_counts() {
        let no_count = "a forced end was made, and the processes before it could not be counted: ";
        let ended = |found| Some(TreeEnd::Ended { found });
        let alive = |error: Option<&str>| {
            let error = error.map(str::to_owned);
            Some(TreeEnd::NotEnded { left: 1, error })
        };
        let unread = || {
            let detail = "the processes could not be counted: no right".to_owned();
            Some(TreeEnd::Unread { detail })
        };
        let cases = [
            (None, 0, None, "nothing had been started".to_owned()),
            (alive(None), 2, None, "processes still alive: 1".to_owned()),
            (
                alive(Some("no right")),
                0,
                None,
                "processes still alive: 1; no right".to_owned(),
            ),
            (
                unread(),
                2,
                None,
                "the processes could not be counted: no right".to_owned(),
            ),
            (ended(1), 2, None, "processes ended by force: 2".to_owned()),
            (ended(3), 0, None, "processes ended by force: 3".to_owned()),
            (
                Some(TreeEnd::Empty),
                1,
                Some("no count"),
                "processes ended by force: 1".to_owned(),
            ),
            (
                Some(TreeEnd::Empty),
                0,
                Some("no count"),
                format!("{no_count}no count"),
            ),
            (
                Some(TreeEnd::Empty),
                0,
                None,
                "no process of it was left".to_owned(),
            ),
        ];
        for (tree, found, unread, text) in cases {
            let unread = unread.map(str::to_owned);
            let forced = Forced { found, unread };
            assert_eq!(end_text(tree.as_ref(), &forced), text, "{tree:?}, {found}");
        }
    }

    #[test]
    fn a_refusal_names_the_count_and_the_end_that_failed() {
        let no_count = || Err(io::Error::other("no count"));
        let no_end = io::Error::other("no end");
        let counted = "the last backend's process tree has not ended: processes still alive: 2";
        let not_counted = "the last backend's processes could not be counted: no count";

        assert_eq!(last_left_text(&Ok(2), None), counted);
        assert_eq!(
            last_left_text(&Ok(2), Some(&no_end)),
            format!("{counted}; no end")
        );
        assert_eq!(last_left_text(&no_count(), None), not_counted);
        assert_eq!(
            last_left_text(&no_count(), Some(&no_end)),
            format!("{not_counted}; they could not be ended: no end")
        );
    }

    #[test]
    fn a_stop_names_the_time_the_backend_had() {
        let limit = Duration::from_secs(30);
        let left = Duration::from_millis(2340);

        assert_eq!(
            not_stopped(limit, limit, false),
            "the backend did not stop within 30 s"
        );
        assert_eq!(
            not_stopped(left, limit, true),
            "the backend did not stop within the 2.3 s that its start left of the stop's 30 s"
        );
    }

    #[test]
    fn a_state_never_seen_is_told_at_once() {
        let backend = Trial::new(json!({}), Limits::default()).backend;

        let asked = Instant::now();
        let state = backend.state_after(None, START_LIMIT);
        let took = asked.elapsed();

        assert_eq!(state, backend.state());
        assert!(took < START_LIMIT, "it waited {took:?}");
    }

    #[test]
    fn a_state_past_the_one_seen_is_told_at_once() {
        let backend = Trial::new(json!({}), Limits::default()).backend;
        let keeper = &backend.keeper;
        keeper.change(&mut keeper.lock(), Stage::Starting, None);
        keeper.change(&mut keeper.lock(), Stage::Stopped, None);
        let limit = Duration::from_secs(5);

        // The last one is of another run of the program: this one has never come so far.
        for seen in [0, 1, 9] {
            let asked = Instant::now();
            let state = backend.state_after(Some(seen), limit);
            let took = asked.elapsed();

            assert_eq!(state.revision, 2);
            assert!(took < limit, "after {seen} it waited {took:?}");
        }
    }

    #[test]
    fn a_state_that_does_not_change_is_told_again_at_the_limit() {
        let backend = Trial::new(json!({}), Limits::default()).backend;
        let before = backend.state();

        let asked = Instant::now();
        let state = backend.state_after(Some(before.revision), SHORT_LIMIT);
        let took = asked.elapsed();

        assert_eq!(state, before);
        let is_at_the_limit = took >= SHORT_LIMIT && took < END_LIMIT;
        assert!(is_at_the_limit, "it answered after {took:?}");
    }

    #[test]
    fn a_wait_for_the_next_state_ends_when_the_backend_is_killed() {
        let trial = Trial::running(json!({}), Limits::default());
        let running = trial.backend.state();
        let waiting = trial.next_state_on_thread(running.revision);
        thread::sleep(TURN_PAUSE);
        assert!(!waiting.is_finished(), "it did not wait for a change");

        end_process(trial.process(), KILLED);

        let (state, took) = joined(waiting);
        // The thread that waited may come to read it only when the launch is over.
        let has_ended = matches!(state.phase, Phase::Stopping | Phase::Stopped);
        assert!(has_ended, "{state:?}");
        assert!(state.revision > running.revision, "{state:?}");
        assert!(took < END_LIMIT, "it was woken after {took:?}");
    }

    #[test]
    fn a_wait_for_the_next_state_ends_when_a_stop_begins() {
        let trial = Trial::running(json!({ "stopAfter": GO }), Limits::default());
        let running = trial.backend.state();
        let waiting = trial.next_state_on_thread(running.revision);
        thread::sleep(TURN_PAUSE);
        assert!(!waiting.is_finished(), "it did not wait for a change");

        let stopping = trial.stop_on_thread();

        let (state, took) = joined(waiting);
        let expected = BackendState {
            revision: running.revision + 1,
            phase: Phase::Stopping,
            failure: None,
        };
        assert_eq!(state, expected);
        assert!(took < END_LIMIT, "it was woken after {took:?}");
        trial.make(GO);
        assert_eq!(joined(stopping), StopOutcome::InOrder);
    }

    #[test]
    fn the_state_reaches_the_window_with_its_names() {
        let json_of = |phase, failure| {
            let state = BackendState {
                revision: 4,
                phase,
                failure,
            };
            serde_json::to_value(state).expect("the state could not be serialized")
        };
        let ended = launch_failure(FailureCode::Ended, "gone".to_owned());

        assert_eq!(
            json_of(Phase::Running, None),
            json!({ "revision": 4, "phase": "running", "failure": null })
        );
        assert_eq!(
            json_of(Phase::Stopped, Some(ended)),
            json!({
                "revision": 4,
                "phase": "stopped",
                "failure": { "code": "ended", "detail": "gone" }
            })
        );
        assert_eq!(
            json_of(Phase::Stopping, Some(stopped("asked")))["failure"]["code"],
            "stopped"
        );
    }
}
