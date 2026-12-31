use std::collections::HashMap;

use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, params};
use tauri::State;

use crate::AppState;
use crate::error::{AppError, AppResult};

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn get_all(conn: &Connection) -> AppResult<HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT key, value FROM app_settings")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut settings = HashMap::new();
    for row in rows {
        let (key, value) = row?;
        settings.insert(key, value);
    }
    Ok(settings)
}

pub fn set(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    if key.trim().is_empty() || key.chars().count() > 64 {
        return Err(AppError::Validation("设置项名称无效".into()));
    }
    if value.chars().count() > 1024 {
        return Err(AppError::Validation("设置值过长".into()));
    }

    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_iso()],
    )?;
    Ok(())
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> AppResult<HashMap<String, String>> {
    state.db.call(|conn| get_all(conn)).await
}

#[tauri::command]
pub async fn setting_set(state: State<'_, AppState>, key: String, value: String) -> AppResult<()> {
    state.db.call(move |conn| set(conn, &key, &value)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::Db;

    #[test]
    fn settings_roundtrip_and_upsert() {
        let db = Db::open_in_memory().unwrap();

        db.with_conn(|conn| {
            set(conn, "defaultAspectRatio", "16:9")?;
            set(conn, "defaultAspectRatio", "9:16")?;

            let settings = get_all(conn)?;
            assert_eq!(
                settings.get("defaultAspectRatio").map(String::as_str),
                Some("9:16")
            );
            assert!(set(conn, " ", "x").is_err());
            Ok(())
        })
        .unwrap();
    }
}
