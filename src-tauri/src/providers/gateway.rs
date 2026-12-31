//! 兼容网关接入：OpenAI 兼容文本、Anthropic 兼容文本、图片生成、视频生成（Seedance / HappyWan）。
//!
//! 接口文档：https://tokon.tech/docs
//! - OpenAI 兼容 Base URL：`https://tokon.tech/v1`
//! - Anthropic 兼容 Base URL：`https://tokon.tech`（SDK 会追加 `/v1/messages`）
//! - 视频（Seedance）：`POST /api/v3/contents/generations/tasks`，查询 `GET /api/v3/contents/generations/tasks/{id}`，
//!   下载 `GET /v1/videos/{id}/content`
//! - 图片（异步）：`POST /v1/images/generations/tasks`，查询 `GET /v1/images/generations/tasks/{id}`，
//!   下载 `GET /v1/images/generations/tasks/{id}/content/{index}`

use std::path::Path;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::error::{AppError, AppResult};
use crate::providers::catalog::GatewayProvider;
use crate::providers::types::{
    GenerationRequest, ModelCapability, PollResult, ProviderContext, ProviderFailure, ProviderInfo,
    VideoProvider, valid_remote_task_id,
};
use crate::util::new_id;

pub const PROVIDER_ID: &str = "tokon";
const DEFAULT_BASE_URL: &str = "https://tokon.tech";

const IMAGE_POLL_INTERVAL: Duration = Duration::from_secs(3);
const IMAGE_POLL_TIMEOUT: Duration = Duration::from_secs(240);
/// 下载生成结果时单次读取允许的最长静默时间：慢速但持续传输的连接不会被误杀。
const DOWNLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const VIDEO_CONCURRENCY: usize = 2;
const VIDEO_POLL_INTERVAL_MS: u64 = 4000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GatewayConfig {
    pub base_url: String,
    pub text_model_openai: String,
    pub text_model_anthropic: String,
    pub image_model: String,
    pub image_api: String,
    pub video_model: String,
    pub video_resolution: String,
    /// `auto`（根据模型名判断）/ `seedance` / `happywan`
    pub video_api: String,
}

impl Default for GatewayConfig {
    fn default() -> Self {
        Self {
            base_url: DEFAULT_BASE_URL.to_string(),
            text_model_openai: String::new(),
            text_model_anthropic: String::new(),
            image_model: String::new(),
            image_api: "async".into(),
            video_model: String::new(),
            video_resolution: String::new(),
            video_api: "auto".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayPublicConfig {
    pub id: String,
    pub display_name: String,
    #[serde(flatten)]
    pub config: GatewayConfig,
    pub has_key: bool,
    pub key_hint: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayConfigInput {
    /// 兼容旧客户端：省略为原 Tokon，空字符串创建新供应商。
    pub id: Option<String>,
    pub display_name: Option<String>,
    pub base_url: String,
    #[serde(default)]
    pub text_model_openai: Option<String>,
    #[serde(default)]
    pub text_model_anthropic: Option<String>,
    #[serde(default)]
    pub image_model: Option<String>,
    #[serde(default)]
    pub image_api: Option<String>,
    #[serde(default)]
    pub video_model: Option<String>,
    #[serde(default)]
    pub video_resolution: Option<String>,
    #[serde(default)]
    pub video_api: Option<String>,
    /// 非空时更新钥匙串中的 API Key；空字符串或省略表示保持不变。
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_key: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: String,
    /// `text-openai` | `text-anthropic` | `image` | `video`
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextResult {
    pub protocol: String,
    pub model: String,
    pub reply: String,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageGenInput {
    #[serde(default)]
    pub model: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub n: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct GeneratedImage {
    pub bytes: Vec<u8>,
    pub content_type: Option<String>,
    pub source_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ImageGenerationOutput {
    pub task_id: Option<String>,
    pub images: Vec<GeneratedImage>,
}

/// 生图过程的进度事件，经 Tauri 事件 `gateway-image-progress` 推送给前端。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageProgress {
    pub stage: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    pub elapsed_ms: u64,
}

impl ImageProgress {
    pub fn new(stage: &str, message: impl Into<String>) -> Self {
        Self {
            stage: stage.to_string(),
            message: message.into(),
            task_id: None,
            status: None,
            progress: None,
            downloaded_bytes: None,
            total_bytes: None,
            percent: None,
            elapsed_ms: 0,
        }
    }

    pub fn with_task_id(mut self, task_id: Option<&str>) -> Self {
        self.task_id = task_id.map(str::to_string);
        self
    }

    pub fn with_status(mut self, status: Option<&str>) -> Self {
        self.status = status
            .map(str::trim)
            .filter(|status| !status.is_empty())
            .map(str::to_string);
        self
    }
}

pub type ImageProgressSink<'a> = &'a (dyn Fn(ImageProgress) + Send + Sync);

struct ImageProgressState<'a> {
    sink: Option<ImageProgressSink<'a>>,
    started: Instant,
}

impl ImageProgressState<'_> {
    fn emit(&self, mut progress: ImageProgress) {
        if let Some(sink) = self.sink {
            progress.elapsed_ms = self.started.elapsed().as_millis() as u64;
            sink(progress);
        }
    }
}

pub fn normalize_base_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("Base URL 不能为空".into()));
    }
    let mut parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| AppError::Validation("Base URL 格式无效，例如 https://tokon.tech".into()))?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err(AppError::Validation(
            "Base URL 需以 http:// 或 https:// 开头".into(),
        ));
    }
    if parsed.host_str().is_none() {
        return Err(AppError::Validation("Base URL 缺少主机名".into()));
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(AppError::Validation(
            "Base URL 不能包含用户名、密码、查询参数或片段".into(),
        ));
    }
    let path = parsed.path().trim_end_matches('/').to_string();
    let path = path.strip_suffix("/v1").unwrap_or(&path).to_string();
    parsed.set_path(&path);
    let normalized = parsed.as_str().trim_end_matches('/').to_string();
    Ok(normalized)
}

fn endpoint(base_url: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

/* ------------------------------ HTTP 工具 ------------------------------ */

fn http_client_builder(timeout: Duration) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        // 禁止自动转交 x-api-key 和生成参数给其他主机。
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout)
}

fn http_client(timeout: Duration) -> AppResult<reqwest::Client> {
    http_client_builder(timeout)
        .build()
        .map_err(|err| AppError::Internal(format!("HTTP 客户端初始化失败：{err}")))
}

/// 下载结果文件（图片/视频可能较大且中转站带宽有限）使用独立客户端：
/// 总时长放宽，真正的超时由逐块读取时的 `DOWNLOAD_IDLE_TIMEOUT` 判断。
fn download_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .referer(false)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|err| AppError::Internal(format!("HTTP 下载客户端初始化失败：{err}")))
}

// 仅保留简短诊断，拦截供应商回显的密钥、带签名链接和图片数据。
fn diagnostic(text: &str, key: Option<&str>) -> String {
    if text.contains("data:image/") || text.contains("https://") || text.contains("http://") {
        return "服务商返回了包含链接或媒体数据的错误，请在供应商后台查看详情".into();
    }
    let clean = match key.filter(|key| !key.is_empty()) {
        Some(secret) => text.replace(secret, "••••"),
        None => text.to_string(),
    };
    clean.chars().take(400).collect()
}

fn failure_for_status(status: u16, body: &str, key: Option<&str>) -> ProviderFailure {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let message = parsed
        .as_ref()
        .and_then(|value| {
            value
                .pointer("/error/message")
                .or_else(|| value.get("message"))
                .or_else(|| value.get("detail"))
                .or_else(|| value.get("error"))
                .and_then(|item| item.as_str())
                .map(str::to_string)
        })
        .filter(|text| !text.trim().is_empty())
        .unwrap_or_else(|| "供应商接口请求失败".into());
    let code = parsed
        .as_ref()
        .and_then(|value| {
            value
                .pointer("/error/code")
                .or_else(|| value.get("code"))
                .or_else(|| value.get("error_code"))
                .and_then(|item| item.as_str())
        })
        .unwrap_or("");
    let lower = format!("{code} {message}").to_lowercase();
    let error_type = if status == 401
        || status == 403
        || lower.contains("invalid_api_key")
        || lower.contains("quota")
        || lower.contains("unauthorized")
        || lower.contains("令牌")
    {
        "auth"
    } else if status == 429 || lower.contains("rate limit") || lower.contains("rate_limit") {
        "rate_limit"
    } else if status >= 500 {
        "network"
    } else if matches!(status, 400 | 404 | 405 | 409 | 413 | 415 | 422) {
        "input"
    } else {
        "provider_unknown"
    };
    let message = if error_type == "auth" {
        "请检查该供应商的 API Key、权限与额度".into()
    } else {
        diagnostic(&message, key)
    };
    ProviderFailure::new(error_type, format!("HTTP {status}：{message}"))
}

fn network_failure(context: &str, err: reqwest::Error) -> ProviderFailure {
    ProviderFailure::new("network", format!("{context}失败：{}", err.without_url()))
}

fn extract_error_message(value: &Value) -> Option<String> {
    const POINTERS: &[&str] = &[
        "/error/message",
        "/error",
        "/message",
        "/failure_reason",
        "/output/message",
        "/output/error/message",
        "/data/error/message",
        "/detail",
    ];
    for pointer in POINTERS {
        if let Some(text) = value.pointer(pointer).and_then(Value::as_str)
            && !text.trim().is_empty()
        {
            return Some(text.to_string());
        }
    }
    None
}

/* ------------------------------ 模型列表 ------------------------------ */

pub fn classify_model(id: &str) -> &'static str {
    let lower = id.to_lowercase();
    const VIDEO_KEYWORDS: &[&str] = &[
        "seedance",
        "video",
        "veo",
        "sora",
        "kling",
        "happywan",
        "hailuo",
        "pixverse",
        "vidu",
        "runway",
        "luma",
        "pika",
        "cogvideo",
        "wan2",
        "wanx-video",
        "t2v",
        "i2v",
    ];
    if VIDEO_KEYWORDS.iter().any(|keyword| lower.contains(keyword)) {
        return "video";
    }
    const IMAGE_KEYWORDS: &[&str] = &[
        "image",
        "dall-e",
        "dalle",
        "flux",
        "imagen",
        "banana",
        "seedream",
        "midjourney",
        "stable-diffusion",
        "sdxl",
        "gpt-image",
        "recraft",
        "ideogram",
        "kolors",
        "cogview",
        "wanx",
        "t2i",
        "i2i",
    ];
    if IMAGE_KEYWORDS.iter().any(|keyword| lower.contains(keyword)) {
        return "image";
    }
    if lower.contains("claude") {
        return "text-anthropic";
    }
    "text-openai"
}

fn extract_model_ids(value: &Value) -> Vec<String> {
    let mut ids = Vec::new();
    let items = value
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| value.get("models").and_then(Value::as_array))
        .or_else(|| value.as_array());
    if let Some(items) = items {
        for item in items {
            let id = match item {
                Value::String(text) => Some(text.clone()),
                Value::Object(_) => item
                    .get("id")
                    .or_else(|| item.get("name"))
                    .or_else(|| item.get("model"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                _ => None,
            };
            if let Some(id) = id
                && !id.trim().is_empty()
                && !ids.contains(&id)
            {
                ids.push(id);
            }
        }
    }
    ids
}

pub async fn fetch_models(config: &GatewayConfig, api_key: &str) -> AppResult<Vec<ModelOption>> {
    if api_key.trim().is_empty() {
        return Err(AppError::Validation("请先在设置中填写 API Key".into()));
    }
    let client = http_client(Duration::from_secs(30))?;
    let url = endpoint(&config.base_url, "v1/models");
    let response = client
        .get(&url)
        .bearer_auth(api_key)
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .send()
        .await
        .map_err(|err| AppError::Validation(format!("获取模型列表失败：{}", err.without_url())))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Validation(
            failure_for_status(status.as_u16(), &body, Some(api_key)).message,
        ));
    }
    let value: Value = serde_json::from_str(&body)
        .map_err(|err| AppError::Validation(format!("模型列表响应不是有效 JSON：{err}")))?;
    let mut models: Vec<ModelOption> = extract_model_ids(&value)
        .into_iter()
        .map(|id| ModelOption {
            kind: classify_model(&id).to_string(),
            id,
        })
        .collect();
    for kind in ["video", "image", "text-anthropic", "text-openai"] {
        models.sort_by(|a, b| {
            let a_match = a.kind == kind;
            let b_match = b.kind == kind;
            b_match.cmp(&a_match).then_with(|| a.id.cmp(&b.id))
        });
    }
    Ok(models)
}

/* ------------------------------ 文本模型 ------------------------------ */

fn extract_openai_text(value: &Value) -> Option<String> {
    let content = value
        .pointer("/choices/0/message/content")
        .or_else(|| value.pointer("/choices/0/text"));
    match content {
        Some(Value::String(text)) if !text.trim().is_empty() => Some(text.clone()),
        Some(Value::Array(parts)) => {
            let joined: String = parts
                .iter()
                .filter_map(|part| {
                    part.as_str()
                        .map(str::to_string)
                        .or_else(|| part.get("text").and_then(Value::as_str).map(str::to_string))
                })
                .collect::<Vec<_>>()
                .join("");
            if joined.trim().is_empty() {
                None
            } else {
                Some(joined)
            }
        }
        _ => None,
    }
}

fn extract_anthropic_text(value: &Value) -> Option<String> {
    if let Some(parts) = value.get("content").and_then(Value::as_array) {
        let joined: String = parts
            .iter()
            .filter_map(|part| {
                part.get("text")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| part.as_str().map(str::to_string))
            })
            .collect::<Vec<_>>()
            .join("");
        if !trimmed_is_empty(&joined) {
            return Some(joined);
        }
    }
    if let Some(text) = value.get("completion").and_then(Value::as_str)
        && !text.trim().is_empty()
    {
        return Some(text.to_string());
    }
    extract_openai_text(value)
}

fn trimmed_is_empty(text: &str) -> bool {
    text.trim().is_empty()
}

pub async fn chat_openai(
    config: &GatewayConfig,
    api_key: &str,
    model: &str,
    prompt: &str,
) -> AppResult<TextResult> {
    if api_key.trim().is_empty() {
        return Err(AppError::Validation("请先在设置中填写 API Key".into()));
    }
    let model = if model.trim().is_empty() {
        config.text_model_openai.trim()
    } else {
        model.trim()
    };
    if model.is_empty() {
        return Err(AppError::Validation("请先填写 OpenAI 文本模型".into()));
    }
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err(AppError::Validation("测试提示词不能为空".into()));
    }
    let started = Instant::now();
    let client = http_client(Duration::from_secs(120))?;
    let url = endpoint(&config.base_url, "v1/chat/completions");
    let payload = json!({
        "model": model,
        "messages": [{ "role": "user", "content": prompt }],
        "stream": false,
    });
    let response = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|err| {
            AppError::Validation(format!("OpenAI 文本接口请求失败：{}", err.without_url()))
        })?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Validation(
            failure_for_status(status.as_u16(), &body, Some(api_key)).message,
        ));
    }
    let value: Value = serde_json::from_str(&body)
        .map_err(|err| AppError::Validation(format!("OpenAI 响应不是有效 JSON：{err}")))?;
    let reply = extract_openai_text(&value)
        .ok_or_else(|| AppError::Validation("OpenAI 响应中没有可用的文本内容".into()))?;
    Ok(TextResult {
        protocol: "openai".into(),
        model: model.to_string(),
        reply,
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn chat_anthropic(
    config: &GatewayConfig,
    api_key: &str,
    model: &str,
    prompt: &str,
) -> AppResult<TextResult> {
    if api_key.trim().is_empty() {
        return Err(AppError::Validation("请先在设置中填写 API Key".into()));
    }
    let model = if model.trim().is_empty() {
        config.text_model_anthropic.trim()
    } else {
        model.trim()
    };
    if model.is_empty() {
        return Err(AppError::Validation("请先填写 Anthropic 文本模型".into()));
    }
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err(AppError::Validation("测试提示词不能为空".into()));
    }
    let started = Instant::now();
    let client = http_client(Duration::from_secs(120))?;
    let url = endpoint(&config.base_url, "v1/messages");
    let payload = json!({
        "model": model,
        "max_tokens": 512,
        "messages": [{ "role": "user", "content": prompt }],
    });
    let response = client
        .post(&url)
        .header("x-api-key", api_key)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("anthropic-version", "2023-06-01")
        .json(&payload)
        .send()
        .await
        .map_err(|err| {
            AppError::Validation(format!("Anthropic 文本接口请求失败：{}", err.without_url()))
        })?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Validation(
            failure_for_status(status.as_u16(), &body, Some(api_key)).message,
        ));
    }
    let value: Value = serde_json::from_str(&body)
        .map_err(|err| AppError::Validation(format!("Anthropic 响应不是有效 JSON：{err}")))?;
    let reply = extract_anthropic_text(&value)
        .ok_or_else(|| AppError::Validation("Anthropic 响应中没有可用的文本内容".into()))?;
    Ok(TextResult {
        protocol: "anthropic".into(),
        model: model.to_string(),
        reply,
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

/* ------------------------------ 任务状态解析 ------------------------------ */

pub fn extract_status(value: &Value) -> String {
    for pointer in [
        "/status",
        "/output/task_status",
        "/data/status",
        "/task_status",
        "/state",
    ] {
        if let Some(text) = value.pointer(pointer).and_then(Value::as_str) {
            return text.trim().to_lowercase();
        }
    }
    String::new()
}

pub fn status_is_success(status: &str) -> bool {
    matches!(
        status,
        "succeeded" | "succeed" | "success" | "completed" | "complete" | "done" | "finished"
    )
}

pub fn status_is_failure(status: &str) -> bool {
    matches!(
        status,
        "failed" | "failure" | "error" | "expired" | "rejected"
    )
}

pub fn status_is_canceled(status: &str) -> bool {
    matches!(status, "canceled" | "cancelled")
}

pub fn extract_progress(value: &Value) -> Option<f64> {
    for pointer in ["/progress", "/output/progress", "/data/progress"] {
        let Some(raw) = value.pointer(pointer) else {
            continue;
        };
        let number = match raw {
            Value::Number(number) => number.as_f64(),
            Value::String(text) => text.trim().trim_end_matches('%').trim().parse::<f64>().ok(),
            _ => None,
        };
        if let Some(number) = number {
            let fraction = if number > 1.0 { number / 100.0 } else { number };
            return Some(fraction.clamp(0.0, 1.0));
        }
    }
    None
}

pub fn extract_video_url(value: &Value) -> Option<String> {
    const POINTERS: &[&str] = &[
        "/content/video_url",
        "/content/0/video_url",
        "/output/video_url",
        "/output/results/0/url",
        "/output/results/0/video_url",
        "/output/video/url",
        "/data/0/url",
        "/data/0/video_url",
        "/result/video_url",
        "/result/url",
        "/video_url",
        "/videos/0/url",
    ];
    for pointer in POINTERS {
        if let Some(text) = value.pointer(pointer).and_then(Value::as_str)
            && !text.trim().is_empty()
        {
            return Some(text.to_string());
        }
    }
    None
}

fn extract_image_candidates(value: &Value) -> Vec<(Option<String>, Option<String>)> {
    let mut out = Vec::new();
    let candidates = [
        value.get("data"),
        value.pointer("/output/results"),
        value.pointer("/output/data"),
        value.pointer("/output/images"),
        value.get("images"),
        value.pointer("/result/images"),
        value.pointer("/result/data"),
        value.pointer("/result"),
    ];
    for candidate in candidates.into_iter().flatten() {
        let items: Vec<&Value> = match candidate {
            Value::Array(items) => items.iter().collect(),
            Value::Object(_) => vec![candidate],
            _ => continue,
        };
        for item in items {
            if let Some(text) = item.as_str() {
                out.push((Some(text.to_string()), None));
                continue;
            }
            let Some(object) = item.as_object() else {
                continue;
            };
            let url = object
                .get("url")
                .and_then(Value::as_str)
                .or_else(|| object.get("image_url").and_then(Value::as_str))
                .or_else(|| {
                    object
                        .get("image_url")
                        .and_then(|item| item.get("url"))
                        .and_then(Value::as_str)
                })
                .map(str::to_string);
            let b64 = object
                .get("b64_json")
                .or_else(|| object.get("b64"))
                .or_else(|| object.get("base64"))
                .and_then(Value::as_str)
                .map(str::to_string);
            if url.is_some() || b64.is_some() {
                out.push((url, b64));
            }
        }
        if !out.is_empty() {
            break;
        }
    }
    out
}

fn guess_image_extension(content_type: Option<&str>, url: Option<&str>) -> &'static str {
    if let Some(content_type) = content_type {
        let lower = content_type.to_lowercase();
        if lower.contains("png") {
            return "png";
        }
        if lower.contains("jpeg") || lower.contains("jpg") {
            return "jpg";
        }
        if lower.contains("webp") {
            return "webp";
        }
        if lower.contains("gif") {
            return "gif";
        }
    }
    if let Some(url) = url {
        let lower = url.to_lowercase();
        let path = lower.split('?').next().unwrap_or(&lower);
        if path.ends_with(".png") {
            return "png";
        }
        if path.ends_with(".jpg") || path.ends_with(".jpeg") {
            return "jpg";
        }
        if path.ends_with(".webp") {
            return "webp";
        }
        if path.ends_with(".gif") {
            return "gif";
        }
    }
    "png"
}

fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    let value = bytes as f64;
    if value >= MB {
        format!("{:.1} MB", value / MB)
    } else if value >= KB {
        format!("{:.0} KB", value / KB)
    } else {
        format!("{bytes} B")
    }
}

fn download_progress_event(
    task_id: Option<&str>,
    index: usize,
    count: usize,
    received: u64,
    total: Option<u64>,
) -> ImageProgress {
    let percent = total
        .filter(|total| *total > 0)
        .map(|total| (received as f64 / total as f64 * 100.0).clamp(0.0, 100.0));
    let prefix = if count > 1 {
        format!("正在下载第 {}/{} 张图片…", index + 1, count)
    } else {
        "正在下载生成结果…".to_string()
    };
    let message = match (percent, total) {
        (Some(percent), Some(total)) => format!(
            "{prefix} {}%（{} / {}）",
            percent.round() as i64,
            format_bytes(received),
            format_bytes(total)
        ),
        _ => format!("{prefix} {}", format_bytes(received)),
    };
    let mut event = ImageProgress::new("downloading", message);
    event.task_id = task_id.map(str::to_string);
    event.downloaded_bytes = Some(received);
    event.total_bytes = total;
    event.percent = percent;
    event
}

fn image_poll_message(status: &str, progress: Option<f64>) -> String {
    match status {
        "" | "queued" | "pending" | "submitted" | "created" => {
            "任务已提交，等待模型开始生成…".to_string()
        }
        "running" | "processing" | "in_progress" | "generating" => match progress {
            Some(fraction) => format!("模型生成中… {}%", (fraction * 100.0).round() as i64),
            None => "模型生成中…".to_string(),
        },
        other => format!("模型处理中（{other}）…"),
    }
}

/// 流式读取下载内容：慢速但持续传输不会被总时长超时打断，
/// 超过 `DOWNLOAD_IDLE_TIMEOUT` 没有收到新数据才判定失败；同时按节流回报已下载字节数。
async fn fetch_url_bytes<F: FnMut(u64, Option<u64>)>(
    client: &reqwest::Client,
    url: &str,
    bearer: Option<&str>,
    mut on_progress: F,
) -> Result<(Vec<u8>, Option<String>), ProviderFailure> {
    let mut request = client.get(url);
    if let Some(token) = bearer {
        request = request.bearer_auth(token);
    }
    let mut response = tokio::time::timeout(DOWNLOAD_IDLE_TIMEOUT, request.send())
        .await
        .map_err(|_| ProviderFailure::new("network", "下载结果超时：60 秒内未收到响应"))?
        .map_err(|err| network_failure("下载结果", err))?;
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    if !status.is_success() {
        let bytes = response
            .bytes()
            .await
            .map_err(|err| network_failure("读取结果内容", err))?;
        let body = String::from_utf8_lossy(&bytes);
        return Err(failure_for_status(status.as_u16(), &body, bearer));
    }
    let total = response.content_length();
    let mut bytes: Vec<u8> = Vec::with_capacity(total.unwrap_or(0).min(64 * 1024 * 1024) as usize);
    let mut last_report = Instant::now();
    loop {
        let chunk = tokio::time::timeout(DOWNLOAD_IDLE_TIMEOUT, response.chunk())
            .await
            .map_err(|_| {
                ProviderFailure::new(
                    "network",
                    "下载结果超时：60 秒内未收到新数据，请检查网络后重试",
                )
            })?
            .map_err(|err| network_failure("读取结果内容", err))?;
        let Some(chunk) = chunk else {
            break;
        };
        bytes.extend_from_slice(&chunk);
        if last_report.elapsed() >= Duration::from_millis(200) {
            on_progress(bytes.len() as u64, total);
            last_report = Instant::now();
        }
    }
    on_progress(bytes.len() as u64, total);
    Ok((bytes, content_type))
}

/* ------------------------------ 图片生成 ------------------------------ */

pub async fn generate_image(
    config: &GatewayConfig,
    api_key: &str,
    input: &ImageGenInput,
    on_progress: Option<ImageProgressSink<'_>>,
) -> AppResult<ImageGenerationOutput> {
    if api_key.trim().is_empty() {
        return Err(AppError::Validation("请先在设置中填写 API Key".into()));
    }
    let model = input
        .model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty())
        .unwrap_or(config.image_model.trim());
    if model.is_empty() {
        return Err(AppError::Validation("请先填写生图模型".into()));
    }
    let prompt = input.prompt.trim();
    if prompt.is_empty() {
        return Err(AppError::Validation("生图提示词不能为空".into()));
    }

    let progress = ImageProgressState {
        sink: on_progress,
        started: Instant::now(),
    };
    progress.emit(ImageProgress::new("submitting", "正在提交生图任务…"));

    let synchronous = config.image_api == "openai";
    let client = http_client(if synchronous {
        IMAGE_POLL_TIMEOUT
    } else {
        Duration::from_secs(120)
    })?;
    let download = download_client()?;
    let mut payload = json!({ "model": model, "prompt": prompt });
    if let Some(size) = input
        .size
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        payload["size"] = Value::String(size.to_string());
    }
    if let Some(quality) = input
        .quality
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        payload["quality"] = Value::String(quality.to_string());
    }
    if let Some(n) = input.n {
        payload["n"] = Value::from(n.clamp(1, 10));
    }

    let submit_url = endpoint(
        &config.base_url,
        if synchronous {
            "v1/images/generations"
        } else {
            "v1/images/generations/tasks"
        },
    );
    let response = client
        .post(&submit_url)
        .bearer_auth(api_key)
        .header("Idempotency-Key", new_id())
        .json(&payload)
        .send()
        .await
        .map_err(|err| AppError::Validation(format!("生图任务提交失败：{}", err.without_url())))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::Validation(
            failure_for_status(status.as_u16(), &body, Some(api_key)).message,
        ));
    }
    let submitted: Value = serde_json::from_str(&body)
        .map_err(|err| AppError::Validation(format!("生图任务响应不是有效 JSON：{err}")))?;

    // 同步接口只解析响应中的图片，不根据意外出现的 id 启动轮询或二次提交。
    if synchronous {
        progress.emit(ImageProgress::new("downloading", "正在读取图片结果…"));
        let images =
            collect_images(&download, config, api_key, &submitted, None, &progress).await?;
        if images.is_empty() {
            return Err(AppError::Validation(
                "同步生图接口未返回图片，请检查供应商的生图接口类型".into(),
            ));
        }
        return Ok(ImageGenerationOutput {
            task_id: None,
            images,
        });
    }

    let task_id = submitted
        .get("id")
        .or_else(|| submitted.get("task_id"))
        .or_else(|| submitted.pointer("/output/task_id"))
        .or_else(|| submitted.pointer("/data/id"))
        .and_then(Value::as_str)
        .map(str::to_string);

    // 有些渠道会同步返回结果，直接使用。
    let sync_status = extract_status(&submitted);
    if status_is_success(sync_status.as_str()) || !extract_image_candidates(&submitted).is_empty() {
        progress.emit(
            ImageProgress::new("downloading", "模型已返回结果，正在下载图片…")
                .with_task_id(task_id.as_deref()),
        );
        let images = collect_images(
            &download,
            config,
            api_key,
            &submitted,
            task_id.as_deref(),
            &progress,
        )
        .await?;
        if !images.is_empty() {
            return Ok(ImageGenerationOutput { task_id, images });
        }
    }

    let Some(task_id) = task_id else {
        return Err(AppError::Validation(
            "生图接口未返回 task id，请检查 Base URL 与模型是否支持异步生图".into(),
        ));
    };

    progress.emit(
        ImageProgress::new("polling", "任务已提交，等待模型生成…").with_task_id(Some(&task_id)),
    );
    let deadline = Instant::now() + IMAGE_POLL_TIMEOUT;
    loop {
        if Instant::now() > deadline {
            return Err(AppError::Validation(format!(
                "生图任务超时（task_id={task_id}），可稍后在控制台查看结果"
            )));
        }
        tokio::time::sleep(IMAGE_POLL_INTERVAL).await;
        let query_url = endpoint(
            &config.base_url,
            &format!("v1/images/generations/tasks/{task_id}"),
        );
        let response = client
            .get(&query_url)
            .bearer_auth(api_key)
            .send()
            .await
            .map_err(|err| {
                AppError::Validation(format!("查询生图任务失败：{}", err.without_url()))
            })?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::Validation(
                failure_for_status(status.as_u16(), &body, Some(api_key)).message,
            ));
        }
        let value: Value = serde_json::from_str(&body)
            .map_err(|err| AppError::Validation(format!("查询生图任务响应无效：{err}")))?;
        let task_status = extract_status(&value);
        if status_is_failure(&task_status) || status_is_canceled(&task_status) {
            let message = extract_error_message(&value)
                .map(|message| diagnostic(&message, Some(api_key)))
                .unwrap_or_else(|| format!("生图任务失败（状态：{task_status}）"));
            return Err(AppError::Validation(message));
        }
        let progress_fraction = extract_progress(&value);
        if status_is_success(&task_status)
            || (task_status.is_empty() && !extract_image_candidates(&value).is_empty())
            || !extract_image_candidates(&value).is_empty()
        {
            progress.emit(
                ImageProgress::new("downloading", "模型已生成图片，正在下载结果…")
                    .with_task_id(Some(&task_id))
                    .with_status(Some(&task_status)),
            );
            let images = collect_images(
                &download,
                config,
                api_key,
                &value,
                Some(&task_id),
                &progress,
            )
            .await?;
            if !images.is_empty() {
                return Ok(ImageGenerationOutput {
                    task_id: Some(task_id),
                    images,
                });
            }
        }
        let mut event = ImageProgress::new(
            "polling",
            image_poll_message(&task_status, progress_fraction),
        )
        .with_task_id(Some(&task_id))
        .with_status(Some(&task_status));
        event.progress = progress_fraction;
        progress.emit(event);
    }
}

async fn collect_images(
    client: &reqwest::Client,
    config: &GatewayConfig,
    api_key: &str,
    value: &Value,
    task_id: Option<&str>,
    progress: &ImageProgressState<'_>,
) -> AppResult<Vec<GeneratedImage>> {
    let candidates = extract_image_candidates(value);
    let candidate_count = candidates.len().max(1);
    let mut images = Vec::new();
    for (index, (url, b64)) in candidates.into_iter().enumerate() {
        if let Some(b64) = b64 {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|err| AppError::Validation(format!("解析生图 Base64 失败：{err}")))?;
            images.push(GeneratedImage {
                bytes,
                content_type: Some("image/png".into()),
                source_url: None,
            });
        } else if let Some(url) = url {
            let absolute = resolve_result_url(config, &url);
            let first = fetch_url_bytes(client, &absolute, None, |received, total| {
                progress.emit(download_progress_event(
                    task_id,
                    index,
                    candidate_count,
                    received,
                    total,
                ));
            })
            .await;
            match first {
                Ok((bytes, content_type)) => images.push(GeneratedImage {
                    bytes,
                    content_type,
                    source_url: Some(absolute),
                }),
                Err(first_error) => {
                    if !same_gateway(config, &absolute) {
                        return Err(AppError::Validation(format!(
                            "下载生成图片失败：{}",
                            first_error.message
                        )));
                    }
                    // 部分渠道需要带 Bearer 访问受保护的结果 URL。
                    let second =
                        fetch_url_bytes(client, &absolute, Some(api_key), |received, total| {
                            progress.emit(download_progress_event(
                                task_id,
                                index,
                                candidate_count,
                                received,
                                total,
                            ));
                        })
                        .await;
                    match second {
                        Ok((bytes, content_type)) => images.push(GeneratedImage {
                            bytes,
                            content_type,
                            source_url: Some(absolute),
                        }),
                        Err(_) => {
                            return Err(AppError::Validation(format!(
                                "下载生成图片失败：{}",
                                first_error.message
                            )));
                        }
                    }
                }
            }
        }
    }
    if images.is_empty()
        && let Some(task_id) = task_id
    {
        for index in 0..4 {
            let url = endpoint(
                &config.base_url,
                &format!("v1/images/generations/tasks/{task_id}/content/{index}"),
            );
            match fetch_url_bytes(client, &url, Some(api_key), |received, total| {
                progress.emit(download_progress_event(
                    Some(task_id),
                    0,
                    1,
                    received,
                    total,
                ));
            })
            .await
            {
                Ok((bytes, content_type)) => images.push(GeneratedImage {
                    bytes,
                    content_type,
                    source_url: Some(url),
                }),
                Err(_) => break,
            }
        }
    }
    Ok(images)
}

// 结果链接可能指向第三方 CDN，只有网关同源地址才能收到该供应商密钥。
fn same_gateway(config: &GatewayConfig, url: &str) -> bool {
    matches!((reqwest::Url::parse(&config.base_url), reqwest::Url::parse(url)),
        (Ok(base), Ok(result)) if base.origin() == result.origin())
}

fn resolve_result_url(config: &GatewayConfig, url: &str) -> String {
    if url.starts_with("http://") || url.starts_with("https://") {
        url.to_string()
    } else if let Some(stripped) = url.strip_prefix('/') {
        endpoint(&config.base_url, stripped)
    } else {
        endpoint(&config.base_url, url)
    }
}

pub fn image_extension(image: &GeneratedImage) -> &'static str {
    guess_image_extension(image.content_type.as_deref(), image.source_url.as_deref())
}

/* ------------------------------ 视频生成适配器 ------------------------------ */

fn is_happywan_style(model: &str, video_api: &str) -> bool {
    match video_api.trim().to_lowercase().as_str() {
        "happywan" => true,
        "seedance" => false,
        _ => model.to_lowercase().starts_with("happywan"),
    }
}

fn video_create_url(config: &GatewayConfig, happywan: bool) -> String {
    if happywan {
        endpoint(
            &config.base_url,
            "api/v1/services/aigc/video-generation/video-synthesis",
        )
    } else {
        endpoint(&config.base_url, "api/v3/contents/generations/tasks")
    }
}

fn video_query_url(
    config: &GatewayConfig,
    happywan: bool,
    task_id: &str,
) -> Result<String, ProviderFailure> {
    if !valid_remote_task_id(task_id) {
        return Err(ProviderFailure::new(
            "input",
            "远端任务 ID 无效，请核对后重试",
        ));
    }
    Ok(if happywan {
        endpoint(&config.base_url, &format!("api/v1/tasks/{task_id}"))
    } else {
        endpoint(
            &config.base_url,
            &format!("api/v3/contents/generations/tasks/{task_id}"),
        )
    })
}

fn video_submit_failure(err: reqwest::Error) -> ProviderFailure {
    if err.is_builder() {
        return ProviderFailure::new(
            "input",
            format!("构建视频提交请求失败：{}", err.without_url()),
        );
    }
    let before_send = err.is_connect();
    let mut failure = network_failure("提交视频任务", err);
    failure.submission_uncertain = !before_send;
    failure
}

fn video_submission_id(value: &Value) -> Option<&str> {
    // 中转站可能同时返回外层请求 ID 和内部任务 ID，优先取明确的任务字段。
    [
        "/task_id",
        "/output/task_id",
        "/data/task_id",
        "/id",
        "/data/id",
    ]
    .into_iter()
    .filter_map(|path| value.pointer(path)?.as_str())
    .map(str::trim)
    .find(|id| !id.is_empty())
}

fn parse_video_submission(
    status: reqwest::StatusCode,
    text: &str,
    api_key: &str,
) -> Result<String, ProviderFailure> {
    let parsed = serde_json::from_str::<Value>(text);
    if !status.is_success() {
        let mut failure = failure_for_status(status.as_u16(), text, Some(api_key));
        // 错误文案仅供诊断。若报错时仍返回了任务标识，先核对再决定是否重发。
        failure.submission_uncertain = parsed.as_ref().ok().and_then(video_submission_id).is_some()
            || !matches!(
                status.as_u16(),
                400 | 401 | 403 | 404 | 405 | 413 | 415 | 422 | 429
            );
        failure.retryable &=
            !failure.submission_uncertain && status == reqwest::StatusCode::TOO_MANY_REQUESTS;
        return Err(failure);
    }
    let value = parsed.map_err(|err| {
        ProviderFailure::new("provider_unknown", format!("视频提交响应无效：{err}"))
    })?;
    video_submission_id(&value)
        .filter(|id| valid_remote_task_id(id))
        .map(str::to_owned)
        .ok_or_else(|| {
            ProviderFailure::new(
                "provider_unknown",
                "视频接口未返回有效的远端任务 ID，请核对受理记录",
            )
        })
}

fn build_video_submit_body(
    model: &str,
    happywan: bool,
    prompt: &str,
    duration_seconds: f64,
    aspect_ratio: &str,
    resolution: &str,
) -> Value {
    let duration = duration_seconds.round().clamp(1.0, 60.0) as i64;
    if happywan {
        let mut parameters = json!({
            "duration": duration,
            "ratio": aspect_ratio,
        });
        if !resolution.trim().is_empty() {
            parameters["resolution"] = Value::String(resolution.trim().to_uppercase());
        }
        json!({
            "model": model,
            "input": { "prompt": prompt },
            "parameters": parameters,
        })
    } else {
        let mut body = json!({
            "model": model,
            "content": [{ "type": "text", "text": prompt }],
            "ratio": aspect_ratio,
            "duration": duration,
        });
        if !resolution.trim().is_empty() {
            body["resolution"] = Value::String(resolution.trim().to_lowercase());
        }
        body
    }
}

#[async_trait]
impl VideoProvider for GatewayProvider {
    fn info(&self) -> ProviderInfo {
        let config = &self.config;
        let video_model = config.video_model.trim();
        let models = if video_model.is_empty() {
            Vec::new()
        } else {
            vec![ModelCapability {
                id: video_model.to_string(),
                label: format!("{video_model}（{}）", self.display_name),
                durations: vec![4.0, 5.0, 8.0, 10.0],
                aspect_ratios: vec![
                    "16:9".into(),
                    "9:16".into(),
                    "1:1".into(),
                    "4:3".into(),
                    "21:9".into(),
                ],
                supports_image_to_video: !is_happywan_style(video_model, &config.video_api),
                supports_references: false,
                price_per_job: None,
            }]
        };
        ProviderInfo {
            id: self.id.clone(),
            display_name: self.display_name.clone(),
            description: "Seedance / HappyWan 兼容视频接口".to_string(),
            models,
            concurrency: VIDEO_CONCURRENCY,
            is_mock: false,
            poll_interval_ms: VIDEO_POLL_INTERVAL_MS,
        }
    }

    fn estimate_cost(&self, _request: &GenerationRequest) -> Option<f64> {
        None
    }

    async fn submit(
        &self,
        _ctx: &ProviderContext,
        request: &GenerationRequest,
    ) -> Result<String, ProviderFailure> {
        let api_key = self.video_key(request)?;
        let prompt = request.prompt.trim();
        if prompt.is_empty() {
            return Err(ProviderFailure::new("input", "提示词不能为空"));
        }
        let model = request.model.trim();
        if model.is_empty() {
            return Err(ProviderFailure::new("input", "视频模型不能为空"));
        }
        let happywan = is_happywan_style(
            model,
            request.params["videoApi"]
                .as_str()
                .unwrap_or(&self.config.video_api),
        );
        let mut body = build_video_submit_body(
            model,
            happywan,
            prompt,
            request.duration_seconds(),
            &request.aspect_ratio(),
            request.params["videoResolution"]
                .as_str()
                .unwrap_or(&self.config.video_resolution),
        );
        if let Some(image) = request.reference_image.clone() {
            if happywan {
                return Err(ProviderFailure::new(
                    "input",
                    "HappyWan 接口暂不支持首帧图片",
                ));
            }
            let url = tauri::async_runtime::spawn_blocking(move || image.data_url())
                .await
                .map_err(|e| ProviderFailure::new("input", format!("读取首帧失败：{e}")))?
                .map_err(|e| ProviderFailure::new("input", e.to_string()))?;
            body["content"].as_array_mut().unwrap().push(json!({
                "type": "image_url", "image_url": { "url": url }, "role": "first_frame"
            }));
        } else if request.params["referenceAssetId"].is_string() {
            return Err(ProviderFailure::new("input", "首帧图片无法加载"));
        }
        // 创建请求的每次尝试都由队列记录并决定是否重发。
        let client = http_client_builder(Duration::from_secs(60))
            .retry(reqwest::retry::never())
            .build()
            .map_err(|err| {
                ProviderFailure::new("input", format!("HTTP 客户端初始化失败：{err}"))
            })?;
        let url = video_create_url(&self.config, happywan);
        let mut builder = client
            .post(&url)
            .bearer_auth(api_key)
            .header("Content-Type", "application/json");
        if happywan {
            builder = builder.header("X-DashScope-Async", "enable");
        }
        let response = builder
            .json(&body)
            .send()
            .await
            .map_err(video_submit_failure)?;
        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|err| network_failure("读取视频提交响应", err))?;
        parse_video_submission(status, &text, api_key)
    }

    async fn poll(
        &self,
        _ctx: &ProviderContext,
        remote_id: &str,
        request: &GenerationRequest,
    ) -> Result<PollResult, ProviderFailure> {
        let api_key = self.video_key(request)?;
        let happywan = is_happywan_style(
            &request.model,
            request.params["videoApi"]
                .as_str()
                .unwrap_or(&self.config.video_api),
        );
        let client = http_client(Duration::from_secs(30))
            .map_err(|err| ProviderFailure::new("provider_unknown", err.to_string()))?;
        let url = video_query_url(&self.config, happywan, remote_id)?;
        let response = client
            .get(&url)
            .bearer_auth(api_key)
            .send()
            .await
            .map_err(|err| network_failure("查询视频任务", err))?;
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(failure_for_status(status.as_u16(), &text, Some(api_key)));
        }
        let value: Value = serde_json::from_str(&text).map_err(|err| {
            ProviderFailure::new("provider_unknown", format!("视频查询响应无效：{err}"))
        })?;
        let task_status = extract_status(&value);
        let progress = extract_progress(&value).unwrap_or(0.0);
        if status_is_failure(&task_status) {
            let message = extract_error_message(&value)
                .map(|message| diagnostic(&message, Some(api_key)))
                .unwrap_or_else(|| format!("视频任务失败（状态：{task_status}）"));
            let error_type = if message.to_lowercase().contains("quota") {
                "quota"
            } else if message.to_lowercase().contains("content")
                || message.to_lowercase().contains("审核")
            {
                "input"
            } else {
                "provider_unknown"
            };
            return Ok(PollResult::Failed {
                error_type: error_type.to_string(),
                message,
            });
        }
        if status_is_canceled(&task_status) {
            return Ok(PollResult::Canceled);
        }
        if status_is_success(&task_status)
            || (extract_video_url(&value).is_some() && task_status.is_empty())
        {
            return Ok(PollResult::Succeeded);
        }
        Ok(PollResult::Running {
            progress: progress.clamp(0.02, 0.95),
        })
    }

    async fn cancel(
        &self,
        _ctx: &ProviderContext,
        _remote_id: &str,
    ) -> Result<(), ProviderFailure> {
        // Tokon 文档未提供取消接口；本地停止跟踪，远端任务按平台规则结算。
        Ok(())
    }

    async fn download(
        &self,
        _ctx: &ProviderContext,
        remote_id: &str,
        request: &GenerationRequest,
        output_path: &Path,
    ) -> Result<(), ProviderFailure> {
        let api_key = self.video_key(request)?;
        let happywan = is_happywan_style(
            &request.model,
            request.params["videoApi"]
                .as_str()
                .unwrap_or(&self.config.video_api),
        );
        let client = http_client(Duration::from_secs(30))
            .map_err(|err| ProviderFailure::new("provider_unknown", err.to_string()))?;
        let download = download_client()
            .map_err(|err| ProviderFailure::new("provider_unknown", err.to_string()))?;

        if let Some(parent) = output_path.parent() {
            std::fs::create_dir_all(parent).map_err(|err| {
                ProviderFailure::new("provider_unknown", format!("创建输出目录失败：{err}"))
            })?;
        }

        // 1) 查询任务结果，优先使用平台返回的直接视频链接。
        let query_url = video_query_url(&self.config, happywan, remote_id)?;
        if let Ok(response) = client.get(&query_url).bearer_auth(api_key).send().await {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            if status.is_success()
                && let Ok(value) = serde_json::from_str::<Value>(&text)
                && let Some(video_url) = extract_video_url(&value)
            {
                let absolute = resolve_result_url(&self.config, &video_url);
                let bytes = match fetch_url_bytes(&download, &absolute, None, |_, _| {}).await {
                    Ok((bytes, _)) => Some(bytes),
                    Err(_) if !same_gateway(&self.config, &absolute) => None,
                    Err(_) => {
                        match fetch_url_bytes(&download, &absolute, Some(api_key), |_, _| {}).await
                        {
                            Ok((bytes, _)) => Some(bytes),
                            Err(_) => None,
                        }
                    }
                };
                if let Some(bytes) = bytes {
                    std::fs::write(output_path, bytes).map_err(|err| {
                        ProviderFailure::new("provider_unknown", format!("写入视频文件失败：{err}"))
                    })?;
                    return Ok(());
                }
            }
        }

        // 2) 兜底：文档提供的下载接口 GET /v1/videos/{task_id}/content。
        let download_url = endpoint(
            &self.config.base_url,
            &format!("v1/videos/{remote_id}/content"),
        );
        let (bytes, content_type) =
            fetch_url_bytes(&download, &download_url, Some(api_key), |_, _| {})
                .await
                .map_err(|err| {
                    ProviderFailure::new("network", format!("下载视频失败：{}", err.message))
                })?;
        if content_type
            .as_deref()
            .is_some_and(|value| value.to_lowercase().contains("json"))
        {
            // 有些渠道返回 JSON（内含视频 URL），再下载一次。
            if let Ok(value) = serde_json::from_slice::<Value>(&bytes)
                && let Some(video_url) = extract_video_url(&value)
            {
                let absolute = resolve_result_url(&self.config, &video_url);
                let (video_bytes, _) = fetch_url_bytes(
                    &download,
                    &absolute,
                    same_gateway(&self.config, &absolute).then_some(api_key),
                    |_, _| {},
                )
                .await?;
                std::fs::write(output_path, video_bytes).map_err(|err| {
                    ProviderFailure::new("provider_unknown", format!("写入视频文件失败：{err}"))
                })?;
                return Ok(());
            }
            return Err(ProviderFailure::new(
                "provider_unknown",
                "视频下载接口返回了非预期 JSON",
            ));
        }
        std::fs::write(output_path, &bytes).map_err(|err| {
            ProviderFailure::new("provider_unknown", format!("写入视频文件失败：{err}"))
        })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_base_urls() {
        assert_eq!(
            normalize_base_url("https://tokon.tech/").unwrap(),
            "https://tokon.tech"
        );
        assert_eq!(
            normalize_base_url("https://tokon.tech/v1/").unwrap(),
            "https://tokon.tech"
        );
        assert_eq!(
            normalize_base_url(" https://relay.example.com/api/v1 ").unwrap(),
            "https://relay.example.com/api"
        );
        assert!(normalize_base_url("").is_err());
        assert!(normalize_base_url("ftp://example.com").is_err());
        assert!(normalize_base_url("not a url").is_err());
        assert!(normalize_base_url("https://name:secret@example.org").is_err());
        assert!(normalize_base_url("https://example.org?key=private").is_err());
    }

    #[test]
    fn credentials_are_scoped_and_errors_redacted() {
        let config = GatewayConfig::default();
        assert!(same_gateway(&config, "https://tokon.tech:443/path"));
        assert!(!same_gateway(
            &config,
            "https://tokon.tech.example.org/path"
        ));
        assert!(!same_gateway(&config, "http://tokon.tech/path"));
        assert!(!same_gateway(&config, "https://tokon.tech:444/path"));
        let err = failure_for_status(
            400,
            r#"{"error":{"message":"Request with secret-token failed"}}"#,
            Some("secret-token"),
        );
        assert!(!err.message.contains("secret-token"));
        assert!(!diagnostic("https://example.org/artifact?key=secret", None).contains("secret"));
    }

    #[test]
    fn classifies_models() {
        assert_eq!(classify_model("gpt-5.4-mini"), "text-openai");
        assert_eq!(classify_model("claude-sonnet-4-5"), "text-anthropic");
        assert_eq!(classify_model("gpt-image-2"), "image");
        assert_eq!(classify_model("doubao-seedance-2.0"), "video");
        assert_eq!(classify_model("happywan-prime"), "video");
        assert_eq!(classify_model("seedream-4"), "image");
    }

    #[test]
    fn parses_task_status_and_results() {
        let running = json!({ "id": "task_1", "status": "running", "progress": "42" });
        assert_eq!(extract_status(&running), "running");
        assert!((extract_progress(&running).unwrap() - 0.42).abs() < 1e-6);

        let seedance_done = json!({
            "id": "task_1",
            "status": "succeeded",
            "content": { "video_url": "https://cdn.example.com/a.mp4" }
        });
        assert!(status_is_success(&extract_status(&seedance_done)));
        assert_eq!(
            extract_video_url(&seedance_done).as_deref(),
            Some("https://cdn.example.com/a.mp4")
        );

        let happywan_pending = json!({
            "output": { "task_id": "hw-1", "task_status": "PENDING" }
        });
        assert_eq!(extract_status(&happywan_pending), "pending");
        assert!(!status_is_success(&extract_status(&happywan_pending)));

        let happywan_done = json!({
            "output": { "task_status": "SUCCEEDED", "video_url": "https://cdn.example.com/hw.mp4" }
        });
        assert!(status_is_success(&extract_status(&happywan_done)));
        assert_eq!(
            extract_video_url(&happywan_done).as_deref(),
            Some("https://cdn.example.com/hw.mp4")
        );
    }

    #[test]
    fn video_submission_before_send_distinguishes_invalid_and_unreachable() {
        tauri::async_runtime::block_on(async {
            let client = http_client_builder(Duration::from_secs(2))
                .no_proxy()
                .build()
                .unwrap();
            let invalid = client.post("invalid").send().await.unwrap_err();
            let invalid = video_submit_failure(invalid);
            assert!(!invalid.retryable && !invalid.submission_uncertain);

            // 回环地址的保留端口无法建立连接，POST 一定尚未送达。
            let unreachable = client.post("http://127.0.0.1:0").send().await.unwrap_err();
            let unreachable = video_submit_failure(unreachable);
            assert!(unreachable.retryable && !unreachable.submission_uncertain);
        });
    }

    #[test]
    fn video_submission_requires_unambiguous_rejection_before_retry() {
        use reqwest::StatusCode;

        let failure = |status, body| parse_video_submission(status, body, "test-key").unwrap_err();
        let limited = failure(StatusCode::TOO_MANY_REQUESTS, "");
        assert!(limited.retryable && !limited.submission_uncertain);
        let conflict = failure(StatusCode::TOO_MANY_REQUESTS, r#"{"task_id":"task-1"}"#);
        assert!(conflict.submission_uncertain && !conflict.retryable);
        let invalid = failure(StatusCode::BAD_REQUEST, "");
        assert!(!invalid.retryable && !invalid.submission_uncertain);

        // 代理可能在上游已接单后才报错，错误文案不能作为未接单的依据。
        for status in [
            StatusCode::TEMPORARY_REDIRECT,
            StatusCode::REQUEST_TIMEOUT,
            StatusCode::CONFLICT,
            StatusCode::INTERNAL_SERVER_ERROR,
            StatusCode::BAD_GATEWAY,
            StatusCode::GATEWAY_TIMEOUT,
        ] {
            let error = failure(status, r#"{"message":"rate limit"}"#);
            assert!(error.submission_uncertain, "{status}");
        }
        assert!(ProviderFailure::new("network", "提交超时").submission_uncertain);
    }

    #[test]
    fn video_task_id_is_a_single_path_segment() {
        let config = GatewayConfig::default();
        for id in [
            "", ".", "..", "a/b", "a%2fb", "x?query", "x#part", "x y", "x\ny",
        ] {
            assert!(video_query_url(&config, false, id).is_err(), "{id}");
            assert!(video_query_url(&config, true, id).is_err(), "{id}");
            let body = json!({"id":id}).to_string();
            let err = parse_video_submission(reqwest::StatusCode::OK, &body, "key").unwrap_err();
            assert!(err.submission_uncertain);
        }
        assert!(valid_remote_task_id(&"a".repeat(512)));
        assert!(!valid_remote_task_id(&"a".repeat(513)));
        assert_eq!(
            video_query_url(&config, true, "id-A:1~2.3_4").unwrap(),
            "https://tokon.tech/api/v1/tasks/id-A:1~2.3_4"
        );
    }

    #[test]
    fn successful_video_submission_needs_a_usable_id() {
        use reqwest::StatusCode;

        for body in ["", "{", "{}", r#"{"id":" "}"#, r#"{"id":null}"#] {
            let error = parse_video_submission(StatusCode::OK, body, "test-key").unwrap_err();
            assert!(error.submission_uncertain, "{body}");
        }
        for body in [
            r#"{"id":"task-1"}"#,
            r#"{"id":null,"output":{"task_id":"task-1"}}"#,
            r#"{"id":"request-id","output":{"task_id":"task-1"}}"#,
            r#"{"id":" ","data":{"id":" task-1 "}}"#,
        ] {
            let id = parse_video_submission(StatusCode::ACCEPTED, body, "test-key").unwrap();
            assert_eq!(id, "task-1");
        }
    }

    #[test]
    fn builds_video_submit_bodies() {
        let seedance = build_video_submit_body(
            "doubao-seedance-2.0",
            false,
            "一只猫在草地上奔跑",
            5.0,
            "16:9",
            "720p",
        );
        assert_eq!(seedance["model"], "doubao-seedance-2.0");
        assert_eq!(seedance["content"][0]["type"], "text");
        assert_eq!(seedance["content"][0]["text"], "一只猫在草地上奔跑");
        assert_eq!(seedance["ratio"], "16:9");
        assert_eq!(seedance["duration"], 5);
        assert_eq!(seedance["resolution"], "720p");

        let happywan = build_video_submit_body("happywan", true, "夜幕降临", 8.0, "9:16", "720p");
        assert_eq!(happywan["input"]["prompt"], "夜幕降临");
        assert_eq!(happywan["parameters"]["duration"], 8);
        assert_eq!(happywan["parameters"]["ratio"], "9:16");
        assert_eq!(happywan["parameters"]["resolution"], "720P");
        assert!(is_happywan_style("happywan-prime", "auto"));
        assert!(!is_happywan_style("doubao-seedance-2.0", "auto"));
        assert!(is_happywan_style("anything", "happywan"));
    }

    #[test]
    fn extracts_text_and_image_responses() {
        let openai = json!({
            "choices": [{ "message": { "role": "assistant", "content": "你好" } }]
        });
        assert_eq!(extract_openai_text(&openai).as_deref(), Some("你好"));

        let openai_parts = json!({
            "choices": [{ "message": { "content": [{ "type": "text", "text": "你" }, { "type": "text", "text": "好" }] } }]
        });
        assert_eq!(extract_openai_text(&openai_parts).as_deref(), Some("你好"));

        let anthropic = json!({
            "content": [{ "type": "text", "text": "Claude 回复" }]
        });
        assert_eq!(
            extract_anthropic_text(&anthropic).as_deref(),
            Some("Claude 回复")
        );

        let images = json!({
            "data": [
                { "url": "https://cdn.example.com/1.png" },
                { "b64_json": "aGVsbG8=" }
            ]
        });
        let candidates = extract_image_candidates(&images);
        assert_eq!(candidates.len(), 2);
        assert_eq!(
            candidates[0].0.as_deref(),
            Some("https://cdn.example.com/1.png")
        );
        assert_eq!(candidates[1].1.as_deref(), Some("aGVsbG8="));

        assert_eq!(guess_image_extension(Some("image/jpeg"), None), "jpg");
        assert_eq!(
            guess_image_extension(None, Some("https://x.test/a.webp?sig=1")),
            "webp"
        );
    }

    #[test]
    fn serializes_image_progress_events() {
        let event = ImageProgress::new("downloading", "正在下载生成结果…")
            .with_task_id(Some("task_1"))
            .with_status(Some("succeeded"));
        let value = serde_json::to_value(&event).unwrap();
        assert_eq!(value["stage"], "downloading");
        assert_eq!(value["message"], "正在下载生成结果…");
        assert_eq!(value["taskId"], "task_1");
        assert_eq!(value["status"], "succeeded");
        assert_eq!(value["elapsedMs"], 0);
        assert!(value.get("progress").is_none());
        assert!(value.get("percent").is_none());

        let empty_status = ImageProgress::new("polling", "等待中").with_status(Some("  "));
        assert!(empty_status.status.is_none());
    }

    #[test]
    fn formats_image_poll_and_download_progress() {
        assert_eq!(
            image_poll_message("queued", None),
            "任务已提交，等待模型开始生成…"
        );
        assert_eq!(image_poll_message("running", Some(0.42)), "模型生成中… 42%");
        assert_eq!(image_poll_message("running", None), "模型生成中…");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(2048), "2 KB");
        assert_eq!(format_bytes(5 * 1024 * 1024), "5.0 MB");

        let event =
            download_progress_event(Some("task_1"), 0, 2, 1024 * 1024, Some(4 * 1024 * 1024));
        assert_eq!(event.stage, "downloading");
        assert_eq!(event.percent, Some(25.0));
        assert_eq!(event.downloaded_bytes, Some(1024 * 1024));
        assert_eq!(event.total_bytes, Some(4 * 1024 * 1024));
        assert!(event.message.contains("第 1/2 张"), "{}", event.message);
        assert!(event.message.contains("25%"), "{}", event.message);

        let unknown_total = download_progress_event(None, 0, 1, 2048, None);
        assert_eq!(unknown_total.percent, None);
        assert!(
            unknown_total.message.contains("2 KB"),
            "{}",
            unknown_total.message
        );
    }
}
