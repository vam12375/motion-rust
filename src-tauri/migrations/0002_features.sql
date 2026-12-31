-- Phase 2-5: canvas, storyboard, batch, queue, assets, timeline

CREATE TABLE canvas_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    node_type TEXT NOT NULL,
    position_x REAL NOT NULL DEFAULT 0,
    position_y REAL NOT NULL DEFAULT 0,
    width REAL,
    height REAL,
    data TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX idx_canvas_nodes_project ON canvas_nodes(project_id);

CREATE TABLE canvas_edges (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    source_node_id TEXT NOT NULL,
    source_handle TEXT,
    target_node_id TEXT NOT NULL,
    target_handle TEXT,
    edge_type TEXT NOT NULL DEFAULT 'reference',
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (source_node_id) REFERENCES canvas_nodes(id) ON DELETE CASCADE,
    FOREIGN KEY (target_node_id) REFERENCES canvas_nodes(id) ON DELETE CASCADE
);
CREATE INDEX idx_canvas_edges_project ON canvas_edges(project_id);

CREATE TABLE canvas_viewports (
    project_id TEXT PRIMARY KEY NOT NULL,
    x REAL NOT NULL DEFAULT 0,
    y REAL NOT NULL DEFAULT 0,
    zoom REAL NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE scenes (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    order_index INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX idx_scenes_project ON scenes(project_id, order_index);

CREATE TABLE shots (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    scene_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    negative_prompt TEXT NOT NULL DEFAULT '',
    duration_seconds REAL NOT NULL DEFAULT 5,
    aspect_ratio TEXT NOT NULL DEFAULT '16:9',
    model TEXT NOT NULL DEFAULT 'mock-video-v1',
    status TEXT NOT NULL DEFAULT 'draft',
    output_asset_id TEXT,
    order_index INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE SET NULL
);
CREATE INDEX idx_shots_project ON shots(project_id, order_index);

CREATE TABLE provider_configs (
    id TEXT PRIMARY KEY NOT NULL,
    provider_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    config TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT INTO provider_configs (id, provider_id, display_name, enabled, config, created_at, updated_at)
VALUES ('provider-mock', 'mock', '本地演示 (Mock)', 1, '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

CREATE TABLE generation_batches (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    provider_id TEXT NOT NULL DEFAULT 'mock',
    model TEXT NOT NULL,
    params TEXT NOT NULL DEFAULT '{}',
    total_jobs INTEGER NOT NULL DEFAULT 0,
    max_jobs INTEGER,
    cost_limit REAL,
    estimated_cost REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX idx_batches_project ON generation_batches(project_id, created_at);

CREATE TABLE generation_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    batch_id TEXT,
    shot_id TEXT,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt TEXT NOT NULL,
    negative_prompt TEXT NOT NULL DEFAULT '',
    params TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'queued',
    progress REAL NOT NULL DEFAULT 0,
    remote_task_id TEXT,
    output_path TEXT,
    output_asset_id TEXT,
    error_type TEXT,
    error_message TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (batch_id) REFERENCES generation_batches(id) ON DELETE SET NULL,
    FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE SET NULL
);
CREATE INDEX idx_jobs_project ON generation_jobs(project_id, created_at);
CREATE INDEX idx_jobs_status ON generation_jobs(status);

CREATE TABLE job_attempts (
    id TEXT PRIMARY KEY NOT NULL,
    job_id TEXT NOT NULL,
    attempt_no INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    provider_job_id TEXT,
    error_type TEXT,
    error_message TEXT,
    response_summary TEXT,
    output_path TEXT,
    FOREIGN KEY (job_id) REFERENCES generation_jobs(id) ON DELETE CASCADE
);
CREATE INDEX idx_attempts_job ON job_attempts(job_id, attempt_no);

CREATE TABLE assets (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    content_hash TEXT NOT NULL DEFAULT '',
    thumbnail_path TEXT,
    media_info TEXT NOT NULL DEFAULT '{}',
    tags TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'import',
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX idx_assets_project ON assets(project_id, created_at);

CREATE TABLE timeline_state (
    project_id TEXT PRIMARY KEY NOT NULL,
    settings TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE timeline_clips (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    asset_id TEXT,
    track TEXT NOT NULL DEFAULT 'video',
    start_time REAL NOT NULL DEFAULT 0,
    duration REAL NOT NULL DEFAULT 5,
    trim_start REAL NOT NULL DEFAULT 0,
    transition TEXT NOT NULL DEFAULT 'none',
    transition_duration REAL NOT NULL DEFAULT 0.5,
    text_content TEXT,
    label TEXT NOT NULL DEFAULT '',
    order_index INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE SET NULL
);
CREATE INDEX idx_timeline_clips_project ON timeline_clips(project_id, track, order_index);

CREATE TABLE exports (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    error_message TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX idx_exports_project ON exports(project_id, created_at);
