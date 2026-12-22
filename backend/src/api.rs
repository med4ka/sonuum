//! Loopback HTTP routes for audio sessions and local storage.

mod catalog;
mod error;
mod media;

use self::error::ApiError;
use crate::{MAX_WAV_BYTES, storage::Storage};
use axum::{
    Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderName, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::Semaphore;

#[derive(Clone)]
struct AppState {
    storage: Arc<Mutex<Storage>>,
    media: Arc<Mutex<HashMap<String, Arc<media::Session>>>>,
    session_slots: Arc<Semaphore>,
    render_slots: Arc<Semaphore>,
}

/// Builds the API for a listener bound to `127.0.0.1` on the supplied port.
///
/// Pass the actual port of the listener. Requests must use its loopback Host.
/// Browser requests with an Origin must use the exact same origin.
pub fn router(storage: Storage, port: u16) -> Router {
    let state = AppState {
        storage: Arc::new(Mutex::new(storage)),
        media: Arc::new(Mutex::new(HashMap::new())),
        session_slots: Arc::new(Semaphore::new(4)),
        render_slots: Arc::new(Semaphore::new(2)),
    };
    let host = format!("127.0.0.1:{port}");
    let origin = format!("http://{host}");

    Router::new()
        .route(
            "/api/analyses",
            post(media::import).layer(DefaultBodyLimit::max(MAX_WAV_BYTES)),
        )
        .route("/api/analyses/{id}", delete(media::release))
        .route("/api/analyses/{id}/preview", post(media::preview))
        .route("/api/analyses/{id}/export", post(media::export))
        .route(
            "/api/presets",
            get(catalog::list_presets).post(catalog::create_preset),
        )
        .route("/api/presets/{id}", delete(catalog::delete_preset))
        .route(
            "/api/history",
            get(catalog::list_history).delete(catalog::clear_history),
        )
        .method_not_allowed_fallback(|| async {
            ApiError::new(
                StatusCode::METHOD_NOT_ALLOWED,
                "method_not_allowed",
                "Method not allowed",
            )
        })
        .fallback(|| async { ApiError::not_found() })
        .layer(middleware::from_fn_with_state(
            (host, origin),
            verify_origin,
        ))
        .with_state(state)
}

async fn verify_origin(
    State((host, origin)): State<(String, String)>,
    request: Request,
    next: Next,
) -> Response {
    let valid_host = header_matches(&request, header::HOST, &host, false);
    let valid_origin = header_matches(&request, header::ORIGIN, &origin, true);
    let mut response = if valid_host && valid_origin {
        next.run(request).await
    } else {
        ApiError::new(
            StatusCode::FORBIDDEN,
            "origin_denied",
            "Use the local Sonuum origin",
        )
        .into_response()
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    response
}

fn header_matches(request: &Request, name: HeaderName, expected: &str, optional: bool) -> bool {
    let all = request.headers().get_all(name);
    let mut values = all.iter();
    match values.next() {
        Some(value) => value.as_bytes() == expected.as_bytes() && values.next().is_none(),
        None => optional,
    }
}

impl AppState {
    async fn database<T: Send + 'static>(
        &self,
        operation: impl FnOnce(&Storage) -> Result<T, ApiError> + Send + 'static,
    ) -> Result<T, ApiError> {
        let storage = Arc::clone(&self.storage);
        tokio::task::spawn_blocking(move || {
            let database = storage.lock().map_err(|_| ApiError::internal())?;
            operation(&database)
        })
        .await
        .map_err(|_| ApiError::internal())?
    }
}
