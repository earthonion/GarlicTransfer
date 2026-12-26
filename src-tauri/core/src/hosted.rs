//! Save jobs on the volunteer workers of GarlicSaves: send the files, follow
//! the job, download the result.
use crate::cancel::Cancel;
use crate::error::{Error, Result};
use crate::files;
use crate::http::{form, Body, Request, Response};
use crate::js::{list, Js};
use crate::{bail, queue};
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const CHUNK: u64 = 10 * 1024 * 1024;
const MIB: u64 = 1024 * 1024;
/// The largest file that GarlicSaves takes outside a ZIP.
const BARE: u64 = 64_000_000;
/// Code of the error for a file above the size that GarlicSaves takes.
pub const TOO_LARGE: &str = "SAVE_TOO_LARGE";
pub type Emit<'a> = &'a dyn Fn(&str, Value);

#[derive(Clone)]
pub struct Server { pub address: String, pub key: String, pub proxy: String }

pub struct Order<'a> {
    pub operation: &'a str,
    pub platform: &'a str,
    /// "" to decrypt.
    pub account: String,
    pub inputs: &'a [PathBuf],
}

impl Order<'_> {
    fn bytes(&self) -> u64 {
        self.inputs.iter().map(|file| files::stat(file).map_or(0, |stat| stat.len())).sum()
    }
}

/// How far a file is, four times a second at most.
struct Steps<'a> { emit: Emit<'a>, phase: &'static str, total: u64, last: Option<Instant> }

impl Steps<'_> {
    fn at(&mut self, done: u64) {
        let soon = self.last.is_some_and(|last| last.elapsed() < Duration::from_millis(250));
        if !soon || done == self.total {
            self.last = Some(Instant::now());
            (self.emit)("progress", json!({ "phase": self.phase, "done": done, "total": self.total }));
        }
    }
}

pub struct Job { pub id: String, token: String }

/// Work that must end in time: an hour, and more for a large save.
struct Limit<'a> { cancel: &'a Cancel, end: Instant, minutes: u64, operation: &'a str }

impl Limit<'_> {
    fn check(&self) -> Result<()> {
        self.cancel.check()?;
        if Instant::now() >= self.end {
            return Err(Error::coded("ETIMEDOUT", format!("{} timed out after {} minutes", self.operation, self.minutes)));
        }
        Ok(())
    }

    fn sleep(&self, time: Duration) -> Result<()> {
        self.cancel.sleep(time.min(self.end.saturating_duration_since(Instant::now())));
        self.check()
    }
}

impl Server {
    fn origin(&self) -> Result<String> {
        let origin = self.address.trim().trim_end_matches('/');
        let lower = origin.to_lowercase();
        if !lower.starts_with("http://") && !lower.starts_with("https://") {
            bail!("enter a valid GarlicSaves server URL in Settings");
        }
        Ok(origin.into())
    }

    /// One request; the token is that of a job.
    fn ask(&self, limit: &Limit, path: &str, method: &'static str, token: &str, kind: &str, body: Body, seconds: u64) -> Result<Response> {
        limit.check()?;
        let (address, server, token, kind) = (format!("{}{path}", self.origin()?), self.clone(), token.to_string(), kind.to_string());
        limit.cancel.wait(move || {
            let mut request = Request { url: &address, method, headers: Vec::new(), body, timeout: Duration::from_secs(seconds), proxy: &server.proxy }
                .header("X-Worker-Key", server.key.as_str()).header("X-Job-Token", token);
            if !kind.is_empty() {
                request = request.header("Content-Type", kind);
            }
            request.send()
        })
    }

    /// Runs a whole job and writes its result to `output`.
    pub fn run(&self, order: &Order, output: &Path, cancel: &Cancel, emit: Emit) -> Result<String> {
        let minutes = minutes_for(order.bytes());
        let limit = Limit { cancel, end: Instant::now() + Duration::from_secs(minutes * 60), minutes, operation: order.operation };
        let job = self.create(order, &limit, emit)?;
        emit("job", json!({ "jobId": job.id, "operation": order.operation }));
        self.follow(&job, &limit, emit)?;
        emit("status", json!({ "message": "Downloading the result…" }));
        self.download(&job, output, &limit, emit)?;
        Ok(job.id)
    }

    fn create(&self, order: &Order, limit: &Limit, emit: Emit) -> Result<Job> {
        let total = order.bytes();
        // A large body is cut by the proxies in front of GarlicSaves.
        let mut uploads = Vec::new();
        if total > CHUNK {
            let (mut sent, mut steps) = (0, Steps { emit, phase: "upload", total, last: None });
            for input in order.inputs {
                uploads.push(self.upload(input, limit, &mut |size| {
                    sent += size;
                    steps.at(sent);
                    emit("status", json!({ "message": format!("Uploading the save: {} of {} MB", sent / MIB, total.div_ceil(MIB)) }));
                })?);
            }
        }
        let uploads = json!(uploads).to_string();
        let mut fields = vec![("operation", order.operation)];
        match order.operation { "decrypt" => fields.push(("include_sce_sys", "true")), _ => fields.push(("account_id", &order.account)) }
        fields.push(("platform", order.platform));
        if total > CHUNK {
            fields.push(("upload_ids", &uploads));
        }
        let sent: Vec<(&str, &Path)> = if total > CHUNK { Vec::new() } else { order.inputs.iter().map(|file| ("files", file.as_path())).collect() };
        let (kind, body) = form(&fields, &sent)?;
        let result = answer(self.ask(limit, "/api/v1/jobs", "POST", "", &kind, body, 300)?)?;
        let id = result.key("job_id").string();
        if id.is_empty() {
            bail!("GarlicSaves did not return a job ID. Check the dashboard before retrying.");
        }
        Ok(Job { id, token: result.key("job_token").string() })
    }

    fn upload(&self, file: &Path, limit: &Limit, sent: &mut dyn FnMut(u64)) -> Result<String> {
        let name = files::name_of(file).replace(['"', '\r', '\n'], "_");
        let mut source = std::fs::File::open(file)?;
        let size = source.metadata()?.len();
        let start = json!({ "filename": name, "total_size": size, "chunk_size": CHUNK }).to_string();
        let created = answer(self.ask(limit, "/api/upload/init", "POST", "", "application/json", Body::Bytes(start.into_bytes()), 60)?)?;
        let id = created.key("upload_id").string();
        for index in 0..size.div_ceil(CHUNK) {
            source.seek(SeekFrom::Start(index * CHUNK))?;
            let mut data = Vec::new();
            (&mut source).take(CHUNK).read_to_end(&mut data)?;
            if data.len() as u64 != CHUNK.min(size - index * CHUNK) {
                bail!("{name} changed while it was being uploaded");
            }
            let path = format!("/api/upload/{id}/chunk/{index}");
            for attempt in 0.. {
                let mut pause = Duration::from_secs(1 << attempt);
                let error = match self.ask(limit, &path, "POST", "", "application/octet-stream", Body::Bytes(data.clone()), 300) {
                    Ok(response) if response.ok() => break,
                    Ok(response) => {
                        if response.status == 429 {
                            pause = Duration::from_secs(response.header("retry-after").parse().unwrap_or(60).clamp(3, 600));
                        }
                        refusal(response)
                    }
                    Err(error) => error,
                };
                limit.check()?;
                if attempt == 2 {
                    return Err(error);
                }
                limit.sleep(pause)?;
            }
            sent(data.len() as u64);
        }
        answer(self.ask(limit, &format!("/api/upload/{id}/complete"), "POST", "", "", Body::Empty, 60)?)?;
        Ok(id)
    }

    /// A job that runs for minutes: a gateway error must not lose it.
    fn status(&self, job: &Job, limit: &Limit, emit: Emit) -> Result {
        let pauses = [2, 5, 10, 20, 30, 30];
        for attempt in 0.. {
            let answered = self.ask(limit, &format!("/api/v1/jobs/{}", job.id), "GET", &job.token, "", Body::Empty, 30);
            let reason = match answered {
                Ok(response) if response.ok() => match serde_json::from_str(&response.text(CHUNK)?) {
                    Ok(status) => return Ok(status),
                    Err(_) => "network error".into(),
                },
                Ok(response) if response.status == 429 || response.status >= 500 => format!("HTTP {}", response.status),
                Ok(response) => return Err(refusal(response)),
                Err(error) => { limit.check()?; if error.code == "TIMEOUT" { "timeout".to_string() } else { "network error".into() } }
            };
            let Some(pause) = pauses.get(attempt) else {
                bail!("GarlicSaves stopped answering about this job ({reason}). Nothing was changed on this PC; try again in a few minutes.");
            };
            emit("log", json!({ "message": format!("[oracle] GarlicSaves job status: {reason}, retrying in {pause} s ({}/{})", attempt + 1, pauses.len()) }));
            limit.sleep(Duration::from_secs(*pause))?;
        }
        unreachable!()
    }

    fn follow(&self, job: &Job, limit: &Limit, emit: Emit) -> Result<()> {
        let operation = limit.operation;
        let (mut logs, mut previous, mut position) = (0, String::new(), 0);
        let (mut since, mut shown) = (Instant::now(), 0);
        let mut estimate = queue::Estimate::default();
        let say = |message: String| emit("status", json!({ "message": message }));
        loop {
            let answer = self.status(job, limit, emit)?;
            let status = answer.key("status").string();
            let entries = list(answer.key("logs"));
            for entry in entries.iter().skip(logs).filter(|entry| entry.key("msg").truthy()) {
                emit("log", json!({ "message": entry["msg"] }));
            }
            logs = entries.len();
            let now_at = answer.key("queue_position").as_u64().unwrap_or(0);
            let moved = status == "queued" && now_at > 0 && now_at != position;
            if moved {
                position = now_at;
                let left = estimate.update(position).map_or(String::new(), |minutes| format!(", about {minutes} min left"));
                say(format!("{operation}: queued at position {position} of {}{left}", answer.key("queue_total").string()));
            } else if status != previous {
                say(format!("{operation}: {status}"));
            } else {
                let minutes = since.elapsed().as_secs() / 60;
                if minutes > shown {
                    shown = minutes;
                    say(format!("{operation}: {status} for {minutes} min"));
                    if status == "running" && minutes % 10 == 0 {
                        emit("log", json!({ "message": format!("GarlicSaves has been working on this save for {minutes} min. Large saves can take a while; Cancel stops waiting.") }));
                    }
                }
            }
            if status != previous {
                (since, shown) = (Instant::now(), 0);
            }
            match status.as_str() {
                "done" => return Ok(()),
                "failed" => return Err(Error::new(if answer.key("error").truthy() { answer["error"].string() } else { format!("{operation} failed") })),
                "queued" | "running" => {}
                other => bail!("unexpected job status: {other}"),
            }
            limit.sleep(Duration::from_secs(if status == "queued" { 10 } else { 3 }))?;
            previous = status;
        }
    }

    fn download(&self, job: &Job, output: &Path, limit: &Limit, emit: Emit) -> Result<()> {
        let response = self.ask(limit, &format!("/api/v1/jobs/{}/result", job.id), "GET", &job.token, "", Body::Empty, 120)?;
        if !response.ok() {
            return Err(refusal(response));
        }
        let folder = output.parent().unwrap_or(Path::new(""));
        files::make_folder(folder)?;
        let temporary = folder.join(format!("{}.download-{}", files::name_of(output), files::uuid()));
        let mut file = files::create_private(&temporary)?;
        let expected: Option<u64> = response.header("content-length").parse().ok();
        let (send, received) = std::sync::mpsc::channel();
        let read = move || {
            let (mut source, mut buffer, mut size) = (response.reader(), vec![0; 1 << 18], 0);
            loop {
                let count = source.read(&mut buffer)?;
                if count == 0 {
                    return Ok(size);
                }
                std::io::Write::write_all(&mut file, &buffer[..count])?;
                size += count as u64;
                let _ = send.send(size);
            }
        };
        let result = std::thread::scope(|scope| {
            let reading = scope.spawn(|| limit.cancel.wait(read));
            let mut steps = Steps { emit, phase: "download", total: expected.unwrap_or(0), last: None };
            received.iter().take_while(|_| !limit.cancel.stopped()).for_each(|size| steps.at(size));
            reading.join().unwrap()
        }).and_then(|size| {
            if size == 0 || expected.is_some_and(|expected| expected != size) {
                bail!("GarlicSaves returned an empty result");
            }
            files::rename_patiently(&temporary, output)
        });
        if result.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        result
    }
}

fn refusal(response: Response) -> Error {
    let status = response.status;
    let text = response.text(1024 * 1024).unwrap_or_default();
    let message = serde_json::from_str::<Value>(&text).ok().map(|data| data.key("error").string()).filter(|error| !error.is_empty())
        .unwrap_or_else(|| crate::oracle::page_text(&text));
    if let Some((name, size, most)) = too_large(&message) {
        return Error::coded(TOO_LARGE, format!("GarlicSaves does not take {name}: it is {size} MB, and its limit is {most} MB per file for now. \
            Nothing was changed. Your own jailbroken PS5 has no such limit (turn off Use GarlicWorker)."));
    }
    Error::new(format!("GarlicSaves returned HTTP {status}: {}", crate::js::cut(&message, 300)))
}

/// "File too large: sdimg_SAVE is 507MB, max is 64MB" → (name, 507, 64)
fn too_large(message: &str) -> Option<(&str, u64, u64)> {
    let (file, most) = message.split_once("File too large: ")?.1.rsplit_once("MB, max is ")?;
    let (name, size) = file.rsplit_once(" is ")?;
    Some((name, size.trim().parse().ok()?, most.trim().trim_end_matches(['.', 'B', 'M']).trim().parse().ok()?))
}

/// A large save, but not a ZIP.
pub fn needs_zip(file: &Path) -> bool {
    let mut start = [0; 4];
    files::stat(file).is_some_and(|stat| stat.len() > BARE)
        && std::fs::File::open(file).and_then(|mut file| file.read_exact(&mut start)).is_ok() && start != *b"PK\x03\x04"
}

/// The limit, in bytes, that an error of GarlicSaves gives.
pub fn size_limit(error: &Error) -> Option<u64> {
    let most = error.message.split_once("its limit is ").filter(|_| error.code == TOO_LARGE)?.1.split(' ').next()?;
    most.parse::<u64>().ok().map(|most| most * MIB)
}

/// An hour, and one more for each 256 MiB to send and to receive.
fn minutes_for(bytes: u64) -> u64 {
    60 + 60 * (bytes / (256 * MIB))
}

fn answer(response: Response) -> Result {
    if !response.ok() {
        return Err(refusal(response));
    }
    let status = response.status;
    serde_json::from_str(&response.text(CHUNK)?).map_err(|_| Error::new(format!("GarlicSaves returned an invalid response (HTTP {status})")))
}

/// GarlicSaves reads the account in the byte order of param.sfo.
pub fn sfo_account(account: &str) -> String {
    let mut bytes = hex::decode(account).unwrap_or_default();
    bytes.reverse();
    hex::encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    /// A GarlicSaves that answers each request in turn; returns the requests.
    fn server(answers: Vec<(u16, &'static str)>) -> (Server, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let thread = std::thread::spawn(move || answers.into_iter().map(|(status, body)| {
            let (mut socket, _) = listener.accept().unwrap();
            let (mut request, mut buffer) = (Vec::new(), [0; 65536]);
            loop {
                let size = socket.read(&mut buffer).unwrap();
                request.extend(&buffer[..size]);
                let text = String::from_utf8_lossy(&request).to_string();
                let Some((head, sent)) = text.split_once("\r\n\r\n") else { continue };
                let length = head.to_lowercase().lines().find_map(|line| line.strip_prefix("content-length: ").map(|size| size.parse::<usize>().unwrap())).unwrap_or(0);
                if sent.len() >= length || size == 0 {
                    write!(socket, "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                    return text;
                }
            }
        }).collect());
        (Server { address, key: "key".into(), proxy: String::new() }, thread)
    }

    #[test]
    fn runs_a_job() {
        let folder = files::temporary_folder(&std::env::temp_dir(), "garlic-hosted-").unwrap();
        std::fs::write(folder.join("save"), "encrypted").unwrap();
        let (server, requests) = server(vec![(200, r#"{"job_id":"j1","job_token":"t1"}"#),
            (200, r#"{"status":"done","logs":[{"msg":"working"}]}"#), (200, "ZIP")]);
        let lines = std::sync::Mutex::new(Vec::new());
        let order = Order { operation: "decrypt", platform: "ps5", account: String::new(), inputs: &[folder.join("save")] };
        let id = server.run(&order, &folder.join("out.zip"), &Cancel::default(), &|kind, detail| {
            lines.lock().unwrap().push(format!("{kind} {}", detail.key("message").text()));
        }).unwrap();
        assert_eq!((id.as_str(), files::read_text(folder.join("out.zip")).unwrap().as_str()), ("j1", "ZIP"));
        assert_eq!(*lines.lock().unwrap(), ["job ", "log working", "status decrypt: done", "status Downloading the result…", "progress "]);
        let requests = requests.join().unwrap();
        assert!(requests[0].contains("name=\"files\"; filename=\"save\"") && requests[0].contains("encrypted\r\n--") && requests[0].contains("include_sce_sys"));
        assert!(requests[1].to_lowercase().contains("x-job-token: t1"));
        files::remove_tree(&folder).unwrap();
    }

    #[test]
    fn says_why_a_job_is_refused() {
        let (server, _) = server(vec![(403, r#"{"error":"bad key"}"#)]);
        let order = Order { operation: "resign", platform: "ps4", account: "00".into(), inputs: &[] };
        assert_eq!(server.run(&order, Path::new("x"), &Cancel::default(), &|_, _| {}).unwrap_err().message, "GarlicSaves returned HTTP 403: bad key");
        assert_eq!(sfo_account("0011223344556677"), "7766554433221100");
    }

    #[test]
    fn sends_a_large_save_in_parts() {
        let folder = files::temporary_folder(&std::env::temp_dir(), "garlic-hosted-").unwrap();
        std::fs::File::create(folder.join("save")).unwrap().set_len(CHUNK + 5).unwrap();
        let (server, requests) = server(vec![(200, r#"{"upload_id":"u1"}"#), (200, "{}"), (200, "{}"), (200, "{}"), (200, r#"{"job_id":"j1"}"#),
            (200, r#"{"status":"done"}"#), (200, "ZIP")]);
        let lines = std::sync::Mutex::new(Vec::new());
        let order = Order { operation: "decrypt", platform: "ps5", account: String::new(), inputs: &[folder.join("save")] };
        let steps = std::sync::Mutex::new(Vec::new());
        server.run(&order, &folder.join("out.zip"), &Cancel::default(), &|kind, detail| {
            if kind == "progress" { steps.lock().unwrap().push(detail) } else { lines.lock().unwrap().push(detail.key("message").string()) }
        }).unwrap();
        let steps = steps.into_inner().unwrap();
        assert_eq!((steps[0]["phase"].text(), steps[0]["done"].as_u64()), ("upload", Some(CHUNK)));
        assert_eq!(*steps.last().unwrap(), json!({ "phase": "download", "done": 3, "total": 3 }));
        assert_eq!(lines.lock().unwrap()[..2], ["Uploading the save: 10 of 11 MB", "Uploading the save: 10 of 11 MB"]);
        let requests = requests.join().unwrap();
        assert!(requests[0].contains("\"total_size\":10485765") && requests[4].contains("[\"u1\"]"));
        files::remove_tree(&folder).unwrap();
    }

    #[test]
    fn says_that_a_save_is_too_large() {
        let (server, _) = server(vec![(400, r#"{"error":"File too large: sdimg_my is save0 is 507MB, max is 64MB"}"#)]);
        let order = Order { operation: "decrypt", platform: "ps5", account: String::new(), inputs: &[] };
        let error = server.run(&order, Path::new("x"), &Cancel::default(), &|_, _| {}).unwrap_err();
        assert!(error.message.starts_with("GarlicSaves does not take sdimg_my is save0: it is 507 MB, and its limit is 64 MB per file for now."), "{error}");
        assert_eq!(size_limit(&error), Some(64 * MIB));
        assert_eq!((size_limit(&Error::new("its limit is 64 MB")), too_large("File too large")), (None, None));
        assert_eq!([minutes_for(MIB), minutes_for(507 * MIB), minutes_for(1024 * MIB)], [60, 120, 300]);
    }
}
