(function expose(root, build) {
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YouTubeMode = api.create(root.document, { bridge: () => root.saveTransfer });
})(typeof window === 'object' ? window : globalThis, function build() {
  const hiddenTitle = 'Hidden in Privacy mode';
  const hiddenLog = 'Activity log hidden in Privacy mode.';
  const pathLabels = '.cmp-file-open, .cmp-file-placeholder > .cmp-tree-label, .workspace-tree-label, #editorFileName, #workspaceFiles td:not(.workspace-tree-name):first-child';
  const selectKinds = new Map([
    ['consoleSelect', 'Console'], ['cmpUserSelect', 'User'], ['localUserSelect', 'User'],
    ['userSelect', 'User'], ['targetAccountSelect', 'Account'], ['resignAccountSelect', 'Account'],
    ['uploadSaveSelect', 'Save'],
  ]);

  // Function = Recording Privacy
  function create(document, { bridge = () => document.defaultView?.saveTransfer, initialEnabled } = {}) {
    const view = document.defaultView || globalThis;
    const text = value => view.GarlicI18n?.t(value) || value;
    const query = new URLSearchParams(view.location?.search || '');
    let enabled = initialEnabled === undefined ? query.get('youtubeMode') === '1' : initialEnabled === true;
    let pending = false, disposed = false, retryValue = null;
    const optionLabels = new WeakMap(), titleValues = new WeakMap();
    const options = new Set(), titles = new Set(), aliases = new Map();
    let checkbox, status, retryButton, observer;

    // Function = Private Option Label
    function optionText(option) {
      return option?.textContent || '';
    }

    // Function = Option Alias
    function optionAlias(option, kind) {
      if (kind === 'Save' && option.dataset.privacyLabel) return option.dataset.privacyLabel;
      let values = aliases.get(kind);
      if (!values) { values = new Map(); aliases.set(kind, values); }
      if (!values.has(option.value)) values.set(option.value, values.size + 1);
      return `${text(kind)} ${values.get(option.value)}`;
    }

    // Function = Private Path
    function markPath(element) {
      if (!element?.matches?.(pathLabels)) return;
      element.toggleAttribute('data-youtube-path', /(?:^|[\s:(])(?:[a-z]:[\\/]|\\\\|\/(?!\/))/i.test(element.textContent || ''));
    }

    // Function = Restore Option
    function restoreOption(option) {
      const previous = optionLabels.get(option);
      if (previous && option.getAttribute('label') === previous.mask) {
        if (previous.raw === null) option.removeAttribute('label');
        else option.setAttribute('label', previous.raw);
      }
      optionLabels.delete(option); options.delete(option);
    }

    // Function = Mask Option
    function maskOption(option) {
      const select = option.parentElement?.closest('select');
      const kind = selectKinds.get(select?.id);
      if (!kind) return;
      const previous = optionLabels.get(option);
      const current = option.getAttribute('label');
      const raw = previous && current === previous.mask ? previous.raw : current;
      const sentinel = !option.value || ['localfolder', 'unassigned', '__other__', 'other'].includes(option.value.toLowerCase());
      if (!enabled || sentinel) {
        restoreOption(option);
        return;
      }
      const mask = optionAlias(option, kind);
      optionLabels.set(option, { raw, mask }); options.add(option);
      if (current !== mask) option.setAttribute('label', mask);
    }

    // Function = Restore Tooltip
    function restoreTitle(element) {
      const previous = titleValues.get(element);
      if (previous && element.getAttribute('title') === text(hiddenTitle)) element.setAttribute('title', previous.raw);
      titleValues.delete(element); titles.delete(element);
    }

    // Function = Mask Tooltip
    function maskTitle(element) {
      if (!element.hasAttribute('title')) { titleValues.delete(element); titles.delete(element); return; }
      if (element.matches('#privacyToggleLabel, #consoleLocatorRows .console-pair-button')) { restoreTitle(element); return; }
      const value = element.getAttribute('title');
      if (!enabled) {
        restoreTitle(element);
        return;
      }
      if (value !== text(hiddenTitle)) titleValues.set(element, { raw: value });
      titles.add(element);
      if (value !== text(hiddenTitle)) element.setAttribute('title', text(hiddenTitle));
    }

    // Function = Privacy Updates
    function sync(root = document) {
      if (disposed || !root) return;
      if (root.nodeType === 3) {
        const option = root.parentElement?.closest('option');
        if (option) maskOption(option);
        markPath(root.parentElement?.closest(pathLabels));
        return;
      }
      if (root.nodeType === 1) {
        if (root.tagName === 'OPTION') maskOption(root);
        else if (root.tagName === 'SELECT' && selectKinds.has(root.id)) for (const option of root.options) maskOption(option);
        maskTitle(root);
        markPath(root);
      }
      for (const option of root.querySelectorAll?.('select option') || []) maskOption(option);
      for (const element of root.querySelectorAll?.('[title]') || []) maskTitle(element);
      for (const element of root.querySelectorAll?.(pathLabels) || []) markPath(element);
    }

    // Function = Privacy Watcher
    function watch() {
      observer?.disconnect();
      if (enabled && !disposed) observer?.observe(document.documentElement, {
        childList: true, subtree: true, characterData: true,
        attributes: true, attributeFilter: ['title', 'value', 'label', 'data-privacy-label'],
      });
    }

    // Function = Privacy Display
    function setEnabled(value) {
      enabled = value === true;
      watch();
      document.documentElement.classList.toggle('youtube-mode', enabled);
      if (checkbox) checkbox.checked = enabled;
      if (enabled) sync(document);
      else {
        for (const option of options) restoreOption(option);
        for (const element of titles) restoreTitle(element);
      }
      document.dispatchEvent(new view.CustomEvent('youtube-mode-changed', { detail: { enabled } }));
    }

    // Function = Privacy Status
    function showStatus(state, message) {
      if (!status || disposed) return;
      if (retryButton) retryButton.hidden = state !== 'error';
      status.dataset.state = state;
      status.textContent = text(message);
    }

    // Function = Privacy Preference
    async function setPreference(value) {
      if (disposed || pending) return false;
      const requested = value === true;
      retryValue = null;
      if (requested && !enabled) setEnabled(true);
      if (checkbox) checkbox.checked = enabled;
      pending = true;
      if (checkbox) checkbox.disabled = true;
      showStatus('saving', 'Saving Privacy mode…');
      try {
        const api = typeof bridge === 'function' ? bridge() : bridge;
        if (typeof api?.setYouTubeMode !== 'function') throw new Error('Privacy mode cannot be saved. Restart GarlicTransfer.');
        const saved = await api.setYouTubeMode(requested);
        if (disposed) return false;
        if (saved !== requested && saved?.youtubeMode !== requested) throw new Error('Privacy mode was not saved. Try again.');
        if (enabled !== requested) setEnabled(requested);
        showStatus('saved', requested ? 'Privacy mode is on. Personal details are hidden.' : 'Privacy mode is off.');
        return true;
      } catch {
        if (disposed) return false;
        if (checkbox) checkbox.checked = enabled;
        retryValue = requested;
        showStatus('error', requested ? 'Privacy is on for this session. Retry to save this setting.'
          : 'Privacy is still on. Retry to turn it off.');
        return false;
      } finally {
        pending = false;
        if (checkbox && !disposed) checkbox.disabled = false;
      }
    }

    // Function = Privacy Controls
    function bind() {
      if (disposed) return;
      checkbox = document.getElementById('youtubeMode');
      status = document.getElementById('youtubeModeStatus');
      retryButton = document.getElementById('privacyRetryBtn');
      retryButton?.addEventListener('click', retryPreference);
      if (checkbox) {
        checkbox.checked = enabled;
        checkbox.addEventListener('change', changed);
      }
      showStatus('idle', enabled ? 'Privacy mode is on. Personal details are hidden.' : 'Privacy mode is off.');
      if (enabled) sync(document);
    }
    // Function = Privacy Toggle
    function changed() { void setPreference(checkbox.checked); }

    // Function = Retry Privacy
    async function retryPreference() {
      if (retryValue === null) return;
      const focused = document.activeElement === retryButton;
      await setPreference(retryValue);
      if (focused && !disposed && (document.activeElement === document.body || document.activeElement === retryButton)) {
        (retryButton.hidden ? checkbox : retryButton)?.focus({ preventScroll: true });
      }
    }

    // Function = Privacy Startup
    document.documentElement.classList.toggle('youtube-mode', enabled);
    if (typeof view.MutationObserver === 'function') {
      observer = new view.MutationObserver(records => {
        if (disposed || !enabled) return;
        for (const record of records) {
          if (record.type === 'attributes') {
            if (record.attributeName === 'title') maskTitle(record.target);
            else if (record.target.tagName === 'OPTION') maskOption(record.target);
          } else if (record.type === 'characterData') sync(record.target);
          else {
            if (record.target.nodeType === 1 && record.target.tagName === 'OPTION') maskOption(record.target);
            markPath(record.target);
            for (const node of record.addedNodes) sync(node);
            for (const node of record.removedNodes) {
              if (node.nodeType !== 1 || node.isConnected) continue;
              restoreOption(node);
              restoreTitle(node);
              for (const option of node.querySelectorAll?.('option') || []) restoreOption(option);
              for (const element of node.querySelectorAll?.('[title]') || []) restoreTitle(element);
            }
          }
        }
      });
      watch();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
    else bind();

    return {
      get enabled() { return enabled; },
      setEnabled, setPreference, optionText, sync,
      cloneOption(option) {
        if (!option) return undefined;
        const clone = option.cloneNode(true), record = optionLabels.get(option);
        if (record && clone.getAttribute('label') === record.mask) {
          if (record.raw === null) clone.removeAttribute('label');
          else clone.setAttribute('label', record.raw);
        }
        const title = titleValues.get(option);
        if (title && clone.getAttribute('title') === text(hiddenTitle)) clone.setAttribute('title', title.raw);
        return clone;
      },
      copyText: value => enabled ? text(hiddenLog) : String(value || ''),
      // Function = Close Privacy
      destroy() {
        if (disposed) return;
        setEnabled(false); disposed = true;
        observer?.disconnect();
        document.removeEventListener('DOMContentLoaded', bind);
        checkbox?.removeEventListener('change', changed);
        retryButton?.removeEventListener('click', retryPreference);
        if (retryButton) retryButton.hidden = true;
        if (checkbox) checkbox.disabled = false;
      },
    };
  }
  return { create };
});
