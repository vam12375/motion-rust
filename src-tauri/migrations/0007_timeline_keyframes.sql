-- 已有片段保持原音量和画面。
ALTER TABLE timeline_clips ADD COLUMN volume_keyframes TEXT NOT NULL DEFAULT '[]';
ALTER TABLE timeline_clips ADD COLUMN opacity_keyframes TEXT NOT NULL DEFAULT '[]';
