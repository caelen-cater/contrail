//! Why something did not work, in the words that the interface has texts for. The names
//! are those of the web sender, where it can meet the same thing.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    // Getting to a display.
    BadLink,
    LinkChanged,
    BadCode,
    CodeUnknown,
    TooManyCodes,
    Offline,
    NoConnection,
    RelayDown,
    RelayBusy,
    Timeout,
    Forgotten,
    WrongDevice,
    Crowded,
    OutOfDate,
    // Being let in.
    Declined,
    NoAnswer,
    NotAllowed,
    TooManyNumbers,
    CodeReplaced,
    VisitOver,
    SwitchedOff,
    // Showing something.
    Busy,
    NotSupported,
    NothingOn,
    LoadFailed,
    Format,
    Protected,
    FileGone,
    NoPath,
    ConnectionLost,
    // This computer.
    Cancelled,
    NoScreenCapture,
    ScreenFailed,
    WindowClosed,
    NoEncoder,
    Unexpected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub reason: Reason,
    /// For the log. People read the text that belongs to the reason.
    #[serde(skip)]
    pub detail: String,
    /// The site that was asked, when it is not the usual one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    /// Seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
    /// `url`, `mirror` or `file`: what the display cannot do, or `url` when it was a link that it
    /// cannot play.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<&'static str>,
}

impl Failure {
    pub fn new(reason: Reason) -> Self {
        Self {
            reason,
            detail: String::new(),
            site: None,
            retry_after: None,
            mode: None,
        }
    }

    pub fn because(mut self, detail: impl std::fmt::Display) -> Self {
        self.detail = format!("{detail:#}");
        self
    }

    pub fn at(mut self, site: impl Into<String>) -> Self {
        self.site = Some(site.into());
        self
    }

    pub fn retry_after(mut self, seconds: Option<u64>) -> Self {
        self.retry_after = seconds;
        self
    }
}

impl From<Reason> for Failure {
    fn from(reason: Reason) -> Self {
        Self::new(reason)
    }
}
