use serde::{Deserialize, Serialize};

pub const JOB_STATUSES: &[&str] = &[
    "queued",
    "submitting",
    "running",
    "downloading",
    "succeeded",
    "failed",
    "cancel_requested",
    "canceled",
    "unknown",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub source_job_id: Option<String>,
    pub can_retry: bool,
    pub project_id: String,
    pub batch_id: Option<String>,
    pub shot_id: Option<String>,
    pub canvas_node_id: Option<String>,
    pub provider_id: String,
    pub model: String,
    pub prompt: String,
    pub negative_prompt: String,
    pub params: serde_json::Value,
    pub status: String,
    pub progress: f64,
    pub remote_task_id: Option<String>,
    pub output_path: Option<String>,
    pub output_asset_id: Option<String>,
    pub error_type: Option<String>,
    pub error_message: Option<String>,
    pub attempt_count: i64,
    pub created_at: String,
    pub updated_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobAttempt {
    pub id: String,
    pub job_id: String,
    pub attempt_no: i64,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub status: String,
    pub provider_job_id: Option<String>,
    pub error_type: Option<String>,
    pub error_message: Option<String>,
    pub response_summary: Option<String>,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobDetail {
    pub job: Job,
    pub attempts: Vec<JobAttempt>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueStatus {
    pub paused: bool,
    pub active: i64,
    pub queued: i64,
}

#[derive(Debug, Clone)]
pub struct NewJob {
    pub id: String,
    pub project_id: String,
    pub batch_id: Option<String>,
    pub shot_id: Option<String>,
    pub canvas_node_id: Option<String>,
    pub provider_id: String,
    pub model: String,
    pub prompt: String,
    pub negative_prompt: String,
    pub params: serde_json::Value,
}
