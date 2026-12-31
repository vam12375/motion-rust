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
