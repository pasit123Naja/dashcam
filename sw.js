// เก็บแอปและโมเดลไว้ในเครื่อง เปิดได้แม้ไม่มีเน็ต
const C = 'dashcam-v37', BIG = /\.(onnx|wasm)$/;
const ALL = ['./','index.html','app.js','piexif.js','ort.webgpu.min.js','ort-wasm-simd-threaded.jsep.mjs','ort-wasm-simd-threaded.jsep.wasm','vehicle.onnx','plate.onnx','road.onnx','manifest.webmanifest','icon-192.png','icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(ALL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const net = () => fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; });
  e.respondWith(caches.match(e.request, {ignoreSearch:true}).then(hit => BIG.test(u.pathname) ? hit || net() : net().catch(() => hit || Response.error())));
});
