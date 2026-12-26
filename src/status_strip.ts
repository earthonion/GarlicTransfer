// Status strip: one line at the top of every page that follows whatever is
// running, PS5 transfers (pairing, download, upload) and GarlicSaves jobs
// (decrypt, encrypt, resign), with the progress, the speed and the time left.
// It only listens to the events of the app: it never starts or stops anything.
(function (root) {
  'use strict';
  const uiText = (source, ...values) => (root.GarlicI18n ? root.GarlicI18n.t(source, ...values)
    : Array.isArray(source) ? source.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '') : source);

  const OPERATIONS = {
    browse: () => uiText('Download from PS5'), download: () => uiText('Download from PS5'), upload: () => uiText('Upload to PS5'), 'upload-metadata': () => uiText('Upload to PS5'),
    pair: () => uiText('Pairing'), finish: () => uiText('Disconnect'), local: () => uiText('PS5 transfer'),
    decrypt: () => uiText('Decrypt'), encrypt: () => uiText('Encrypt'), resign: () => uiText('Resign'),
  };
  const ENDED = ['done', 'error', 'canceled'];
  const WINDOW = 10000;

  // ---- Texts ----

  function size(value) {
    const units = ['B', 'KB', 'MB', 'GB'];
    let number = Math.max(0, Number(value) || 0), unit = 0;
    for (; number >= 1024 && unit < units.length - 1; unit++) number /= 1024;
    return `${number.toFixed(unit === 0 ? 0 : unit === 3 ? 2 : 1)} ${units[unit]}`;
  }

  function duration(seconds) {
    const value = Math.max(0, Math.round(Number(seconds) || 0));
    if (value < 60) return uiText`${value} s`;
    const minutes = Math.floor(value / 60);
    if (minutes < 60) return uiText`${minutes} min ${value % 60} s`;
    return uiText`${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }

  const baseName = path => String(path || '').split(/[\\/]/).filter(Boolean).pop() || '';
  const plain = text => String(text || '').trim().replace(/[.…\s]+$/, '');

  function create({ document, transfers, jobs, activeTransfer = () => null, now = Date.now }) {
    const box = document.createElement('div');
    box.id = 'statusStrip';
    box.className = 'status-strip';
    box.dataset.state = 'idle';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    const part = (tag, name, parent) => {
      const element = document.createElement(tag);
      element.className = `status-strip-${name}`;
      parent.append(element);
      return element;
    };
    const operation = part('span', 'operation', box);
    const main = part('div', 'main', box);
    const line = part('div', 'line', main);
    const stage = part('span', 'stage', line);
    const meta = part('span', 'meta', line);
    const fill = part('div', 'fill', part('div', 'bar', main));
    const log = part('button', 'log', box);
    log.type = 'button';
    log.hidden = true;
    log.textContent = uiText('Show log');

    // One operation at a time: the last one to speak wins.
    let state: any = { status: 'idle', source: null, name: '', stage: uiText('Nothing running'), detail: '', done: null, total: null, rate: null, left: null, started: 0, stageAt: 0, ended: 0 };
    let samples = [];
    let timer = null;

    // ---- State ----

    function set(change) {
      const time = now();
      if (change.status === 'active' && state.status !== 'active') {
        Object.assign(change, { started: time, ended: 0 });
        samples = [];
      }
      if (change.stage !== undefined && change.stage !== state.stage) change.stageAt = time;
      state = { ...state, ...change };
      render();
    }

    /** The speed over the last 10 seconds, when the event does not give it. */
    function progress(done, total, { rate = 0, left = 0 } = {}) {
      const time = now();
      if (state.done !== null && done < state.done) samples = [];
      samples.push([time, done]);
      while (samples.length > 2 && samples[1][0] <= time - WINDOW) samples.shift();
      const [start, before] = samples[0];
      const speed = rate > 0 ? rate : time - start >= 1000 && done > before ? (done - before) / ((time - start) / 1000) : null;
      state = { ...state, done, total: total > 0 ? total : null, rate: speed,
        left: left > 0 ? left : speed && total > done ? (total - done) / speed : null };
      render();
    }

    const cleared = { done: null, total: null, rate: null, left: null };
    function step(source, name, text, detail = '') {
      delete box.dataset.attention;
      set({ status: 'active', source, name, stage: text, detail, ...cleared });
    }

    function end(status, text, source) {
      delete box.dataset.attention;
      set({ status, stage: text, detail: '', ended: now(), source, ...cleared });
    }

    // ---- Page ----

    function figures() {
      if (state.status === 'active' && state.done !== null) {
        const parts = [];
        if (state.total) {
          const percent = Math.min(100, state.done / state.total * 100);
          parts.push(`${percent.toFixed(percent < 10 ? 1 : 0)}%`, `${size(state.done)} / ${size(state.total)}`);
        } else parts.push(size(state.done));
        if (state.rate) parts.push(`${size(state.rate)}/s`);
        if (state.left) parts.push(uiText`${duration(state.left)} left`);
        return parts.join(' · ');
      }
      if (state.status === 'active') return duration((now() - (state.stageAt || state.started)) / 1000);
      return ENDED.includes(state.status) && state.started ? duration(((state.ended || now()) - state.started) / 1000) : '';
    }

    function render() {
      box.dataset.state = state.status;
      operation.textContent = state.status === 'idle' ? uiText('Ready') : state.name || uiText('Working');
      const text = state.stage + (state.detail ? ` · ${state.detail}` : '');
      // Names, paths and addresses are blurred in Privacy mode.
      if (root.GarlicPrivateText?.fill) root.GarlicPrivateText.fill(stage, text); else stage.textContent = text;
      meta.textContent = figures();
      const known = state.status === 'active' && state.done !== null && state.total;
      box.dataset.mode = state.status === 'active' && !known ? 'indeterminate' : 'determinate';
      fill.style.width = known ? `${Math.min(100, state.done / state.total * 100)}%` : '';
      log.hidden = state.status !== 'error';
      // The time that passes, only while something runs.
      if (state.status === 'active') timer ??= setInterval(render, 1000);
      else if (timer !== null) { clearInterval(timer); timer = null; }
    }

    // ---- Events of the PS5 ----

    let kind = null;
    let file = null;
    const running = () => {
      kind = activeTransfer() || kind;
      return (OPERATIONS[kind] || OPERATIONS.local)();
    };

    function logged(text) {
      const start = text.match(/^\[data\] GFP5 id=(\S+) type=2 path=(.*) size=(\d+)\s*$/);
      if (start) {
        kind = 'upload';
        file = { id: start[1], size: Number(start[3]) };
        step('transfer', OPERATIONS.upload(), uiText('Sending to the PS5'), baseName(start[2]));
        progress(0, file.size);
        return;
      }
      const sent = file && text.match(/^\[data\] GFP5 chunk id=(\S+) offset=(\d+) bytes=\d+/);
      if (sent && sent[1] === file.id) { progress(Number(sent[2]), file.size); return; }
      const complete = file && text.match(/^\[data\] GFP5 file complete id=(\S+)/);
      if (complete && complete[1] === file.id) {
        file = null;
        step('transfer', running(), uiText('Waiting for the PS5 to finish'));
      }
    }

    function transfer(event) {
      const text = uiText(plain(event.message) ? String(event.message) : '');
      switch (event.type) {
        case 'pairingStarted': kind = 'pair'; step('transfer', OPERATIONS.pair(), uiText('Waiting for the PS5 to pair')); break;
        case 'paired': kind = null; end('done', uiText('Paired with the PS5'), 'transfer'); break;
        case 'powerRequired':
          step('transfer', running(), uiText('Press the PS5 power button until it beeps'));
          box.dataset.attention = 'true';
          break;
        case 'status':
          if (event.message === 'Transfer stopped.') { kind = file = null; end('canceled', uiText('Transfer stopped.'), 'transfer'); break; }
          step('transfer', running(), event.progress?.total ? uiText`Downloading save ${event.progress.current} of ${event.progress.total}` : text);
          break;
        case 'file-progress':
          if (state.source !== 'transfer' || state.status !== 'active') step('transfer', running(), uiText('Downloading'));
          state.detail = baseName(event.path);
          progress(event.complete ? event.total : event.received, event.total, { rate: event.bytesPerSecond, left: event.complete ? 0 : event.etaSeconds });
          break;
        case 'log': logged(String(event.message || '')); break;
        case 'entries': step('transfer', running(), uiText('Save list loaded')); break;
        case 'ready': end('waiting', text || uiText('Ready for the next step'), 'transfer'); break;
        case 'downloaded': end('done', event.entryIds?.length ? uiText`Downloaded ${event.entryIds.length} save(s)` : uiText('Download finished'), 'transfer'); break;
        case 'done': kind = file = null; end('done', event.metadataOnly ? uiText('Save list ready') : text || uiText('Finished'), 'transfer'); break;
        case 'canceled': kind = file = null; end('canceled', text || uiText('Transfer stopped.'), 'transfer'); break;
        case 'error': kind = file = null; end('error', text || uiText('The transfer failed'), 'transfer'); break;
        default:
      }
    }

    // ---- Events of GarlicSaves ----

    let job = '';
    const jobName = () => (OPERATIONS[job] || (() => uiText('Save job')))();

    function said(message) {
      const several = message.match(/^(Save \d+ of \d+): .*? — (.*)$/);
      const detail = several ? uiText(several[1]) : '';
      const text = several ? several[2] : message;
      const preparing = text.match(/^Preparing (decrypt|encrypt|resign)…$/);
      const order = text.match(/^(decrypt|encrypt|resign): (.+)$/);
      if (preparing || order) job = (preparing || order)[1];
      if (/^Encrypting batch/.test(text)) job = 'encrypt';
      // Progress events say it better.
      if (/^Uploading the save: /.test(text)) return;
      if (text === 'Save operation canceled.') { end('canceled', uiText('Canceled'), 'job'); return; }
      if (/^(?:Decrypted save is ready to edit|(?:Encrypted|Resigned) save is ready|\d+ encrypted saves are ready)\.$/.test(text)) { end('done', uiText(text), 'job'); return; }
      if (/^Uploading (?:encrypted save|save files)…$/.test(text)) { step('job', jobName(), uiText('Uploading to GarlicSaves'), detail); return; }
      const queued = order?.[2].match(/^queued at position (\d+) of (\d+)/);
      const stage = preparing ? uiText('Preparing') : queued ? uiText`In the queue: ${queued[1]} of ${queued[2]}`
        : !order ? uiText(text) : order[2].startsWith('running') ? uiText('Running on a volunteer PS5')
          : order[2].startsWith('queued') ? uiText('Queued') : order[2] === 'done' ? uiText('Finished on the worker') : uiText(text);
      if (stage !== state.stage || jobName() !== state.name || detail !== state.detail || state.status !== 'active') step('job', jobName(), stage, detail); else render();
    }

    function saveJob(event) {
      if (event.type === 'job') job = OPERATIONS[event.operation] ? event.operation : job;
      else if (event.type === 'progress') {
        const stage = event.phase === 'upload' ? uiText('Uploading to GarlicSaves') : uiText('Downloading the result');
        if (state.source !== 'job' || state.status !== 'active' || state.stage !== stage) step('job', jobName(), stage, state.source === 'job' ? state.detail : '');
        progress(Number(event.done) || 0, Number(event.total) || 0);
      } else if (event.type === 'error') {
        const canceled = event.message === 'Save operation canceled.';
        end(canceled ? 'canceled' : 'error', canceled ? uiText('Canceled') : uiText(String(event.message || 'The save job failed')), 'job');
      } else if (event.type === 'status') said(String(event.message || ''));
    }

    // ---- The status lines of the page ----

    /** Shown here too, unless an operation is already reporting. */
    function page(raw) {
      const text = String(raw || '').trim();
      if (!text || state.source && state.status === 'active' && state.source !== 'page') return;
      if (state.source !== 'page' && [...ENDED, 'waiting'].includes(state.status)
        && (plain(text).toLowerCase() === plain(state.stage).toLowerCase() || now() - state.ended < 2000)) return;
      const working = text.endsWith('…');
      set({ status: working ? 'active' : 'idle', source: 'page', name: '', stage: working ? text.slice(0, -1) : text, detail: '', ended: now(), ...cleared });
    }

    // The strip takes the place of the status line, beside Cancel; the other
    // status lines are hidden once it is there.
    const content = document.querySelector('.main > .status-bar > .status-content');
    if (content) {
      content.append(box);
      content.parentElement.classList.add('status-strip-inside');
      document.documentElement.classList.add('status-strip-on');
      const first = document.getElementById('status')?.textContent.trim();
      if (first) state.stage = first;
      for (const id of ['status', 'mySavesStatus', 'localDownloadSessionStatus']) {
        const element = document.getElementById(id);
        if (element) new document.defaultView.MutationObserver(() => page(element.textContent)).observe(element, { childList: true, characterData: true, subtree: true });
      }
    }
    log.addEventListener('click', () => {
      const dock = document.getElementById('logDock');
      if (dock && !dock.classList.contains('expanded')) document.getElementById('logToggle')?.click();
      dock?.scrollIntoView({ block: 'nearest' });
    });
    transfers?.onEvent?.(transfer);
    jobs?.onEvent?.(saveJob);
    render();
    return { box, transfer, saveJob, page, stop: () => clearInterval(timer) };
  }

  if (typeof module === 'object' && module.exports) { module.exports = { create, size, duration }; return; }
  root.GarlicStatusStrip = create({ document: root.document, transfers: root.saveTransfer, jobs: root.saveEditor,
    // The transfer that renderer.ts started.
    activeTransfer: () => (typeof activeTransfer === 'undefined' ? null : activeTransfer) });
})(typeof window === 'object' ? window : globalThis);
