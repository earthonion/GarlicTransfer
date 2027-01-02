//! Programs started by the app: never a console window on Windows, and the
//! temporary folder of this launch.
use crate::error::Result;
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    #[cfg(target_os = "linux")]
    if let Some(mount) = std::env::var_os("APPDIR").filter(|_| std::env::var_os("APPIMAGE").is_some()) {
        outside(&mut command, &mount.to_string_lossy());
    }
    command
}

/// Python and the other programs of the system, without the libraries and the
/// settings that the AppImage brings for its own window.
#[cfg(target_os = "linux")]
fn outside(command: &mut Command, mount: &str) {
    for (name, value) in std::env::vars().filter(|(name, value)| value.contains(mount) && !["APPDIR", "APPIMAGE", "PWD"].contains(&name.as_str())) {
        let kept: Vec<&str> = value.split(':').filter(|part| !part.is_empty() && !part.contains(mount)).collect();
        if kept.is_empty() { command.env_remove(name) } else { command.env(name, kept.join(":")) };
    }
}

/// Started on its own: it goes on when the app closes.
pub fn detached(program: &Path, args: &[&str]) -> Result<Child> {
    let mut command = command(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    Ok(command.spawn()?)
}

/// Runs a program to its end, or stops it after `timeout`.
pub fn run(command: &mut Command, timeout: Duration) -> std::io::Result<Output> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let read = |mut source: Box<dyn Read + Send>| std::thread::spawn(move || {
        let mut data = Vec::new();
        let _ = source.read_to_end(&mut data);
        data
    });
    let stdout = read(Box::new(child.stdout.take().unwrap()));
    let stderr = read(Box::new(child.stderr.take().unwrap()));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(15));
    };
    Ok(Output { status, stdout: stdout.join().unwrap_or_default(), stderr: stderr.join().unwrap_or_default() })
}

/// The Python that runs the PS5 protocol: bundled on Windows and macOS.
///
/// Another Python is only used when it has what the protocol needs. The name
/// "python" alone is not enough on Windows: it can be any Python of the PATH
/// (issue #127, "No module named 'cryptography'").
pub fn find_python(resources: &Path) -> PathBuf {
    let folder = resources.join("python");
    let (bundled, installed): (Vec<PathBuf>, &[&str]) = if cfg!(windows) {
        (vec![folder.join("python.exe")], &["python", "py"])
    } else if cfg!(target_os = "macos") {
        (vec![folder.join(crate::updates::arch()).join("bin/python3"), folder.join("bin/python3")],
            &["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3", "python3.14", "python3.13", "python3.12", "python3.11", "python3.10"])
    } else {
        return "python3".into();
    };
    choose_python(bundled, installed.iter().map(PathBuf::from), ready)
}

/// The first Python that is ready, or the bundled one: its error then names
/// the file that is missing, and nothing else of the PC runs in its place.
fn choose_python(bundled: Vec<PathBuf>, installed: impl Iterator<Item = PathBuf>, ready: impl Fn(&PathBuf) -> bool) -> PathBuf {
    let first = bundled[0].clone();
    bundled.into_iter().filter(|python| python.exists()).chain(installed).find(ready).unwrap_or(first)
}

/// Whether this Python starts and has the modules of the PS5 protocol.
pub fn ready(python: &PathBuf) -> bool {
    let check = "import sys; assert sys.version_info >= (3, 10); import cryptography, psutil; \
        from cryptography.hazmat.primitives import cmac; psutil.net_if_addrs()";
    let mut command = command(python);
    command.args(["-c", check]).env_remove("PYTHONHOME").env_remove("PYTHONPATH");
    run(&mut command, Duration::from_secs(20)).is_ok_and(|output| output.status.success())
}

/// What is missing on Linux, where the Python of the system is used.
pub fn missing_python(python: &Path) -> Option<(Vec<&'static str>, String)> {
    let script = "import importlib.util\nprint(','.join(m for m in ['cryptography', 'psutil'] if importlib.util.find_spec(m) is None))";
    let missing: Vec<&str> = match run(command(python).args(["-c", script]), Duration::from_secs(15)) {
        Ok(output) if output.status.success() => {
            let text = String::from_utf8_lossy(&output.stdout).into_owned();
            ["cryptography", "psutil"].into_iter().filter(|name| text.contains(name)).collect()
        }
        _ => vec!["python"],
    };
    if missing.is_empty() {
        return None;
    }
    let release = crate::files::read_text("/etc/os-release").unwrap_or_default();
    let needed = if missing[0] == "python" { vec!["python", "cryptography", "psutil"] } else { missing.clone() };
    Some((missing, install_command(&release, &needed)))
}

fn install_command(os_release: &str, needed: &[&str]) -> String {
    let ids: Vec<String> = os_release.lines().filter_map(|line| line.strip_prefix("ID=").or_else(|| line.strip_prefix("ID_LIKE=")))
        .flat_map(|ids| ids.replace('"', "").to_lowercase().split([' ', '-']).map(str::to_string).collect::<Vec<_>>()).collect();
    let is = |names: &[&str]| ids.iter().any(|id| names.contains(&id.as_str()));
    let (verb, prefix) = if is(&["debian", "ubuntu", "mint", "linuxmint", "pop", "elementary", "zorin", "raspbian", "kali"]) {
        ("sudo apt install", "python3")
    } else if is(&["fedora", "rhel", "centos", "rocky", "almalinux", "nobara"]) {
        ("sudo dnf install", "python3")
    } else if is(&["arch", "manjaro", "endeavouros", "cachyos", "steamos"]) {
        ("sudo pacman -S", "python")
    } else if is(&["opensuse", "suse", "sles"]) {
        ("sudo zypper install", "python3")
    } else {
        let packages: Vec<&str> = needed.iter().copied().filter(|name| *name != "python").collect();
        return format!("python3 -m pip install --user {}", if packages.is_empty() { "cryptography psutil".into() } else { packages.join(" ") });
    };
    let packages: Vec<String> = needed.iter().map(|name| if *name == "python" { prefix.into() } else { format!("{prefix}-{name}") }).collect();
    format!("{verb} {}", packages.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_how_to_install_python() {
        assert_eq!(install_command("ID=ubuntu\nID_LIKE=debian\n", &["psutil"]), "sudo apt install python3-psutil");
        assert_eq!(install_command("ID=\"opensuse-tumbleweed\"", &["python"]), "sudo zypper install python3");
        assert_eq!(install_command("ID=cachyos", &["python", "psutil"]), "sudo pacman -S python python-psutil");
        assert_eq!(install_command("", &["python"]), "python3 -m pip install --user cryptography psutil");
    }

    #[test]
    fn another_python_is_used_only_when_it_is_ready() {
        let folder = std::env::temp_dir().join(format!("gte-python-choice-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let bundled = folder.join("python.exe");
        let installed = || ["python", "py"].map(PathBuf::from).into_iter();
        let choose = |ready: fn(&PathBuf) -> bool| choose_python(vec![bundled.clone()], installed(), ready);
        // Removed by an antivirus, and a Python without the modules in the PATH.
        assert_eq!(choose(|_| false), bundled);
        assert_eq!(choose(|python| python.ends_with("py")), PathBuf::from("py"));
        std::fs::write(&bundled, "").unwrap();
        assert_eq!(choose(|_| true), bundled);
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[cfg(unix)]
    #[test]
    fn stops_a_program_that_never_ends() {
        let error = run(command("sleep").arg("5"), Duration::from_millis(80)).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
    }
}
