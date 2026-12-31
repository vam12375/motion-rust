-- 旧片段保持在 V1，未设置关键帧时居中、原尺寸显示。
ALTER TABLE timeline_clips ADD COLUMN video_transform TEXT NOT NULL DEFAULT '{}';
