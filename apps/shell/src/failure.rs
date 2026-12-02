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
}

// The window shows the detail, so it holds no path and no token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchFailure {
    pub code: FailureCode,
    pub detail: String,
}
