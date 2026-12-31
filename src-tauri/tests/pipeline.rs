use std::path::Path;
use std::sync::Arc;

use motion_rust_lib::assets::service as assets_service;
use motion_rust_lib::batch::model::ShotsBatchInput;
use motion_rust_lib::batch::service as batch_service;
use motion_rust_lib::media::ffmpeg;
use motion_rust_lib::project::model::CreateProjectInput;
use motion_rust_lib::project::service as project_service;
use motion_rust_lib::queue::service::QueueService;
use motion_rust_lib::storage::db::Db;
use motion_rust_lib::storyboard::model::ShotInput;
use motion_rust_lib::storyboard::service as storyboard_service;
use motion_rust_lib::timeline::model::{
    ExportOptions, TimelineClip, TimelineSaveInput, TimelineSettings,
};
use motion_rust_lib::timeline::service as timeline_service;

/// 端到端链路：分镜 → 批次 → 持久队列（Mock 服务商）→ 自动注册素材 → 时间线 → FFmpeg 导出。
/// 需要本机 FFmpeg；缺失时跳过。
#[test]
fn storyboard_to_batch_to_queue_to_timeline_export() {
    motion_rust_lib::providers::registry::register_mock_for_tests();
    if !ffmpeg::ffmpeg_available() || !ffmpeg::ffprobe_available() {
        eprintln!("跳过：本机没有 FFmpeg / ffprobe");
        return;
    }

    let temp = std::env::temp_dir().join(format!("motion-rust-pipeline-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp).unwrap();
    let db = Db::open_in_memory().unwrap();

    // 1. 项目 + 分镜
    let project = db
        .with_conn(|conn| {
            project_service::create(
                conn,
                &temp,
                CreateProjectInput {
                    name: "全流程测试".into(),
                    aspect_ratio: "16:9".into(),
                },
            )
        })
        .unwrap();
    let project_id = project.id.clone();

    let shot = db
        .with_conn(|conn| {
            storyboard_service::create_shot(
                conn,
                &project_id,
                ShotInput {
                    scene_id: None,
                    title: "镜头 1".into(),
                    prompt: "夜晚霓虹街道，镜头缓慢推进".into(),
                    negative_prompt: String::new(),
                    duration_seconds: 3.0,
                    aspect_ratio: "16:9".into(),
                    model: "mock-video-v1".into(),
                    status: None,
                    order_index: None,
                },
            )
        })
        .unwrap();

    // 2. 从分镜创建批次
    let detail = db
        .with_conn(|conn| {
            batch_service::create_from_shots(
                conn,
                &project_id,
                ShotsBatchInput {
                    name: "全流程批次".into(),
                    shot_ids: vec![shot.id.clone()],
                    provider_id: Some("mock".into()),
                    model: Some("mock-video-v1".into()),
                    max_jobs: None,
                    cost_limit: None,
                },
            )
        })
        .unwrap();
    assert_eq!(detail.jobs.len(), 1);
    let job_id = detail.jobs[0].id.clone();

    // 3. 调度器：派发 → 模拟完成 → 下载并登记素材
    let queue = Arc::new(QueueService::new(db.clone(), Arc::new(|_, _| {})));
    tauri::async_runtime::block_on(async {
        queue.tick().await.unwrap();
        let deadine = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let running = loop {
            let job = db
                .with_conn(|conn| motion_rust_lib::queue::repository::get_job(conn, &job_id))
                .unwrap();
            if job.status == "running" {
                break job;
            }
            assert!(
                std::time::Instant::now() < deadine,
                "等待任务进入 running 超时：{}",
                job.status
            );
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        };
        // 把远端提交时间拨到过去，让 Mock 服务商立即返回成功，并清掉轮询间隔
        let remote_id = running.remote_task_id.clone().unwrap();
        let suffix = remote_id.rsplit(':').next().unwrap_or("x").to_string();
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE generation_jobs SET remote_task_id = ?2, next_poll_at = NULL WHERE id = ?1",
                rusqlite::params![job_id, format!("mock:0:{suffix}")],
            )?;
            Ok(())
        })
        .unwrap();
        queue.tick().await.unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let job = db
                .with_conn(|conn| motion_rust_lib::queue::repository::get_job(conn, &job_id))
                .unwrap();
            if job.status != "running" && job.status != "downloading" && job.status != "submitting"
            {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "等待任务完成超时：{}",
                job.status
            );
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    });

    let finished = db
        .with_conn(|conn| motion_rust_lib::queue::repository::get_job(conn, &job_id))
        .unwrap();
    assert_eq!(
        finished.status, "succeeded",
        "错误：{:?}",
        finished.error_message
    );
    assert!(finished.output_asset_id.is_some());

    let updated_shot = db
        .with_conn(|conn| motion_rust_lib::storyboard::repository::get_shot(conn, &shot.id))
        .unwrap();
    assert_eq!(updated_shot.status, "done");
    assert!(updated_shot.output_asset_id.is_some());

    // 4. 素材库自动出现生成结果
    let assets = db
        .with_conn(|conn| assets_service::list(conn, &project_id))
        .unwrap();
    assert_eq!(assets.len(), 1);
    let asset = &assets[0];
    assert_eq!(asset.source, "generated");
    assert!(asset.media_info.duration > 2.0);
    assert!(Path::new(&asset.absolute_path).is_file());

    // 5. 时间线：把素材加入视频轨
    let clip = TimelineClip {
        id: "clip-1".into(),
        project_id: project_id.clone(),
        asset_id: Some(asset.id.clone()),
        track: "video".into(),
        start_time: 0.0,
        duration: 2.0,
        trim_start: 0.0,
        transition: "fade".into(),
        transition_duration: 0.3,
        volume_keyframes: vec![],
        opacity_keyframes: vec![],
        transform: Default::default(),
        text_content: None,
        label: asset.name.clone(),
        order_index: 0,
        asset_name: None,
        asset_kind: None,
        asset_relative_path: None,
        asset_absolute_path: None,
        asset_duration: None,
    };
    db.with_conn(|conn| {
        timeline_service::save(
            conn,
            &project_id,
            TimelineSaveInput {
                settings: TimelineSettings {
                    width: 640,
                    height: 360,
                    fps: 24.0,
                },
                clips: vec![clip],
            },
        )
    })
    .unwrap();

    // 6. FFmpeg 导出
    let plan = db
        .with_conn(|conn| {
            timeline_service::prepare_export(
                conn,
                &project_id,
                ExportOptions {
                    name: "全流程成片".into(),
                    width: Some(640),
                    height: Some(360),
                    fps: Some(24.0),
                },
            )
        })
        .unwrap();
    let run_result = timeline_service::run_export_plan(&plan, &|_, _| {});
    let record = db
        .with_conn(|conn| timeline_service::finish_export(conn, &plan, run_result))
        .unwrap();
    assert_eq!(record.status, "succeeded");
    assert!(Path::new(&record.absolute_path).is_file());
    let probed = ffmpeg::probe_file(Path::new(&record.absolute_path)).unwrap();
    assert!(
        probed.duration > 1.5,
        "导出时长应约 2 秒，实际 {}",
        probed.duration
    );
    assert!(probed.has_audio);

    // 7. 导出文件登记为素材
    let assets_after = db
        .with_conn(|conn| assets_service::list(conn, &project_id))
        .unwrap();
    assert!(assets_after.iter().any(|item| item.source == "export"));

    let _ = std::fs::remove_dir_all(&temp);
}
