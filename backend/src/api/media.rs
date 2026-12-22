use super::{AppState, error::ApiError};
use crate::{RenderedWav, analyze_wav, render_wav, waveform_wav};
use axum::{
    Json,
    body::Bytes,
    extract::{
        FromRequest, Path, Request, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::{HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use std::{
    ops::Range,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::OwnedSemaphorePermit;
use uuid::Uuid;

pub(super) struct Session {
    bytes: Bytes,
    _slot: OwnedSemaphorePermit,
}

impl Session {
    pub(super) fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}

struct RenderBody {
    bytes: Vec<u8>,
    _slot: OwnedSemaphorePermit,
}

impl AsRef<[u8]> for RenderBody {
    fn as_ref(&self) -> &[u8] {
        &self.bytes
    }
}

#[derive(Serialize)]
pub(super) struct AnalysisResponse {
    id: String,
    channels: u16,
    sample_rate: u32,
    frame_count: u32,
    duration_seconds: f64,
    sample_peak_dbfs: Option<f64>,
    near_full_scale_samples: u32,
    suggested_frames: Option<Range<u32>>,
    waveform: Vec<Vec<[i16; 2]>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RenderRequest {
    start_frame: u32,
    end_frame: u32,
    target_peak_dbfs: f64,
}

pub(super) async fn import(
    State(state): State<AppState>,
    request: Request,
) -> Result<(StatusCode, Json<AnalysisResponse>), ApiError> {
    let mime = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next());
    if !mime.is_some_and(|value| value.trim().eq_ignore_ascii_case("audio/wav")) {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "wav_required",
            "Send one WAV as audio/wav",
        ));
    }
    // Reserve a slot before buffering so stalled uploads count toward the limit.
    let slot = Arc::clone(&state.session_slots)
        .try_acquire_owned()
        .map_err(|_| ApiError::busy())?;
    let bytes = Bytes::from_request(request, &state).await?;
    let id = Uuid::new_v4().to_string();
    let history_id = id.clone();
    let (session, analysis, waveform) = tokio::task::spawn_blocking(move || {
        let analysis = analyze_wav(&bytes)?;
        let waveform = waveform_wav(&bytes)?;
        Ok::<_, ApiError>((Arc::new(Session { bytes, _slot: slot }), analysis, waveform))
    })
    .await
    .map_err(|_| ApiError::internal())??;
    let analysis = state
        .database(move |database| {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| ApiError::internal())?;
            let created_at_ms = i64::try_from(now.as_millis()).map_err(|_| ApiError::internal())?;
            database.record_analysis(&history_id, created_at_ms, &analysis)?;
            Ok(analysis)
        })
        .await?;
    let response = AnalysisResponse {
        id: id.clone(),
        channels: analysis.channels,
        sample_rate: analysis.sample_rate,
        frame_count: analysis.frame_count,
        duration_seconds: analysis.duration_seconds(),
        sample_peak_dbfs: analysis.sample_peak_dbfs,
        near_full_scale_samples: analysis.near_full_scale_samples,
        suggested_frames: analysis.suggested_frames,
        waveform,
    };
    state
        .media
        .lock()
        .map_err(|_| ApiError::internal())?
        .insert(id, session);
    Ok((StatusCode::CREATED, Json(response)))
}

pub(super) async fn release(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let Path(id) = path?;
    state
        .media
        .lock()
        .map_err(|_| ApiError::internal())?
        .remove(&id);
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn preview(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
    request: Result<Json<RenderRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    respond(state, path, request, false).await
}

pub(super) async fn export(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
    request: Result<Json<RenderRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    respond(state, path, request, true).await
}

async fn respond(
    state: AppState,
    path: Result<Path<String>, PathRejection>,
    request: Result<Json<RenderRequest>, JsonRejection>,
    attachment: bool,
) -> Result<Response, ApiError> {
    let Path(id) = path?;
    let Json(request) = request?;
    let media = state
        .media
        .lock()
        .map_err(|_| ApiError::internal())?
        .get(&id)
        .cloned()
        .ok_or_else(ApiError::expired)?;
    let render_slot = Arc::clone(&state.render_slots)
        .try_acquire_owned()
        .map_err(|_| ApiError::busy())?;
    let (rendered, render_slot) = tokio::task::spawn_blocking(move || {
        let rendered = render_wav(
            &media.bytes,
            request.start_frame..request.end_frame,
            request.target_peak_dbfs,
        )?;
        Ok::<_, ApiError>((rendered, render_slot))
    })
    .await
    .map_err(|_| ApiError::internal())??;
    wav_response(rendered, render_slot, attachment)
}

fn wav_response(
    rendered: RenderedWav,
    slot: OwnedSemaphorePermit,
    attachment: bool,
) -> Result<Response, ApiError> {
    // Keep capacity reserved until the client finishes or drops the response.
    let mut response = Bytes::from_owner(RenderBody {
        bytes: rendered.bytes,
        _slot: slot,
    })
    .into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("audio/wav"));
    if attachment {
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment; filename=\"sonuum-edit.wav\""),
        );
    }
    headers.insert(
        HeaderName::from_static("x-sonuum-gain-db"),
        number_header(rendered.applied_gain_db)?,
    );
    headers.insert(
        HeaderName::from_static("x-sonuum-gain-limited"),
        HeaderValue::from_static(if rendered.gain_limited {
            "true"
        } else {
            "false"
        }),
    );
    if let Some(peak) = rendered.sample_peak_dbfs {
        headers.insert(
            HeaderName::from_static("x-sonuum-peak-dbfs"),
            number_header(peak)?,
        );
    }
    Ok(response)
}

fn number_header(value: f64) -> Result<HeaderValue, ApiError> {
    HeaderValue::from_str(&value.to_string()).map_err(|_| ApiError::internal())
}
