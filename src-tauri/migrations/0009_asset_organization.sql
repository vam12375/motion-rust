-- 收藏和分组独立于可搜索的标签，同一项目内同名分组共享。
ALTER TABLE assets ADD COLUMN group_name TEXT NOT NULL DEFAULT '';
ALTER TABLE assets ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
