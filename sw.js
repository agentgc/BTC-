/* Wolf's BTC Prediction offline copy. Bump V with every release.
   Network-first for the page: online visitors always get the newest predictor;
   the cached copy is only a fallback when the network fails. Live feeds and
   weights.json are never handled here, so prices/weights cannot go stale via this worker. */
const V='btc-predictor-4.1.1';
self.addEventListener('install',e=>e.waitUntil(caches.open(V).then(c=>c.add(new Request('index.html',{cache:'reload'}))).then(()=>self.skipWaiting())));
/* Only removes this site's old caches: other sites on the same github.io address share the storage. */
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('btc-predictor-')&&n!==V).map(n=>caches.delete(n)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const q=e.request,u=new URL(q.url);
if(q.method!=='GET'||u.origin!==location.origin||q.mode!=='navigate')return;
e.respondWith(fetch(q).then(r=>{if(r.ok){const c=r.clone();e.waitUntil(caches.open(V).then(k=>k.put('index.html',c)))}return r}).catch(()=>caches.open(V).then(k=>k.match('index.html'))))});
