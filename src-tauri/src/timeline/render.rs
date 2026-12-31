use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::model::Keyframe;
use super::service::{ExportPlan, ExportVideoClip, VIDEO_LAYERS};
use crate::error::AppResult;
use crate::media::ffmpeg::{self, MediaInfo};

/// 分段线性插值，与预览保持相同的首尾端点。每个片段都从原始起点计算时间。
fn envelope(frames: &[Keyframe], clock: &str, skipped: f64, default: f64) -> String {
    let Some(first) = frames.first() else {
        return default.to_string();
    };
    let mut gain = first.value.to_string();
    for pair in frames.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        let delta = b.value - a.value;
        let span = b.time - a.time;
        gain.push_str(&format!(
            "+({delta})*clip(({clock}+{skipped}-{})/{span},0,1)",
            a.time
        ));
    }
    format!("({gain})")
}

pub(super) fn volume_filter(frames: &[Keyframe], base: f64, skipped: f64) -> String {
    if frames.is_empty() {
        return format!("volume={base}");
    }
    let gain = envelope(frames, "t", skipped, 1.0);
    format!("volume='{base}*clip({gain},0,1)':eval=frame")
}

struct Slice {
    start: usize,
    end: usize,
    // 每轨最多打开一个输入，避免长时间线同时启动数百个解码器。
    layers: [Option<usize>; VIDEO_LAYERS],
}

/// 任一视频轨发生剪切时重新取样。按输出的绝对帧号切分，防止逐段舍入累积误差。
fn slices(plan: &ExportPlan) -> Vec<Slice> {
    let frame = |seconds: f64| (seconds * plan.fps - 1e-7).ceil() as usize;
    let mut cuts = vec![0, frame(plan.total_duration)];
    for clip in &plan.video_clips {
        cuts.extend([
            frame(clip.start_time),
            frame(clip.start_time + clip.duration),
        ]);
    }
    cuts.sort_unstable();
    cuts.dedup();
    let mut result: Vec<Slice> = Vec::new();
    for pair in cuts.windows(2) {
        let (start, end) = (pair[0], pair[1]);
        let mut layers = [None; VIDEO_LAYERS];
        for (index, clip) in plan.video_clips.iter().enumerate() {
            if frame(clip.start_time) <= start && frame(clip.start_time + clip.duration) > start {
                // 同一层内，先开始的片段优先。高层的透明区域可见下方所有轨道。
                layers[usize::from(clip.transform.video_layer)].get_or_insert(index);
            }
        }
        if let Some(last) = result.last_mut()
            && last.layers == layers
        {
            last.end = end;
        } else {
            result.push(Slice { start, end, layers });
        }
    }
    result
}

fn layer_filter(
    plan: &ExportPlan,
    clip: &ExportVideoClip,
    index: usize,
    skipped: f64,
    duration: f64,
) -> String {
    let ExportPlan {
        width, height, fps, ..
    } = plan;
    let mut x = envelope(&clip.transform.x_keyframes, "t", skipped, 0.0);
    let mut y = envelope(&clip.transform.y_keyframes, "t", skipped, 0.0);
    let mut scale = envelope(&clip.transform.scale_keyframes, "t", skipped, 1.0);
    let mut opacity = envelope(&clip.opacity_keyframes, "T", skipped, 1.0);
    let d = clip.transition_duration;
    if d > 0.0 {
        let progress = format!("clip((t+{skipped})/{d},0,1)");
        match clip.transition.as_str() {
            "slideLeft" => x.push_str(&format!("+1-{progress}")),
            "slideRight" => x.push_str(&format!("-1+{progress}")),
            "rise" => y.push_str(&format!("+1-{progress}")),
            "fade" | "zoomIn" => {
                if clip.transition == "zoomIn" {
                    scale.push_str(&format!("*(0.6+0.4*{progress})"));
                }
                opacity.push_str(&format!("*clip((T+{skipped})/{d},0,1)"));
            }
            "fadeOut" => {
                opacity.push_str(&format!("*clip(({}-T-{skipped})/{d},0,1)", clip.duration))
            }
            _ => {}
        }
    }
    let mut graph = format!(
        "[{index}:v]setpts=PTS-STARTPTS,fps={fps},format=yuva420p,scale={width}:{height}:force_original_aspect_ratio=decrease,\
         pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,tpad=stop_mode=clone:stop_duration={duration:.8}"
    );
    if opacity != "1" {
        // 仅在 4×4 遮罩上计算复杂曲线，再乘以源图透明度，保留 PNG 透明像素和画幅留边。
        graph.push_str(&format!(
            ",split[pic{index}][a{index}];[a{index}]alphaextract[src{index}];\
             color=black:s=4x4:r={fps}:d={duration:.8},format=gray,geq=lum='255*clip({opacity},0,1)',scale={width}:{height}:flags=neighbor[mask{index}];\
             [src{index}][mask{index}]blend=all_mode=multiply[alpha{index}];[pic{index}][alpha{index}]alphamerge"
        ));
    }
    if scale != "1" {
        graph.push_str(&format!(
            ",scale=w='2*round(iw*{scale}/2)':h='2*round(ih*{scale}/2)':eval=frame,setsar=1"
        ));
    }
    let next = index + 1;
    graph.push_str(&format!(
        "[layer{index}];[v{index}][layer{index}]overlay=x='(W-w)/2+W*({x})':y='(H-h)/2+H*({y})'[v{next}]"
    ));
    graph
}

fn render_slice(
    plan: &ExportPlan,
    slice: &Slice,
    media: &mut HashMap<PathBuf, MediaInfo>,
    path: &Path,
) -> AppResult<()> {
    let start = slice.start as f64 / plan.fps;
    let duration = (slice.end - slice.start) as f64 / plan.fps;
    let mut args: Vec<String> = Vec::new();
    let mut filters = vec![
        format!(
            "color=black:s={}x{}:r={}:d={duration:.8}[v0]",
            plan.width, plan.height, plan.fps
        ),
        format!("anullsrc=channel_layout=stereo:sample_rate=44100:d={duration:.8}[silence]"),
    ];
    let mut audio = vec!["[silence]".to_string()];
    let mut count = 0;
    for index in slice.layers.iter().flatten() {
        let clip = &plan.video_clips[*index];
        let skipped = (start - clip.start_time).max(0.0);
        let info = media
            .entry(clip.source_path.clone())
            .or_insert_with(|| ffmpeg::probe_file(&clip.source_path).unwrap_or_default());
        let trim = clip.trim_start + skipped;
        let exhausted = !clip.is_image && info.duration > 0.0 && trim >= info.duration;
        if clip.is_image {
            args.extend([
                "-loop".into(),
                "1".into(),
                "-framerate".into(),
                plan.fps.to_string(),
            ]);
        } else {
            let seek = if exhausted {
                (info.duration - 1.0 / info.fps.max(1.0)).max(0.0)
            } else {
                trim
            };
            args.extend(["-ss".into(), format!("{seek:.8}")]);
        }
        args.extend([
            "-t".into(),
            format!("{duration:.8}"),
            "-i".into(),
            clip.source_path.to_string_lossy().into_owned(),
        ]);
        filters.push(layer_filter(plan, clip, count, skipped, duration));
        if info.has_audio && !exhausted {
            let gain = volume_filter(&clip.volume_keyframes, 1.0, skipped);
            filters.push(format!("[{count}:a]asetpts=PTS-STARTPTS,aformat=channel_layouts=stereo:sample_rates=44100,{gain}[sound{count}]"));
            audio.push(format!("[sound{count}]"));
        }
        count += 1;
    }
    filters.push(format!(
        "{}amix=inputs={}:duration=first:normalize=0[mix]",
        audio.join(""),
        audio.len()
    ));
    // 分段仅编码视频。PCM 不引入 AAC 的编码延迟，拼接后再一次性压缩原声。
    args.extend([
        "-filter_complex".into(),
        filters.join(";"),
        "-map".into(),
        format!("[v{count}]"),
        "-map".into(),
        "[mix]".into(),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-c:a".into(),
        "pcm_s16le".into(),
        "-t".into(),
        format!("{duration:.8}"),
        path.to_string_lossy().into_owned(),
    ]);
    ffmpeg::run_ffmpeg(&args)
}

pub(super) fn render_parts(
    plan: &ExportPlan,
    progress: impl Fn(usize, usize),
) -> AppResult<Vec<PathBuf>> {
    let mut media = HashMap::new();
    let slices = slices(plan);
    let mut parts = Vec::with_capacity(slices.len());
    for (index, slice) in slices.iter().enumerate() {
        let path = plan.work_dir.join(format!("part_{index:03}.mov"));
        render_slice(plan, slice, &mut media, &path)?;
        parts.push(path);
        progress(index + 1, slices.len());
    }
    Ok(parts)
}
