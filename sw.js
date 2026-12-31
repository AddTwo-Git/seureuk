/* 오프라인: 앱 파일을 기기에 담아 두고 거기서 연다. VERSION과 FILES는 '웹앱 만들기'가 채운다. 책은 여기가 아니라 IndexedDB에 있다 */
const VERSION = 'seureuk-bc43d9a65462', FILES = ["./","style.css","touch.css","text.js","app.js","touch.js","icon.svg","lib/pdf.min.js","lib/pdf-assets.js","icons/apple-touch-icon.png","icons/icon-192.png","icons/icon-512.png","icons/maskable-512.png","site.webmanifest"];
addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(VERSION);
  await c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  await skipWaiting();
})()));
addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('seureuk-') && k !== VERSION) await caches.delete(k);
  await clients.claim();
})()));
addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    return await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true }) || fetch(e.request);
  })());
});
