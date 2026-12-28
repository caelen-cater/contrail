/** What the browser is told about the extension. `chrome` is for Edge and every other Chromium too. */
export function manifestFor(browser, { version, description }) {
  const icons = sizes => Object.fromEntries(sizes.map(size => [size, `icons/icon-${size}.png`]))
  return {
    manifest_version: 3,
    name: 'Contrail',
    version,
    description,
    icons: icons([16, 32, 48, 128]),
    action: { default_title: 'Send to Contrail', default_popup: 'popup.html', default_icon: icons([16, 32]) },
    options_ui: { page: 'settings.html', open_in_tab: false },
    commands: { _execute_action: { suggested_key: { default: 'Alt+Shift+C' } } },
    // None of these makes the browser warn anybody when the extension is installed.
    permissions: ['activeTab', 'contextMenus', 'scripting', 'storage', ...(browser === 'chrome' ? ['offscreen'] : [])],
    // `ws:` has to work for displays on the same network. Firefox would make `wss:` of it if this were left out.
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
    ...(browser === 'chrome'
      ? {
          minimum_chrome_version: '127',
          background: { service_worker: 'background.js', type: 'module' },
          // Asked for when somebody sends a tab for the first time.
          optional_permissions: ['tabCapture'],
        }
      : {
          background: { scripts: ['background.js', 'holder.js'], type: 'module' },
          browser_specific_settings: { gecko: { id: 'extension@contrail.sh', strict_min_version: '142.0', data_collection_permissions: { required: ['none'] } } },
        }),
  }
}
