use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureCode {
    Journal,
    Program,
    Start,
    Job,
    Exited,
    Silent,
    PortLine,
    MasterKey,
    // It died while it was running.
    Ended,
    // It is stopped, or being stopped, on purpose.
    Stopped,
}

// The window shows the detail, so it holds no path and no token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchFailure {
    pub code: FailureCode,
    pub detail: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_master_key_code_reaches_the_window_as_master_key() {
        let code = serde_json::to_string(&FailureCode::MasterKey)
            .expect("the code could not be serialized");
        assert_eq!(code, r#""master_key""#);
    }
}
