-- Link generation jobs back to the canvas node that submitted them.
ALTER TABLE generation_jobs ADD COLUMN canvas_node_id TEXT;
