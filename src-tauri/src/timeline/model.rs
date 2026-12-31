use serde::{Deserialize, Serialize};

fn default_width() -> u32 {
    1280
}

fn default_height() -> u32 {
    720
}

fn default_fps() -> f64 {
    24.0
}

fn default_track() -> String {
    "video".to_string()
}

fn default_duration() -> f64 {
    5.0
}

fn default_transition() -> String {
    "none".to_string()
}

fn default_transition_duration() -> f64 {
    0.5
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TimelineSettings {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
}

impl Default for TimelineSettings {
    fn default() -> Self {
        Self {
            width: default_width(),
            height: default_height(),
            fps: default_fps(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Keyframe {
    /// 相对于片段起始位置的秒数。
    pub time: f64,
    /// 音量和不透明度为 0–1，位置为相对画面的偏移（-1–1），缩放为 0.1–2 倍。
    pub value: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct VideoTransform {
    /// 从 0 开始，数字大的叠在上方。
    pub video_layer: u8,
    pub x_keyframes: Vec<Keyframe>,
    pub y_keyframes: Vec<Keyframe>,
    pub scale_keyframes: Vec<Keyframe>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClip {
    pub id: String,
    pub project_id: String,
    #[serde(default)]
    pub asset_id: Option<String>,
    #[serde(default = "default_track")]
    pub track: String,
    #[serde(default)]
    pub start_time: f64,
    #[serde(default = "default_duration")]
    pub duration: f64,
    #[serde(default)]
    pub trim_start: f64,
    #[serde(default = "default_transition")]
    pub transition: String,
    #[serde(default = "default_transition_duration")]
    pub transition_duration: f64,
    #[serde(default)]
    pub volume_keyframes: Vec<Keyframe>,
    #[serde(default)]
    pub opacity_keyframes: Vec<Keyframe>,
    #[serde(flatten)]
    pub transform: VideoTransform,
    #[serde(default)]
    pub text_content: Option<String>,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub order_index: i64,
    // 以下字段由加载时联表补齐，保存时忽略。
    #[serde(default)]
    pub asset_name: Option<String>,
    #[serde(default)]
    pub asset_kind: Option<String>,
    #[serde(default)]
    pub asset_relative_path: Option<String>,
    #[serde(default)]
    pub asset_absolute_path: Option<String>,
    #[serde(default)]
    pub asset_duration: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineLoad {
    #[serde(default)]
    pub settings: TimelineSettings,
    #[serde(default)]
    pub clips: Vec<TimelineClip>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineSaveInput {
    #[serde(default)]
    pub settings: TimelineSettings,
    #[serde(default)]
    pub clips: Vec<TimelineClip>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub fps: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRecord {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub relative_path: String,
    pub status: String,
    pub error_message: Option<String>,
    pub created_at: String,
    pub finished_at: Option<String>,
    pub absolute_path: String,
}
