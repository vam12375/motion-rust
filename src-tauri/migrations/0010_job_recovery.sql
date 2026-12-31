-- 重新生成是新任务，不计入原批次的任务数或预算。
ALTER TABLE generation_jobs ADD COLUMN source_job_id TEXT REFERENCES generation_jobs(id) ON DELETE SET NULL;
CREATE INDEX idx_jobs_source ON generation_jobs(source_job_id) WHERE source_job_id IS NOT NULL;
CREATE INDEX idx_jobs_provider_remote ON generation_jobs(provider_id, remote_task_id) WHERE remote_task_id IS NOT NULL;

-- v9 的尝试记录与计数分开写入，中断后先补齐计数，以免错认最后一次提交。
UPDATE generation_jobs AS j SET attempt_count = (SELECT max(attempt_no) FROM job_attempts WHERE job_id = j.id)
WHERE j.remote_task_id IS NULL AND j.status != 'succeeded'
  AND EXISTS (SELECT 1 FROM job_attempts WHERE job_id = j.id AND attempt_no > j.attempt_count);

-- v9 手动重试会清空主表的远端 ID。只从最后一次尝试找回，不能越过后续的断线提交。
-- 若同一供应商的 ID 已被占用、存在多个候选任务或不符合查询路径规则，保留历史供用户核对。
WITH candidates AS (
    SELECT j.id, trim(a.provider_job_id) AS remote_id,
           count(*) OVER (PARTITION BY j.provider_id, trim(a.provider_job_id)) AS bindings
    FROM generation_jobs j JOIN job_attempts a ON a.job_id = j.id AND a.attempt_no = j.attempt_count
    WHERE j.status IN ('queued','failed','canceled') AND j.remote_task_id IS NULL
      AND a.provider_job_id IS NOT NULL AND a.status IN ('failed','canceled') AND j.attempt_count > 0
      AND NOT EXISTS (SELECT 1 FROM job_attempts b WHERE b.job_id = j.id AND b.attempt_no >= a.attempt_no AND b.id != a.id)
      AND NOT EXISTS (SELECT 1 FROM generation_jobs b WHERE b.provider_id = j.provider_id AND b.remote_task_id = trim(a.provider_job_id))
)
UPDATE generation_jobs SET remote_task_id = c.remote_id FROM candidates c
WHERE generation_jobs.id = c.id AND c.bindings = 1 AND length(c.remote_id) BETWEEN 1 AND 512
  AND c.remote_id NOT IN ('.','..') AND instr(c.remote_id, char(0)) = 0 AND c.remote_id NOT GLOB '*[^A-Za-z0-9_.:~-]*';

-- 用户已请求恢复的任务直接查询，单独记一次尝试。已失败或取消的任务仍等待手动恢复。
INSERT INTO job_attempts (id, job_id, attempt_no, started_at, status, provider_job_id, response_summary)
SELECT lower(hex(randomblob(16))), id, attempt_count + 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'),
       'running', remote_task_id, '升级后恢复原任务，未重新提交'
FROM generation_jobs WHERE status = 'queued' AND remote_task_id IS NOT NULL;
UPDATE generation_jobs SET status = 'running', attempt_count = attempt_count + 1,
    started_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), finished_at = NULL, next_poll_at = NULL,
    error_type = NULL, error_message = NULL, failures = 0
WHERE status = 'queued' AND remote_task_id IS NOT NULL;

-- v9 会根据响应文案把 5xx、408、409 等错误归为鉴权错误或限流。
-- 只有每一次都明确被拒或在本地校验失败，才允许在没有远端 ID 的情况下重试。
WITH history AS (
    SELECT j.id, j.attempt_count, coalesce(a.attempt_no, 1) AS n, a.provider_job_id,
           coalesce(a.status, j.status) AS status,
           CASE WHEN a.id IS NULL THEN j.error_type ELSE a.error_type END AS kind,
           CASE WHEN a.id IS NULL THEN j.error_message ELSE a.error_message END AS message
    FROM generation_jobs j LEFT JOIN job_attempts a ON a.job_id = j.id
    WHERE j.status IN ('queued','failed','canceled') AND j.remote_task_id IS NULL AND j.attempt_count > 0
), rejected AS (
    SELECT id FROM history GROUP BY id, attempt_count
    HAVING count(*) = attempt_count AND count(DISTINCT n) = attempt_count AND min(n) = 1 AND max(n) = attempt_count
       AND min(CASE WHEN status = 'failed' AND provider_job_id IS NULL AND (
            (kind IN ('input','auth') AND message != '' AND message NOT LIKE '%HTTP %')
            OR substr(message, 1, 8) IN ('HTTP 400','HTTP 401','HTTP 403','HTTP 404','HTTP 405',
                                         'HTTP 413','HTTP 415','HTTP 422','HTTP 429')
            OR message LIKE '提交连续失败 3 次：HTTP 429：%'
       ) THEN 1 ELSE 0 END) = 1
)
UPDATE generation_jobs
SET status = 'unknown', next_poll_at = NULL, finished_at = NULL, error_type = 'provider_unknown',
    error_message = '旧版任务是否已受理尚不明确，请先到服务商后台核对。' || coalesce(error_message, '')
WHERE status IN ('queued','failed','canceled') AND remote_task_id IS NULL AND attempt_count > 0
  AND id NOT IN (SELECT id FROM rejected);

UPDATE generation_jobs SET error_message = '提交中断，请先到服务商后台核对是否已受理。', next_poll_at = NULL
WHERE status = 'unknown' AND coalesce(error_message, '') NOT LIKE '%核对%';
UPDATE job_attempts SET status = 'unknown', finished_at = coalesce(finished_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    error_type = 'provider_unknown', error_message = '提交中断，请先到服务商后台核对是否已受理。'
WHERE status = 'running' AND job_id IN (SELECT id FROM generation_jobs WHERE status = 'unknown');

UPDATE shots SET status = 'unknown'
WHERE output_asset_id IS NULL AND id IN (SELECT shot_id FROM generation_jobs WHERE status = 'unknown')
  AND id NOT IN (SELECT shot_id FROM generation_jobs WHERE shot_id IS NOT NULL
                  AND status IN ('queued','submitting','running','downloading','cancel_requested'));
