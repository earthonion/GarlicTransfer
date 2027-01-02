//! The Python backend (poc/): Data Transfer with the PS5, and the save ZIPs.
use crate::cancel::{canceled, Cancel};
use crate::error::{Error, Result};
use crate::process::command;
use crate::temp::Temp;
use crate::bail;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

pub struct Python {
    pub resources: PathBuf,
    pub work: PathBuf,
    temp: Arc<Temp>,
    program: OnceLock<PathBuf>,
}

/// Stops a program started by the app.
pub fn stop(child: &mut Child) {
    // Never signal a process number that may belong to another program now.
    if !matches!(child.try_wait(), Ok(None)) {
        return;
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(child.id() as i32, libc::SIGTERM);
    }
    #[cfg(not(unix))]
    let _ = child.kill();
}

impl Python {
    pub fn new(resources: PathBuf, work: PathBuf, temp: Arc<Temp>) -> Self {
        Self { resources, work, temp, program: OnceLock::new() }
    }

    pub fn program(&self) -> &PathBuf {
        self.program.get_or_init(|| crate::process::find_python(&self.resources))
    }

    /// The environment of every backend: UTF-8, this launch's temporary folder.
    pub fn prepare(&self, command: &mut Command) {
        if let Ok(folder) = self.temp.ensure() {
            command.env("TMP", folder).env("TEMP", folder).env("TMPDIR", folder);
        }
        command.current_dir(&self.work).env("PYTHONUTF8", "1").env("PYTHONPATH", &self.resources)
            .env("PYTHONDONTWRITEBYTECODE", "1").env_remove("PYTHONHOME").env_remove("PYTHONSTARTUP");
    }

    pub fn module(&self, module: &str, args: &[&str]) -> Command {
        let mut command = command(self.program());
        command.args(["-u", "-m", &format!("poc.{module}")]).args(args);
        self.prepare(&mut command);
        command
    }

    /// Runs a module that answers with one JSON line at the end.
    pub fn json(&self, module: &str, args: &[&str], failure: &str) -> Result {
        self.run(module, args, None, &Cancel::default(), failure)
    }

    /// The ZIP commands of poc/dt_save_editor.py.
    pub fn zip(&self, args: &[&str], cancel: &Cancel) -> Result {
        self.run("dt_save_editor", args, None, cancel, &format!("ZIP {} failed", args[0]))
    }

    pub fn run(&self, module: &str, args: &[&str], input: Option<&str>, cancel: &Cancel, failure: &str) -> Result {
        cancel.check()?;
        let mut child = self.module(module, args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        let mut stdin = child.stdin.take().unwrap();
        if let Some(input) = input {
            let _ = stdin.write_all(input.as_bytes());
        }
        drop(stdin);
        let mut stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let errors = std::thread::spawn(move || {
            let mut text = Vec::new();
            let _ = stderr.read_to_end(&mut text);
            text
        });
        let child = Arc::new(Mutex::new(child));
        let running = child.clone();
        cancel.on_stop(move || {
            stop(&mut running.lock().unwrap());
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(1));
                let _ = running.lock().unwrap().kill();
            });
        });
        let mut output = Vec::new();
        let _ = stdout.read_to_end(&mut output);
        let errors = errors.join().unwrap_or_default();
        let status = loop {
            if let Some(status) = child.lock().unwrap().try_wait()? {
                break status;
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        if cancel.stopped() {
            return Err(canceled());
        }
        let output = String::from_utf8_lossy(&output).trim().to_string();
        if !status.success() {
            let text = format!("{output}\n{}", String::from_utf8_lossy(&errors).trim()).trim().to_string();
            bail!("{}", if text.is_empty() { failure } else { &text });
        }
        serde_json::from_str(output.lines().last().unwrap_or(""))
            .map_err(|_| Error::new(if output.is_empty() { failure.into() } else { output }))
    }
}
