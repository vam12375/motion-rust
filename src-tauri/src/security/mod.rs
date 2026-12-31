//! 系统钥匙串访问与密钥脱敏。
//!
//! API Key 只保存在操作系统钥匙串中（macOS Keychain / Windows Credential Manager），
//! 不写入 SQLite、项目目录、日志或前端返回值。

use keyring::Entry;

use crate::error::{AppError, AppResult};

const SERVICE: &str = "com.motionrust.app";

fn entry(account: &str) -> AppResult<Entry> {
    Entry::new(SERVICE, account)
        .map_err(|err| AppError::Internal(format!("无法访问系统钥匙串：{err}")))
}

pub fn set_secret(account: &str, secret: &str) -> AppResult<()> {
    entry(account)?
        .set_password(secret)
        .map_err(|err| AppError::Internal(format!("保存密钥到系统钥匙串失败：{err}")))
}

pub fn get_secret(account: &str) -> AppResult<Option<String>> {
    match entry(account)?.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(AppError::Internal(format!("读取系统钥匙串失败：{err}"))),
    }
}

pub fn delete_secret(account: &str) -> AppResult<()> {
    match entry(account)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(AppError::Internal(format!("删除系统钥匙串条目失败：{err}"))),
    }
}

/// 脱敏展示：只保留前 4 位与后 4 位。
pub fn mask_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= 8 {
        return "••••".to_string();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}••••{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_secrets() {
        assert_eq!(mask_secret("sk-1234567890abcd"), "sk-1••••abcd");
        assert_eq!(mask_secret("short"), "••••");
        assert!(!mask_secret("sk-abcdefghijklmnop").contains("efghijkl"));
    }
}
