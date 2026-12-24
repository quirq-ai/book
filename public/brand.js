/** Show the host's logo, or their name when they have none. */
export function showBrand(cfg) {
  const name = Object.assign(document.createElement('span'), { className: 'brand-name', textContent: cfg.hostName });
  if (!cfg.logo) { document.getElementById('brand').replaceChildren(name); return; }
  const img = Object.assign(document.createElement('img'), { className: 'brand-logo', alt: cfg.hostName, src: cfg.logo });
  img.onerror = () => img.replaceWith(name);
  document.getElementById('brand').replaceChildren(img);
}
