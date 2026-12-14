import { navItems, renderRoute } from './router.js?v=13';

const nav = document.querySelector('#primary-navigation');
nav.innerHTML = navItems
  .map(
    (item) =>
      `<a class="nav-link" data-route="${item.id}" href="#${item.id}"><span class="nav-icon">${item.icon}</span>${item.label}</a>`,
  )
  .join('');

const sidebar = document.querySelector('#app-sidebar');
const menuButton = document.querySelector('#menu-button');
const backdrop = document.querySelector('#sidebar-backdrop');

function setSidebarOpen(open) {
  sidebar.classList.toggle('is-open', open);
  backdrop.classList.toggle('is-visible', open);
  menuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function closeSidebar() {
  setSidebarOpen(false);
}

menuButton.addEventListener('click', () => setSidebarOpen(!sidebar.classList.contains('is-open')));
backdrop.addEventListener('click', closeSidebar);
nav.addEventListener('click', closeSidebar);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeSidebar();
});
window.addEventListener('hashchange', renderRoute);
renderRoute();

async function installAppWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.caches) {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
  }
  await navigator.serviceWorker.register(new URL('../service-worker.js', import.meta.url), {
    updateViaCache: 'none',
  });
}

window.addEventListener('load', () => {
  installAppWorker().catch(() => {});
});
