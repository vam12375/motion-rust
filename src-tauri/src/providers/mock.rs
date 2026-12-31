use std::path::Path;

use async_trait::async_trait;

use crate::error::AppResult;
use crate::media::ffmpeg;
use crate::providers::types::{
    GenerationRequest, ModelCapability, PollResult, ProviderContext, ProviderFailure, ProviderInfo,
    VideoProvider,
};
use crate::util::{new_id, now_millis};

/// 演示用视频服务商：不访问网络，用 FFmpeg 测试源渲染真实可播放的 MP4。
/// 用于在未配置任何 API Key 的情况下完整跑通 批次 → 队列 → 任务 → 素材 → 时间线 → 导出。
pub struct MockProvider;

const SIMULATED_DURATION_MS: i64 = 3200;

#[async_trait]
impl VideoProvider for MockProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: "mock".into(),
            display_name: "本地演示 (Mock)".into(),
            description: "离线演示服务商：模拟异步生成流程，并用本机 FFmpeg 生成真实测试视频片段。"
                .into(),
            models: vec![ModelCapability {
                id: "mock-video-v1".into(),
                label: "Mock Video v1（演示）".into(),
                durations: vec![3.0, 5.0, 8.0, 10.0],
                aspect_ratios: vec![
                    "16:9".into(),
                    "9:16".into(),
                    "1:1".into(),
                    "4:3".into(),
                    "21:9".into(),
                ],
                supports_image_to_video: true,
                supports_references: true,
                price_per_job: Some(0.0),
            }],
            concurrency: 2,
            is_mock: true,
            poll_interval_ms: 500,
        }
    }

    fn estimate_cost(&self, _request: &GenerationRequest) -> Option<f64> {
        Some(0.0)
    }

    async fn submit(
        &self,
        _ctx: &ProviderContext,
        request: &GenerationRequest,
    ) -> Result<String, ProviderFailure> {
        if request.prompt.trim().is_empty() {
            return Err(ProviderFailure::new("input", "提示词不能为空"));
        }
        let info = self.info();
        let model = info
            .models
            .iter()
            .find(|model| model.id == request.model)
            .ok_or_else(|| ProviderFailure::new("input", format!("未知模型：{}", request.model)))?;
        let duration = request.duration_seconds();
        if !(1.0..=60.0).contains(&duration) {
            return Err(ProviderFailure::new("input", "时长需在 1–60 秒之间"));
        }
        let ratio = request.aspect_ratio();
        if !model.aspect_ratios.iter().any(|item| item == &ratio) {
            return Err(ProviderFailure::new(
                "input",
                format!("不支持的画幅：{ratio}"),
            ));
        }
        Ok(format!("mock:{}:{}", now_millis(), new_id()))
    }

    async fn poll(
        &self,
        _ctx: &ProviderContext,
        remote_id: &str,
        _request: &GenerationRequest,
    ) -> Result<PollResult, ProviderFailure> {
        let started_ms = remote_id
            .split(':')
            .nth(1)
            .and_then(|part| part.parse::<i64>().ok())
            .ok_or_else(|| ProviderFailure::new("provider_unknown", "无效的远端任务标识"))?;
        let elapsed = (now_millis() - started_ms).max(0);
        if elapsed >= SIMULATED_DURATION_MS {
            Ok(PollResult::Succeeded)
        } else {
            let progress = (elapsed as f64 / SIMULATED_DURATION_MS as f64).clamp(0.02, 0.95);
            Ok(PollResult::Running { progress })
        }
    }

    async fn cancel(
        &self,
        _ctx: &ProviderContext,
        _remote_id: &str,
    ) -> Result<(), ProviderFailure> {
        Ok(())
    }

    async fn download(
        &self,
        _ctx: &ProviderContext,
        _remote_id: &str,
        request: &GenerationRequest,
        output_path: &Path,
    ) -> Result<(), ProviderFailure> {
        let output = output_path.to_path_buf();
        let duration = request.duration_seconds();
        let ratio = request.aspect_ratio();
        let result = tauri::async_runtime::spawn_blocking(move || -> AppResult<()> {
            ffmpeg::generate_sample_clip(&output, duration, &ratio)
        })
        .await
        .map_err(|err| ProviderFailure::new("provider_unknown", format!("渲染任务失败：{err}")))?;

        result.map_err(|err| ProviderFailure::new("provider_unknown", err.to_string()))
    }
}
