use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaInfo {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub codec: String,
    pub has_audio: bool,
}

pub fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

/// 返回 `ffmpeg -version` 的首行（不可用时返回 None）。
pub fn ffmpeg_version() -> Option<String> {
    let output = Command::new("ffmpeg").arg("-version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .next()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
}

pub fn ffprobe_available() -> bool {
    Command::new("ffprobe")
        .arg("-version")
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

fn command_error(tool: &str, output: &std::process::Output) -> AppError {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let tail: String = stderr.chars().rev().take(600).collect::<String>().chars().rev().collect();
    AppError::Validation(format!("{tool} 执行失败：{}", tail.trim()))
}

/// 使用 ffprobe 读取媒体信息。探测失败时返回错误；调用方可按需降级为空信息。
pub fn probe_file(path: &Path) -> AppResult<MediaInfo> {
    let output = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .map_err(|err| AppError::Validation(format!("无法启动 ffprobe：{err}")))?;

    if !output.status.success() {
        return Err(command_error("ffprobe", &output));
    }

    let value: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|err| AppError::Validation(format!("解析 ffprobe 输出失败：{err}")))?;

    let mut info = MediaInfo::default();

    if let Some(duration) = value["format"]["duration"].as_str() {
        info.duration = duration.parse().unwrap_or(0.0);
    }

    if let Some(streams) = value["streams"].as_array() {
        for stream in streams {
            match stream["codec_type"].as_str() {
                Some("video") if info.width == 0 => {
                    info.width = stream["width"].as_u64().unwrap_or(0) as u32;
                    info.height = stream["height"].as_u64().unwrap_or(0) as u32;
                    info.codec = stream["codec_name"].as_str().unwrap_or("").to_string();
                    info.fps = stream["avg_frame_rate"]
                        .as_str()
                        .map(parse_frame_rate)
                        .unwrap_or(0.0);
                    if info.duration == 0.0
                        && let Some(d) = stream["duration"].as_str()
                    {
                        info.duration = d.parse().unwrap_or(0.0);
                    }
                }
                Some("audio") => {
                    info.has_audio = true;
                    if info.duration == 0.0
                        && let Some(d) = stream["duration"].as_str()
                    {
                        info.duration = d.parse().unwrap_or(0.0);
                    }
                }
                _ => {}
            }
        }
    }

    Ok(info)
}

fn parse_frame_rate(raw: &str) -> f64 {
    if let Some((num, den)) = raw.split_once('/') {
        let num: f64 = num.parse().unwrap_or(0.0);
        let den: f64 = den.parse().unwrap_or(0.0);
        if den > 0.0 { num / den } else { 0.0 }
    } else {
        raw.parse().unwrap_or(0.0)
    }
}

/// 按画幅推导演示片段的输出分辨率。
pub fn dimensions_for_ratio(aspect_ratio: &str) -> (u32, u32) {
    match aspect_ratio {
        "9:16" => (360, 640),
        "1:1" => (480, 480),
        "4:3" => (640, 480),
        "21:9" => (840, 360),
        _ => (640, 360),
    }
}

/// 使用 FFmpeg 的 lavfi 测试源生成一段真实可播放的 MP4（无声轨）。
pub fn generate_sample_clip(
    output: &Path,
    duration_seconds: f64,
    aspect_ratio: &str,
) -> AppResult<()> {
    if !ffmpeg_available() {
        return Err(AppError::Validation(
            "未检测到 FFmpeg，无法生成演示视频。请先安装 FFmpeg 并确保其在 PATH 中。".into(),
        ));
    }

    let duration = duration_seconds.clamp(0.5, 60.0);
    let (width, height) = dimensions_for_ratio(aspect_ratio);
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let output = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(["-f", "lavfi", "-i"])
        .arg(format!(
            "testsrc2=size={width}x{height}:rate=24:duration={duration}"
        ))
        .args(["-f", "lavfi", "-i"])
        .arg("anullsrc=channel_layout=stereo:sample_rate=44100")
        .args(["-shortest"])
        .args(["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"])
        .args(["-c:a", "aac", "-b:a", "96k"])
        .arg(output)
        .output()
        .map_err(|err| AppError::Validation(format!("无法启动 ffmpeg：{err}")))?;

    if !output.status.success() {
        return Err(command_error("ffmpeg", &output));
    }
    Ok(())
}

/// 为视频或图片生成 JPG 缩略图。
pub fn make_thumbnail(source: &Path, output: &Path, width: u32) -> AppResult<()> {
    if !ffmpeg_available() {
        return Err(AppError::Validation("未检测到 FFmpeg".into()));
    }
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let scale = format!("scale={width}:-2");
    let attempts: [&[&str]; 2] = [&["-ss", "0.2"], &[]];
    let mut last_error = None;

    for extra in attempts {
        let output_result = Command::new("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error"])
            .args(extra)
            .arg("-i")
            .arg(source)
            .args(["-frames:v", "1", "-vf", &scale, "-q:v", "4"])
            .arg(output)
            .output();

        match output_result {
            Ok(result) if result.status.success() => return Ok(()),
            Ok(result) => last_error = Some(command_error("ffmpeg", &result)),
            Err(err) => last_error = Some(AppError::Validation(format!("无法启动 ffmpeg：{err}"))),
        }
    }

    Err(last_error.unwrap_or_else(|| AppError::Validation("生成缩略图失败".into())))
}

/// 运行任意 FFmpeg 参数（供时间线导出等场景使用），成功返回 stdout，失败带上 stderr 尾部。
pub fn run_ffmpeg(args: &[String]) -> AppResult<()> {
    if !ffmpeg_available() {
        return Err(AppError::Validation(
            "未检测到 FFmpeg，请先安装 FFmpeg 并确保其在 PATH 中。".into(),
        ));
    }

    let result = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .map_err(|err| AppError::Validation(format!("无法启动 ffmpeg：{err}")))?;

    if !result.status.success() {
        return Err(command_error("ffmpeg", &result));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dimensions_match_known_ratios() {
        assert_eq!(dimensions_for_ratio("16:9"), (640, 360));
        assert_eq!(dimensions_for_ratio("9:16"), (360, 640));
        assert_eq!(dimensions_for_ratio("1:1"), (480, 480));
        assert_eq!(dimensions_for_ratio("unknown"), (640, 360));
    }

    #[test]
    fn parses_frame_rate_fractions() {
        assert!((parse_frame_rate("24/1") - 24.0).abs() < 1e-6);
        assert!((parse_frame_rate("30000/1001") - 29.97).abs() < 0.01);
        assert_eq!(parse_frame_rate("invalid"), 0.0);
    }
}
