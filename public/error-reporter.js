// Loaded before everything else: shows any uncaught error in a red banner.
(() => {
  const show = (message) => {
    const add = () => {
      let banner = document.getElementById('error-banner');
      if (!banner) {
        banner = document.createElement('pre');
        banner.id = 'error-banner';
        banner.setAttribute('role', 'alert');
        banner.style.cssText =
          'position:fixed;inset:0 0 auto 0;z-index:9999;margin:0;padding:12px 16px;' +
          'background:#b00020;color:#fff;font:14px/1.4 monospace;white-space:pre-wrap';
        document.body.append(banner);
      }
      banner.textContent += `${message}\n`;
    };
    if (document.body) add();
    else document.addEventListener('DOMContentLoaded', add, { once: true });
  };
  window.addEventListener('error', (event) => show(`${event.message} (${event.filename}:${event.lineno})`));
  window.addEventListener('unhandledrejection', (event) => show(`Unhandled rejection: ${event.reason?.message ?? event.reason}`));
})();
