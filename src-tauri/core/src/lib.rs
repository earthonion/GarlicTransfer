//! GarlicTransfer without its window: settings, library, transfers, save
//! jobs, GarlicSaves. src-tauri shows it.
// The steps of a save job need all these details; a struct would only move them.
#![allow(clippy::too_many_arguments, clippy::type_complexity)]
pub mod accounts;
pub mod app;
pub mod assistant;
pub mod cancel;
pub mod console;
pub mod editor;
pub mod error;
pub mod extra;
pub mod extras;
pub mod files;
pub mod garlic;
pub mod guided;
pub mod host;
pub mod hosted;
pub mod http;
pub mod i18n;
pub mod js;
pub mod layout;
pub mod network;
pub mod oracle;
pub mod pairings;
pub mod platform;
pub mod process;
pub mod project;
pub mod python;
pub mod queue;
pub mod report;
pub mod settings;
pub mod skins;
pub mod storage;
pub mod temp;
pub mod testing;
pub mod titles;
pub mod transfer;
pub mod updates;
pub mod watch;
pub mod worker;
pub mod workspace;
