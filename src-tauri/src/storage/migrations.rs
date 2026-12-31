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
