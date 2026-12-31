use serde::Serialize;
use tauri::State;

use crate::AppState;
use crate::error::AppResult;
use crate::media::ffmpeg;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub projects_dir: String,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppResult<AppInfo> {
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        projects_dir: state.projects_root.to_string_lossy().into_owned(),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppDiagnostics {
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    pub ffmpeg_version: Option<String>,
}

/// 运行环境诊断：本机 FFmpeg / ffprobe 可用性（导入缩略图、Mock 生成、时间线导出依赖）。
#[tauri::command]
pub async fn app_diagnostics() -> AppDiagnostics {
    tauri::async_runtime::spawn_blocking(|| AppDiagnostics {
        ffmpeg_available: ffmpeg::ffmpeg_available(),
        ffprobe_available: ffmpeg::ffprobe_available(),
        ffmpeg_version: ffmpeg::ffmpeg_version(),
    })
    .await
    .unwrap_or(AppDiagnostics {
        ffmpeg_available: false,
        ffprobe_available: false,
        ffmpeg_version: None,
    })
}
