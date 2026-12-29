use thiserror::Error;

/// Everything that can go wrong. `code` is the stable name shown to the interface.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum EngineError {
    #[error("{0}")]
    UnsupportedFormat(String),
    #[error("{0}")]
    TooLarge(String),
    #[error("The file is damaged: {0}")]
    CorruptFile(String),
    #[error("Invalid edit: {0}")]
    InvalidState(String),
    #[error("Not enough memory for this image")]
    OutOfMemory,
}

impl EngineError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnsupportedFormat(_) => "unsupported_format",
            Self::TooLarge(_) => "too_large",
            Self::CorruptFile(_) => "corrupt_file",
            Self::InvalidState(_) => "invalid_state",
            Self::OutOfMemory => "out_of_memory",
        }
    }
}

pub type Result<T> = std::result::Result<T, EngineError>;

/// Allocates a filled buffer, returning an error instead of aborting when it doesn't fit.
pub(crate) fn try_vec<T: Clone>(value: T, len: usize) -> Result<Vec<T>> {
    let mut v = try_with_capacity(len)?;
    v.resize(len, value);
    Ok(v)
}

pub(crate) fn try_with_capacity<T>(len: usize) -> Result<Vec<T>> {
    let mut v = Vec::new();
    v.try_reserve_exact(len).map_err(|_| EngineError::OutOfMemory)?;
    Ok(v)
}
