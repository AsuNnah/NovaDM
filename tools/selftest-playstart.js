'use strict';
// In-app self-test: how long a page's video takes to start playing (navigation start → first "playing" event), for a
// plain <video> and a streaming-style player (MediaSource fed by range requests, as streaming sites do). Owner, 1.8.6:
// "videos start a few seconds later in 1.8.5 than in 1.8.4". The clip is recorded here (canvas + MediaRecorder).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-playstart.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); } return null; };

const PLAIN = '<!doctype html><video id=v muted autoplay src="/clip.webm"></video><script>v.onplaying=()=>{window.__playing=performance.now()}</script>';
const MSE = `<!doctype html><video id=v muted autoplay></video><script>
const ms = new MediaSource(); v.src = URL.createObjectURL(ms);
ms.addEventListener('sourceopen', async () => {
  const sb = ms.addSourceBuffer('video/webm; codecs="vp8"');
  const size = Number((await fetch('/clip.webm', { method: 'HEAD' })).headers.get('content-length'));
  const part = Math.ceil(size / 4);
  for (let s = 0; s < size; s += part) {
    const b = await (await fetch('/clip.webm', { headers: { Range: 'bytes=' + s + '-' + Math.min(size - 1, s + part - 1) } })).arrayBuffer();
    await new Promise((r) => { sb.addEventListener('updateend', r, { once: true }); sb.appendBuffer(b); });
  }
  ms.endOfStream();
});
v.onplaying = () => { window.__playing = performance.now(); };
</script>`;

// NOVADM_PLAY_NET=1: also a real stream over the internet (a public HLS test stream played with hls.js), with the time
// spent on DNS and connecting, since a local server skips both.
const NET = '<!doctype html><video id=v muted autoplay></video><script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js"></script><script>const h = new Hls(); h.loadSource("https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"); h.attachMedia(v); v.onplaying = () => { window.__playing = performance.now(); };</script>';

// NOVADM_PLAY_PROFILE=1: with a country profile on (a local proxy, a time zone and a language), as the owner uses.
function startProxy() {
  const net = require('net');
  const s = http.createServer((req, res) => { // plain http through the proxy
    const u = new URL(req.url);
    const up = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => res.destroy()); req.pipe(up);
  });
  s.on('connect', (req, sock, head) => {
    const [h, p] = req.url.split(':');
    const up = net.connect(Number(p) || 443, h, () => { sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.write(head); up.pipe(sock); sock.pipe(up); });
    up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(s)));
}

module.exports = async ({ app, browser, settings }) => {
  const result = { electron: process.versions.electron, chrome: process.versions.chrome };
  setTimeout(() => { result.error = result.error || 'stopped after 120 s'; fs.writeFileSync(OUT, JSON.stringify(result)); app.exit(0); }, 120000);
  try {
    await sleep(2500);
    if (process.env.NOVADM_PLAY_PROFILE) {
      const proxy = await startProxy();
      settings.set({ proxyProfiles: [{ id: 'play', name: 'Test', type: 'http', server: `127.0.0.1:${proxy.address().port}`, timeZone: 'Europe/Berlin', lang: 'de-DE' }], proxyProfile: 'play' });
      result.profile = 'on';
      await sleep(1500);
    }
    // 1. Record a 5 s clip in a tab.
    let clip = null;
    const server = http.createServer((req, res) => {
      req.url = req.url.split('?')[0];
      if (req.url === '/rec') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><canvas id=c width=640 height=360></canvas>'); }
      if (req.url === '/p.html' || req.url === '/m.html' || req.url === '/n.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(req.url === '/p.html' ? PLAIN : req.url === '/n.html' ? NET : MSE); }
      if (req.url === '/clip.webm' && clip) {
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        const s = m ? Number(m[1]) : 0; const e = m && m[2] ? Number(m[2]) : clip.length - 1;
        res.writeHead(m ? 206 : 200, { 'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes', 'Content-Length': e - s + 1, ...(m ? { 'Content-Range': `bytes ${s}-${e}/${clip.length}` } : {}) });
        return res.end(req.method === 'HEAD' ? undefined : clip.subarray(s, e + 1));
      }
      res.writeHead(404); res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const rec = browser.createTab({ url: `${base}/rec` });
    const wc = () => browser.tabs.get(rec).wc;
    await until(() => wc() && !wc().isLoading() && wc().getURL().endsWith('/rec'));
    const b64 = await wc().executeJavaScript(`(async () => {
      const c = document.getElementById('c'); const g = c.getContext('2d'); let f = 0;
      const t = setInterval(() => { g.fillStyle = 'hsl(' + (f * 7 % 360) + ',70%,50%)'; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fff'; g.font = '80px sans-serif'; g.fillText(String(f++), 40, 200); }, 40);
      const r = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm; codecs=vp8', videoBitsPerSecond: 1500000 }); const parts = [];
      r.ondataavailable = (e) => parts.push(e.data); const stopped = new Promise((x) => { r.onstop = x; });
      r.start(1000); await new Promise((x) => setTimeout(x, 5000)); r.stop(); await stopped; clearInterval(t);
      const buf = new Uint8Array(await new Blob(parts).arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768)); return btoa(s);
    })()`);
    clip = Buffer.from(b64, 'base64');
    result.clipBytes = clip.length;
    browser.closeTab(rec);

    // 2. Open each page 4 times; time navigation start → playing.
    for (const page of process.env.NOVADM_PLAY_NET ? ['n'] : ['p', 'm']) {
      const times = [];
      for (let i = 0; i < 4; i++) {
        const id = browser.createTab({ url: `${base}/${page}.html?${i}` });
        await sleep(100);
        const t = await until(() => { const w = browser.tabs.get(id).wc; return w && !w.isDestroyed() && w.executeJavaScript('window.__playing || 0').catch(() => 0); }, 20000);
        if (!t) result.debug = await browser.tabs.get(id).wc.executeJavaScript('({ vis: document.visibilityState, rs: v.readyState, ns: v.networkState, paused: v.paused, err: v.error && v.error.message, src: v.currentSrc })').catch((e) => String(e));
        if (page === 'n') {
          const net = await browser.tabs.get(id).wc.executeJavaScript(`(() => { const r = performance.getEntriesByType('resource').filter((e) => /^https:/.test(e.name)); const sum = (f) => Math.round(r.reduce((a, e) => a + f(e), 0)); const hosts = new Set(r.map((e) => new URL(e.name).host)); return { requests: r.length, hosts: hosts.size, dnsMs: sum((e) => e.domainLookupEnd - e.domainLookupStart), connectMs: sum((e) => e.connectEnd - e.connectStart), firstDns: Math.round(r.length ? r[0].domainLookupEnd - r[0].domainLookupStart : 0) }; })()`).catch(() => null);
          (result.netDetail = result.netDetail || []).push(net);
        }
        times.push(t ? Math.round(t) : null);
        browser.closeTab(id);
        await sleep(300);
      }
      result[{ p: 'plain', m: 'streaming', n: 'internet' }[page]] = times;
    }
    server.close();
    const all = [...(result.plain || []), ...(result.streaming || []), ...(result.internet || [])];
    result.ok = all.every((t) => t != null);
  } catch (e) {
    result.error = String(e && e.stack || e);
  }
  fs.writeFileSync(OUT, JSON.stringify(result));
  app.exit(0);
};
