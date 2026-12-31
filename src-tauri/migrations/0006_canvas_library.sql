-- Canvas library: a project can own multiple independent canvases.
CREATE TABLE canvases (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX idx_canvases_project ON canvases(project_id, updated_at);

-- 已有项目各自获得一个默认画布，沿用项目 id 作为画布 id 以兼容既有数据与调用。
INSERT INTO canvases (id, project_id, name, created_at, updated_at)
SELECT id, id, '画布 1', created_at, updated_at FROM projects;

-- 节点/连线保留 project_id 归属列，新增 canvas_id 作为画布作用域。
ALTER TABLE canvas_nodes ADD COLUMN canvas_id TEXT NOT NULL DEFAULT '';
UPDATE canvas_nodes SET canvas_id = project_id;
CREATE INDEX idx_canvas_nodes_canvas ON canvas_nodes(canvas_id);

ALTER TABLE canvas_edges ADD COLUMN canvas_id TEXT NOT NULL DEFAULT '';
UPDATE canvas_edges SET canvas_id = project_id;
CREATE INDEX idx_canvas_edges_canvas ON canvas_edges(canvas_id);

-- 视口改为按画布存储。
CREATE TABLE canvas_viewports_v2 (
    canvas_id TEXT PRIMARY KEY NOT NULL,
    x REAL NOT NULL DEFAULT 0,
    y REAL NOT NULL DEFAULT 0,
    zoom REAL NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (canvas_id) REFERENCES canvases(id) ON DELETE CASCADE
);
INSERT INTO canvas_viewports_v2 (canvas_id, x, y, zoom, updated_at)
SELECT project_id, x, y, zoom, updated_at FROM canvas_viewports;
DROP TABLE canvas_viewports;
ALTER TABLE canvas_viewports_v2 RENAME TO canvas_viewports;
