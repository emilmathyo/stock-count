// The app moved to team.mathyotyres.com. This removes the old copy from every phone.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate('https://team.mathyotyres.com/').catch(() => {});
})()));
