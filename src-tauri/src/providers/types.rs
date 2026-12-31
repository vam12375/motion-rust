use std::path::{Path, PathBuf};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCapability {
    pub id: String,
    pub label: String,
    pub durations: Vec<f64>,
    pub aspect_ratios: Vec<String>,
    pub supports_image_to_video: bool,
    pub supports_references: bool,
    pub price_per_job: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: String,
    pub display_name: String,
    pub description: String,
    pub models: Vec<ModelCapability>,
    pub concurrency: usize,
    pub is_mock: bool,
    /// 轮询远端任务的最小间隔（毫秒），由调度器遵守。
    #[serde(default = "default_poll_interval_ms")]
    pub poll_interval_ms: u64,
}

fn default_poll_interval_ms() -> u64 {
    4000
}

#[derive(Debug, Clone)]
pub struct GenerationRequest {
    pub job_id: String,
    pub project_id: String,
    pub project_root: PathBuf,
    pub provider_id: String,
    pub model: String,
    pub prompt: String,
    pub negative_prompt: String,
    pub params: serde_json::Value,
    pub reference_image: Option<super::reference::ReferenceImage>,
}

impl GenerationRequest {
    pub fn duration_seconds(&self) -> f64 {
        self.params["durationSeconds"].as_f64().unwrap_or(5.0)
    }

    pub fn aspect_ratio(&self) -> String {
        self.params["aspectRatio"]
            .as_str()
            .unwrap_or("16:9")
            .to_string()
    }
}

#[derive(Debug, Clone)]
pub struct ProviderContext {
    pub job_id: String,
    pub project_id: String,
    pub project_root: PathBuf,
}

#[derive(Debug, Clone)]
pub enum PollResult {
    Running { progress: f64 },
    Succeeded,
    Failed { error_type: String, message: String },
    Canceled,
}

/// 远端 ID 只代表一个路径段。手工核对、创建响应和旧任务查询共用同一规则。
pub(crate) fn valid_remote_task_id(id: &str) -> bool {
    (1..=512).contains(&id.len())
        && !matches!(id, "." | "..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:~".contains(&b))
}

#[derive(Debug, Clone)]
pub struct ProviderFailure {
    pub error_type: String,
    pub message: String,
    pub retryable: bool,
    /// 仅用于提交阶段。可能已受理时，即使网络错误可重试，也不能再次创建任务。
    pub submission_uncertain: bool,
}

impl ProviderFailure {
    pub fn new(error_type: &str, message: impl Into<String>) -> Self {
        let retryable = matches!(error_type, "network" | "rate_limit");
        Self {
            error_type: error_type.to_string(),
            message: message.into(),
            retryable,
            submission_uncertain: !matches!(error_type, "input" | "auth" | "rate_limit"),
        }
    }
}

#[async_trait]
pub trait VideoProvider: Send + Sync {
    fn info(&self) -> ProviderInfo;
    fn estimate_cost(&self, request: &GenerationRequest) -> Option<f64>;

    async fn submit(
        &self,
        ctx: &ProviderContext,
        request: &GenerationRequest,
    ) -> Result<String, ProviderFailure>;

    async fn poll(
        &self,
        ctx: &ProviderContext,
        remote_id: &str,
        request: &GenerationRequest,
    ) -> Result<PollResult, ProviderFailure>;

    async fn cancel(&self, ctx: &ProviderContext, remote_id: &str) -> Result<(), ProviderFailure>;

    async fn download(
        &self,
        ctx: &ProviderContext,
        remote_id: &str,
        request: &GenerationRequest,
        output_path: &Path,
    ) -> Result<(), ProviderFailure>;
}
