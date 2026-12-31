//! 模型服务商适配层（阶段 3）：能力声明、提交/查询/取消/下载。
pub mod catalog;
pub mod gateway;
pub(crate) mod reference;
pub mod mock;
pub mod registry;
pub mod types;

pub use types::*;
