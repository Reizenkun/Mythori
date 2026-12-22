// The closing of the program's window. The backend is stopped while the window is hidden, and a
// second start of the program in that time wants the window back.
#[derive(Debug, Default)]
pub struct Closing {
    stage: Stage,
    is_reopened: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
enum Stage {
    #[default]
    Open,
    Closing,
    Exiting,
}

#[derive(Debug, PartialEq, Eq)]
pub enum AfterStop {
    Exit,
    StartAgain,
}

impl Closing {
    // True when this call began the closing. A window closed once more during a closing is not
    // wanted back after all.
    pub fn begin(&mut self) -> bool {
        self.is_reopened = false;
        if self.stage != Stage::Open {
            return false;
        }
        self.stage = Stage::Closing;
        true
    }

    // The stop could not begin: the window closes as if there were none.
    pub fn cancel(&mut self) {
        *self = Self::default();
    }

    // A second start of the program. Says whether to show the window: a program that is exiting
    // has none to show.
    pub fn reopen(&mut self) -> bool {
        match self.stage {
            Stage::Open => true,
            Stage::Closing => {
                self.is_reopened = true;
                true
            }
            Stage::Exiting => false,
        }
    }

    // From the closing's begin on, also when a reopen will turn it round: the stop is still under
    // way then.
    pub fn is_closing(&self) -> bool {
        self.stage != Stage::Open
    }

    // The backend's stop is over.
    pub fn finish(&mut self) -> AfterStop {
        if self.is_reopened {
            *self = Self::default();
            return AfterStop::StartAgain;
        }
        self.stage = Stage::Exiting;
        AfterStop::Exit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closing_begins_once() {
        let mut closing = Closing::default();

        assert!(closing.begin());
        assert!(!closing.begin());
        assert_eq!(closing.finish(), AfterStop::Exit);
    }

    #[test]
    fn a_reopen_before_the_closing_does_not_turn_it_round() {
        let mut closing = Closing::default();

        assert!(closing.reopen());
        assert!(closing.begin());

        assert_eq!(closing.finish(), AfterStop::Exit);
    }

    #[test]
    fn a_reopen_during_the_closing_starts_again_and_a_new_closing_can_begin() {
        let mut closing = Closing::default();
        closing.begin();

        assert!(closing.reopen());

        assert_eq!(closing.finish(), AfterStop::StartAgain);
        assert!(closing.begin());
        assert_eq!(closing.finish(), AfterStop::Exit);
    }

    #[test]
    fn a_window_closed_again_after_a_reopen_exits() {
        let mut closing = Closing::default();
        closing.begin();
        closing.reopen();

        assert!(!closing.begin());

        assert_eq!(closing.finish(), AfterStop::Exit);
    }

    #[test]
    fn an_exiting_program_shows_no_window() {
        let mut closing = Closing::default();
        closing.begin();
        closing.finish();

        assert!(!closing.reopen());
        assert!(!closing.begin());
    }

    #[test]
    fn a_program_is_closing_from_the_begin_until_it_starts_again() {
        let mut closing = Closing::default();
        assert!(!closing.is_closing());

        closing.begin();
        assert!(closing.is_closing());
        closing.reopen();
        assert!(closing.is_closing(), "the stop is not over yet");

        assert_eq!(closing.finish(), AfterStop::StartAgain);
        assert!(!closing.is_closing());
    }

    #[test]
    fn an_exiting_program_is_closing_for_good() {
        let mut closing = Closing::default();
        closing.begin();

        assert_eq!(closing.finish(), AfterStop::Exit);

        assert!(closing.is_closing());
    }

    #[test]
    fn a_cancelled_closing_forgets_its_reopen() {
        let mut closing = Closing::default();
        closing.begin();
        closing.reopen();

        closing.cancel();

        assert!(closing.begin());
        assert_eq!(closing.finish(), AfterStop::Exit);
    }
}
