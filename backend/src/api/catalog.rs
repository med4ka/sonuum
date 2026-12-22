use super::{AppState, error::ApiError};
use crate::storage::{HistoryEntry, Preset};
use axum::{
    Json,
    extract::{
        Path, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::StatusCode,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub(super) struct PresetResponse {
    id: i64,
    name: String,
    target_peak_dbfs: f64,
    trim_edges: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct NewPreset {
    name: String,
    target_peak_dbfs: f64,
    trim_edges: bool,
}

#[derive(Serialize)]
pub(super) struct HistoryResponse {
    id: String,
    created_at_ms: i64,
    duration_seconds: f64,
    sample_peak_dbfs: Option<f64>,
    near_full_scale_samples: i64,
}

impl From<Preset> for PresetResponse {
    fn from(preset: Preset) -> Self {
        Self {
            id: preset.id,
            name: preset.name,
            target_peak_dbfs: preset.target_peak_dbfs,
            trim_edges: preset.trim_edges,
        }
    }
}

impl From<HistoryEntry> for HistoryResponse {
    fn from(entry: HistoryEntry) -> Self {
        Self {
            id: entry.id,
            created_at_ms: entry.created_at_ms,
            duration_seconds: entry.duration_seconds,
            sample_peak_dbfs: entry.sample_peak_dbfs,
            near_full_scale_samples: entry.near_full_scale_samples,
        }
    }
}

pub(super) async fn list_presets(
    State(state): State<AppState>,
) -> Result<Json<Vec<PresetResponse>>, ApiError> {
    let presets = state
        .database(|database| Ok(database.list_presets()?))
        .await?;
    Ok(Json(
        presets.into_iter().map(PresetResponse::from).collect(),
    ))
}

pub(super) async fn create_preset(
    State(state): State<AppState>,
    request: Result<Json<NewPreset>, JsonRejection>,
) -> Result<(StatusCode, Json<PresetResponse>), ApiError> {
    let Json(request) = request?;
    let name = request.name.trim();
    if name.is_empty()
        || name.chars().count() > 80
        || name.chars().any(char::is_control)
        || !(-12.0..=-0.5).contains(&request.target_peak_dbfs)
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_preset",
            "Use a name of up to 80 characters and a target from -12 to -0.5 dBFS",
        ));
    }
    let name = name.to_owned();
    let saved = state
        .database(move |database| {
            if !database.create_preset(&name, request.target_peak_dbfs, request.trim_edges)? {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "preset_exists",
                    "A preset already uses that name",
                ));
            }
            database
                .list_presets()?
                .into_iter()
                .find(|preset| preset.name == name)
                .ok_or_else(ApiError::internal)
        })
        .await?;
    Ok((StatusCode::CREATED, Json(saved.into())))
}

pub(super) async fn delete_preset(
    State(state): State<AppState>,
    path: Result<Path<i64>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let Path(id) = path?;
    state
        .database(move |database| Ok(database.delete_preset(id)?))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn list_history(
    State(state): State<AppState>,
) -> Result<Json<Vec<HistoryResponse>>, ApiError> {
    let history = state
        .database(|database| Ok(database.list_history()?))
        .await?;
    Ok(Json(
        history.into_iter().map(HistoryResponse::from).collect(),
    ))
}

pub(super) async fn clear_history(State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    state
        .database(|database| Ok(database.clear_history()?))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
