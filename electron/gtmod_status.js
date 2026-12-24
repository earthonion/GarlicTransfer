// GarlicTransfer Status Mod — status box (gtmod).
// One box at the top of every page that follows whatever is running: PS5
// transfers (pairing, download, upload) and GarlicSaves jobs (decrypt, encrypt,
// resign). It only listens to the app's own events; it never starts, stops or
// changes an operation.
(function () {
  'use strict';
  if (window.__gtmodStatus) return;
  window.__gtmodStatus = true;

  const OPS = {
    download: 'Download from PS5', upload: 'Upload to PS5', 'upload-metadata': 'Upload to PS5',
    pair: 'Pairing', finish: 'Disconnect', local: 'PS5 transfer',
    decrypt: 'Decrypt', encrypt: 'Encrypt', resign: 'Resign',
  };

  // Function = Formatting
  function bytes(value) {
    const n = Math.max(0, Number(value) || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }
  function duration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
    return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
  }
  function ordinal(n) {
    const v = n % 100;
    if (v >= 11 && v <= 13) return `${n}th`;
    return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
  }
  function baseName(value) {
    return String(value || '').split(/[\\/]/).filter(Boolean).pop() || '';
  }

  // Function = Build Box
  const box = document.createElement('div');
  box.id = 'gtmodStatus';
  box.className = 'gtm-status';
  box.dataset.state = 'idle';
  box.setAttribute('role', 'status');
  box.setAttribute('aria-live', 'polite');
  box.innerHTML = '<span class="gtm-op"></span>'
    + '<div class="gtm-main"><div class="gtm-line"><span class="gtm-stage"></span><span class="gtm-meta"></span></div>'
    + '<div class="gtm-bar"><div class="gtm-fill"></div></div></div>'
    + '<button class="gtm-log" type="button" hidden>Show log</button>';
  const opEl = box.querySelector('.gtm-op');
  const stageEl = box.querySelector('.gtm-stage');
  const metaEl = box.querySelector('.gtm-meta');
  const fillEl = box.querySelector('.gtm-fill');
  const logBtn = box.querySelector('.gtm-log');

  // The box takes the place of the app's own top status line, beside Cancel.
  // The app's other status spots are hidden only once the box is in place.
  function mount() {
    if (box.isConnected) return;
    const content = document.querySelector('.main > .status-bar > .status-content');
    if (content) {
      content.appendChild(box);
      box.classList.add('gtm-inbar');
      content.parentElement.classList.add('gtm-merged');
    } else {
      const anchor = document.querySelector('.main > .status-bar');
      if (anchor) anchor.after(box);
      else (document.querySelector('.main') || document.body).prepend(box);
    }
    document.documentElement.classList.add('gtm-on');
    observeAppMessages();
  }

  // Function = App Messages
  // The app's own status lines (top line, Local files card, download session)
  // now show here. While a transfer or save job reports through its events,
  // those events win; otherwise the app's latest message is shown.
  const MESSAGE_SOURCES = ['status', 'mySavesStatus', 'localDownloadSessionStatus'];
  let finishedAt = 0;
  function sameText(a, b) {
    const clean = value => String(value || '').trim().replace(/[.…\s]+$/, '').toLowerCase();
    return clean(a) === clean(b);
  }
  function appMessage(raw) {
    const text = String(raw || '').trim();
    if (!text) return;
    if (state.status === 'active' && state.source !== 'app') return;
    if (['done', 'error', 'canceled', 'waiting'].includes(state.status) && state.source !== 'app'
        && (sameText(text, state.stage) || Date.now() - finishedAt < 2000)) return;
    clearProgress();
    if (text.endsWith('…')) set({ status: 'active', source: 'app', op: 'Working', stage: text.replace(/…$/, ''), detail: '' });
    else set({ status: 'idle', source: 'app', op: '', stage: text, detail: '', endedAt: Date.now() });
  }
  function observeAppMessages() {
    for (const id of MESSAGE_SOURCES) {
      const element = document.getElementById(id);
      if (!element || element.dataset.gtmObserved) continue;
      element.dataset.gtmObserved = 'true';
      new MutationObserver(() => appMessage(element.textContent))
        .observe(element, { childList: true, characterData: true, subtree: true });
    }
    const initial = document.getElementById('status')?.textContent?.trim();
    if (initial && state.status === 'idle' && state.source === null) state.stage = initial;
  }

  // State: one current operation; the last source to report wins.
  let state = {
    status: 'idle', source: null, op: '', stage: 'Nothing running', detail: '',
    done: null, total: null, rate: null, eta: null, startedAt: 0, stageAt: 0,
  };
  let samples = [];

  function set(patch) {
    const now = Date.now();
    const starting = patch.status === 'active' && state.status !== 'active';
    if (starting) { patch.startedAt = now; patch.endedAt = 0; samples = []; }
    if (patch.stage !== undefined && patch.stage !== state.stage) patch.stageAt = now;
    state = { ...state, ...patch };
    schedule();
  }

  // Function = Progress
  // Speed and time left from a sliding 10-second window, for progress that
  // arrives without them.
  function progress(done, total, { rate, eta } = {}) {
    const now = Date.now();
    if (state.done !== null && done < state.done) samples = [];
    samples.push([now, done]);
    while (samples.length > 2 && samples[1][0] <= now - 10000) samples.shift();
    let speed = Number.isFinite(rate) && rate > 0 ? rate : null;
    if (speed === null && samples.length > 1) {
      const [t0, b0] = samples[0];
      if (now - t0 >= 1000 && done > b0) speed = (done - b0) / ((now - t0) / 1000);
    }
    let left = Number.isFinite(eta) && eta > 0 ? eta : null;
    if (left === null && speed && total > done) left = (total - done) / speed;
    state = { ...state, done, total: total > 0 ? total : null, rate: speed, eta: left };
    schedule();
  }
  function clearProgress() {
    samples = [];
    state = { ...state, done: null, total: null, rate: null, eta: null };
  }

  // Function = Render
  const nextFrame = window.requestAnimationFrame?.bind(window) || (callback => setTimeout(callback, 16));
  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    nextFrame(() => { pending = false; render(); });
  }
  function writeText(element, text) {
    if (window.GarlicPrivateText?.fill) window.GarlicPrivateText.fill(element, text);
    else element.textContent = text;
  }
  function render() {
    mount();
    const s = state;
    box.dataset.state = s.status;
    opEl.textContent = s.status === 'idle' ? 'Ready' : (s.op || 'Working');
    writeText(stageEl, s.stage + (s.detail ? ` · ${s.detail}` : ''));
    let meta = '', width = null;
    if (s.status === 'active' && s.done !== null) {
      const parts = [];
      if (s.total) {
        const pct = Math.min(100, s.done / s.total * 100);
        width = pct;
        parts.push(`${pct.toFixed(pct < 10 ? 1 : 0)}%`, `${bytes(s.done)} of ${bytes(s.total)}`);
      } else parts.push(`${bytes(s.done)}`);
      if (s.rate) parts.push(`${bytes(s.rate)}/s`);
      if (s.total && s.eta) parts.push(`${duration(s.eta)} left`);
      else if (s.total && !s.rate) parts.push('estimating…');
      meta = parts.join(' · ');
    } else if (s.status === 'active') {
      meta = `${duration((Date.now() - (s.stageAt || s.startedAt)) / 1000)} elapsed`;
    } else if (['done', 'error', 'canceled'].includes(s.status) && s.startedAt) {
      meta = `took ${duration(((s.endedAt || Date.now()) - s.startedAt) / 1000)}`;
    }
    metaEl.textContent = meta;
    box.dataset.mode = s.status === 'active' && width === null ? 'indeterminate' : 'determinate';
    fillEl.style.width = s.status === 'active' ? (width === null ? '' : `${width}%`) : '';
    logBtn.hidden = s.status !== 'error';
  }
  setInterval(() => { if (state.status === 'active') schedule(); }, 1000);

  function finish(status, stage, source) {
    finishedAt = Date.now();
    set({ status, stage, detail: '', endedAt: finishedAt, source: source || state.source });
    clearProgress();
    schedule();
  }

  // Function = Show Log
  logBtn.addEventListener('click', () => {
    if (state.source === 'editor') {
      const pre = document.getElementById('mySavesLog');
      const panel = pre?.closest('details');
      if ((pre && pre.offsetParent !== null) || (panel && panel.offsetParent !== null)) {
        if (panel) panel.open = true;
        (panel || pre).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
    }
    const dock = document.getElementById('logDock');
    if (dock && !dock.classList.contains('expanded')) document.getElementById('logToggle')?.click();
    dock?.scrollIntoView({ block: 'nearest' });
  });

  // Function = PS5 Transfer Events
  let transferOp = null;
  let upload = null; // Upload to PS5: the file being sent, from the helper's log lines
  function currentTransfer() {
    try {
      // renderer.js keeps the running transfer in a global binding.
      // eslint-disable-next-line no-undef
      if (typeof activeTransfer !== 'undefined' && activeTransfer) transferOp = activeTransfer;
    } catch {}
    return OPS[transferOp] || 'PS5 transfer';
  }
  function transferActive(stage, detail = '') {
    set({ status: 'active', source: 'transfer', op: currentTransfer(), stage, detail });
  }

  window.saveTransfer?.onEvent?.((event) => {
    try {
      switch (event.type) {
        case 'pairingStarted':
          transferOp = 'pair';
          clearProgress();
          transferActive('Waiting for the PS5 to pair');
          break;
        case 'paired':
          transferOp = null;
          finish('done', 'Paired with the PS5', 'transfer');
          break;
        case 'powerRequired':
          set({ status: 'active', source: 'transfer', op: currentTransfer(), stage: 'Press the PS5 power button until it beeps', detail: '' });
          box.dataset.attention = 'true';
          break;
        case 'status': {
          delete box.dataset.attention;
          if (event.message === 'Transfer stopped.') { transferOp = null; upload = null; finish('canceled', 'Transfer stopped', 'transfer'); break; }
          const p = event.progress;
          if (p && p.total) transferActive(`Downloading save ${p.current} of ${p.total}`);
          else transferActive(String(event.message || 'Working'));
          break;
        }
        case 'file-progress': {
          currentTransfer();
          const name = baseName(event.path);
          if (state.source !== 'transfer' || state.status !== 'active') transferActive('Downloading');
          state.detail = name;
          if (event.complete) progress(event.total, event.total, { eta: 0 });
          else progress(event.received, event.total, { rate: event.bytesPerSecond, eta: event.etaSeconds });
          break;
        }
        case 'log': {
          const line = String(event.message || '');
          let m = line.match(/^\[data\] GFP5 id=(\S+) type=2 path=(.*) size=(\d+)\s*$/);
          if (m) {
            upload = { id: m[1], name: baseName(m[2]), size: Number(m[3]) };
            clearProgress();
            set({ status: 'active', source: 'transfer', op: OPS.upload, stage: 'Sending to the PS5', detail: upload.name });
            progress(0, upload.size);
            break;
          }
          m = line.match(/^\[data\] GFP5 chunk id=(\S+) offset=(\d+) bytes=\d+/);
          if (m && upload && m[1] === upload.id) { progress(Number(m[2]), upload.size); break; }
          m = line.match(/^\[data\] GFP5 file complete id=(\S+) bytes=(\d+)/);
          if (m && upload && m[1] === upload.id) {
            progress(upload.size, upload.size, { eta: 0 });
            upload = null;
            transferActive('Waiting for the PS5 to finish');
            clearProgress();
          }
          break;
        }
        case 'entries':
          clearProgress();
          transferActive('Save list loaded');
          break;
        case 'ready':
          delete box.dataset.attention;
          finish('waiting', String(event.message || 'Ready for the next step'), 'transfer');
          break;
        case 'downloaded': {
          const count = Array.isArray(event.entryIds) ? event.entryIds.length : 0;
          finish('done', count ? `Downloaded ${count} save${count === 1 ? '' : 's'}` : 'Download finished', 'transfer');
          break;
        }
        case 'done':
          delete box.dataset.attention;
          upload = null;
          finish('done', event.metadataOnly ? 'Save list ready' : String(event.message || 'Finished'), 'transfer');
          transferOp = null;
          break;
        case 'canceled':
          delete box.dataset.attention;
          upload = null;
          finish('canceled', String(event.message || 'Transfer canceled'), 'transfer');
          transferOp = null;
          break;
        case 'error':
          delete box.dataset.attention;
          upload = null;
          finish('error', String(event.message || 'The transfer failed'), 'transfer');
          transferOp = null;
          break;
        default:
      }
    } catch (error) { console.warn('[gtmod] transfer event:', error); }
  });

  // Function = Save Job Events
  let editorOp = '';
  const READY = /^(Decrypted save is ready to edit\.|Encrypted save is ready\.|Resigned save is ready\.|\d+ encrypted saves are ready\.)$/;
  function editorActive(stage, detail = '') {
    set({ status: 'active', source: 'editor', op: OPS[editorOp] || 'Save job', stage, detail });
  }
  window.saveEditor?.onEvent?.((event) => {
    try {
      if (event.type === 'job') { if (OPS[event.operation]) editorOp = event.operation; return; }
      if (event.type === 'progress') {
        if (state.source !== 'editor' || state.status !== 'active') editorActive('Working');
        const done = Number(event.done) || 0, total = Number(event.total) || 0;
        if (event.phase === 'upload') {
          if (state.stage !== 'Uploading to GarlicSaves') { clearProgress(); editorActive('Uploading to GarlicSaves', state.detail); }
          progress(done, total);
        } else if (event.phase === 'download') {
          if (state.stage !== 'Downloading the result') { clearProgress(); editorActive('Downloading the result', state.detail); }
          progress(done, total);
        }
        return;
      }
      if (event.type === 'error') {
        const text = String(event.message || 'The save job failed');
        if (text === 'Save operation canceled.') finish('canceled', 'Canceled', 'editor');
        else finish('error', text, 'editor');
        return;
      }
      if (event.type !== 'status') return;
      let message = String(event.message || '');
      // Batch encryption prefixes each step with "Save 1 of 3: name — ".
      let detail = '';
      const batch = message.match(/^(Save \d+ of \d+): .*? — (.*)$/);
      if (batch) { detail = batch[1]; message = batch[2]; }
      let m = message.match(/^Preparing (decrypt|encrypt|resign)…$/);
      if (m) { editorOp = m[1]; clearProgress(); editorActive('Preparing', detail); return; }
      if (READY.test(message)) { finish('done', message.replace(/\.$/, ''), 'editor'); return; }
      if (/^Uploading (encrypted save|save files)…$/.test(message)) { clearProgress(); editorActive('Uploading to GarlicSaves', detail); return; }
      if (message === 'Downloading the result…') { clearProgress(); editorActive('Downloading the result', detail); return; }
      m = message.match(/^(decrypt|encrypt|resign): queued at position (\d+) of (\d+)$/);
      if (m) {
        editorOp = m[1];
        clearProgress();
        editorActive(`Queued — ${ordinal(Number(m[2]))} of ${m[3]}`, detail);
        return;
      }
      m = message.match(/^(decrypt|encrypt|resign): (.+)$/);
      if (m) {
        editorOp = m[1];
        const word = m[2];
        const stage = word === 'running' ? 'Running on a volunteer PS5'
          : word === 'queued' ? 'Queued'
            : word === 'done' ? 'Finished on the worker'
              : word.charAt(0).toUpperCase() + word.slice(1);
        clearProgress();
        editorActive(stage, detail);
        return;
      }
      m = message.match(/^Encrypting batch (\d+) of (\d+)/);
      if (m) { editorOp = 'encrypt'; clearProgress(); editorActive(message.replace(/…$/, '')); return; }
      if (message === 'Save operation canceled.') { finish('canceled', 'Canceled', 'editor'); return; }
      if (state.source === 'editor' && state.status === 'active') editorActive(message.replace(/…$/, ''), detail);
    } catch (error) { console.warn('[gtmod] save event:', error); }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { mount(); render(); });
  else { mount(); render(); }
})();
