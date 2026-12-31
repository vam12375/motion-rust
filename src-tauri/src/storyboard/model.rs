use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub summary: String,
    pub order_index: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub id: String,
    pub project_id: String,
    pub scene_id: Option<String>,
    pub title: String,
    pub prompt: String,
    pub negative_prompt: String,
    pub duration_seconds: f64,
    pub aspect_ratio: String,
    pub model: String,
    pub status: String,
    pub output_asset_id: Option<String>,
    pub order_index: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Storyboard {
    pub scenes: Vec<Scene>,
    pub shots: Vec<Shot>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneInput {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotInput {
    #[serde(default)]
    pub scene_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub negative_prompt: String,
    #[serde(default = "default_duration")]
    pub duration_seconds: f64,
    #[serde(default = "default_aspect_ratio")]
    pub aspect_ratio: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub order_index: Option<i64>,
}

pub fn default_duration() -> f64 {
    5.0
}

pub fn default_aspect_ratio() -> String {
    "16:9".to_string()
}

pub fn default_model() -> String {
    // 不预设虚拟模型：由前端/导入数据显式选择当前已配置的服务商模型。
    String::new()
}
