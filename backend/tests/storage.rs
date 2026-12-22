use jelas_audio::{Analysis, storage::Storage};

fn silent_recording() -> Analysis {
    Analysis {
        sample_rate: 48_000,
        channels: 1,
        frame_count: 48_000,
        sample_peak_dbfs: None,
        near_full_scale_samples: 0,
        suggested_frames: None,
    }
}

#[test]
fn a_duplicate_preset_preserves_the_saved_preferences() {
    let store = Storage::open(":memory:").unwrap();
    assert!(store.create_preset("  Interview  ", -1.0, true).unwrap());
    assert!(!store.create_preset("Interview", -2.0, false).unwrap());
    let presets = store.list_presets().unwrap();
    assert_eq!(presets.len(), 1);
    assert_eq!(presets[0].target_peak_dbfs, -1.0);
    assert!(presets[0].trim_edges);
    assert!(store.delete_preset(presets[0].id).unwrap());
    assert!(!store.delete_preset(presets[0].id).unwrap());
}

#[test]
fn rejects_invalid_preset_settings() {
    let store = Storage::open(":memory:").unwrap();
    assert!(store.create_preset(" ", -1.0, true).is_err());
    assert!(store.create_preset("Preset", -13.0, true).is_err());
    assert!(store.create_preset("Preset", f64::NAN, true).is_err());
    assert!(store.list_presets().unwrap().is_empty());
}

#[test]
fn replays_preserve_metrics_and_history_sorts_newest_first() {
    let store = Storage::open(":memory:").unwrap();
    let analysis = silent_recording();
    assert!(store.record_analysis("session_a", 10, &analysis).unwrap());
    assert!(store.record_analysis("session_b", 20, &analysis).unwrap());
    assert!(!store.record_analysis("session_a", 30, &analysis).unwrap());
    let history = store.list_history().unwrap();
    assert_eq!(history[0].id, "session_b");
    assert_eq!(history[1].created_at_ms, 10);
    assert_eq!(history[1].sample_peak_dbfs, None);
    assert_eq!(history[1].duration_seconds, 1.0);
}

#[test]
fn clearing_history_preserves_presets() {
    let store = Storage::open(":memory:").unwrap();
    store.create_preset("Interview", -1.0, true).unwrap();
    store
        .record_analysis("session_a", 10, &silent_recording())
        .unwrap();
    assert_eq!(store.clear_history().unwrap(), 1);
    assert_eq!(store.clear_history().unwrap(), 0);
    assert!(store.list_history().unwrap().is_empty());
    assert_eq!(store.list_presets().unwrap().len(), 1);
}

#[test]
fn rejects_source_paths_as_analysis_ids() {
    let store = Storage::open(":memory:").unwrap();
    assert!(
        store
            .record_analysis("intake/recording.wav", 10, &silent_recording())
            .is_err()
    );
    assert!(store.list_history().unwrap().is_empty());
}
