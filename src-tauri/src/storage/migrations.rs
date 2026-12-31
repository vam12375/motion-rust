use rusqlite::Connection;

use crate::error::AppResult;

/// 按顺序嵌入的迁移脚本，下标 + 1 即为 `PRAGMA user_version` 的目标版本。
const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_init.sql"),
    include_str!("../../migrations/0002_features.sql"),
    include_str!("../../migrations/0003_canvas_perf.sql"),
    include_str!("../../migrations/0004_gateway.sql"),
    include_str!("../../migrations/0005_canvas_node_link.sql"),
    include_str!("../../migrations/0006_canvas_library.sql"),
    include_str!("../../migrations/0007_timeline_keyframes.sql"),
    include_str!("../../migrations/0008_video_layers.sql"),
    include_str!("../../migrations/0009_asset_organization.sql"),
    include_str!("../../migrations/0010_job_recovery.sql"),
];

pub fn run(conn: &mut Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;

    for (index, sql) in MIGRATIONS.iter().enumerate() {
        let version = (index + 1) as i64;
        if version <= current {
            continue;
        }

        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::queue::repository as jobs;

    fn v9() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        for sql in &MIGRATIONS[..9] {
            conn.execute_batch(sql).unwrap();
        }
        conn.execute_batch(
            "PRAGMA user_version = 9;
             INSERT INTO projects VALUES ('p', '旧项目', '16:9', '/tmp', 't', 't');",
        )
        .unwrap();
        conn
    }

    #[test]
    fn v10_failure_rolls_back_schema_and_recovery_data_before_retry() {
        fn snapshot(conn: &Connection, sql: &str) -> Vec<Vec<rusqlite::types::Value>> {
            let mut stmt = conn.prepare(sql).unwrap();
            stmt.query_map([], |row| {
                (0..row.as_ref().column_count())
                    .map(|index| row.get(index))
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
        }

        let mut conn = v9();
        conn.execute_batch(
            "INSERT INTO generation_jobs (id, project_id, provider_id, model, prompt, created_at,
                                          updated_at, status, attempt_count)
             VALUES ('lost','p','tokon','m','p','t','t','queued',0),
                    ('accepted','p','tokon','m','p','t','t','queued',1);
             INSERT INTO job_attempts (id, job_id, attempt_no, started_at, status,
                                       provider_job_id, error_type, error_message)
             VALUES ('lost-attempt','lost',1,'t','failed',NULL,'network','接收响应时断线'),
                    ('accepted-attempt','accepted',1,'t','failed','task-1','network','查询失败');
             CREATE TEMP TRIGGER fail_unknown_recovery BEFORE UPDATE OF status ON generation_jobs
             WHEN NEW.status = 'unknown'
             BEGIN SELECT RAISE(ABORT, 'recovery interrupted'); END;",
        )
        .unwrap();
        let queries = [
            "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name",
            "SELECT * FROM generation_jobs ORDER BY id",
            "SELECT * FROM job_attempts ORDER BY id",
        ];
        let before = queries.map(|sql| snapshot(&conn, sql));

        // 故障发生在新增列/索引、补计数和写入已受理任务的恢复尝试之后。
        let err = run(&mut conn).unwrap_err();
        assert!(err.to_string().contains("recovery interrupted"));
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            9
        );
        assert_eq!(queries.map(|sql| snapshot(&conn, sql)), before);

        conn.execute_batch("DROP TRIGGER fail_unknown_recovery")
            .unwrap();
        run(&mut conn).unwrap();
        run(&mut conn).unwrap();
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            10
        );
        let lost = jobs::get_job(&conn, "lost").unwrap();
        assert_eq!(lost.status, "unknown");
        assert_eq!(lost.attempt_count, 1);
        let accepted = jobs::get_job(&conn, "accepted").unwrap();
        assert_eq!(accepted.status, "running");
        assert_eq!(accepted.remote_task_id.as_deref(), Some("task-1"));
        assert_eq!(accepted.attempt_count, 2);
        assert_eq!(jobs::list_attempts(&conn, "accepted").unwrap().len(), 2);
    }

    #[test]
    fn v9_retries_require_unambiguous_rejections_for_every_attempt() {
        let mut conn = v9();
        conn.execute_batch(
            "INSERT INTO generation_jobs (id, project_id, provider_id, model, prompt, created_at,
                                          updated_at, status, attempt_count, error_type, error_message)
             VALUES
             ('new','p','tokon','m','p','t','t','queued',0,NULL,NULL),
             ('lost','p','tokon','m','p','t','t','queued',1,'network','提交时断线'),
             ('mixed','p','tokon','m','p','t','t','failed',2,'auth','HTTP 401：未授权'),
             ('timeout','p','tokon','m','p','t','t','failed',1,'auth','HTTP 408：令牌错误'),
             ('conflict','p','tokon','m','p','t','t','failed',1,'input','HTTP 409：请求冲突'),
             ('gateway','p','tokon','m','p','t','t','queued',1,'rate_limit','HTTP 502：rate limit'),
             ('canceled','p','tokon','m','p','t','t','canceled',1,NULL,NULL),
             ('unknown','p','tokon','m','p','t','t','unknown',1,'provider_unknown','请手动重试'),
             ('validation','p','tokon','m','p','t','t','failed',1,'input','首帧图片无法加载'),
             ('denied','p','tokon','m','p','t','t','failed',1,'auth','HTTP 403：未授权'),
             ('limited','p','tokon','m','p','t','t','failed',3,'rate_limit','提交连续失败 3 次：HTTP 429：限流');
             INSERT INTO job_attempts (id, job_id, attempt_no, started_at, status, error_type, error_message)
             SELECT id, id, attempt_count, 't', CASE WHEN status = 'unknown' THEN 'running' ELSE 'failed' END,
                    error_type, error_message FROM generation_jobs WHERE attempt_count > 0;
             INSERT INTO job_attempts (id, job_id, attempt_no, started_at, status, error_type, error_message)
             VALUES ('m1','mixed',1,'t','failed','network','接收响应时断线'),
                    ('l1','limited',1,'t','failed','rate_limit','HTTP 429：限流'),
                    ('l2','limited',2,'t','failed','rate_limit','HTTP 429：限流');
             INSERT INTO shots (id, project_id, status, created_at, updated_at) VALUES ('s','p','queued','t','t');
             UPDATE generation_jobs SET attempt_count = 0, shot_id = 's' WHERE id = 'lost';",
        ).unwrap();
        run(&mut conn).unwrap();
        jobs::recover_interrupted(&conn).unwrap();
        let queued = jobs::queued_jobs(&conn, 20).unwrap();
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].id, "new");
        let shot: String = conn
            .query_row("SELECT status FROM shots WHERE id = 's'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(shot, "unknown");
        for id in [
            "lost", "mixed", "timeout", "conflict", "gateway", "canceled", "unknown",
        ] {
            let job = jobs::get_job(&conn, id).unwrap();
            assert_eq!(job.status, "unknown", "{id}");
            assert!(!job.can_retry && job.remote_task_id.is_none());
            assert!(job.error_message.unwrap().contains("核对"));
            assert!(jobs::reset_for_retry(&conn, id).is_err());
        }
        let attempt = &jobs::list_attempts(&conn, "unknown").unwrap()[0];
        assert_eq!(attempt.status, "unknown");
        assert!(attempt.finished_at.is_some());
        let resumed = jobs::reconcile(&conn, "lost", Some("task-1"), false).unwrap();
        assert_eq!(resumed.status, "running");
        assert_eq!(resumed.attempt_count, 2);
        for id in ["validation", "denied", "limited"] {
            assert_eq!(jobs::get_job(&conn, id).unwrap().status, "failed", "{id}");
            assert_eq!(jobs::reset_for_retry(&conn, id).unwrap().status, "queued");
        }
    }

    #[test]
    fn v9_only_recovers_the_last_unambiguous_remote_id() {
        let mut conn = v9();
        conn.execute_batch(
            "INSERT INTO generation_jobs (id, project_id, provider_id, model, prompt, created_at,
                                          updated_at, status, attempt_count, remote_task_id)
             VALUES
             ('retry','p','tokon','m','p','t','t','queued',1,NULL),
             ('stopped','p','tokon','m','p','t','t','canceled',1,NULL),
             ('later','p','tokon','m','p','t','t','queued',2,NULL),
             ('invalid','p','tokon','m','p','t','t','queued',1,NULL),
             ('claimed','p','tokon','m','p','t','t','queued',1,NULL),
             ('bound','p','tokon','m','p','t','t','failed',1,'task-3');
             INSERT INTO job_attempts (id, job_id, attempt_no, started_at, status, provider_job_id)
             VALUES ('a','retry',1,'t','failed','task-1'), ('b','stopped',1,'t','canceled','task-2'),
                    ('c','later',1,'t','failed','old'), ('d','later',2,'t','failed',NULL),
                    ('e','invalid',1,'t','failed','invalid/id'), ('f','claimed',1,'t','failed','task-3');",
        ).unwrap();
        run(&mut conn).unwrap();
        run(&mut conn).unwrap();
        jobs::recover_interrupted(&conn).unwrap();
        assert!(jobs::queued_jobs(&conn, 20).unwrap().is_empty());
        let retry = jobs::get_job(&conn, "retry").unwrap();
        assert_eq!(retry.status, "running");
        assert_eq!(retry.remote_task_id.as_deref(), Some("task-1"));
        assert_eq!(retry.attempt_count, 2);
        let attempts = jobs::list_attempts(&conn, "retry").unwrap();
        assert_eq!(attempts.len(), 2);
        assert_eq!(attempts[0].status, "failed");
        assert_eq!(attempts[1].provider_job_id.as_deref(), Some("task-1"));
        assert_eq!(jobs::get_job(&conn, "stopped").unwrap().status, "canceled");
        for (id, remote) in [("stopped", "task-2"), ("bound", "task-3")] {
            let resumed = jobs::reset_for_retry(&conn, id).unwrap();
            assert_eq!(resumed.status, "running");
            assert_eq!(resumed.remote_task_id.as_deref(), Some(remote));
        }
        for id in ["later", "invalid", "claimed"] {
            assert_eq!(jobs::get_job(&conn, id).unwrap().status, "unknown", "{id}");
        }
    }

    #[test]
    fn upgrades_v6_without_changing_existing_timeline_clips() {
        let mut conn = Connection::open_in_memory().unwrap();
        for sql in &MIGRATIONS[..6] {
            conn.execute_batch(sql).unwrap();
        }
        conn.execute_batch(
            "PRAGMA user_version = 6;
             INSERT INTO projects VALUES ('p', '旧项目', '16:9', '/tmp', 't', 't');
             INSERT INTO timeline_clips (id, project_id, track, start_time, duration, text_content, created_at, updated_at)
             VALUES ('sub', 'p', 'text', 0.5, 1.2, '原字幕', 't', 't');",
        )
        .unwrap();
        run(&mut conn).unwrap();
        run(&mut conn).unwrap();
        let clips = crate::timeline::repository::load_clips(&conn, "p").unwrap();
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].text_content.as_deref(), Some("原字幕"));
        assert_eq!((clips[0].start_time, clips[0].duration), (0.5, 1.2));
        assert!(clips[0].volume_keyframes.is_empty());
        assert!(clips[0].opacity_keyframes.is_empty());
        assert_eq!(clips[0].transform, Default::default());
    }
}
