use crate::{RenderError, WavError, storage::StorageError};
use axum::{
    Json,
    extract::rejection::{BytesRejection, JsonRejection, PathRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Serialize;

#[derive(Debug)]
pub(super) struct ApiError {
    status: StatusCode,
    detail: Detail,
}

#[derive(Debug, Serialize)]
struct Detail {
    code: &'static str,
    message: &'static str,
}

#[derive(Serialize)]
struct Envelope {
    error: Detail,
}

impl ApiError {
    pub(super) fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            detail: Detail { code, message },
        }
    }

    pub(super) fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            "Sonuum could not complete the request",
        )
    }

    pub(super) fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", "Resource not found")
    }

    pub(super) fn expired() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "media_expired",
            "Open the WAV again to restore this session",
        )
    }

    pub(super) fn busy() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "audio_busy",
            "Close an unused session or try again shortly",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(Envelope { error: self.detail })).into_response()
    }
}

impl From<WavError> for ApiError {
    fn from(error: WavError) -> Self {
        match error {
            WavError::InputTooLarge => Self::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "wav_too_large",
                "WAV exceeds the 128 MiB limit",
            ),
            WavError::InvalidWav => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_wav",
                "WAV header or sample data is invalid",
            ),
            WavError::UnsupportedFormat => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unsupported_wav",
                "Use 16-bit PCM WAV at 44.1 or 48 kHz with one or two channels",
            ),
            WavError::EmptyAudio => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "empty_audio",
                "WAV contains no audio frames",
            ),
            WavError::DurationTooLong => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "audio_too_long",
                "WAV exceeds the ten-minute duration limit",
            ),
        }
    }
}

impl From<RenderError> for ApiError {
    fn from(error: RenderError) -> Self {
        match error {
            RenderError::Source(error) => error.into(),
            RenderError::InvalidFrameRange => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_frame_range",
                "Select a nonempty frame range within the recording",
            ),
            RenderError::InvalidTargetPeak => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_target_peak",
                "Target sample peak must be between -12 and -0.5 dBFS",
            ),
            RenderError::Output => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "wav_encode_failed",
                "Could not encode the adjusted WAV",
            ),
        }
    }
}

impl From<BytesRejection> for ApiError {
    fn from(error: BytesRejection) -> Self {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            WavError::InputTooLarge.into()
        } else {
            Self::new(
                StatusCode::BAD_REQUEST,
                "invalid_body",
                "Could not read the WAV upload",
            )
        }
    }
}

impl From<JsonRejection> for ApiError {
    fn from(error: JsonRejection) -> Self {
        Self::new(
            error.status(),
            "invalid_json",
            "Send the documented fields in a JSON request",
        )
    }
}

impl From<PathRejection> for ApiError {
    fn from(error: PathRejection) -> Self {
        Self::new(
            error.status(),
            "invalid_path",
            "Invalid resource identifier",
        )
    }
}

impl From<StorageError> for ApiError {
    fn from(_: StorageError) -> Self {
        Self::internal()
    }
}
