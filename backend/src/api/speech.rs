use super::{AppState, error::ApiError};
use axum::{
    Json,
    extract::{
        Path, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::Read,
    path::PathBuf,
    process::{Command, Stdio},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

const MAX_TRANSCRIPT_BYTES: u64 = 256 * 1024;
const CONVERSION_TIMEOUT: Duration = Duration::from_secs(45);
const TRANSCRIPTION_TIMEOUT: Duration = Duration::from_secs(600);

pub(super) struct Engine {
    whisper: PathBuf,
    model: PathBuf,
    ffmpeg: PathBuf,
}

impl Engine {
    pub(super) fn from_env() -> Option<Self> {
        let whisper = fs::canonicalize(env::var_os("SONUUM_WHISPER_BIN")?).ok()?;
        let model = fs::canonicalize(env::var_os("SONUUM_WHISPER_MODEL")?).ok()?;
        if !whisper.is_file() || !model.is_file() {
            return None;
        }
        let ffmpeg = match env::var_os("SONUUM_FFMPEG_BIN") {
            Some(path) => fs::canonicalize(path).ok()?,
            None => PathBuf::from("ffmpeg"),
        };
        Some(Self {
            whisper,
            model,
            ffmpeg,
        })
    }

    fn transcribe(&self, audio: &[u8], language: Language) -> Result<String, ApiError> {
        let scratch = Scratch::new()?;
        let source = scratch.path.join("source.wav");
        let mono = scratch.path.join("mono.wav");
        let output = scratch.path.join("transcript");
        fs::write(&source, audio).map_err(|_| ApiError::internal())?;

        let mut convert = Command::new(&self.ffmpeg);
        convert
            .args(["-nostdin", "-v", "error", "-f", "wav", "-i"])
            .arg(&source)
            .args([
                "-map",
                "0:a:0",
                "-ar",
                "16000",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
            ])
            .arg(&mono);
        let preparation = ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "audio_conversion_failed",
            "Could not prepare the recording. Check the local FFmpeg installation.",
        );
        run(&mut convert, CONVERSION_TIMEOUT, preparation)?;

        let mut whisper = Command::new(&self.whisper);
        whisper
            .arg("-m")
            .arg(&self.model)
            .arg("-f")
            .arg(mono)
            .args(["-l", language.as_argument(), "-ng", "-otxt", "-of"])
            .arg(output);
        let failure = || {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "transcription_failed",
                "The local speech engine did not finish. Check the executable and model.",
            )
        };
        run(&mut whisper, TRANSCRIPTION_TIMEOUT, failure())?;

        let mut bytes = Vec::new();
        fs::File::open(scratch.path.join("transcript.txt"))
            .map_err(|_| failure())?
            .take(MAX_TRANSCRIPT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| failure())?;
        if bytes.len() as u64 > MAX_TRANSCRIPT_BYTES {
            return Err(failure());
        }
        let text = String::from_utf8(bytes).map_err(|_| failure())?;
        Ok(text.trim().to_owned())
    }
}

struct Scratch {
    path: PathBuf,
}

impl Scratch {
    fn new() -> Result<Self, ApiError> {
        let path = env::temp_dir().join(format!("sonuum-stt-{}", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path).map_err(|_| ApiError::internal())?;
        Ok(Self { path })
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        for name in ["source.wav", "mono.wav", "transcript.txt"] {
            let _ = fs::remove_file(self.path.join(name));
        }
        let _ = fs::remove_dir(&self.path);
    }
}

fn run(command: &mut Command, timeout: Duration, failed: ApiError) -> Result<(), ApiError> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "speech_executable_unavailable",
                "The configured local audio executable could not start.",
            )
        })?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err(failed),
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(40)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                return if result.is_ok() {
                    Err(ApiError::new(
                        StatusCode::GATEWAY_TIMEOUT,
                        "transcription_timeout",
                        "Local transcription timed out. Try a shorter WAV.",
                    ))
                } else {
                    Err(failed)
                };
            }
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Language {
    Auto,
    Id,
    En,
}

impl Language {
    fn as_argument(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Id => "id",
            Self::En => "en",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TranscriptRequest {
    language: Language,
}

#[derive(Serialize)]
pub(super) struct SpeechStatus {
    enabled: bool,
}

#[derive(Serialize)]
pub(super) struct Transcript {
    text: String,
}

pub(super) async fn status(State(state): State<AppState>) -> Json<SpeechStatus> {
    Json(SpeechStatus {
        enabled: state.speech.is_some(),
    })
}

pub(super) async fn transcript(
    State(state): State<AppState>,
    path: Result<Path<String>, PathRejection>,
    request: Result<Json<TranscriptRequest>, JsonRejection>,
) -> Result<Json<Transcript>, ApiError> {
    let Path(id) = path?;
    let Json(request) = request?;
    let media = state
        .media
        .lock()
        .map_err(|_| ApiError::internal())?
        .get(&id)
        .cloned()
        .ok_or_else(ApiError::expired)?;
    let engine = state.speech.ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "transcription_unavailable",
            "Configure a local whisper.cpp executable and model to enable transcription.",
        )
    })?;
    let slot = Arc::clone(&state.speech_slots)
        .try_acquire_owned()
        .map_err(|_| ApiError::busy())?;
    let text = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        engine.transcribe(media.bytes(), request.language)
    })
    .await
    .map_err(|_| ApiError::internal())??;
    Ok(Json(Transcript { text }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_transcript_and_audio_scratch_files() {
        let temporary = Scratch::new().unwrap();
        let directory = temporary.path.clone();
        for name in ["source.wav", "mono.wav", "transcript.txt"] {
            fs::write(directory.join(name), "temporary").unwrap();
        }
        drop(temporary);
        assert!(!directory.exists());
    }
}
