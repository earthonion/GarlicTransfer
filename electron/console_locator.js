(function expose(root, build) {
  const api = build(root.ConsoleInfo || (typeof require === 'function' ? require('./console_info.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ConsoleLocator = api;
})(typeof window === 'object' ? window : globalThis, function build(info) {
  const { DEFAULT_JB_FIRMWARE, normalizeFirmware, formatFirmware, firmwareEligible, canonicalIPv4, normalizeFirmwareLimit, normalizeConsoles, hasPairingIdentity, sameConsole } = info;

  // Function = Console Locator
  function create(document, tbody, { onSelect = () => {}, onPair = () => {}, onForget = () => {}, isBusy = () => false, pairingAvailable = true } = {}) {
    const uiText = document.defaultView.GarlicI18n?.t || ((source, ...values) =>
      typeof source === 'string' ? source : String.raw({ raw: source }, ...values));
    const rows = new Map();
    let consoles = new Map(), busy = false, firmwareLimit = DEFAULT_JB_FIRMWARE;
    const selected = { jb: '', ofw: '' };
    let menuTarget = null, renderedBusy = null;
    const blocked = () => busy || Boolean(isBusy());
    const ps5 = console => console?.type === 'PS5';
    const allowed = (role, console) => ps5(console) && (role === 'ofw' || firmwareEligible(console.firmware, firmwareLimit));
    const ipNumber = host => host.split('.').reduce((number, octet) => number * 256 + Number(octet), 0);
    const pairingLabels = new Map([['checking', 'Checking…'], ['paired', 'Paired'], ['previous', 'Re-Pair'], ['unpaired', 'Pair'], ['unknown', 'Pair']]);
    const pairingHints = {
      paired: 'This PS5 has been paired and saved.',
      previous: 'PlayStation has updated OFW and needs to be paired again.',
      unpaired: 'Pair your PS5 once to enable save transfers without a jailbroken console on the same network.',
      checking: 'Checking whether this PS5 has been paired…',
      unknown: 'Pairing status unavailable. Refresh the console list to try again.',
    };
    const identity = console => `${console.hostId}:${String(console.firmware).toUpperCase()}`;
    const savedPairing = status => status === 'paired' || status === 'previous';
    const canUsePairing = console => pairingAvailable && ps5(console) && hasPairingIdentity(console.hostId, console.firmware);
    const canForget = console => !blocked() && canUsePairing(console) && savedPairing(console.pairing);
    const menu = document.createElement('div'), forget = document.createElement('button');
    menu.id = 'consolePairingMenu'; menu.className = 'save-context-menu console-pairing-menu'; menu.hidden = true;
    menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', uiText('Pairing options'));
    forget.type = 'button'; forget.setAttribute('role', 'menuitem'); forget.textContent = uiText('Forget');
    menu.appendChild(forget); document.body.appendChild(menu);

    // Function = Pairing Menu Close
    function closeMenu(restoreFocus = false) {
      if (!menuTarget) return;
      const button = menuTarget.button, focused = menu.contains(document.activeElement) ? document.activeElement : null;
      menu.hidden = true; menuTarget = null;
      if (button.getAttribute('aria-haspopup') === 'menu') button.setAttribute('aria-expanded', 'false');
      if (restoreFocus && button.isConnected && !button.disabled) button.focus({ preventScroll: true });
      else focused?.blur();
    }

    // Function = Pairing Menu Target
    function currentMenuConsole() {
      const console = menuTarget && consoles.get(menuTarget.host);
      return console && identity(console) === menuTarget.identity && canForget(console) ? console : null;
    }

    // Function = Pairing Menu
    function openMenu(button, point) {
      const console = consoles.get(button.dataset.host);
      if (!canForget(console)) return false;
      closeMenu();
      menuTarget = { host: console.host, identity: identity(console), button };
      button.setAttribute('aria-expanded', 'true'); menu.hidden = false;
      const rect = button.getBoundingClientRect(), view = document.defaultView;
      const x = point ? point.clientX : rect.left, y = point ? point.clientY : rect.bottom;
      menu.style.left = `${Math.max(0, Math.min(x, view.innerWidth - (menu.offsetWidth || 200)))}px`;
      menu.style.top = `${Math.max(0, Math.min(y, view.innerHeight - (menu.offsetHeight || 48)))}px`;
      forget.focus({ preventScroll: true });
      return true;
    }

    // Function = Pairing Label
    function paintPairing(item, console, locked) {
      const status = pairingLabels.has(console.pairing) ? console.pairing : 'unknown';
      if (item.pairing.dataset.pairing !== status) {
        item.pairing.className = `console-locator-pairing ${status}`;
        item.pairing.dataset.pairing = status;
      }
      const button = item.pairButton, label = uiText(pairingLabels.get(status));
      const eligible = canUsePairing(console), hasMenu = eligible && savedPairing(status);
      const disabled = locked || !eligible || (!hasMenu && status !== 'unpaired');
      const hint = !pairingAvailable ? uiText('Pairing is unavailable. Restart GarlicTransfer to try again.')
        : !ps5(console) ? uiText('Select a discovered PS5 to pair it.')
        : !eligible ? uiText('Pairing requires the console ID and full firmware version. Discover this PS5 again.')
        : uiText(pairingHints[status]);
      if (button.textContent !== label) button.textContent = label;
      if (button.disabled !== disabled) button.disabled = disabled;
      if (button.title !== hint) button.title = hint;
      const description = `${label}: ${hint}`;
      if (button.getAttribute('aria-label') !== description) button.setAttribute('aria-label', description);
      if (hasMenu) {
        if (button.getAttribute('aria-haspopup') !== 'menu') button.setAttribute('aria-haspopup', 'menu');
        if (button.getAttribute('aria-controls') !== menu.id) button.setAttribute('aria-controls', menu.id);
        if (!button.hasAttribute('aria-expanded')) button.setAttribute('aria-expanded', 'false');
      } else {
        for (const attribute of ['aria-haspopup', 'aria-controls', 'aria-expanded']) if (button.hasAttribute(attribute)) button.removeAttribute(attribute);
      }
    }

    // Function = Console Selection
    function update(locked = blocked()) {
      renderedBusy = locked;
      for (const [host, item] of rows) {
        const console = consoles.get(host);
        paintPairing(item, console, locked);
        for (const role of ['jb', 'ofw']) {
          const input = item[role];
          const eligible = allowed(role, console);
          input.disabled = locked || !eligible;
          input.checked = selected[role] === host && eligible;
          const label = role === 'jb' ? uiText('JB helper') : uiText('OFW target');
          input.setAttribute('aria-label', uiText`Use ${console.name} (${host}) as ${label}`);
          input.title = !ps5(console) ? uiText`Select a discovered PS5; this device is ${console.type || uiText('Unknown')}.`
            : role === 'jb' && !normalizeFirmware(console.firmware) ? uiText('JB selection requires known PS5 firmware.')
            : role === 'jb' && !eligible ? uiText`JB selection requires firmware ${formatFirmware(firmwareLimit)} or below.`
            : uiText`Use this PS5 as the ${label}.`;
          item.row.classList.toggle(`${role}-selected`, input.checked);
        }
      }
      if (menuTarget && !currentMenuConsole()) closeMenu(true);
    }

    // Function = Console Row
    function makeRow(host) {
      const row = document.createElement('tr'); row.dataset.host = host; row.className = 'console-locator-row';
      const name = document.createElement('td'), address = document.createElement('td'), firmware = document.createElement('td'), pairing = document.createElement('td');
      address.textContent = host; address.className = 'console-locator-address';
      const type = document.createElement('td'), id = document.createElement('td');
      type.className = 'console-locator-type'; id.className = 'console-locator-id';
      row.append(name, type, address, firmware, id, pairing);
      const pairButton = document.createElement('button');
      pairButton.type = 'button'; pairButton.className = 'console-pair-button';
      pairButton.dataset.action = 'pair-console'; pairButton.dataset.host = host;
      pairing.appendChild(pairButton);
      const item = { row, name, type, firmware, id, pairing, pairButton };
      for (const role of ['jb', 'ofw']) {
        const cell = document.createElement('td'), input = document.createElement('input');
        input.type = 'radio'; input.name = `console-locator-${role}`; input.value = host;
        input.dataset.role = role; input.dataset.host = host;
        cell.className = 'console-locator-pick'; cell.appendChild(input); row.appendChild(cell); item[role] = input;
      }
      return item;
    }

    // Function = Console Rendering
    function render(values = [], options = {}) {
      if (Object.hasOwn(options, 'jbHost')) selected.jb = canonicalIPv4(options.jbHost);
      if (Object.hasOwn(options, 'targetHost')) selected.ofw = canonicalIPv4(options.targetHost);
      if (Object.hasOwn(options, 'firmwareLimit')) firmwareLimit = normalizeFirmwareLimit(options.firmwareLimit);
      const found = new Map(normalizeConsoles(values).map(console => [console.host, console]));
      const ordered = [...found.values()].sort((a, b) => ipNumber(a.host) - ipNumber(b.host)
        || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      consoles = found;
      if (sameConsole(found.get(selected.jb), found.get(selected.ofw))) selected.jb = '';
      const active = tbody.contains(document.activeElement) ? document.activeElement : null;
      for (const [host, item] of rows) if (!found.has(host)) { item.row.remove(); rows.delete(host); }
      tbody.querySelector('.console-locator-empty')?.remove();
      for (const [index, console] of ordered.entries()) {
        let item = rows.get(console.host);
        if (!item) { item = makeRow(console.host); rows.set(console.host, item); }
        item.name.textContent = console.name; item.name.title = console.type || uiText('Unknown console type');
        item.type.textContent = console.type || uiText('Unknown');
        item.id.textContent = console.hostId || uiText('Unknown'); item.id.title = console.hostId || uiText('Unknown');
        item.firmware.textContent = formatFirmware(console.firmware);
        item.firmware.title = typeof console.firmware === 'string' || typeof console.firmware === 'number' ? String(console.firmware) : '';
        if (tbody.children[index] !== item.row) tbody.insertBefore(item.row, tbody.children[index] || null);
      }
      if (!ordered.length) {
        const row = document.createElement('tr'), cell = document.createElement('td');
        row.className = 'console-locator-empty'; cell.colSpan = 8; cell.className = 'empty';
        cell.textContent = uiText('No PlayStations found. Find PlayStations or connect by IPv4.');
        row.appendChild(cell); tbody.appendChild(row);
      }
      update();
      if (active?.isConnected && !active.disabled && document.activeElement !== active) active.focus({ preventScroll: true });
    }

    // Function = Console Choice
    tbody.addEventListener('change', event => {
      const input = event.target.closest('input[type="radio"][data-role]');
      if (!input || !tbody.contains(input) || !input.checked) return;
      const role = input.dataset.role, host = canonicalIPv4(input.dataset.host), console = consoles.get(host);
      if (!['jb', 'ofw'].includes(role) || !console || blocked() || !allowed(role, console)) { update(); return; }
      const opposite = role === 'jb' ? 'ofw' : 'jb';
      selected[role] = host;
      if (sameConsole(console, consoles.get(selected[opposite]))) selected[opposite] = '';
      update(); closeMenu(); onSelect(role, { ...console });
    });

    // Function = Pairing Action
    tbody.addEventListener('click', event => {
      const button = event.target.closest('button[data-action="pair-console"]');
      if (!button || !tbody.contains(button)) return;
      const console = consoles.get(button.dataset.host);
      if (blocked() || !canUsePairing(console) || (console.pairing !== 'unpaired' && console.pairing !== 'previous')) return;
      closeMenu(); onPair({ ...console });
    });
    // Function = Pairing Context Menu
    tbody.addEventListener('contextmenu', event => {
      const button = event.target.closest('button[data-action="pair-console"]');
      if (button && tbody.contains(button) && openMenu(button, event)) event.preventDefault();
    });
    // Function = Pairing Menu Shortcut
    tbody.addEventListener('keydown', event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      const button = event.target.closest('button[data-action="pair-console"]');
      if (button && tbody.contains(button) && openMenu(button)) event.preventDefault();
    });
    // Function = Forget Selected Console
    forget.addEventListener('click', () => {
      const console = currentMenuConsole();
      closeMenu(true);
      if (console) onForget({ ...console });
    });
    // Function = Dismiss Pairing Menu
    function dismissMenu(event) {
      if (menuTarget && !menu.contains(event.target) && !menuTarget.button.contains(event.target)) closeMenu();
    }
    document.addEventListener('click', dismissMenu);
    document.addEventListener('contextmenu', dismissMenu);
    // Function = Pairing Menu Keys
    document.addEventListener('keydown', event => {
      if (menu.hidden) return;
      if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
      else if (event.key === 'Tab') closeMenu(true);
      else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) { event.preventDefault(); forget.focus(); }
    });
    return {
      render,
      // Function = Pairing Update
      updatePairing(host, value) {
        const address = canonicalIPv4(host), item = rows.get(address), console = consoles.get(address);
        if (!item || !console) return false;
        console.pairing = pairingLabels.has(value) ? value : 'unknown';
        const locked = blocked();
        if (locked !== renderedBusy) update(locked);
        else {
          paintPairing(item, console, locked);
          if (menuTarget && !currentMenuConsole()) closeMenu(true);
        }
        return true;
      },
      // Function = Update Console Lock
      setBusy(value) {
        busy = Boolean(value);
        const locked = blocked();
        if (locked !== renderedBusy) update(locked);
      },
      reset() { render([], { jbHost: '', targetHost: '' }); },
    };
  }
  return { ...info, create };
});
