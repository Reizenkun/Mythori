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
// The limits of the backend's own steps, 5 s and 20 s, the 2 s of its last line, and 3 s more.
pub const STOP_LIMIT: Duration = Duration::from_secs(30);
// A pipe that breaks means a backend that is ending: its exit shows a moment later.
pub const EXIT_SEEN_LIMIT: Duration = Duration::from_secs(2);
pub const LEFTOVER_GRACE: Duration = Duration::from_secs(5);
pub const TREE_END_LIMIT: Duration = Duration::from_secs(10);
pub const STOPPED_MARGIN: Duration = Duration::from_secs(5);
pub const SETTLE_MARGIN: Duration = Duration::from_secs(10);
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
    // The deadline passed or the ask failed while it lived; the tree was ended and none is left.
    // The detail begins with that cause.
    Ended { detail: String },
    // The stop could not see everything gone in time: processes still alive, a count not read, or
    // a start that had not settled.
    NotEnded { detail: String },
}

// Keeps the one backend of the program: starts it, notices its end, stops it in order, and calls
// it stopped only when no process of its tree is left.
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

    // Only begins a start: the state tells how it goes. A start or a backend already there is left
    // as it is, and a stop under way refuses.
    pub fn start(&self) -> Result<(), LaunchFailure> {
        let mut launch = self.keeper.lock();
        match launch.stage {
            Stage::Starting | Stage::Running(_) => return Ok(()),
            Stage::Stopping => return Err(stopped("the backend is stopping")),
            Stage::Stopped => {}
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
            Stage::Stopping => Err(stopped("the backend is stopping")),
            Stage::Stopped => {
                let failure = launch.failure.clone();
                Err(failure.unwrap_or_else(|| stopped("the backend is stopped")))
            }
        }
    }

    // One stop at a time: a second caller waits its turn, and then finds what the first one left.
    pub fn stop(&self) -> StopOutcome {
        let _turn = enter(self.keeper.stops.lock());
        let outcome = self.keeper.stop_in_turn();
        self.keeper.tell(&outcome);
        outcome
    }

    // The journal of the last start whose preparation succeeded.
    pub fn journal(&self) -> Option<Arc<Journal>> {
        self.keeper.lock().journal.clone()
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
    // whatever the start has spawned by then.
    job: Option<Arc<KillOnCloseJob>>,
    input: Option<ChildStdin>,
    journal: Option<Arc<Journal>>,
    is_stop_asked: bool,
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

    // What a stop answers when the launch is over without it.
    fn settled(&self) -> StopOutcome {
        match self.tree.as_ref().and_then(alive_text) {
            Some(detail) => StopOutcome::NotEnded { detail },
            None => StopOutcome::NothingRan,
        }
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
        let ended = launch_failure(FailureCode::Ended, exit.detail.clone());
        let (is_asked, grace) = self.record_exit(exit);
        let tree = self.end_leftovers(job, grace, journal);
        let reason = if is_asked { None } else { Some(ended) };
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

    // Says whether the exit was asked for, and how long the processes it left may take to end by
    // themselves: only an exit in order is given any time.
    fn record_exit(&self, exit: BackendExit) -> (bool, Duration) {
        let mut launch = self.lock();
        let is_asked = launch.phase() != Phase::Running;
        let has_grace = is_asked && exit.is_clean && !launch.is_forced;
        launch.exit = Some(exit);
        if !is_asked {
            launch.input = None;
            self.change(&mut launch, Stage::Stopping, None);
        }
        self.changed.notify_all();
        let grace = if has_grace {
            self.limits.leftover_grace
        } else {
            Duration::ZERO
        };
        (is_asked, grace)
    }

    fn end_leftovers(&self, job: &KillOnCloseJob, grace: Duration, journal: &Journal) -> TreeEnd {
        let tree = end_tree(job, grace, self.limits.tree_end);
        if let Some(text) = tree_text(&tree) {
            journal.note(&format!("the backend's process tree: {text}"));
        }
        tree
    }

    // The launch is over: from here on a new one may begin. A tree that is not gone is a failure
    // whatever else the launch ended with.
    fn settle(&self, tree: Option<TreeEnd>, reason: Option<LaunchFailure>) {
        let alive = tree.as_ref().and_then(alive_text).map(|text| {
            let detail = format!("the backend's process tree did not end: {text}");
            launch_failure(FailureCode::Job, detail)
        });
        let mut launch = self.lock();
        launch.tree = tree;
        launch.job = None;
        launch.input = None;
        self.change(&mut launch, Stage::Stopped, alive.or(reason));
    }
}

// The stop, on its caller's thread.
impl Keeper {
    fn stop_in_turn(&self) -> StopOutcome {
        let mut launch = self.lock();
        if launch.is_stopped() {
            return launch.settled();
        }
        if launch.is_forced {
            let outcome = self.force_end(launch, "an earlier stop gave up on the backend");
            return match outcome {
                StopOutcome::Ended { .. } => StopOutcome::NothingRan,
                not_ended => not_ended,
            };
        }
        launch.is_stop_asked = true;
        let deadline = Instant::now() + self.limits.stop;
        let mut launch = self.wait_until(launch, self.limits.stop, |launch| {
            launch.phase() != Phase::Starting
        });
        if launch.phase() == Phase::Starting {
            return self.force_end(launch, &not_settled(self.limits.stop));
        }
        if launch.is_stopped() {
            return launch.settled();
        }
        let Some(input) = launch.input.take() else {
            return self.wait_for_ended(launch);
        };
        self.change(&mut launch, Stage::Stopping, None);
        drop(launch);
        self.ask(input, deadline)
    }

    // The backend has ended by itself, and its thread is ending what it left.
    fn wait_for_ended(&self, launch: MutexGuard<'_, Launch>) -> StopOutcome {
        let limit = self.limits.after_exit();
        let launch = self.wait_until(launch, limit, Launch::is_stopped);
        if launch.is_stopped() {
            return launch.settled();
        }
        let detail = format!("the backend had ended; {}", not_gone(limit));
        StopOutcome::NotEnded { detail }
    }

    // Our end of the pipe stays open until the outcome is known: the end of its input would tell
    // the backend a second, different thing while it stops.
    fn ask(&self, mut input: ChildStdin, deadline: Instant) -> StopOutcome {
        self.note(STOP_ASKED_NOTE);
        let refusal = input.write_all(STOP_LINE).err();
        let (limit, cause) = match &refusal {
            None => {
                let seconds = self.limits.stop.as_secs_f64();
                let cause = format!("the backend did not stop within {seconds} s");
                (deadline.saturating_duration_since(Instant::now()), cause)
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
        let mut last_error = None;
        while !launch.is_stopped() && Instant::now() < deadline {
            if let Some(job) = &launch.job
                && let Err(error) = job.end_all(TREE_END_EXIT_CODE)
            {
                last_error = Some(error.to_string());
            }
            launch = self.wait_until(launch, FORCED_END_PAUSE, Launch::is_stopped);
        }
        let alive = if launch.is_stopped() {
            launch.tree.as_ref().and_then(alive_text)
        } else {
            Some(left_text(&launch, last_error.as_deref()))
        };
        match alive {
            Some(text) => StopOutcome::NotEnded {
                detail: format!("{cause}; {text}"),
            },
            None => StopOutcome::Ended {
                detail: format!("{cause}; its process tree was ended"),
            },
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

// A thread that panicked with the lock leaves a launch that can still be read and stopped.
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
    use std::os::windows::io::OwnedHandle;
    use std::thread::JoinHandle;

    use serde_json::{Value, json};

    use super::*;
    use crate::system::launch::PROCESS_NOTE;
    use crate::test::test_backend::{
        EXIT_WITHOUT_PORT, HELPER_NOTE, journal_text, noted_process, stand_in_parts,
    };
    use crate::test::test_folder::TestFolder;
    use crate::test::test_process::{end_process, has_ended_within, open_process, start_stand_in};
    use crate::test::test_wait::holds_within;

    // A stand-in is a node process, whose start takes seconds on a loaded machine.
    const START_LIMIT: Duration = Duration::from_secs(60);
    const END_LIMIT: Duration = Duration::from_secs(10);
    // For the limits a test expects to pass.
    const SHORT_LIMIT: Duration = Duration::from_millis(300);
    const TURN_PAUSE: Duration = Duration::from_millis(200);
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

    fn joined<T>(thread: JoinHandle<T>) -> T {
        thread.join().expect("a thread of the test panicked")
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
        let cause = "the backend did not stop within 0.3 s; ";
        assert!(detail.starts_with(cause), "{detail}");
        assert_ended(&helper, "the helper");
        trial.assert_stopped();
        let note = format!("[shell] the backend's stop: {detail}\n");
        assert!(trial.journal().contains(&note), "{}", trial.journal());
    }

    #[test]
    fn a_killed_backend_is_noticed_and_can_be_started_again() {
        let trial = Trial::running(json!({ "helper": GO }), Limits::default());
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
        assert_eq!(state.failure, Some(failure));
        assert_eq!(outcome, StopOutcome::NotEnded { detail });

        let second = trial.stop_on_thread();
        gate.open();
        assert_eq!(joined(second), StopOutcome::NothingRan);
        trial.assert_stopped();
        let journal = trial.journal();
        assert!(!journal.contains(PROCESS_NOTE), "{journal}");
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
        let cause = "the start had not settled within 0.3 s; ";
        assert!(detail.starts_with(cause), "{detail}");
        trial.assert_stopped();
        assert_ended(&process, "the backend");
    }

    #[test]
    fn the_input_of_a_backend_whose_start_was_given_up_stays_open_until_the_launch_is_over() {
        let trial = Trial::new(json!({}), Limits::default());
        let keeper = &trial.backend.keeper;
        keeper.lock().is_forced = true;
        let mut late = start_stand_in();
        let input = late.stdin.take().expect("the stand-in's input");
        let address = BackendAddress {
            port: 1,
            token: "a".repeat(43),
        };

        assert!(keeper.take_in(address, input));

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

        let detail = "the backend exited with code 0; processes left and ended: 1".to_owned();
        assert_eq!(outcome, StopOutcome::NotInOrder { detail });
        assert_ended(&helper, "the helper");
        trial.assert_stopped();
    }

    // The exit has the stop's limit, and what it left a time of its own after it: the helper ends
    // later than the stop's limit and is not ended by force.
    #[test]
    fn what_an_exit_in_order_leaves_may_end_after_the_stop_s_limit() {
        let limits = Limits {
            stop: Duration::from_secs(5),
            leftover_grace: Duration::from_secs(15),
            ..Limits::default()
        };
        let trial = Trial::running(json!({ "helper": GO }), limits);
        let process = open_process(trial.process());
        let stopping = trial.stop_on_thread();
        trial.wait_for(Phase::Stopping, END_LIMIT);
        assert_ended(&process, "the backend");
        thread::sleep(limits.stop + Duration::from_secs(1));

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

    #[test]
    fn a_tree_that_did_not_end_is_a_failure_and_no_end() {
        let backend = Trial::new(json!({}), Limits::default()).backend;
        let left = TreeEnd::NotEnded {
            left: 2,
            error: Some("no right".to_owned()),
        };

        backend.keeper.settle(Some(left), None);

        let failure = backend.state().failure.expect("no failure");
        assert_eq!(failure.code, FailureCode::Job);
        let detail = "processes still alive: 2; no right".to_owned();
        assert!(failure.detail.ends_with(&detail), "{}", failure.detail);
        assert_eq!(backend.stop(), StopOutcome::NotEnded { detail });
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
