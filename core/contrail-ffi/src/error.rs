//! What can be wrong with what an app passes in.

use contrail_core::{address::AddressError, ids::IdError, pairing};

/// Something that was passed in cannot be used. Nothing has changed.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error, uniffi::Error)]
pub enum ContrailError {
    /// The stored identity is damaged, or a newer version of the app wrote it.
    #[error("the stored identity is damaged or from a newer version")]
    DamagedIdentity,
    /// The stored pairing is damaged, or a newer version of the app wrote it.
    #[error("the stored pairing is damaged or from a newer version")]
    DamagedPairing,
    /// The receiver's stored state is damaged, or a newer version of the app wrote it.
    /// Starting with none forgets every paired device.
    #[error("the stored state is damaged or from a newer version")]
    DamagedState,
    /// This is not a device ID.
    #[error("this is not a device ID")]
    InvalidDeviceId,
    /// This is not a session ID. `new_session_id` makes one.
    #[error("this is not a session ID")]
    InvalidSessionId,
    /// This is not the address of a relay.
    #[error("this is not the address of a relay")]
    InvalidRelay {
        /// What is wrong with it.
        problem: RelayProblem,
    },
    /// This is not a pairing link.
    #[error("this is not a pairing link")]
    InvalidLink {
        /// What is wrong with it.
        problem: LinkProblem,
    },
    /// This is not a typed code.
    #[error("this is not a code")]
    InvalidCode {
        /// What is wrong with it.
        problem: CodeProblem,
    },
    /// These bytes are not a message of the file channel.
    #[error("this is not a message of the file channel")]
    InvalidFileMessage,
}

/// What is wrong with the address of a relay.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum RelayProblem {
    /// Nothing was given.
    Empty,
    /// It starts with something other than `http://` or `https://`.
    Scheme,
    /// There is a path, a user name or something else around the host.
    NotJustAHost,
    /// The host name is malformed.
    Host,
    /// The port is not a number from 1 to 65535.
    Port,
}

/// What is wrong with a pairing link.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum LinkProblem {
    /// It is not a link to a receiver at all.
    NotALink,
    /// The device ID in it is malformed.
    BadDevice,
    /// The part after `#` is missing. Some apps cut it off when a link is shared.
    NoSecret,
    /// The secret is malformed.
    BadSecret,
    /// The relay is missing or malformed.
    BadRelay,
    /// There is neither a relay nor a direct address.
    NoWay,
}

/// What is wrong with a typed code.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum CodeProblem {
    /// Nothing was typed.
    Empty,
    /// `0`, `1`, `I`, `L` or `O`, which are in no code because they look alike.
    NeverUsed {
        /// What was typed.
        character: String,
    },
    /// Something that is not a letter or a digit.
    NotACodeCharacter {
        /// What was typed.
        character: String,
    },
    /// Some characters are missing.
    TooShort,
    /// There are too many characters.
    TooLong,
}

impl From<IdError> for ContrailError {
    fn from(error: IdError) -> Self {
        match error {
            IdError::Device => Self::InvalidDeviceId,
            IdError::Session => Self::InvalidSessionId,
        }
    }
}

impl From<AddressError> for ContrailError {
    fn from(error: AddressError) -> Self {
        Self::InvalidRelay {
            problem: match error {
                AddressError::Empty => RelayProblem::Empty,
                AddressError::Scheme => RelayProblem::Scheme,
                AddressError::NotJustAHost => RelayProblem::NotJustAHost,
                AddressError::Host => RelayProblem::Host,
                AddressError::Port => RelayProblem::Port,
            },
        }
    }
}

impl From<pairing::LinkError> for ContrailError {
    fn from(error: pairing::LinkError) -> Self {
        use pairing::LinkError;
        Self::InvalidLink {
            problem: match error {
                LinkError::NotALink => LinkProblem::NotALink,
                LinkError::BadDevice => LinkProblem::BadDevice,
                LinkError::NoSecret => LinkProblem::NoSecret,
                LinkError::BadSecret => LinkProblem::BadSecret,
                LinkError::BadRelay => LinkProblem::BadRelay,
                LinkError::NoWay => LinkProblem::NoWay,
            },
        }
    }
}

impl From<pairing::CodeError> for ContrailError {
    fn from(error: pairing::CodeError) -> Self {
        use pairing::CodeError;
        let problem = match error {
            CodeError::Empty => CodeProblem::Empty,
            CodeError::NeverUsed(character) => CodeProblem::NeverUsed {
                character: character.to_string(),
            },
            CodeError::NotACodeCharacter(character) => CodeProblem::NotACodeCharacter {
                character: character.to_string(),
            },
            CodeError::TooShort => CodeProblem::TooShort,
            CodeError::TooLong => CodeProblem::TooLong,
        };
        Self::InvalidCode { problem }
    }
}

impl From<contrail_core::identity::BadIdentity> for ContrailError {
    fn from(_: contrail_core::identity::BadIdentity) -> Self {
        Self::DamagedIdentity
    }
}

impl From<pairing::BadPairing> for ContrailError {
    fn from(_: pairing::BadPairing) -> Self {
        Self::DamagedPairing
    }
}

impl From<contrail_core::receiver::BadState> for ContrailError {
    fn from(_: contrail_core::receiver::BadState) -> Self {
        Self::DamagedState
    }
}
