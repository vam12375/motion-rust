use serde::{Deserialize, Serialize};

use crate::queue::model::Job;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub provider_id: String,
    pub model: String,
    pub params: serde_json::Value,
    pub total_jobs: i64,
    pub max_jobs: Option<i64>,
    pub cost_limit: Option<f64>,
    pub estimated_cost: f64,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatchCounts {
    pub queued: i64,
    pub active: i64,
    pub succeeded: i64,
    pub failed: i64,
    pub canceled: i64,
    pub unknown: i64,
    pub retryable: i64,
}

impl BatchCounts {
    pub fn total(&self) -> i64 {
        self.queued + self.active + self.succeeded + self.failed + self.canceled + self.unknown
    }

    pub fn derived_status(&self) -> &'static str {
        if self.active > 0 {
            "running"
        } else if self.queued > 0 {
            "queued"
        } else if self.unknown > 0 {
            "unknown"
        } else if self.total() == 0 {
            "empty"
        } else {
            "done"
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSummary {
    #[serde(flatten)]
    pub batch: Batch,
    pub counts: BatchCounts,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDetail {
    #[serde(flatten)]
    pub batch: Batch,
    pub counts: BatchCounts,
    pub jobs: Vec<Job>,
}

fn default_duration() -> f64 {
    5.0
}

fn default_aspect_ratio() -> String {
    "16:9".to_string()
}

fn default_copies() -> i64 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchParams {
    #[serde(default = "default_duration")]
    pub duration_seconds: f64,
    #[serde(default = "default_aspect_ratio")]
    pub aspect_ratio: String,
}

impl Default for BatchParams {
    fn default() -> Self {
        Self {
            duration_seconds: default_duration(),
            aspect_ratio: default_aspect_ratio(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptLine {
    #[serde(default)]
    pub prompt: String,
    #[serde(default = "default_copies")]
    pub copies: i64,
    #[serde(default)]
    pub shot_id: Option<String>,
    #[serde(default)]
    pub negative_prompt: String,
    #[serde(default)]
    pub duration_seconds: Option<f64>,
    /// 来自画布 videoGen 节点时记录节点 id，生成完成后回填结果。
    #[serde(default)]
    pub canvas_node_id: Option<String>,
    #[serde(default)]
    pub reference_asset_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchCreateInput {
    pub name: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    pub prompt_lines: Vec<PromptLine>,
    #[serde(default)]
    pub params: BatchParams,
    #[serde(default)]
    pub max_jobs: Option<i64>,
    #[serde(default)]
    pub cost_limit: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotsBatchInput {
    pub name: String,
    pub shot_ids: Vec<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub max_jobs: Option<i64>,
    #[serde(default)]
    pub cost_limit: Option<f64>,
}
