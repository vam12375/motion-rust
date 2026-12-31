//! 字幕/文字片段渲染：使用系统字体把文字栅格化为透明 PNG，再交给 FFmpeg overlay 烧录。
//! 不依赖 FFmpeg 是否编译了 libfreetype / libass。

use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};

use ab_glyph::{point, Font, FontArc, PxScale, ScaleFont};

use crate::error::{AppError, AppResult};

fn font_candidates() -> Vec<PathBuf> {
    if let Ok(path) = std::env::var("MOTION_SUBTITLE_FONT")
        && !path.trim().is_empty()
    {
        return vec![PathBuf::from(path)];
    }
    let mut list = Vec::new();
    #[cfg(target_os = "macos")]
    {
        list.push("/System/Library/Fonts/Supplemental/Arial Unicode.ttf");
        list.push("/Library/Fonts/Arial Unicode.ttf");
        list.push("/System/Library/Fonts/STHeiti Light.ttc");
        list.push("/System/Library/Fonts/Supplemental/Songti.ttc");
    }
    #[cfg(target_os = "windows")]
    {
        list.push("C:\\Windows\\Fonts\\simhei.ttf");
        list.push("C:\\Windows\\Fonts\\msyh.ttc");
        list.push("C:\\Windows\\Fonts\\arial.ttf");
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        list.push("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc");
        list.push("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf");
        list.push("/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc");
        list.push("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc");
    }
    list.into_iter().map(PathBuf::from).collect()
}

fn load_font() -> AppResult<FontArc> {
    let mut last_error: Option<String> = None;
    for path in font_candidates() {
        match std::fs::read(&path) {
            Ok(bytes) => match FontArc::try_from_vec(bytes) {
                Ok(font) => return Ok(font),
                Err(err) => last_error = Some(format!("{}: {err:?}", path.display())),
            },
            Err(err) => last_error = Some(format!("{}: {err}", path.display())),
        }
    }
    Err(AppError::Validation(format!(
        "未找到可用于字幕渲染的字体，可通过环境变量 MOTION_SUBTITLE_FONT 指定 TTF/OTF 字体路径（{}）",
        last_error.unwrap_or_else(|| "无候选字体".to_string())
    )))
}

fn wrap_lines(text: &str, max_width: f32, scaled: &ab_glyph::PxScaleFont<&FontArc>) -> Vec<String> {
    let mut lines = Vec::new();
    for paragraph in text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let mut current = String::new();
        let mut current_width = 0.0_f32;
        for ch in paragraph.chars() {
            let advance = scaled.h_advance(scaled.glyph_id(ch));
            if !current.is_empty() && current_width + advance > max_width {
                lines.push(std::mem::take(&mut current));
                current_width = 0.0;
            }
            current.push(ch);
            current_width += advance;
        }
        if !current.is_empty() {
            lines.push(current);
        }
    }
    if lines.is_empty() {
        lines.push(text.trim().to_string());
    }
    lines
}

/// 生成一张全画幅透明 PNG，文字居中靠下排列（白字 + 黑色投影）。
pub fn render_text_frame_png(
    width: u32,
    height: u32,
    text: &str,
    output: &Path,
) -> AppResult<()> {
    if width == 0 || height == 0 {
        return Err(AppError::Validation("字幕画幅无效".into()));
    }
    let font = load_font()?;
    let font_px = (height as f32 * 0.055).clamp(18.0, 72.0);
    let scale = PxScale::from(font_px);
    let scaled = font.as_scaled(scale);
    let line_height = (scaled.height() * 1.25).max(font_px * 1.25);
    let max_width = width as f32 * 0.86;
    let mut lines = wrap_lines(text, max_width, &scaled);
    let max_lines = ((height as f32 * 0.55) / line_height).floor().max(1.0) as usize;
    if lines.len() > max_lines {
        lines = lines.split_off(lines.len() - max_lines);
    }
    let total_text_height = line_height * lines.len() as f32;
    let bottom_margin = height as f32 * 0.07;
    let first_baseline =
        height as f32 - bottom_margin - total_text_height + line_height * 0.8;

    let mut buffer = vec![0u8; (width as usize) * (height as usize) * 4];

    let mut draw_pass = |color: [u8; 4], offset_x: f32, offset_y: f32| {
        for (line_index, line) in lines.iter().enumerate() {
            let line_width: f32 = line
                .chars()
                .map(|ch| scaled.h_advance(scaled.glyph_id(ch)))
                .sum();
            let mut pen_x = (width as f32 - line_width) / 2.0 + offset_x;
            let baseline_y = first_baseline + line_index as f32 * line_height + offset_y;
            for ch in line.chars() {
                let glyph_id = scaled.glyph_id(ch);
                let glyph = glyph_id.with_scale_and_position(scale, point(pen_x, baseline_y));
                if let Some(outlined) = font.outline_glyph(glyph) {
                    let bounds = outlined.px_bounds();
                    outlined.draw(|gx, gy, coverage| {
                        let px = bounds.min.x as i32 + gx as i32;
                        let py = bounds.min.y as i32 + gy as i32;
                        if px < 0 || py < 0 || px >= width as i32 || py >= height as i32 {
                            return;
                        }
                        let src_a = (coverage * (color[3] as f32 / 255.0)).clamp(0.0, 1.0);
                        if src_a <= 0.0 {
                            return;
                        }
                        let index = (py as usize * width as usize + px as usize) * 4;
                        let dst = &mut buffer[index..index + 4];
                        let dst_a = dst[3] as f32 / 255.0;
                        let out_a = src_a + dst_a * (1.0 - src_a);
                        if out_a <= 0.0 {
                            return;
                        }
                        for channel in 0..3 {
                            let src = color[channel] as f32 / 255.0;
                            let dst_channel = dst[channel] as f32 / 255.0;
                            let out =
                                (src * src_a + dst_channel * dst_a * (1.0 - src_a)) / out_a;
                            dst[channel] = (out * 255.0).round() as u8;
                        }
                        dst[3] = (out_a * 255.0).round() as u8;
                    });
                }
                pen_x += scaled.h_advance(glyph_id);
            }
        }
    };

    // 先画黑色投影，再画白色正文。
    draw_pass([0, 0, 0, 190], 2.0, 2.0);
    draw_pass([255, 255, 255, 255], 0.0, 0.0);

    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let file = File::create(output)?;
    let writer = BufWriter::new(file);
    let mut encoder = png::Encoder::new(writer, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder
        .write_header()
        .map_err(|err| AppError::Internal(format!("写入字幕 PNG 头失败：{err}")))?;
    writer
        .write_image_data(&buffer)
        .map_err(|err| AppError::Internal(format!("写入字幕 PNG 失败：{err}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_text_png_with_content() {
        let dir = std::env::temp_dir().join(format!("motion-rust-text-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let output = dir.join("subtitle.png");
        render_text_frame_png(640, 360, "测试字幕 Hello World", &output).unwrap();
        let bytes = std::fs::read(&output).unwrap();
        assert!(bytes.len() > 1000);
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
