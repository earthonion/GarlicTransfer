// PS5 errors: when a transfer stops because of the PS5, the activity log and a
// window show the error code and what it means, in English, the way the PS5
// writes its own error codes. Nothing is shown while everything works.
//
// The PS5 never sends the code it shows on its screen (CE-…, NW-…) through
// Data Transfer. What the app sees is the Data Transfer result code of its
// requests, or the PS5 closing the connection at a given step. Each entry
// below names that code and, when it is known, the code the PS5 shows.
(function (root, build) {
  const api = build(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.document) root.GarlicPs5Errors = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
  // Data Transfer results of the power request (cmd 0x91), as shellcore names them.
  const RESULTS = {
    0x11: {
      title: 'PS5 user not found',
      description: 'The PS5 answered "Request User is not exist": none of its users matches the PSN account ID or the pairing that was sent.',
      steps: [
        'Enter the decimal PSN account ID of a user signed in on this PS5, or pair this PS5 again.',
        'If you used a saved pairing, it may belong to another PSN user of this PS5.',
      ],
    },
    0x17: {
      title: 'Hardware mismatch',
      description: 'The PS5 refused the client hardware ID of the request.',
      steps: ['In Settings → Advanced connection settings, set Client hardware ID to 1, 2 or 3, then try again.'],
    },
  };
  // Codes a person may read on the PS5 screen, with the PS5's own words.
  const SCREEN = /\b((?:CE|NW|WS|SU|NP|E1|WC|WV)-\d{5,6}-\d)\b/;

  const hex = value => `0x${Number(value).toString(16)}`;

  // Function = Lookup Link
  // GarlicSaves keeps a lookup of the codes the PS5 shows (CE-…, NW-…), with
  // what each one means. Only for those codes, not for Data Transfer results.
  const LOOKUP = /^[A-Z][A-Z0-9]-\d{5,6}(?:-\d)?$/;
  function lookupUrl(code) {
    const value = String(code || '').trim().toUpperCase();
    return LOOKUP.test(value) ? `https://garlicsaves.com/tools/error-lookup?q=${encodeURIComponent(value)}&platform=all` : '';
  }

  // Function = Result Error
  function resultError(value) {
    const known = RESULTS[value];
    return {
      code: `Data Transfer result ${hex(value)}`,
      title: known?.title || 'Data Transfer refused',
      onPs5: '',
      description: known?.description || `The PS5 refused the Data Transfer request with result ${hex(value)}.`,
      steps: known?.steps || ['Return the PS5 to its home screen, then try again.', 'If it keeps failing, report it with the activity log.'],
    };
  }

  // Function = Closed After The Power Step
  // Upload: the PS5 accepted the power button step, then closed the command
  // connection before asking for anything ("connection closed after 0/24
  // bytes"). On the PS5 this is "Can't transfer data." with an NW-102264
  // error (seen on 14.40).
  function closedAfterPower() {
    return {
      code: 'NW-102264',
      title: 'The PS5 stopped Data Transfer after the power button step',
      onPs5: 'Can\'t transfer data. (NW-102264-…)',
      description: 'The PS5 accepted the power button step, then closed the connection before asking for any save (connection closed after 0/24 bytes).',
      steps: [
        'Start the same transfer again: after this error, the app changes the channel it offers to the PS5 by itself (IPv4 in place of IPv6).',
        'Let GarlicTransfer through the firewall of this PC (Garlic-Firewall-Helper on Windows), and keep the PC and the PS5 on the same network, without a VPN or a guest Wi-Fi.',
        'Re-sign the save for the Account ID of the PS5 user you send it to: a save re-signed for another account is refused.',
        'On the PS5, press OK, go back to the home screen, open Data Transfer again, then retry.',
      ],
    };
  }

  // Function = Screen Code
  function screenCode(code) {
    return {
      code,
      title: 'Error code from the PS5',
      onPs5: code,
      description: `${code} is the code the PS5 showed. GarlicTransfer cannot read more from the PS5 about it.`,
      steps: ['Look the code up on GarlicSaves (button below): it explains most PS5 codes.', 'Report it with the activity log if it comes back.'],
    };
  }

  // Function = Tracker
  // Fed with every log line and the final error of one transfer; returns an
  // error to show (once per code) or null.
  function tracker() {
    let kind = '';
    let powerDone = false;
    let dataStarted = false;
    let closedEarly = false;
    const shown = new Set();
    const once = error => {
      if (!error || shown.has(error.code)) return null;
      shown.add(error.code);
      return error;
    };
    return {
      start(transferKind) {
        kind = String(transferKind || '');
        powerDone = false;
        dataStarted = false;
        closedEarly = false;
        shown.clear();
      },
      line(text) {
        const message = String(text || '');
        if (/\[dt\] power-button simulation signalled/.test(message)) powerDone = true;
        if (/\[data\] connection from|\[data\] completion:/.test(message)) dataStarted = true;
        if (kind === 'upload' && powerDone && !dataStarted && /\[cmd\] session ended: connection closed after 0\/24 bytes/.test(message)) {
          closedEarly = true;
        }
        return null;
      },
      error(text) {
        const message = String(text || '');
        const result = /(?:client rejected Data Transfer with result|power request failed with result) (0x[0-9a-f]+)/i.exec(message)
          || /hardware mismatch \((0x17)\)/i.exec(message);
        if (result) return once(resultError(Number.parseInt(result[1], 16)));
        if (closedEarly || /ended Data Transfer right after the power button step/i.test(message)) return once(closedAfterPower());
        const screen = SCREEN.exec(message);
        if (screen) return once(screenCode(screen[1]));
        return null;
      },
    };
  }

  // Function = Text
  // The error as plain text (log line, Copy button).
  function text(error) {
    const url = lookupUrl(error.code);
    return [
      `PS5 error ${error.code}: ${error.title}`,
      error.onPs5 ? `On the PS5: ${error.onPs5}` : '',
      error.description,
      ...error.steps.map(step => `- ${step}`),
      url ? `Lookup: ${url}` : '',
    ].filter(Boolean).join('\n');
  }

  // Function = Show
  // A window with the code, what the PS5 shows, what it means and what to do.
  // Resolves when it closes. English only, like the PS5's codes.
  function show(error, options: any = {}) {
    const document = options.document || root?.document;
    if (!document?.body || typeof document.createElement('dialog').showModal !== 'function') return Promise.resolve(false);
    const el = (tag, className, content?) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (content !== undefined) node.textContent = content;
      return node;
    };
    return new Promise(resolve => {
      const dialog = el('dialog', 'modal ps5-error-dialog');
      dialog.setAttribute('aria-labelledby', 'ps5ErrorTitle');
      const heading = el('h2', '', 'PS5 error');
      heading.id = 'ps5ErrorTitle';
      const code = el('p', 'ps5-error-code', error.code);
      const title = el('p', 'ps5-error-title', error.title);
      dialog.append(heading, code, title);
      if (error.onPs5) {
        const screen = el('p', 'ps5-error-screen');
        screen.append(el('span', '', 'On the PS5: '), el('strong', '', error.onPs5));
        dialog.append(screen);
      }
      dialog.append(el('p', 'ps5-error-description', error.description));
      const steps = el('ol', 'ps5-error-steps');
      for (const step of error.steps) steps.append(el('li', '', step));
      dialog.append(el('p', 'ps5-error-subtitle', 'What to do'), steps);
      const actions = el('div', 'modal-actions');
      const copy = el('button', '', 'Copy');
      copy.type = 'button';
      const ok = el('button', 'btn-primary', 'OK');
      ok.type = 'button';
      const url = lookupUrl(error.code);
      if (url) {
        const lookup = el('button', 'ps5-error-lookup', 'Look up on GarlicSaves');
        lookup.type = 'button';
        lookup.title = url;
        lookup.addEventListener('click', () => {
          const open = options.openLink || (() => root?.saveTransfer?.openErrorLookup?.(error.code));
          Promise.resolve(open(url)).catch(() => {});
        });
        actions.append(lookup);
      }
      actions.append(copy, ok);
      dialog.append(actions);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(true);
      };
      copy.addEventListener('click', async () => {
        try {
          await (options.copy || (value => root.navigator.clipboard.writeText(value)))(text(error));
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Copy failed';
        }
      });
      ok.addEventListener('click', finish);
      dialog.addEventListener('close', finish);
      document.body.append(dialog);
      dialog.showModal();
      ok.focus();
    });
  }

  return { tracker, show, text, resultError, closedAfterPower, screenCode, lookupUrl, RESULTS };
});
