use std::io::{BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};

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

/// 从 Finder 启动时 PATH 可能不包含 Homebrew，优先尊重用户 PATH 中的版本。
fn media_command(name: &str) -> Command {
    #[cfg(target_os = "macos")]
    {
        let path = std::env::var_os("PATH").unwrap_or_default();
        if !std::env::split_paths(&path).any(|dir| dir.join(name).is_file()) {
            for dir in ["/opt/homebrew/bin", "/usr/local/bin"] {
                let binary = Path::new(dir).join(name);
                if binary.is_file() {
                    return Command::new(binary);
                }
            }
        }
    }
    Command::new(name)
}

pub fn ffmpeg_available() -> bool {
    media_command("ffmpeg")
        .arg("-version")
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

/// 返回 `ffmpeg -version` 的首行（不可用时返回 None）。
pub fn ffmpeg_version() -> Option<String> {
    let output = media_command("ffmpeg").arg("-version").output().ok()?;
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
    media_command("ffprobe")
        .arg("-version")
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

fn command_error(tool: &str, output: &std::process::Output) -> AppError {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let tail: String = stderr
        .chars()
        .rev()
        .take(600)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    AppError::Validation(format!("{tool} 执行失败：{}", tail.trim()))
}

/// 使用 ffprobe 读取媒体信息。探测失败时返回错误；调用方可按需降级为空信息。
pub fn probe_file(path: &Path) -> AppResult<MediaInfo> {
    let output = media_command("ffprobe")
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

/// 每 10 毫秒取双声道绝对峰值。只保留包络，长素材也不需要载入整段 PCM。
pub fn waveform(path: &Path) -> AppResult<Vec<f32>> {
    let mut child = media_command("ffmpeg")
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(path)
        .args([
            "-map", "0:a:0", "-ac", "2", "-ar", "8000", "-f", "s16le", "-",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| AppError::Validation(format!("无法启动 ffmpeg：{err}")))?;
    let peaks = read_peaks(BufReader::new(child.stdout.take().expect("piped stdout")));
    if peaks.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    let peaks = peaks?;
    if !status.success() || peaks.is_empty() {
        return Err(AppError::Validation("无法读取素材的音轨".into()));
    }
    Ok(peaks)
}

fn read_peaks(mut source: impl Read) -> std::io::Result<Vec<f32>> {
    let mut peaks = Vec::new();
    let mut block = [0u8; 80 * 2 * 2]; // 80 帧 × 双声道 × 16 位
    loop {
        let mut filled = 0;
        while filled < block.len() {
            let n = source.read(&mut block[filled..])?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        if filled == 0 {
            break;
        }
        let peak = block[..filled]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| i16::from_le_bytes(*b).unsigned_abs())
            .max()
            .unwrap_or_default();
        peaks.push(f32::from(peak) / 32768.0);
    }
    Ok(peaks)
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

    let output = media_command("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(["-f", "lavfi", "-i"])
        .arg(format!(
            "testsrc2=size={width}x{height}:rate=24:duration={duration}"
        ))
        .args(["-f", "lavfi", "-i"])
        .arg("anullsrc=channel_layout=stereo:sample_rate=44100")
        .args(["-shortest"])
        .args([
            "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        ])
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
        let output_result = media_command("ffmpeg")
            .args(["-y", "-hide_banner", "-loglevel", "error"])
            .args(extra)
            .arg("-i")
            .arg(source)
            .args(["-frames:v", "1", "-vf", &scale, "-q:v", "4"])
            .arg(output)
            .output();

        match output_result {
            // 对静态图片在 0.2 秒处取帧可能成功退出却未写文件，此时用首帧重试。
            Ok(result)
                if result.status.success() && output.metadata().is_ok_and(|m| m.len() > 0) =>
            {
                return Ok(());
            }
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

    let result = media_command("ffmpeg")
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
    fn waveform_keeps_stereo_peaks_and_partial_last_block() {
        let mut pcm = [0_u8; 644];
        pcm[318..320].copy_from_slice(&i16::MIN.to_le_bytes());
        pcm[640..642].copy_from_slice(&16384_i16.to_le_bytes());
        assert_eq!(read_peaks(&pcm[..]).unwrap(), vec![1.0, 0.0, 0.5]);
    }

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
