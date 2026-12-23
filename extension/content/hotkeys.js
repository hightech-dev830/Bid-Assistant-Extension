// Runs in every frame. Turns the hotkeys set in the dashboard (Settings > Hotkeys) into panel actions.
// Every frame reports to the background, which passes the action to the page's top frame (content/main.js),
// so a hotkey works while typing in an application form inside an iframe too.
(() => {
  if (globalThis.__bidHotkeys) return;
  const DEFAULTS = { open: 'Alt+Shift+KeyB', generate: 'Alt+Shift+KeyG', auto: 'Alt+Shift+KeyA', fill: 'Alt+Shift+KeyF' };
  const MODIFIERS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock']);
  // e.code, not e.key: Alt and Shift change the character a key types, not its code.
  const combo = (e) => [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', e.code].filter(Boolean).join('+');
  const pretty = (c) => (c || '').replace(/Key([A-Z])/, '$1').replace(/Digit(\d)/, '$1').replace(/\+/g, ' + ');
  const state = { keys: { ...DEFAULTS } };
  globalThis.__bidHotkeys = { DEFAULTS, pretty, state };

  chrome.storage.local.get('hotkeys').then(({ hotkeys }) => { state.keys = { ...DEFAULTS, ...hotkeys }; }).catch(() => {});
  chrome.storage.onChanged.addListener(({ hotkeys }) => { if (hotkeys) state.keys = { ...DEFAULTS, ...hotkeys.newValue }; });

  addEventListener('keydown', (e) => {
    if (e.repeat || MODIFIERS.has(e.key)) return;
    const pressed = combo(e), action = Object.keys(state.keys).find((k) => state.keys[k] && state.keys[k] === pressed);
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    chrome.runtime.sendMessage({ type: 'hotkey', action }).catch(() => {}); // fails only if the extension was reloaded
  }, true);
})();
