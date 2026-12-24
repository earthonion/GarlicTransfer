'use strict';

(function (root) {
  function create({ document, api, actions }) {
    const $ = id => document.getElementById(id);
    let session = null, phase = 'setup', entries = [], users = [], selected = null, choice = null;
    let matches = [], generation = 0, downloaded = false, message = '';
    let available = new Set(), showAll = false, checking = false, incomplete = false, choosing = false;
    const running = () => ['browsing', 'backing', 'finishing', 'preparing', 'uploading'].includes(phase);
    const ownsTransfer = () => Boolean(session) && !['complete', 'error'].includes(phase);
    const namedUser = user => user ? (root.YouTubeMode?.enabled ? 'PS5 user' : user.name || 'PS5 user') : 'PS5 user';

    function gameList() {
      return entries.filter(entry => entry.kind === 'save' && /^(?:PPSA|CUSA)\d{5}$/i.test(entry.title || '')
        && users.some(user => String(user.id).toLowerCase() === String(entry.owner).toLowerCase()
          && /^(?!0+$)[0-9a-f]{16}$/i.test(user.accountId || '')));
    }

    function button(label, detail, action, active = false) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'guided-choice';
      row.classList.toggle('selected', active);
      row.setAttribute('aria-pressed', String(active));
      const name = document.createElement('strong'); name.textContent = label;
      const description = document.createElement('span'); description.textContent = detail;
      row.append(name, description); row.addEventListener('click', action);
      return row;
    }

    function render() {
      const authorized = actions.authorized();
      const consoles = actions.consoles().filter(console => console.type === 'PS5');
      const target = actions.target();
      const step = !session || phase === 'browsing' ? 'Connect'
        : ['ready', 'uploading', 'complete'].includes(phase) ? 'Upload' : 'Choose';
      for (const name of ['Connect', 'Choose', 'Upload']) {
        $('guidedStep' + name).setAttribute('aria-current', name === step ? 'step' : 'false');
      }
      $('guidedAuth').hidden = authorized;
      $('guidedConsole').hidden = !authorized || Boolean(session);
      $('guidedSignin').disabled = actions.busy();
      $('guidedFind').disabled = actions.busy();
      const list = $('guidedConsoles');
      list.replaceChildren(...consoles.map(console => {
        const paired = console.pairing === 'paired';
        const item = button(root.YouTubeMode?.enabled ? 'PS5 console' : console.name || 'PS5 console',
          paired ? 'Paired' : console.pairing === 'checking' ? 'Checking pairing…' : 'Pairing required',
          () => actions.select(console), console.host === target?.host);
        item.classList.toggle('guided-paired', paired);
        item.disabled = actions.busy();
        return item;
      }));
      $('guidedEmptyConsoles').hidden = consoles.length > 0;
      $('guidedPair').hidden = !consoles.length;
      $('guidedPair').disabled = !target || actions.busy() || target.pairing === 'checking';
      $('guidedPair').textContent = target?.pairing === 'paired' ? 'Read games from PS5' : 'Pair PS5';
      $('guidedGames').hidden = !session || !['games', 'catalog', 'matches'].includes(phase);
      const games = gameList();
      const hasMatch = entry => available.has(entry.title.toUpperCase());
      const visible = showAll ? [...games].sort((a, b) => Number(hasMatch(b)) - Number(hasMatch(a))) : games.filter(hasMatch);
      $('guidedGameList').replaceChildren(...visible.map(entry => {
        const user = users.find(user => String(user.id).toLowerCase() === String(entry.owner).toLowerCase());
        const row = document.createElement('div'); row.className = 'guided-game-row';
        const detail = `${entry.title} · ${namedUser(user)}`;
        const game = button(entry.name || entry.title, detail, () => selectGame(entry, user), selected?.entry.id === entry.id);
        game.disabled = !hasMatch(entry) || choosing;
        const importButton = document.createElement('button');
        importButton.type = 'button'; importButton.textContent = 'Import my own save'; importButton.disabled = choosing;
        importButton.setAttribute('aria-label', `Import my own save for ${entry.name || entry.title}`);
        importButton.addEventListener('click', () => void selectImport(entry, user));
        row.append(game, importButton);
        return row;
      }));
      $('guidedShowAll').hidden = !games.length;
      $('guidedShowAll').textContent = showAll ? 'Show Save DB matches only' : 'Show all games';
      $('guidedShowAll').setAttribute('aria-pressed', String(showAll));
      $('guidedEmptyGames').hidden = visible.length > 0;
      $('guidedEmptyGames').textContent = !games.length ? 'No saved games with a linked PSN account were found.'
        : checking ? 'Checking which games have community saves…'
        : incomplete ? 'Some Save DB matches could not be checked. Show all games to import your own save.'
        : 'No games have a Save DB match. Show all games to import your own save.';
      $('guidedMatches').hidden = !['catalog', 'matches'].includes(phase);
      $('guidedImportNotice').hidden = !choice?.inputs;
      $('guidedGameTitle').textContent = selected ? `${selected.entry.name || selected.entry.title} · ${selected.entry.title}` : '';
      $('guidedMatchList').replaceChildren(...matches.map(entry => button(entry.title,
        [entry.description || 'Community save', `${entry.score} points`].join(' · '), () => { choice = entry; render(); }, choice?.id === entry.id)));
      $('guidedEmptyMatches').hidden = phase !== 'matches' || matches.length > 0 || Boolean(choice?.inputs);
      $('guidedBackup').disabled = !choice || phase !== 'matches' || actions.busy();
      $('guidedReady').hidden = !['ready', 'uploading', 'complete'].includes(phase);
      $('guidedUpload').disabled = phase !== 'ready' || actions.busy();
      $('guidedUpload').hidden = phase === 'complete';
      $('guidedReadyHeading').textContent = phase === 'complete' ? 'Replacement sent' : 'Replacement ready';
      $('guidedBackupLocation').hidden = !downloaded;
      $('guidedReset').hidden = !session || running();
      $('guidedCancel').hidden = !ownsTransfer() || !running();
      $('guidedStatus').textContent = message;
    }

    async function readGames() {
      if (!actions.authorized() || actions.busy() || session || phase !== 'setup') return;
      const target = actions.target();
      if (!target) return;
      if (target.pairing !== 'paired') { await actions.pair(target); render(); return; }
      phase = 'browsing'; message = 'Connecting to PS5 and reading your games…'; render();
      try {
        session = await api.guidedBegin(target.hostId);
        if (!await actions.browse(session)) throw new Error("Could not open the PS5 download session.");
      } catch (error) { fail(error); }
    }

    async function selectGame(entry, user) {
      if (!['games', 'catalog', 'matches'].includes(phase) || choosing) return;
      const request = ++generation;
      selected = { entry, user }; choice = null; matches = [];
      phase = 'catalog'; message = 'Finding matching community saves…'; render();
      try {
        const result = await api.guidedCatalog(entry.title);
        if (request !== generation) return;
        matches = result; phase = 'matches';
        message = matches.length ? 'Choose a community save to replace your original save.' : 'There are no community saves for this exact game ID.';
      } catch (error) {
        if (request !== generation) return;
        phase = 'games'; message = error.message;
      }
      render();
    }

    async function checkMatches() {
      const current = session;
      checking = true; render();
      try {
        const result = await api.guidedAvailableTitles(gameList().map(entry => entry.title));
        if (session !== current) return;
        available = new Set(result.titles); incomplete = result.incomplete;
      } catch {
        if (session !== current) return;
        incomplete = true;
      } finally {
        if (session === current) { checking = false; render(); }
      }
    }

    async function selectImport(entry, user) {
      if (!['games', 'catalog', 'matches'].includes(phase) || choosing) return;
      const current = session;
      choosing = true; render();
      try {
        const inputs = await actions.chooseImport();
        if (session !== current || !['games', 'catalog', 'matches'].includes(phase) || !inputs?.length) return;
        generation++;
        selected = { entry, user }; choice = { inputs }; matches = [];
        phase = 'matches'; message = 'Your local save is selected. Back up the original to prepare the import.';
      } catch (error) {
        if (session === current) message = error.message;
      } finally {
        choosing = false; render();
      }
    }

    async function backup() {
      if (!choice || phase !== 'matches' || actions.busy()) return;
      phase = 'backing'; downloaded = false;
      message = 'Downloading your original save into a separate backup folder…'; render();
      try { if (!await actions.download([selected.entry.id])) throw new Error("Could not start the original save backup."); } catch (error) { fail(error); }
    }

    async function finishBackup() {
      if (phase !== 'backing' || !downloaded) return;
      phase = 'finishing'; render();
      try {
        const entry = entries.find(entry => entry.id === selected.entry.id);
        if (!entry?.libraryEntryId) throw new Error('A complete original save backup could not be verified.');
        await api.guidedBackup(session.id, { libraryEntryId: entry.libraryEntryId, titleId: entry.title,
          userId: String(selected.user.id).toLowerCase(), accountId: selected.user.accountId });
        message = 'Backup verified. Closing the PS5 download session…'; render();
        await actions.finish();
      } catch (error) { fail(error); }
    }

    async function prepare() {
      if (phase !== 'finishing') return;
      phase = 'preparing'; message = choice.inputs ? 'Verifying and resigning your imported save…'
        : 'Downloading and resigning the community save for your PS5 account…'; render();
      try {
        const prepared = await api.guidedPrepare(session.id, choice.id, choice.inputs);
        if (phase !== 'preparing') return;
        const count = prepared.slotCount;
        phase = 'ready'; message = `${count} save ${count === 1 ? 'slot' : 'slots'} ready for your PS5 account. Other slots will be restored from your backup.`;
        render();
      } catch (error) { fail(error); }
    }

    async function upload() {
      if (phase !== 'ready' || actions.busy()) return;
      if (!await actions.confirm('The upload includes the replacement slots and keeps the other slots from your backup. Continue? The PS5 may require deleting the existing saved data for this game before importing.')) return;
      if (phase !== 'ready' || actions.busy()) return;
      phase = 'uploading'; message = 'Follow the on-screen PS5 upload instructions…'; render();
      try { await actions.upload(session.id); } catch (error) { fail(error); }
    }

    function fail(error) {
      phase = session ? 'error' : 'setup';
      message = `Stopped: ${error?.message || error || 'Transfer failed.'} Any completed backup is kept.`;
      render();
    }

    function handle(event) {
      if (!session) { if (event.type === 'paired') render(); return; }
      if (event.type === 'entries' && ['browsing', 'backing'].includes(phase)) {
        entries = event.entries || []; users = event.users || users;
      }
      if (event.type === 'ready') {
        if (phase === 'browsing') {
          users = event.users || users; phase = 'games'; message = ''; void checkMatches();
        } else if (phase === 'backing' && downloaded) void finishBackup();
      }
      if (event.type === 'downloaded' && phase === 'backing' && event.entryIds?.includes(selected.entry.id)) downloaded = true;
      if (event.type === 'done' && phase === 'finishing') void prepare();
      else if (event.type === 'done' && phase === 'uploading') {
        phase = 'complete'; message = 'Replacement sent to your PS5. Keep your original backup.'; render();
      }
      if ((event.type === 'error' || event.type === 'canceled' || event.type === 'status' && event.message === 'Transfer stopped.') && (running() || ['games', 'catalog', 'matches'].includes(phase))) fail(event.message);
    }

    async function reset() {
      if (running()) return;
      if (actions.sessionOpen()) await actions.cancel();
      generation++; session = null; phase = 'setup'; entries = []; users = []; selected = null; choice = null;
      matches = []; available = new Set(); showAll = false; checking = false; incomplete = false; downloaded = false; message = ''; render();
    }
    $('guidedSignin').addEventListener('click', actions.signIn);
    $('guidedFind').addEventListener('click', actions.discover);
    $('guidedPair').addEventListener('click', () => void readGames());
    $('guidedShowAll').addEventListener('click', () => { showAll = !showAll; render(); });
    $('guidedBackup').addEventListener('click', () => void backup());
    $('guidedUpload').addEventListener('click', () => void upload());
    $('guidedReset').addEventListener('click', () => void reset());
    $('guidedCancel').addEventListener('click', async () => {
      const preparing = phase === 'preparing';
      generation++; fail('Canceled.');
      if (preparing) await actions.cancelPrepare(); else await actions.cancel();
    });
    $('guidedBackupLocation').addEventListener('click', () => { if (session) actions.openBackup(session.root); });
    return { render, handle, ownsTransfer, status(event) {
      if (phase === 'preparing' && ['status', 'error'].includes(event.type)) { message = event.message || message; render(); }
    } };
  }
  if (typeof module === 'object' && module.exports) module.exports = { create };
  else root.GarlicGuidedMode = { create };
})(typeof window !== 'undefined' ? window : globalThis);
