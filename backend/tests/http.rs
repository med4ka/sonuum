use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    http::{Method, Request, StatusCode, header},
    response::Response,
};
use jelas_audio::{MAX_WAV_BYTES, analyze_wav, api, storage::Storage};
use serde_json::{Value, json};
use std::{
    io::{Cursor, Read, Write},
    net::{Ipv4Addr, TcpStream},
    time::Duration,
};
use tokio::net::TcpListener;
use tower::ServiceExt;

const HOST: &str = "127.0.0.1:3000";

fn app() -> Router {
    api::router(Storage::open(":memory:").unwrap(), 3000)
}

fn wav(frames: usize) -> Vec<u8> {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: 48_000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut bytes = Cursor::new(Vec::new());
    let mut writer = hound::WavWriter::new(&mut bytes, spec).unwrap();
    for _ in 0..frames {
        writer.write_sample(8192_i16).unwrap();
        writer.write_sample(-4096_i16).unwrap();
    }
    writer.finalize().unwrap();
    bytes.into_inner()
}

async fn call(
    app: &Router,
    method: Method,
    path: &str,
    mime: &str,
    body: impl Into<Body>,
) -> Response {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, HOST)
        .header(header::CONTENT_TYPE, mime)
        .body(body.into())
        .unwrap();
    app.clone().oneshot(request).await.unwrap()
}

async fn value(response: Response) -> Value {
    let data = to_bytes(response.into_body(), 1_048_576).await.unwrap();
    serde_json::from_slice(&data).unwrap()
}

async fn import(app: &Router, frames: usize) -> Value {
    let result = call(app, Method::POST, "/api/analyses", "audio/wav", wav(frames)).await;
    assert_eq!(result.status(), StatusCode::CREATED);
    value(result).await
}

#[tokio::test]
async fn import_render_and_release_a_session() {
    let app = app();
    let analysis = import(&app, 2048).await;
    assert_eq!(analysis["frame_count"], 2048);
    assert_eq!(analysis["sample_rate"], 48_000);
    assert_eq!(analysis["waveform"][0].as_array().unwrap().len(), 1024);
    assert_eq!(analysis["waveform"][0][0], json!([8192, 8192]));
    assert_eq!(analysis["waveform"][1][0], json!([-4096, -4096]));
    let id = analysis["id"].as_str().unwrap();
    let session = format!("/api/analyses/{id}");
    let request =
        json!({"start_frame": 0, "end_frame": 1024, "target_peak_dbfs": -1.0}).to_string();

    let preview = call(
        &app,
        Method::POST,
        &format!("{session}/preview"),
        "application/json",
        request.clone(),
    )
    .await;
    let export = call(
        &app,
        Method::POST,
        &format!("{session}/export"),
        "application/json",
        request.clone(),
    )
    .await;
    assert_eq!(preview.status(), StatusCode::OK);
    assert_eq!(export.status(), StatusCode::OK);
    assert_eq!(preview.headers()[header::CONTENT_TYPE], "audio/wav");
    assert_eq!(preview.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!preview.headers().contains_key(header::CONTENT_DISPOSITION));
    assert_eq!(
        export.headers()[header::CONTENT_DISPOSITION],
        "attachment; filename=\"sonuum-edit.wav\""
    );
    let preview = to_bytes(preview.into_body(), 1_048_576).await.unwrap();
    let export = to_bytes(export.into_body(), 1_048_576).await.unwrap();
    assert_eq!(preview, export);
    assert_eq!(analyze_wav(&export).unwrap().frame_count, 1024);

    for _ in 0..2 {
        assert_eq!(
            call(&app, Method::DELETE, &session, "", Body::empty())
                .await
                .status(),
            StatusCode::NO_CONTENT
        );
    }
    let expired = call(
        &app,
        Method::POST,
        &format!("{session}/preview"),
        "application/json",
        request,
    )
    .await;
    assert_eq!(expired.status(), StatusCode::NOT_FOUND);
    assert_eq!(value(expired).await["error"]["code"], "media_expired");
    let history = call(&app, Method::GET, "/api/history", "", Body::empty()).await;
    assert_eq!(value(history).await[0]["id"], id);
}

#[tokio::test]
async fn oversized_wav_body_returns_a_json_error_and_releases_capacity() {
    let app = app();
    let oversized = Bytes::from(vec![0; MAX_WAV_BYTES + 1]);
    let rejected = call(&app, Method::POST, "/api/analyses", "audio/wav", oversized).await;
    assert_eq!(rejected.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(value(rejected).await["error"]["code"], "wav_too_large");
    for _ in 0..4 {
        import(&app, 8).await;
    }
}

#[tokio::test]
async fn capacity_recovers_when_an_audio_session_is_closed() {
    let app = app();
    let mut ids = Vec::new();
    for _ in 0..4 {
        ids.push(import(&app, 8).await);
    }
    let busy = call(&app, Method::POST, "/api/analyses", "audio/wav", wav(8)).await;
    assert_eq!(busy.status(), StatusCode::SERVICE_UNAVAILABLE);
    let session = format!("/api/analyses/{}", ids[0]["id"].as_str().unwrap());
    assert_eq!(
        call(&app, Method::DELETE, &session, "", Body::empty())
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    import(&app, 8).await;
}

#[tokio::test]
async fn rejects_wrong_content_type_and_invalid_audio_without_history() {
    let app = app();
    let content = call(
        &app,
        Method::POST,
        "/api/analyses",
        "application/json",
        "{}",
    )
    .await;
    assert_eq!(content.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
    let invalid = call(
        &app,
        Method::POST,
        "/api/analyses",
        "audio/wav",
        "not a wav",
    )
    .await;
    assert_eq!(invalid.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(value(invalid).await["error"]["code"], "invalid_wav");
    let history = call(&app, Method::GET, "/api/history", "", Body::empty()).await;
    assert_eq!(value(history).await, json!([]));
}

#[tokio::test]
async fn checks_loopback_host_and_same_origin_for_browser_requests() {
    let app = app();
    for (host, origin, expected) in [
        (
            "example.test:3000",
            "http://example.test:3000",
            StatusCode::FORBIDDEN,
        ),
        (HOST, "http://127.0.0.1:3001", StatusCode::FORBIDDEN),
        (HOST, "null", StatusCode::FORBIDDEN),
        (HOST, "http://127.0.0.1:3000", StatusCode::CREATED),
    ] {
        let request = Request::builder()
            .method(Method::POST)
            .uri("/api/analyses")
            .header(header::HOST, host)
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "audio/wav")
            .body(Body::from(wav(8)))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), expected);
    }
}

#[tokio::test]
async fn stores_lists_and_deletes_presets_independently_of_history() {
    let app = app();
    let data = json!({"name":"Interview","target_peak_dbfs":-1.0,"trim_edges":true}).to_string();
    let saved = call(
        &app,
        Method::POST,
        "/api/presets",
        "application/json",
        data.clone(),
    )
    .await;
    assert_eq!(saved.status(), StatusCode::CREATED);
    let id = value(saved).await["id"].as_i64().unwrap();

    let duplicate = call(&app, Method::POST, "/api/presets", "application/json", data).await;
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);
    assert_eq!(value(duplicate).await["error"]["code"], "preset_exists");
    import(&app, 16).await;
    assert_eq!(
        call(&app, Method::DELETE, "/api/history", "", Body::empty())
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let presets = call(&app, Method::GET, "/api/presets", "", Body::empty()).await;
    assert_eq!(value(presets).await[0]["id"], id);
    assert_eq!(
        call(
            &app,
            Method::DELETE,
            &format!("/api/presets/{id}"),
            "",
            Body::empty()
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    let presets = call(&app, Method::GET, "/api/presets", "", Body::empty()).await;
    assert_eq!(value(presets).await, json!([]));
}

#[tokio::test]
async fn invalid_render_settings_return_machine_readable_errors() {
    let app = app();
    let analysis = import(&app, 8).await;
    let path = format!("/api/analyses/{}/export", analysis["id"].as_str().unwrap());
    let data = json!({"start_frame":8,"end_frame":2,"target_peak_dbfs":-1.0}).to_string();
    let response = call(&app, Method::POST, &path, "application/json", data).await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        value(response).await["error"]["code"],
        "invalid_frame_range"
    );
    let response = call(&app, Method::POST, &path, "application/json", "{broken").await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(value(response).await["error"]["code"], "invalid_json");
}

#[tokio::test]
async fn retains_render_capacity_until_the_wav_body_is_dropped() {
    let app = app();
    let analysis = import(&app, 8).await;
    let path = format!("/api/analyses/{}/preview", analysis["id"].as_str().unwrap());
    let data = json!({"start_frame":0,"end_frame":8,"target_peak_dbfs":-1.0}).to_string();
    let preview = || call(&app, Method::POST, &path, "application/json", data.clone());
    let first = preview().await;
    let second = preview().await;
    assert_eq!(first.status(), StatusCode::OK);
    assert_eq!(second.status(), StatusCode::OK);
    assert_eq!(preview().await.status(), StatusCode::SERVICE_UNAVAILABLE);
    drop(first);
    assert_eq!(preview().await.status(), StatusCode::OK);
}

#[tokio::test]
async fn accepts_a_wav_over_a_live_loopback_socket() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            api::router(Storage::open(":memory:").unwrap(), address.port()),
        )
        .await
        .unwrap();
    });
    let reply = tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(address).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let wav = wav(8);
        write!(stream, "POST /api/analyses HTTP/1.1\r\nHost: {address}\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", wav.len()).unwrap();
        stream.write_all(&wav).unwrap();
        let mut result = String::new();
        stream.read_to_string(&mut result).unwrap();
        result
    }).await.unwrap();
    server.abort();
    assert!(reply.starts_with("HTTP/1.1 201 Created\r\n"), "{reply}");
    assert!(reply.contains("\"frame_count\":8"));
}

#[tokio::test]
async fn transcription_reports_when_the_local_engine_is_unconfigured() {
    let app = app();
    let status = call(&app, Method::GET, "/api/transcription", "", Body::empty()).await;
    assert_eq!(value(status).await["enabled"], false);
    let analysis = import(&app, 16).await;
    let path = format!(
        "/api/analyses/{}/transcript",
        analysis["id"].as_str().unwrap()
    );
    let command = json!({"language":"id"}).to_string();
    let refused = call(&app, Method::POST, &path, "application/json", command).await;
    assert_eq!(refused.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        value(refused).await["error"]["code"],
        "transcription_unavailable"
    );
}
