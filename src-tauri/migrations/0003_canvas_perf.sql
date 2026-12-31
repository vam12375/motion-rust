-- Canvas spatial index for viewport queries on 100k+ node graphs.
CREATE VIRTUAL TABLE canvas_node_rtree USING rtree(id, min_x, max_x, min_y, max_y);

INSERT INTO canvas_node_rtree (id, min_x, max_x, min_y, max_y)
SELECT rowid,
       position_x,
       position_x + COALESCE(width, 220.0),
       position_y,
       position_y + COALESCE(height, 90.0)
FROM canvas_nodes;

CREATE INDEX IF NOT EXISTS idx_canvas_edges_source ON canvas_edges(project_id, source_node_id);
CREATE INDEX IF NOT EXISTS idx_canvas_edges_target ON canvas_edges(project_id, target_node_id);

-- Queue retry/backoff metadata.
ALTER TABLE generation_jobs ADD COLUMN next_poll_at TEXT;
ALTER TABLE generation_jobs ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
