use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use motion_rust_lib::assets::service as assets;
use motion_rust_lib::media::ffmpeg;
use motion_rust_lib::project::{model::CreateProjectInput, service as projects};
use motion_rust_lib::providers::{
    GenerationRequest, PollResult, ProviderContext, ProviderFailure, ProviderInfo, VideoProvider,
    mock::MockProvider, registry,
};
use motion_rust_lib::queue::{
    model::{Job, NewJob},
    repository,
    service::QueueService,
};
use motion_rust_lib::storage::db::Db;
use motion_rust_lib::util::new_id;

struct InterruptedDownload {
    sample: PathBuf,
    submissions: AtomicUsize,
    polls: AtomicUsize,
    downloads: AtomicUsize,
}

#[async_trait]
impl VideoProvider for InterruptedDownload {
    fn info(&self) -> ProviderInfo {
        MockProvider.info()
    }
    fn estimate_cost(&self, _: &GenerationRequest) -> Option<f64> {
        Some(0.0)
    }
    async fn submit(
        &self,
        _: &ProviderContext,
        _: &GenerationRequest,
    ) -> Result<String, ProviderFailure> {
        self.submissions.fetch_add(1, Ordering::SeqCst);
        Ok("accepted".into())
    }
    async fn poll(
        &self,
        _: &ProviderContext,
        remote: &str,
        _: &GenerationRequest,
    ) -> Result<PollResult, ProviderFailure> {
        assert_eq!(remote, "accepted");
        self.polls.fetch_add(1, Ordering::SeqCst);
        Ok(PollResult::Succeeded)
    }
    async fn cancel(&self, _: &ProviderContext, _: &str) -> Result<(), ProviderFailure> {
        Ok(())
    }
    async fn download(
        &self,
        _: &ProviderContext,
        remote: &str,
        _: &GenerationRequest,
        output: &Path,
    ) -> Result<(), ProviderFailure> {
        assert_eq!(remote, "accepted");
        if self.downloads.fetch_add(1, Ordering::SeqCst) == 0 {
            std::fs::write(output, b"incomplete").unwrap();
            return Err(ProviderFailure::new("storage", "磁盘空间不足"));
        }
        std::fs::copy(&self.sample, output).unwrap();
        Ok(())
    }
}

async fn drive(queue: &Arc<QueueService>, id: &str) -> Job {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        queue.tick().await.unwrap();
        let job = queue.job_detail(id.to_owned()).await.unwrap().job;
        if matches!(job.status.as_str(), "succeeded" | "failed" | "unknown") {
            return job;
        }
        assert!(Instant::now() < deadline, "队列未完成：{job:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[test]
fn restart_registers_the_download_once_without_contacting_the_provider() {
    if !ffmpeg::ffmpeg_available() || !ffmpeg::ffprobe_available() {
        eprintln!("跳过：此测试需要 FFmpeg 和 ffprobe");
        return;
    }
    let temp = std::env::temp_dir().join(new_id());
    let sample = temp.join("source.mp4");
    ffmpeg::generate_sample_clip(&sample, 0.5, "16:9").unwrap();
    let provider = Arc::new(InterruptedDownload {
        sample,
        submissions: AtomicUsize::new(0),
        polls: AtomicUsize::new(0),
        downloads: AtomicUsize::new(0),
    });
    let provider_id = new_id();
    registry::register_test_provider(&provider_id, provider.clone());
    let db_path = temp.join("queue.db");
    let job_id = new_id();
    let db = Db::open(&db_path).unwrap();
    let project = db
        .with_conn(|conn| {
            let project = projects::create(
                conn,
                &temp,
                CreateProjectInput {
                    name: "下载恢复".into(),
                    aspect_ratio: "16:9".into(),
                },
            )?;
            repository::insert_job(
                conn,
                &NewJob {
                    id: job_id.clone(),
                    project_id: project.id.clone(),
                    batch_id: None,
                    shot_id: None,
                    canvas_node_id: None,
                    provider_id,
                    model: "mock-video-v1".into(),
                    prompt: "风景".into(),
                    negative_prompt: String::new(),
                    params: serde_json::json!({}),
                },
            )?;
            // 在素材、任务回填所在事务中，模拟插入素材之后的故障。重新打开数据库后触发器消失。
            conn.execute_batch(
                "CREATE TEMP TRIGGER fail_registration BEFORE UPDATE OF status ON generation_jobs
             WHEN NEW.status = 'succeeded' BEGIN SELECT RAISE(ABORT, 'registration failed'); END;",
            )?;
            Ok(project)
        })
        .unwrap();
    let relative = format!("assets/generated/{job_id}.mp4");
    let path = Path::new(&project.root_dir).join(&relative);
    tauri::async_runtime::block_on(async {
        let queue = Arc::new(QueueService::new(db.clone(), Arc::new(|_, _| {})));
        let interrupted = drive(&queue, &job_id).await;
        assert_eq!(interrupted.status, "failed");
        assert_eq!(interrupted.remote_task_id.as_deref(), Some("accepted"));
        assert!(!path.exists() && !path.with_extension("part.mp4").exists());
        assert_eq!(
            queue.retry_job(job_id.clone()).await.unwrap().status,
            "running"
        );
        let unregistered = drive(&queue, &job_id).await;
        assert_eq!(unregistered.status, "failed");
        assert!(
            unregistered
                .error_message
                .unwrap()
                .contains("registration failed")
        );
        assert_eq!(unregistered.output_path.as_ref(), Some(&relative));
        assert!(path.is_file());
        assert!(
            db.with_conn(|conn| assets::list(conn, &project.id))
                .unwrap()
                .is_empty()
        );
    });
    drop(db);
    {
        let db = Db::open(&db_path).unwrap();
        let queue = Arc::new(QueueService::new(db.clone(), Arc::new(|_, _| {})));
        tauri::async_runtime::block_on(async {
            queue.recover().await.unwrap();
            assert_eq!(
                queue.retry_job(job_id.clone()).await.unwrap().status,
                "downloading"
            );
            let done = drive(&queue, &job_id).await;
            assert_eq!(done.status, "succeeded", "{:?}", done.error_message);
            assert!(queue.retry_job(job_id.clone()).await.is_err());
            queue.tick().await.unwrap();
            let assets = db
                .with_conn(|conn| assets::list(conn, &project.id))
                .unwrap();
            assert_eq!(assets.len(), 1);
            assert_eq!(done.output_asset_id.as_ref(), Some(&assets[0].id));
            let attempts = queue.job_detail(job_id).await.unwrap().attempts;
            assert_eq!(attempts.len(), 3);
            assert!(
                attempts
                    .iter()
                    .all(|a| a.provider_job_id.as_deref() == Some("accepted"))
            );
            assert_eq!(attempts[1].output_path.as_ref(), Some(&relative));
        });
    }
    assert_eq!(provider.submissions.load(Ordering::SeqCst), 1);
    assert_eq!(provider.polls.load(Ordering::SeqCst), 2);
    assert_eq!(provider.downloads.load(Ordering::SeqCst), 2);
    std::fs::remove_dir_all(temp).unwrap();
}
