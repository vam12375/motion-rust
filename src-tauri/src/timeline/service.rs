use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::json;

use crate::assets::repository as assets_repo;
use crate::assets::service as assets_service;
use crate::error::{AppError, AppResult};
use crate::media::{ffmpeg, text_overlay};
use crate::timeline::model::{
    ExportOptions, ExportRecord, Keyframe, TimelineClip, TimelineLoad, TimelineSaveInput,
    TimelineSettings, VideoTransform,
};
use crate::timeline::render::{render_parts, volume_filter};
use crate::timeline::repository;
use crate::util::{new_id, project_root, resolve_relative, sanitize_filename};

const TRACKS: &[&str] = &["video", "audio", "text"];
const TRANSITIONS: &[&str] = &["none", "fade", "fadeOut"];
const VIDEO_TRANSITIONS: &[&str] = &["slideLeft", "slideRight", "rise", "zoomIn"];
pub(super) const VIDEO_LAYERS: usize = 4;

fn validate_settings(settings: &TimelineSettings) -> AppResult<()> {
    if !(160..=3840).contains(&settings.width) || !(160..=2160).contains(&settings.height) {
        return Err(AppError::Validation("导出分辨率超出支持范围".into()));
    }
    if !settings.fps.is_finite() || !(1.0..=60.0).contains(&settings.fps) {
        return Err(AppError::Validation("帧率需在 1–60 之间".into()));
    }
    Ok(())
}

fn validate_clip(conn: &Connection, project_id: &str, clip: &TimelineClip) -> AppResult<()> {
    if clip.id.trim().is_empty() {
        return Err(AppError::Validation("片段 id 不能为空".into()));
    }
    if !TRACKS.contains(&clip.track.as_str()) {
        return Err(AppError::Validation(format!(
            "不支持的轨道：{}",
            clip.track
        )));
    }
    if !clip.start_time.is_finite() || clip.start_time < 0.0 {
        return Err(AppError::Validation("片段起始时间无效".into()));
    }
    if !clip.duration.is_finite() || !(0.1..=3600.0).contains(&clip.duration) {
        return Err(AppError::Validation("片段时长需在 0.1–3600 秒之间".into()));
    }
    if !clip.trim_start.is_finite() || clip.trim_start < 0.0 {
        return Err(AppError::Validation("片段裁切起点无效".into()));
    }
    let valid = TRANSITIONS.contains(&clip.transition.as_str())
        || (clip.track == "video" && VIDEO_TRANSITIONS.contains(&clip.transition.as_str()));
    if !valid {
        return Err(AppError::Validation(format!(
            "不支持的转场：{}",
            clip.transition
        )));
    }
    if !clip.transition_duration.is_finite()
        || !(0.0..=clip.duration).contains(&clip.transition_duration)
    {
        return Err(AppError::Validation("转场时长无效".into()));
    }

    validate_keyframes(clip)?;
    if clip.track == "text" {
        let has_text = clip
            .text_content
            .as_deref()
            .map(|text| !text.trim().is_empty())
            .unwrap_or(false);
        if !has_text {
            return Err(AppError::Validation("文字片段内容不能为空".into()));
        }
    } else {
        let asset_id = clip
            .asset_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| AppError::Validation("音视频片段必须关联素材".into()))?;
        let asset = assets_repo::get(conn, asset_id)?;
        if asset.project_id != project_id {
            return Err(AppError::Validation("素材不属于当前项目".into()));
        }
        if (clip.track == "video" && !matches!(asset.kind.as_str(), "image" | "video"))
            || (clip.track == "audio" && !matches!(asset.kind.as_str(), "audio" | "video"))
        {
            return Err(AppError::Validation("该素材不能放入当前轨道".into()));
        }
    }
    Ok(())
}

fn validate_keyframes(clip: &TimelineClip) -> AppResult<()> {
    let transform = &clip.transform;
    if usize::from(transform.video_layer) >= VIDEO_LAYERS {
        return Err(AppError::Validation("视频轨道编号无效".into()));
    }
    if (clip.track == "text" && !clip.volume_keyframes.is_empty())
        || (clip.track != "video"
            && (!clip.opacity_keyframes.is_empty() || *transform != VideoTransform::default()))
    {
        return Err(AppError::Validation("该轨道不支持此关键帧属性".into()));
    }
    for (frames, range) in [
        (&clip.volume_keyframes, 0.0..=1.0),
        (&clip.opacity_keyframes, 0.0..=1.0),
        (&transform.x_keyframes, -1.0..=1.0),
        (&transform.y_keyframes, -1.0..=1.0),
        (&transform.scale_keyframes, 0.1..=2.0),
    ] {
        if frames.len() > 64 {
            return Err(AppError::Validation("每个属性最多支持 64 个关键帧".into()));
        }
        let mut previous = -1.0;
        for frame in frames {
            if !(0.0..=clip.duration).contains(&frame.time)
                || frame.time <= previous
                || !range.contains(&frame.value)
            {
                return Err(AppError::Validation("关键帧时间或数值无效".into()));
            }
            previous = frame.time;
        }
    }
    Ok(())
}

pub fn load(conn: &Connection, project_id: &str) -> AppResult<TimelineLoad> {
    let root = project_root(conn, project_id)?;
    let settings = repository::load_settings(conn, project_id)?;
    let mut clips = repository::load_clips(conn, project_id)?;
    for clip in &mut clips {
        clip.asset_absolute_path = clip
            .asset_relative_path
            .as_deref()
            .and_then(|rel| resolve_relative(&root, rel).ok())
            .map(|path| path.to_string_lossy().into_owned());
    }
    Ok(TimelineLoad { settings, clips })
}

pub fn save(
    conn: &mut Connection,
    project_id: &str,
    input: TimelineSaveInput,
) -> AppResult<TimelineLoad> {
    let tx = conn.transaction()?;
    let saved = save_in_transaction(&tx, project_id, input)?;
    tx.commit()?;
    Ok(saved)
}

/// 项目迁移时与素材、画布共用同一事务。
pub fn save_in_transaction(
    conn: &rusqlite::Transaction<'_>,
    project_id: &str,
    input: TimelineSaveInput,
) -> AppResult<TimelineLoad> {
    project_root(conn, project_id)?;
    validate_settings(&input.settings)?;
    if input.clips.len() > 500 {
        return Err(AppError::Validation("时间线片段不能超过 500 个".into()));
    }
    let mut seen = HashSet::new();
    for clip in &input.clips {
        if !seen.insert(clip.id.as_str()) {
            return Err(AppError::Validation(format!("片段 id 重复：{}", clip.id)));
        }
        validate_clip(conn, project_id, clip)?;
    }
    repository::save_all(conn, project_id, &input.settings, &input.clips)?;
    load(conn, project_id)
}

#[derive(Debug, Clone)]
pub struct ExportVideoClip {
    pub source_path: PathBuf,
    pub start_time: f64,
    pub trim_start: f64,
    pub duration: f64,
    pub transition: String,
    pub transition_duration: f64,
    pub volume_keyframes: Vec<Keyframe>,
    pub opacity_keyframes: Vec<Keyframe>,
    pub is_image: bool,
    pub transform: VideoTransform,
}

#[derive(Debug, Clone)]
pub struct ExportAudioClip {
    pub source_path: PathBuf,
    pub start_time: f64,
    pub trim_start: f64,
    pub duration: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub volume_keyframes: Vec<Keyframe>,
}

#[derive(Debug, Clone)]
pub struct ExportTextClip {
    pub start_time: f64,
    pub duration: f64,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct ExportPlan {
    pub export_id: String,
    pub project_id: String,
    pub name: String,
    pub relative_path: String,
    pub output_path: PathBuf,
    pub work_dir: PathBuf,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub total_duration: f64,
    pub video_clips: Vec<ExportVideoClip>,
    pub audio_clips: Vec<ExportAudioClip>,
    pub text_clips: Vec<ExportTextClip>,
}

pub fn prepare_export(
    conn: &Connection,
    project_id: &str,
    options: ExportOptions,
) -> AppResult<ExportPlan> {
    let root = project_root(conn, project_id)?;
    let settings = repository::load_settings(conn, project_id)?;
    let width = options.width.unwrap_or(settings.width);
    let height = options.height.unwrap_or(settings.height);
    let fps = options.fps.unwrap_or(settings.fps);
    validate_settings(&TimelineSettings { width, height, fps })?;

    let clips = repository::load_clips(conn, project_id)?;
    let mut video_clips = Vec::new();
    let mut audio_clips = Vec::new();
    let mut text_clips = Vec::new();

    for clip in &clips {
        validate_keyframes(clip)?;
        match clip.track.as_str() {
            "video" => {
                let rel = clip
                    .asset_relative_path
                    .as_deref()
                    .ok_or_else(|| AppError::Validation("视频片段缺少关联素材".into()))?;
                let source_path = resolve_relative(&root, rel)?;
                if !source_path.is_file() {
                    return Err(AppError::Validation(format!(
                        "素材文件不存在：{}",
                        clip.asset_name.clone().unwrap_or_else(|| rel.to_string())
                    )));
                }
                video_clips.push(ExportVideoClip {
                    source_path,
                    start_time: clip.start_time,
                    trim_start: clip.trim_start,
                    duration: clip.duration,
                    transition: clip.transition.clone(),
                    transition_duration: clip.transition_duration,
                    volume_keyframes: clip.volume_keyframes.clone(),
                    opacity_keyframes: clip.opacity_keyframes.clone(),
                    is_image: clip.asset_kind.as_deref() == Some("image"),
                    transform: clip.transform.clone(),
                });
            }
            "audio" => {
                let rel = clip
                    .asset_relative_path
                    .as_deref()
                    .ok_or_else(|| AppError::Validation("音频片段缺少关联素材".into()))?;
                let source_path = resolve_relative(&root, rel)?;
                if !source_path.is_file() {
                    return Err(AppError::Validation(format!(
                        "素材文件不存在：{}",
                        clip.asset_name.clone().unwrap_or_else(|| rel.to_string())
                    )));
                }
                audio_clips.push(ExportAudioClip {
                    source_path,
                    start_time: clip.start_time,
                    trim_start: clip.trim_start,
                    duration: clip.duration,
                    fade_in: if clip.transition == "fade" {
                        clip.transition_duration
                    } else {
                        0.0
                    },
                    fade_out: if clip.transition == "fadeOut" {
                        clip.transition_duration
                    } else {
                        0.0
                    },
                    volume_keyframes: clip.volume_keyframes.clone(),
                });
            }
            "text" => {
                if let Some(text) = clip
                    .text_content
                    .as_deref()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                {
                    text_clips.push(ExportTextClip {
                        start_time: clip.start_time,
                        duration: clip.duration,
                        text: text.to_string(),
                    });
                }
            }
            _ => {}
        }
    }

    if video_clips.is_empty() {
        return Err(AppError::Validation(
            "请先从素材库添加视频或图片到视频轨".into(),
        ));
    }
    video_clips.sort_by(|a, b| {
        a.start_time
            .partial_cmp(&b.start_time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    audio_clips.sort_by(|a, b| {
        a.start_time
            .partial_cmp(&b.start_time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    text_clips.sort_by(|a, b| {
        a.start_time
            .partial_cmp(&b.start_time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    // 时间线总长度取所有轨道中最晚结束的时间点。
    let mut total_duration = 0.0_f64;
    for clip in &video_clips {
        total_duration = total_duration.max(clip.start_time + clip.duration);
    }
    for clip in &audio_clips {
        total_duration = total_duration.max(clip.start_time + clip.duration);
    }
    for clip in &text_clips {
        total_duration = total_duration.max(clip.start_time + clip.duration);
    }
    let total_duration = total_duration.max(0.1);

    let name_input = options.name.trim();
    let name = if name_input.is_empty() {
        "未命名导出".to_string()
    } else {
        name_input.chars().take(80).collect()
    };
    let export_id = new_id();
    let safe_name = sanitize_filename(&name);
    let relative_path = format!("exports/{safe_name}-{}.mp4", &export_id[..8]);
    let output_path = root.join(&relative_path);
    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let work_dir = root.join("exports").join(format!(".tmp-{export_id}"));

    repository::insert_export(conn, &export_id, project_id, &name, &relative_path)?;

    Ok(ExportPlan {
        export_id,
        project_id: project_id.to_string(),
        name,
        relative_path,
        output_path,
        work_dir,
        width,
        height,
        fps,
        total_duration,
        video_clips,
        audio_clips,
        text_clips,
    })
}

fn emit_progress(
    emit: &(dyn Fn(&str, serde_json::Value) + Send + Sync),
    plan: &ExportPlan,
    progress: f64,
    stage: &str,
) {
    emit(
        "export-progress",
        json!({
            "exportId": plan.export_id,
            "progress": progress.clamp(0.0, 1.0),
            "stage": stage,
        }),
    );
}

fn escape_concat_path(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "'\\''")
}

fn concat_files(
    work_dir: &Path,
    list_name: &str,
    parts: &[PathBuf],
    output: &Path,
) -> AppResult<()> {
    let mut list_content = String::new();
    for part in parts {
        list_content.push_str(&format!("file '{}'\n", escape_concat_path(part)));
    }
    let list_path = work_dir.join(list_name);
    fs::write(&list_path, list_content)?;

    let mut args: Vec<String> = vec![
        "-f".into(),
        "concat".into(),
        "-safe".into(),
        "0".into(),
        "-i".into(),
        list_path.to_string_lossy().into_owned(),
    ];
    args.extend([
        "-c:v".into(),
        "copy".into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "128k".into(),
    ]);
    args.push(output.to_string_lossy().into_owned());
    ffmpeg::run_ffmpeg(&args)
}

/// 在阻塞线程中执行真实的 FFmpeg 渲染；通过 `emit` 推送 `export-progress` 事件。
pub fn run_export_plan(
    plan: &ExportPlan,
    emit: &(dyn Fn(&str, serde_json::Value) + Send + Sync),
) -> AppResult<()> {
    fs::create_dir_all(&plan.work_dir)?;
    emit_progress(emit, plan, 0.05, "准备素材");

    let result = (|| -> AppResult<()> {
        let parts = render_parts(plan, |done, total| {
            let progress = 0.1 + 0.65 * (done as f64 / total as f64);
            emit_progress(
                emit,
                plan,
                progress,
                &format!("合成视频轨道 {done}/{total}"),
            );
        })?;
        if parts.is_empty() {
            return Err(AppError::Validation("时间线没有可导出的视频片段".into()));
        }

        let concatenated = plan.work_dir.join("video_concat.mp4");
        concat_files(&plan.work_dir, "video_list.txt", &parts, &concatenated)?;
        emit_progress(emit, plan, 0.8, "拼接视频片段");

        let mut final_source = concatenated.clone();

        // 2. 音频轨：按 start_time 延迟并混合进视频原声。
        if !plan.audio_clips.is_empty() {
            emit_progress(emit, plan, 0.84, "混合音频轨");
            let mut args: Vec<String> =
                vec!["-i".into(), concatenated.to_string_lossy().into_owned()];
            for clip in &plan.audio_clips {
                args.extend([
                    "-ss".into(),
                    format!("{:.3}", clip.trim_start),
                    "-t".into(),
                    format!("{:.3}", clip.duration),
                    "-i".into(),
                    clip.source_path.to_string_lossy().into_owned(),
                ]);
            }
            let mut filters: Vec<String> = vec![
                "[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo:sample_rates=44100,volume=1.0[a0]".into(),
            ];
            let mut mix_inputs: Vec<String> = vec!["[a0]".into()];
            for (index, clip) in plan.audio_clips.iter().enumerate() {
                let delay_ms = (clip.start_time.max(0.0) * 1000.0).round() as i64;
                let label = format!("a{}", index + 1);
                let gain = volume_filter(&clip.volume_keyframes, 0.65, 0.0);
                let fade = if clip.fade_in > 0.0 {
                    format!(",afade=t=in:st=0:d={:.3}", clip.fade_in)
                } else if clip.fade_out > 0.0 {
                    format!(
                        ",afade=t=out:st={:.3}:d={:.3}",
                        clip.duration - clip.fade_out,
                        clip.fade_out
                    )
                } else {
                    String::new()
                };
                filters.push(format!(
                    "[{}:a]asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:channel_layouts=stereo:sample_rates=44100,{gain}{fade},adelay={delay_ms}|{delay_ms}[{label}]",
                    index + 1
                ));
                mix_inputs.push(format!("[{label}]"));
            }
            filters.push(format!(
                "{}amix=inputs={}:duration=first:normalize=0[a]",
                mix_inputs.join(""),
                mix_inputs.len()
            ));
            let mixed = plan.work_dir.join("mixed.mp4");
            args.push("-filter_complex".into());
            args.push(filters.join(";"));
            args.extend([
                "-map".into(),
                "0:v".into(),
                "-map".into(),
                "[a]".into(),
                "-c:v".into(),
                "copy".into(),
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "128k".into(),
                "-t".into(),
                format!("{:.3}", plan.total_duration),
                mixed.to_string_lossy().into_owned(),
            ]);
            ffmpeg::run_ffmpeg(&args)?;
            final_source = mixed;
        }

        // 3. 字幕/文字轨：栅格化为透明 PNG，再按时间范围 overlay 烧录。
        if !plan.text_clips.is_empty() {
            emit_progress(emit, plan, 0.9, "烧录字幕");
            let mut args: Vec<String> =
                vec!["-i".into(), final_source.to_string_lossy().into_owned()];
            let mut filters: Vec<String> = Vec::new();
            let mut current_label = "0:v".to_string();
            for (index, clip) in plan.text_clips.iter().enumerate() {
                let png_path = plan.work_dir.join(format!("text_{index:03}.png"));
                text_overlay::render_text_frame_png(
                    plan.width,
                    plan.height,
                    &clip.text,
                    &png_path,
                )?;
                args.extend([
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    format!("{:.3}", plan.fps),
                    "-i".into(),
                    png_path.to_string_lossy().into_owned(),
                ]);
                let input_index = index + 1;
                let next_label = format!("v{}", index + 1);
                let start = clip.start_time.max(0.0);
                let end = (clip.start_time + clip.duration).max(start);
                filters.push(format!(
                    "[{current_label}][{input_index}:v]overlay=0:0:enable='gte(t,{start:.3})*lt(t,{end:.3})'[{next_label}]"
                ));
                current_label = next_label;
            }
            let text_out = plan.work_dir.join("text_out.mp4");
            args.push("-filter_complex".into());
            args.push(filters.join(";"));
            args.extend([
                "-map".into(),
                format!("[{current_label}]"),
                "-map".into(),
                "0:a?".into(),
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                "veryfast".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-c:a".into(),
                "copy".into(),
                "-t".into(),
                format!("{:.3}", plan.total_duration),
                text_out.to_string_lossy().into_owned(),
            ]);
            ffmpeg::run_ffmpeg(&args)?;
            final_source = text_out;
        }

        if let Some(parent) = plan.output_path.parent() {
            fs::create_dir_all(parent)?;
        }
        if plan.output_path.exists() {
            let _ = fs::remove_file(&plan.output_path);
        }
        fs::rename(&final_source, &plan.output_path)
            .or_else(|_| fs::copy(&final_source, &plan.output_path).map(|_| ()))?;

        emit_progress(emit, plan, 1.0, "导出完成");
        Ok(())
    })();

    let _ = fs::remove_dir_all(&plan.work_dir);
    result
}

/// 写入导出结果、注册导出素材并返回最终记录。
pub fn finish_export(
    conn: &Connection,
    plan: &ExportPlan,
    run_result: AppResult<()>,
) -> AppResult<ExportRecord> {
    match run_result {
        Ok(()) => {
            repository::finish_export_row(conn, &plan.export_id, "succeeded", None)?;
            let _ = assets_service::register_export(conn, &plan.project_id, &plan.relative_path);
            let root = project_root(conn, &plan.project_id)?;
            let mut record = repository::get_export(conn, &plan.export_id)?;
            record.absolute_path = root
                .join(&record.relative_path)
                .to_string_lossy()
                .into_owned();
            Ok(record)
        }
        Err(err) => {
            let message = err.to_string();
            let _ = repository::finish_export_row(conn, &plan.export_id, "failed", Some(&message));
            Err(err)
        }
    }
}

pub fn list_exports(conn: &Connection, project_id: &str) -> AppResult<Vec<ExportRecord>> {
    let root = project_root(conn, project_id)?;
    let mut records = repository::list_exports(conn, project_id)?;
    for record in &mut records {
        record.absolute_path = root
            .join(&record.relative_path)
            .to_string_lossy()
            .into_owned();
    }
    Ok(records)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::CreateProjectInput;
    use crate::project::service as project_service;
    use crate::storage::db::Db;

    fn setup() -> (Db, String, PathBuf) {
        let db = Db::open_in_memory().unwrap();
        let temp = std::env::temp_dir().join(format!("motion-rust-timeline-{}", new_id()));
        fs::create_dir_all(&temp).unwrap();
        let project = db
            .with_conn(|conn| {
                project_service::create(
                    conn,
                    &temp,
                    CreateProjectInput {
                        name: "时间线测试".into(),
                        aspect_ratio: "16:9".into(),
                    },
                )
            })
            .unwrap();
        let root = PathBuf::from(&project.root_dir);
        (db, project.id, root)
    }

    fn make_asset(db: &Db, project_id: &str, root: &Path, name: &str, duration: f64) -> String {
        let rel = format!("assets/imported/{name}.mp4");
        let abs = root.join(&rel);
        ffmpeg::generate_sample_clip(&abs, duration, "16:9").unwrap();
        let rel_clone = rel.clone();
        db.with_conn(move |conn| {
            // 直接调用资产注册（生成型素材，顺便测试注册流程）
            let asset =
                assets_service::register_generated(conn, project_id, "test-job", &rel_clone)?;
            Ok(asset.id)
        })
        .unwrap()
    }

    #[test]
    fn validates_keyframes_and_reads_legacy_clips() {
        let mut clip: TimelineClip = serde_json::from_value(json!({
            "id": "old", "projectId": "test", "duration": 1.0
        }))
        .unwrap();
        assert!(clip.volume_keyframes.is_empty());
        for (time, value) in [
            (0.5, 0.3),
            (0.4, 0.3),
            (1.1, 0.3),
            (0.8, 1.1),
            (0.7, f64::NAN),
        ] {
            clip.volume_keyframes = vec![
                Keyframe {
                    time: 0.5,
                    value: 1.0,
                },
                Keyframe { time, value },
            ];
            assert!(validate_keyframes(&clip).is_err());
        }
        clip.volume_keyframes = (0..=64)
            .map(|i| Keyframe {
                time: f64::from(i) / 64.0,
                value: 0.4,
            })
            .collect();
        assert!(validate_keyframes(&clip).is_err());
        clip.volume_keyframes.pop();
        validate_keyframes(&clip).unwrap();
        clip.track = "text".into();
        assert!(validate_keyframes(&clip).is_err());
    }

    #[test]
    fn validates_video_layers_and_transform_ranges() {
        let mut clip: TimelineClip = serde_json::from_value(json!({
            "id": "layer", "projectId": "test", "duration": 1.0, "videoLayer": 3,
            "xKeyframes": [{"time":0, "value":-1.0}], "scaleKeyframes": [{"time":1, "value":2.0}]
        }))
        .unwrap();
        validate_keyframes(&clip).unwrap();
        clip.transform.video_layer = 4;
        assert!(validate_keyframes(&clip).is_err());
        clip.transform.video_layer = 0;
        clip.transform.x_keyframes[0].value = -1.1;
        assert!(validate_keyframes(&clip).is_err());
        clip.transform.x_keyframes.clear();
        clip.transform.scale_keyframes[0].value = 0.0;
        assert!(validate_keyframes(&clip).is_err());
        clip.transform.scale_keyframes[0].value = 1.0;
        clip.track = "audio".into();
        assert!(validate_keyframes(&clip).is_err());
    }

    #[test]
    fn exports_animated_picture_over_video_across_cuts() {
        if !ffmpeg::ffmpeg_available() || !ffmpeg::ffprobe_available() {
            return;
        }
        let (db, project_id, root) = setup();
        fs::create_dir_all(root.join("assets/imported")).unwrap();
        let bg = "assets/imported/red.mp4";
        let fg = "assets/imported/white.png";
        ffmpeg::run_ffmpeg(&[
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            "color=c=red:s=320x180:r=24:d=2".into(),
            "-c:v".into(),
            "libx264".into(),
            root.join(bg).to_string_lossy().into_owned(),
        ])
        .unwrap();
        ffmpeg::run_ffmpeg(&[
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            "color=c=white:s=320x180".into(),
            "-frames:v".into(),
            "1".into(),
            root.join(fg).to_string_lossy().into_owned(),
        ])
        .unwrap();
        let plan = db.with_conn(|conn| {
            let bg = assets_service::register_generated(conn, &project_id, "base", bg)?;
            let fg = assets_service::register_generated(conn, &project_id, "overlay", fg)?;
            // 1.25 秒处底层剪切，上层的运动和透明度继续按原始时钟计算。
            let input = serde_json::from_value(json!({
                "settings": {"width": 320, "height": 180},
                "clips": [
                    {"id":"red1", "projectId":project_id, "assetId":bg.id,"duration":1.25},
                    {"id":"red2", "projectId":project_id, "assetId":bg.id,"startTime":1.25,"duration":1.25},
                    {"id":"top", "projectId":project_id, "assetId":fg.id, "videoLayer":1,
                     "startTime":0.5, "duration":1.5, "transition":"zoomIn", "transitionDuration":0.5,
                     "xKeyframes":[{"time":0,"value":-0.25},{"time":1,"value":0.25}],
                     "yKeyframes":[{"time":0,"value":-0.1}],
                     "scaleKeyframes":[{"time":0,"value":0.25},{"time":1,"value":0.75}]},
                    {"id":"slide", "projectId":project_id,"assetId":fg.id,"videoLayer":3,
                     "startTime":2,"duration":0.5,"transition":"slideLeft","transitionDuration":0.5}
                ]
            })).unwrap();
            let saved = save(conn, &project_id, input)?;
            let top = &saved.clips.iter().find(|clip| clip.id == "top").unwrap().transform;
            assert_eq!(top.video_layer, 1);
            assert_eq!(top.x_keyframes[0].value, -0.25);
            assert_eq!(top.y_keyframes[0].value, -0.1);
            assert_eq!(top.scale_keyframes[1].value, 0.75);
            prepare_export(conn, &project_id, serde_json::from_value(json!({})).unwrap())
        }).unwrap();
        run_export_plan(&plan, &|_, _| {}).unwrap();
        let output = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&plan.output_path)
            .args(["-an", "-vf", "format=gray", "-f", "rawvideo", "-"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let frames = output.stdout.as_chunks::<{ 320 * 180 }>().0;
        assert_eq!(frames.len(), 60);
        let pixel = |frame: usize, x: usize, y: usize| frames[frame][320 * y + x];
        assert!((65..90).contains(&pixel(6, 160, 90)));
        assert!(
            (145..190).contains(&pixel(18, 120, 72)),
            "渐变中间值为 {}",
            pixel(18, 120, 72)
        );
        assert!(pixel(24, 160, 42) > 245 && pixel(24, 160, 135) < 90);
        assert!(pixel(36, 290, 72) > 245 && pixel(36, 100, 72) < 90);
        assert!(pixel(54, 240, 72) > 245 && pixel(54, 80, 72) < 90);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn exports_opacity_at_original_times_after_an_overlap() {
        if !ffmpeg::ffmpeg_available() || !ffmpeg::ffprobe_available() {
            return;
        }
        let (db, project_id, root) = setup();
        let rel = "assets/imported/light.mp4";
        fs::create_dir_all(root.join("assets/imported")).unwrap();
        ffmpeg::run_ffmpeg(&[
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            "color=c=white:s=320x180:r=24:d=2".into(),
            "-c:v".into(),
            "libx264".into(),
            root.join(rel).to_string_lossy().into_owned(),
        ])
        .unwrap();
        let plan = db
            .with_conn(|conn| {
                let asset = assets_service::register_generated(conn, &project_id, "test-job", rel)?;
                // 第二段从 0.5 秒开始，实际可见部分只剩下 1 至 2.5 秒。
                let frames = json!([{ "time": 0.5, "value": 1.0 }, { "time": 1.5, "value": 0.0 }]);
                let input = serde_json::from_value(json!({
                "settings": {"width": 320, "height": 180},
                "clips": [
                    { "id": "a", "projectId": project_id, "assetId": asset.id, "duration": 1.0 },
                    { "id": "b", "projectId": project_id, "assetId": asset.id, "duration": 2.0,
                      "startTime": 0.5, "opacityKeyframes": frames }
                ]
            })).unwrap();
                let saved = save(conn, &project_id, input)?;
                assert_eq!(
                    serde_json::to_value(&saved.clips[1].opacity_keyframes).unwrap(),
                    frames
                );
                prepare_export(
                    conn,
                    &project_id,
                    serde_json::from_value(json!({})).unwrap(),
                )
            })
            .unwrap();
        run_export_plan(&plan, &|_, _| {}).unwrap();
        let output = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&plan.output_path)
            .args(["-an", "-vf", "scale=8:8,format=gray", "-f", "rawvideo", "-"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let frames = output.stdout.as_chunks::<64>().0;
        assert!((59..=62).contains(&frames.len()));
        assert!(frames[16][0] > 245);
        assert!((105..=152).contains(&frames[36][0]));
        assert!(frames[54][0] < 8);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn exports_volume_automation_on_both_tracks() {
        if !ffmpeg::ffmpeg_available() || !ffmpeg::ffprobe_available() {
            return;
        }
        let (db, project_id, root) = setup();
        let rel = "assets/imported/noise.mp4";
        fs::create_dir_all(root.join("assets/imported")).unwrap();
        // 恒定振幅的白噪声用于验证导出后的音量包络。
        let mut args: Vec<String> = [
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=320x180:r=24:d=2",
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=d=2:a=0.25:r=44100:seed=42",
            "-c:v",
            "libx264",
            "-c:a",
            "aac",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        args.push(root.join(rel).to_string_lossy().into_owned());
        ffmpeg::run_ffmpeg(&args).unwrap();
        let peaks = ffmpeg::waveform(&root.join(rel)).unwrap();
        assert!((199..=204).contains(&peaks.len()));
        assert!(peaks.iter().any(|&peak| peak > 0.05));
        let plan = db
            .with_conn(|conn| {
                let asset = assets_service::register_generated(conn, &project_id, "test-job", rel)?;
                let frames = json!([{ "time": 0.4, "value": 1.0 }, { "time": 1.6, "value": 0.0 }]);
                let input = serde_json::from_value(json!({
                "settings": {"width": 320, "height": 180},
                "clips": [
                    { "id": "original", "projectId": project_id, "track": "video", "duration": 2.0,
                      "assetId": asset.id, "volumeKeyframes": frames },
                    { "id": "music", "projectId": project_id, "track": "audio", "duration": 2.0,
                      "assetId": asset.id, "startTime": 2.0, "volumeKeyframes": frames }
                ]
            })).unwrap();
                let saved = save(conn, &project_id, input)?;
                for clip in saved.clips {
                    assert_eq!(serde_json::to_value(clip.volume_keyframes).unwrap(), frames);
                }
                prepare_export(
                    conn,
                    &project_id,
                    serde_json::from_value(json!({})).unwrap(),
                )
            })
            .unwrap();
        run_export_plan(&plan, &|_, _| {}).unwrap();
        let output = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(&plan.output_path)
            .args(["-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let level = |ms: usize| {
            let start = 16 * ms;
            output.stdout[start..start + 1600]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| f64::from(i16::from_le_bytes(*b)).abs())
                .sum::<f64>()
                / 800.0
        };
        for offset in [0, 2000] {
            let full = level(offset + 160);
            let middle = level(offset + 960);
            let muted = level(offset + 1800);
            assert!(
                full > 100.0 && (0.3..0.7).contains(&(middle / full)) && muted < 0.02 * full,
                "音量曲线异常：{full} → {middle} → {muted}"
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn saves_and_loads_timeline() {
        let (db, project_id, root) = setup();
        let asset_id = make_asset(&db, &project_id, &root, "clip-a", 2.0);

        let input = TimelineSaveInput {
            settings: TimelineSettings::default(),
            clips: vec![
                TimelineClip {
                    id: "clip-1".into(),
                    project_id: project_id.clone(),
                    asset_id: Some(asset_id.clone()),
                    track: "video".into(),
                    start_time: 0.0,
                    duration: 2.0,
                    trim_start: 0.0,
                    transition: "fade".into(),
                    transition_duration: 0.4,
                    volume_keyframes: vec![],
                    opacity_keyframes: vec![],
                    transform: Default::default(),
                    text_content: None,
                    label: "镜头 A".into(),
                    order_index: 0,
                    asset_name: None,
                    asset_kind: None,
                    asset_relative_path: None,
                    asset_absolute_path: None,
                    asset_duration: None,
                },
                TimelineClip {
                    id: "clip-text".into(),
                    project_id: project_id.clone(),
                    asset_id: None,
                    track: "text".into(),
                    start_time: 0.2,
                    duration: 1.5,
                    trim_start: 0.0,
                    transition: "none".into(),
                    transition_duration: 0.0,
                    volume_keyframes: vec![],
                    opacity_keyframes: vec![],
                    transform: Default::default(),
                    text_content: Some("字幕文本".into()),
                    label: "字幕".into(),
                    order_index: 1,
                    asset_name: None,
                    asset_kind: None,
                    asset_relative_path: None,
                    asset_absolute_path: None,
                    asset_duration: None,
                },
            ],
        };

        db.with_conn(|conn| save(conn, &project_id, input)).unwrap();
        let loaded = db.with_conn(|conn| load(conn, &project_id)).unwrap();
        assert_eq!(loaded.clips.len(), 2);
        let video_clip = loaded
            .clips
            .iter()
            .find(|clip| clip.id == "clip-1")
            .unwrap();
        assert_eq!(video_clip.asset_name.as_deref(), Some("clip-a"));
        assert!(video_clip.asset_absolute_path.is_some());

        // 非法片段被拒绝
        let bad = TimelineSaveInput {
            settings: TimelineSettings::default(),
            clips: vec![TimelineClip {
                id: "bad".into(),
                project_id: project_id.clone(),
                asset_id: None,
                track: "video".into(),
                start_time: 0.0,
                duration: 5.0,
                trim_start: 0.0,
                transition: "none".into(),
                transition_duration: 0.0,
                volume_keyframes: vec![],
                opacity_keyframes: vec![],
                transform: Default::default(),
                text_content: None,
                label: String::new(),
                order_index: 0,
                asset_name: None,
                asset_kind: None,
                asset_relative_path: None,
                asset_absolute_path: None,
                asset_duration: None,
            }],
        };
        assert!(db.with_conn(|conn| save(conn, &project_id, bad)).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn exports_two_clips_with_ffmpeg() {
        if !ffmpeg::ffmpeg_available() {
            eprintln!("跳过：本机没有 FFmpeg");
            return;
        }
        let (db, project_id, root) = setup();
        let asset_a = make_asset(&db, &project_id, &root, "clip-a", 2.0);
        let asset_b = make_asset(&db, &project_id, &root, "clip-b", 2.0);

        let clips: Vec<TimelineClip> = vec![
            TimelineClip {
                id: "clip-a".into(),
                project_id: project_id.clone(),
                asset_id: Some(asset_a),
                track: "video".into(),
                start_time: 0.0,
                duration: 1.5,
                trim_start: 0.0,
                transition: "fade".into(),
                transition_duration: 0.3,
                volume_keyframes: vec![],
                opacity_keyframes: vec![],
                transform: Default::default(),
                text_content: None,
                label: "A".into(),
                order_index: 0,
                asset_name: None,
                asset_kind: None,
                asset_relative_path: None,
                asset_absolute_path: None,
                asset_duration: None,
            },
            TimelineClip {
                id: "clip-b".into(),
                project_id: project_id.clone(),
                asset_id: Some(asset_b),
                track: "video".into(),
                start_time: 1.5,
                duration: 2.0,
                trim_start: 0.0,
                transition: "none".into(),
                transition_duration: 0.0,
                volume_keyframes: vec![],
                opacity_keyframes: vec![],
                transform: Default::default(),
                text_content: None,
                label: "B".into(),
                order_index: 1,
                asset_name: None,
                asset_kind: None,
                asset_relative_path: None,
                asset_absolute_path: None,
                asset_duration: None,
            },
        ];
        db.with_conn(|conn| {
            save(
                conn,
                &project_id,
                TimelineSaveInput {
                    settings: TimelineSettings {
                        width: 640,
                        height: 360,
                        fps: 24.0,
                    },
                    clips,
                },
            )
        })
        .unwrap();

        let plan = db
            .with_conn(|conn| {
                prepare_export(
                    conn,
                    &project_id,
                    ExportOptions {
                        name: "测试导出".into(),
                        width: Some(640),
                        height: Some(360),
                        fps: Some(24.0),
                    },
                )
            })
            .unwrap();
        let run_result = run_export_plan(&plan, &|_, _| {});
        let record = db
            .with_conn(|conn| finish_export(conn, &plan, run_result))
            .unwrap();
        assert_eq!(record.status, "succeeded");
        assert!(Path::new(&record.absolute_path).is_file());
        let info = ffmpeg::probe_file(Path::new(&record.absolute_path)).unwrap();
        assert!(
            info.duration > 3.0,
            "时长应约 3.5 秒，实际 {}",
            info.duration
        );
        assert!(info.has_audio);

        let exports = db
            .with_conn(|conn| list_exports(conn, &project_id))
            .unwrap();
        assert_eq!(exports.len(), 1);
        let assets = db
            .with_conn(|conn| assets_service::list(conn, &project_id))
            .unwrap();
        assert!(assets.iter().any(|asset| asset.source == "export"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn exports_gaps_audio_positions_and_subtitles() {
        if !ffmpeg::ffmpeg_available() || !ffmpeg::ffprobe_available() {
            eprintln!("跳过：本机没有 FFmpeg / ffprobe");
            return;
        }
        let (db, project_id, root) = setup();
        let asset_a = make_asset(&db, &project_id, &root, "gap-a", 2.0);
        let asset_b = make_asset(&db, &project_id, &root, "gap-b", 2.0);
        let asset_audio = make_asset(&db, &project_id, &root, "bg-audio", 3.0);

        let clip =
            |id: &str, asset: Option<&str>, track: &str, start: f64, duration: f64| TimelineClip {
                id: id.into(),
                project_id: project_id.clone(),
                asset_id: asset.map(str::to_string),
                track: track.into(),
                start_time: start,
                duration,
                trim_start: 0.0,
                transition: "none".into(),
                transition_duration: 0.0,
                volume_keyframes: vec![],
                opacity_keyframes: vec![],
                transform: Default::default(),
                text_content: None,
                label: id.into(),
                order_index: 0,
                asset_name: None,
                asset_kind: None,
                asset_relative_path: None,
                asset_absolute_path: None,
                asset_duration: None,
            };
        let mut text_clip = clip("字幕 1", None, "text", 0.5, 1.5);
        text_clip.text_content = Some("测试字幕 Hello".into());

        let clips = vec![
            clip("video-a", Some(&asset_a), "video", 0.0, 1.0),
            clip("video-b", Some(&asset_b), "video", 2.5, 1.0),
            clip("audio-1", Some(&asset_audio), "audio", 1.0, 1.0),
            text_clip,
        ];
        db.with_conn(|conn| {
            save(
                conn,
                &project_id,
                TimelineSaveInput {
                    settings: TimelineSettings {
                        width: 640,
                        height: 360,
                        fps: 24.0,
                    },
                    clips,
                },
            )
        })
        .unwrap();

        let plan = db
            .with_conn(|conn| {
                prepare_export(
                    conn,
                    &project_id,
                    ExportOptions {
                        name: "带空隙与字幕".into(),
                        width: Some(640),
                        height: Some(360),
                        fps: Some(24.0),
                    },
                )
            })
            .unwrap();
        assert!((plan.total_duration - 3.5).abs() < 1e-6);
        assert_eq!(plan.video_clips.len(), 2);
        assert_eq!(plan.audio_clips.len(), 1);
        assert_eq!(plan.text_clips.len(), 1);

        let run_result = run_export_plan(&plan, &|_, _| {});
        let record = db
            .with_conn(|conn| finish_export(conn, &plan, run_result))
            .unwrap();
        assert_eq!(record.status, "succeeded");
        let probed = ffmpeg::probe_file(Path::new(&record.absolute_path)).unwrap();
        assert!(
            probed.duration >= 3.2 && probed.duration <= 4.2,
            "总时长应约 3.5 秒，实际 {}",
            probed.duration
        );
        assert!(probed.has_audio);
        assert!(probed.width > 0 && probed.height > 0);

        let _ = fs::remove_dir_all(&root);
    }
}
