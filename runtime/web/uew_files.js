// Game files fetched on demand in 1 MB blocks (host_remote.c). data/index.txt lists every file;
// data/<id> is its first part and data/<id>.<n> the rest.
(() => {
  if (typeof ENVIRONMENT_IS_PTHREAD != "undefined" && ENVIRONMENT_IS_PTHREAD) return;   // page-side only; worker threads skip it
  const BLOCK = 1 << 20;
  const F = Module.uewFiles = {
    base: Module.uewDataUrl || "data/", part: 16 << 20, cacheMax: (+new URLSearchParams(location.search).get("cachemb") || Module.uewCacheMB || 640) << 20,
    dataVer: "",
    files: [], byPath: new Map(), dirs: new Map(), cache: new Map(), cacheBytes: 0, pending: new Map(), next: new Map(),
    fetched: 0,
  };
  const norm = p => p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "").toLowerCase();
  const key = (id, b) => id * 1048576 + b;
  // something a green thread may be blocked on has finished: end an idle wait now instead of at its timer
  Module.uewWake = () => { const w = Module.uewIdleWake; if (w) { Module.uewIdleWake = null; w(); } };

  F.load = text => {
    const lines = text.split(/\r?\n/);
    const head = lines[0].split(" ");
    if (head[0] != "uewasm-files") throw new Error("bad data/index.txt");
    F.part = +head[2];
    // keyed by the lowercased path; listings keep the names' own case (games build paths from what they list)
    const addDir = (orig, name, e) => {
      const p = norm(orig);
      let d = F.dirs.get(p);
      if (!d) {
        d = new Map();
        F.dirs.set(p, d);
        const i = orig.lastIndexOf("/");
        if (i >= 0) addDir(orig.slice(0, i), orig.slice(i + 1), { dir: true });
      }
      if (name && !d.has(name)) d.set(name, e);
    };
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const [size, mtime, flags, path, blocks] = lines[i].split("\t");
      const f = { id: F.files.length, size: +size, mtime: +mtime, stub: flags == "1", z: flags == "2", blocks };
      F.files.push(f);
      const n = norm(path);
      F.byPath.set(n, f);
      const j = path.lastIndexOf("/");
      addDir(path.slice(0, j), path.slice(j + 1), f);
    }
  };
  // synthetic files (config overrides, patches) layered over the game data; ?file=... style add-ons hook in here
  F.addVirtual = (path, text) => {
    const bytes = new TextEncoder().encode(text);
    const f = { id: F.files.length, size: bytes.length, mtime: 0, stub: false, z: false, mem: bytes };
    F.files.push(f);
    F.byPath.set(norm(path), f);
    let p = path.replace(/\\/g, "/");
    for (;;) { const i = p.lastIndexOf("/"); if (i <= 0) break; p = p.slice(0, i); const k = norm(p); if (!F.dirs.has(k)) F.dirs.set(k, new Map()); }
    return f;
  };
  F.lookup = p => {
    p = norm(p);
    return F.byPath.get(p) || (F.dirs.has(p) ? { dir: true } : null);
  };
  F.list = p => {
    const d = F.dirs.get(norm(p));
    if (!d) return null;
    let s = "";
    for (const [name, e] of d) s += `${name}\t${e.dir ? 1 : 0}\t${e.size || 0}\t${e.mtime || 0}\n`;
    return s;
  };

  // ---- persistent block cache (Cache Storage) ---------------------------------------------------------------
  // Every real 1 MB data block is stored unpacked in Cache Storage under a synthetic URL, versioned by a hash of
  // data/index.txt. Later visits (or evicted RAM-cache blocks) read blocks from disk instead of downloading them
  // again. ?pcache=0 turns it off; ?pcache=reset clears it first (debug / tests).
  const PC = F.pcache = {
    on: false, name: "", cache: null, have: new Set(), cachedBytes: 0, hits: 0, hitBytes: 0, misses: 0,
    writes: 0, writeBytes: 0, errors: 0, writeOff: false, writing: new Set(),
  };
  const PW = { q: [], active: 0, max: 3, flush: [] };
  const hash53 = s => {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  };
  const blockBytes = (id, b) => Math.min(BLOCK, F.files[id].size - b * BLOCK);
  const purl = k => location.origin + "/__uew_data/v1/" + F.dataVer + "/" + Math.floor(k / 1048576) + "/" + (k % 1048576);
  F.pcacheInfo = () => ({
    on: PC.on, name: PC.name, cachedBlocks: PC.have.size, cachedBytes: PC.cachedBytes, hits: PC.hits, hitBytes: PC.hitBytes,
    misses: PC.misses, writes: PC.writes, writeBytes: PC.writeBytes, errors: PC.errors, writeOff: PC.writeOff,
    pendingWrites: PW.q.length + PW.active,
  });
  F.pcacheOpen = async () => {
    const q = new URLSearchParams(location.search);
    if (q.get("pcache") === "0" || E || typeof caches === "undefined" || !/^https?:$/.test(location.protocol) || !F.dataVer) return;
    try {
      const name = "uew-data-v1-" + F.dataVer;
      if (q.get("pcache") === "reset") { for (const n of await caches.keys()) if (n.startsWith("uew-data-")) await caches.delete(n); }
      const cache = await caches.open(name);
      for (const n of await caches.keys()) if (n.startsWith("uew-data-") && n !== name) await caches.delete(n).catch(() => {});
      const reqs = await cache.keys();
      let bytes = 0;
      for (const r of reqs) {
        let m = null;
        try { m = /\/(\d+)\/(\d+)$/.exec(new URL(r.url).pathname); } catch (e) {}
        let ok = false;
        if (m) {
          const id = +m[1], b = +m[2], f = F.files[id];
          if (f && !f.stub && !f.mem && b < Math.ceil(f.size / BLOCK)) {
            const k = key(id, b);
            if (!PC.have.has(k)) { PC.have.add(k); bytes += blockBytes(id, b); }
            ok = true;
          }
        }
        if (!ok) cache.delete(r).catch(() => {});
      }
      Object.assign(PC, { on: true, name, cache, cachedBytes: bytes });
      console.log(`[files] persistent cache: ${PC.have.size} blocks (${bytes >> 20} MB) in "${name}"`);
    } catch (e) { PC.on = false; PC.cache = null; console.log("[files] persistent cache unavailable: " + (e && e.message || e)); }
  };
  const pcGet = async (id, b) => {
    if (!PC.on) return null;
    const k = key(id, b);
    if (!PC.have.has(k)) return null;
    try {
      const r = await PC.cache.match(purl(k));
      if (!r) { PC.have.delete(k); PC.cachedBytes -= blockBytes(id, b); PC.misses++; return null; }
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.byteLength !== blockBytes(id, b)) {
        PC.have.delete(k); PC.cachedBytes -= blockBytes(id, b); PC.cache.delete(purl(k)).catch(() => {}); PC.misses++; return null;
      }
      PC.hits++; PC.hitBytes += buf.byteLength;
      return buf;
    } catch (e) { PC.misses++; return null; }
  };
  const pcPump = () => {
    while (PW.active < PW.max && PW.q.length) {
      const job = PW.q.shift();
      PW.active++;
      (async () => {
        try {
          const r = new Response(job.buf, { headers: { "content-type": "application/octet-stream", "content-length": String(job.buf.byteLength) } });
          await PC.cache.put(purl(job.k), r);
          if (!PC.have.has(job.k)) { PC.have.add(job.k); PC.cachedBytes += blockBytes(Math.floor(job.k / 1048576), job.k % 1048576); }
          PC.writes++; PC.writeBytes += job.buf.byteLength;
        } catch (e) {
          PC.errors++;
          if (!PC.writeErrLogged) {
            PC.writeErrLogged = true;
            console.log("[files] persistent cache write failed: " + (e && e.name || "Error") + ": " + (e && e.message || e));
            if (e && (e.name === "QuotaExceededError" || /quota/i.test(e.message || ""))) console.log("[files] persistent cache disabled (browser storage full); continuing without disk cache");
          }
          if (e && (e.name === "QuotaExceededError" || /quota/i.test(e.message || ""))) PC.writeOff = true;
        } finally {
          PC.writing.delete(job.k); PW.active--; job.res();
          pcPump();
        }
      })();
    }
    if (!PW.active && !PW.q.length && PW.flush.length) { const w = PW.flush; PW.flush = []; for (const fn of w) fn(); }
  };
  const pcStore = (k, buf) => {
    if (!PC.on || PC.writeOff || PC.have.has(k) || PC.writing.has(k)) return null;
    return new Promise(res => {
      if (PW.q.length >= 512) { res(); return; }   // on-demand best effort; full preload awaits each batch
      PC.writing.add(k);
      PW.q.push({ k, buf, res });
      pcPump();
    });
  };
  const pcFlush = () => (PW.q.length || PW.active) ? new Promise(r => PW.flush.push(r)) : Promise.resolve();

  const get = k => {
    const v = F.cache.get(k);
    if (v) { F.cache.delete(k); F.cache.set(k, v); }
    return v;
  };
  F.seen = new Set(); F.refetched = 0; F.fetched = 0; F.puts = 0;
  // ?cachetrace=1: every block the game reads (its key) and every block that arrives (-key-1), in order, to replay
  // against other cache sizes and policies offline
  const TR = F.trace = new URLSearchParams(location.search).get("cachetrace") ? [] : null;
  const put = (k, buf, src) => {
    if (F.cache.has(k)) return null;
    if (TR) TR.push(-k - 1);
    // a block downloaded before and evicted since: what a too-small cache costs (not when it comes from the disk cache)
    if (F.seen.has(k)) { if (src !== "pc") F.refetched += buf.byteLength; } else F.seen.add(k);
    F.cache.set(k, buf);
    F.cacheBytes += buf.byteLength;
    // every 128 blocks (128 MiB): what the cache costs and what a too-small one re-downloads (uewasm-cli test reads this)
    if (++F.puts % 128 === 0) console.log(`[files] cache ${F.cacheBytes >> 20} MB of ${F.cacheMax >> 20} MB; ${F.fetched >> 20} MB downloaded, ${F.refetched >> 20} MB refetched`);
    while (F.cacheBytes > F.cacheMax) {
      const [k0, v0] = F.cache.entries().next().value;
      F.cache.delete(k0);
      F.cacheBytes -= v0.byteLength;
    }
    if (src === "pc") return null;
    const id = Math.floor(k / 1048576), b = k % 1048576, f = F.files[id];
    return f && !f.stub && !f.mem ? pcStore(k, buf) : null;
  };
  const name = (id, part) => part ? `${id}.${part}` : `${id}`;
  // data parts carry ?v=<index hash> so HTTP caches and the persistent block cache never mix builds
  const url = (id, part) => F.base + name(id, part) + (F.dataVer ? "?v=" + F.dataVer : "");
  // bytes [from, to) of one part (all of it when from is null): over HTTP, or from the page itself in a single-file build
  const E = Module.uewEmbed;
  const fetchPart = async (id, part, from, to) => {
    if (E) {
      const b = E.part(name(id, part));
      if (!b) throw new Error(`missing embedded part ${name(id, part)}`);
      const buf = new Uint8Array(await (from == null ? b : b.slice(from, to)).arrayBuffer());
      F.fetched += buf.byteLength;
      return { status: from == null ? 200 : 206, buf };
    }
    const r = await fetch(url(id, part), from == null ? {} : { headers: { Range: `bytes=${from}-${to - 1}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url(id, part)}`);
    const buf = new Uint8Array(await r.arrayBuffer());
    F.fetched += buf.byteLength;
    return { status: r.status, buf };
  };

  // where each block of a file sits: raw files are plain slices, deflated ones follow the size list in the index
  const layout = f => {
    if (f.L) return f.L;
    if (!f.z) {
      const per = F.part / BLOCK, n = Math.max(1, Math.ceil(f.size / BLOCK));
      f.L = Array.from({ length: n }, (_, b) => ({ part: Math.floor(b / per), off: (b % per) * BLOCK, len: Math.min(BLOCK, f.size - b * BLOCK) }));
    } else {
      let part = 0, used = 0;
      f.L = f.blocks.split(",").map(x => {
        const len = parseInt(x, 16);
        if (used && used + len > F.part) { part++; used = 0; }
        const e = { part, off: used, len };
        used += len;
        return e;
      });
    }
    return f.L;
  };
  const inflate = async buf =>
    new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  const unpack = (f, b, buf) => {
    const raw = Math.min(BLOCK, f.size - b * BLOCK);
    return f.z && buf.length != raw ? inflate(buf) : buf;
  };

  async function download(f, b) {
    if (f.mem) return f.mem.slice(b * BLOCK, Math.min(f.size, (b + 1) * BLOCK));
    if (f.stub) return new Uint8Array(Math.min(BLOCK, f.size - b * BLOCK));
    const L = layout(f), e = L[b];
    const whole = L.length == 1;
    for (let attempt = 0; ; attempt++) {
      try {
        const t0 = performance.now();
        F.inflight = (F.inflight || 0) + 1;
        F.maxInflight = Math.max(F.maxInflight || 0, F.inflight);
        const r = await fetchPart(f.id, e.part, whole ? null : e.off, e.off + e.len);
        let buf = r.buf;
        F.fetched += buf.length;
        F.requests = (F.requests || 0) + 1;
        F.inflight--;
        F.fetchMs = (F.fetchMs || 0) + performance.now() - t0;
        if (window.uewStats) {
          const st = (F.per || (F.per = new Map())), e = st.get(f.id) || { n: 0, bytes: 0, uniq: new Set() };
          e.n++; e.bytes += buf.length; e.uniq.add(b); st.set(f.id, e);
        }
        if (!whole && r.status == 200) {
          // no Range support on this server: keep every block of the part
          for (let i = 0; i < L.length; i++)
            if (i != b && L[i].part == e.part && !F.cache.has(key(f.id, i)))
              put(key(f.id, i), await unpack(f, i, buf.slice(L[i].off, L[i].off + L[i].len)));
          buf = buf.slice(e.off, e.off + e.len);
        }
        return await unpack(f, b, buf);
      } catch (err_) {
        if (attempt >= 3) throw err_;
        await new Promise(r => setTimeout(r, 500 << attempt));
      }
    }
  }

  const block = (id, b) => {
    const k = key(id, b);
    const hit = get(k);
    if (hit) return hit;
    let p = F.pending.get(k);
    if (!p) {
      p = pcGet(id, b).then(local => local ? { buf: local, pc: true } : download(F.files[id], b).then(buf => ({ buf, pc: false })))
        .then(r => { F.pending.delete(k); F.failed.delete(k); put(k, r.buf, r.pc ? "pc" : undefined); Module.uewWake(); return r.buf; },
              e => { F.pending.delete(k); F.failed.add(k); Module.uewWake(); throw e; });
      F.pending.set(k, p);
    }
    return p;
  };

  // several neighbouring blocks in one request (browsers allow only 6 at a time per server, so fewer, bigger ones win)
  const blocks = (id, b0, b1) => {
    const f = F.files[id];
    if (f.stub || b1 <= b0) { for (let b = b0; b <= b1; b++) { const r = block(id, b); if (r instanceof Promise) r.catch(() => {}); } return; }
    const L = layout(f);
    if (L.length == 1) { const r = block(id, b0); if (r instanceof Promise) r.catch(() => {}); return; }
    let run = [];
    const go = () => {
      if (!run.length) return;
      const bs = run;
      run = [];
      if (bs.length == 1) { block(id, bs[0]).catch(() => {}); return; }
      const first = L[bs[0]], lastE = L[bs[bs.length - 1]], from = first.off, to = lastE.off + lastE.len;
      const all = (async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            const t0 = performance.now();
            const r = await fetchPart(f.id, first.part, from, to);
            let buf = r.buf;
            // a server without Range support sends the whole part
            if (r.status == 200 && buf.length >= to) buf = buf.slice(from, to);
            if (buf.length != to - from) throw new Error(`HTTP ${r.status}: ${buf.length} bytes for ${url(f.id, first.part)}`);
            F.fetched += buf.length;
            F.requests = (F.requests || 0) + 1;
            F.fetchMs = (F.fetchMs || 0) + performance.now() - t0;
            if (window.uewStats) {
              const st = (F.per || (F.per = new Map())), e = st.get(f.id) || { n: 0, bytes: 0, uniq: new Set() };
              e.n++; e.bytes += buf.length; for (const b of bs) e.uniq.add(b); st.set(f.id, e);
            }
            return buf;
          } catch (err_) {
            if (attempt >= 3) throw err_;
            await new Promise(r => setTimeout(r, 500 << attempt));
          }
        }
      })();
      for (const b of bs) {
        const k = key(id, b), e = L[b];
        const pr = all.then(buf => unpack(f, b, buf.slice(e.off - from, e.off - from + e.len)))
          .then(v => { F.pending.delete(k); F.failed.delete(k); put(k, v); Module.uewWake(); return v; },
                e => { F.pending.delete(k); F.failed.add(k); Module.uewWake(); throw e; });
        pr.catch(() => {});
        F.pending.set(k, pr);
      }
    };
    for (let b = b0; b <= b1; b++) {
      const k = key(id, b);
      if (F.cache.has(k) || F.pending.has(k)) { go(); continue; }
      // already on disk in the persistent cache: load it with block() instead of fetching it again
      if (PC.have.has(k)) { go(); block(id, b).catch(() => {}); continue; }
      if (run.length && L[run[0]].part != L[b].part) go();
      run.push(b);
    }
    go();
  };

  const ahead = (id, off, len) => {
    const f = F.files[id], end = off + len;
    const seq = F.next.get(id) === off;
    F.next.set(id, end);
    if (!seq) return;
    const last = Math.floor((f.size - 1) / BLOCK), b = Math.floor(end / BLOCK);
    if (b <= last) blocks(id, b, Math.min(last, b + 7));
  };

  // boot plan: the blocks the game read up to its first few hundred frames, in order, kept from the last session.
  // The next boot fetches them a window ahead of the game (starting while the wasm is still compiling).
  const T = { key: "", seen: new Set(), order: [], rec: true, plan: [], pos: 0, q: [], qset: new Set() };
  const pump = () => {
    while (T.pos < T.plan.length && T.q.length < 160) {
      const [id, b0, n] = T.plan[T.pos++];
      if (!F.files[id]) continue;
      const last = Math.floor((F.files[id].size - 1) / BLOCK), b1 = Math.min(last, b0 + n - 1);
      blocks(id, b0, b1);
      for (let b = b0; b <= b1; b++) { const k = key(id, b); if (!T.qset.has(k)) { T.qset.add(k); T.q.push(k); } }
    }
  };
  const touch = (id, b0, b1) => {
    for (let b = b0; b <= b1; b++) {
      const k = key(id, b);
      if (TR) TR.push(k);
      // the game reached a planned block: everything planned before it is behind us too
      if (T.qset.has(k)) { let x; do { x = T.q.shift(); T.qset.delete(x); } while (x !== k); pump(); }
      if (T.rec && !T.seen.has(k)) { T.seen.add(k); T.order.push(k); }
    }
    if (T.rec && T.order.length > 20000) save();
  };
  const save = () => {
    if (!T.rec) return;
    T.rec = false;
    const runs = [];
    for (const k of T.order) {
      const id = Math.floor(k / 1048576), b = k % 1048576, r = runs[runs.length - 1];
      if (r && r[0] === id && r[1] + r[2] === b) r[2]++;
      else runs.push([id, b, 1]);
    }
    try { localStorage.setItem(T.key, runs.map(r => r.join(":")).join(",")); } catch (e) {}
  };
  // ---- optional "download all game data" (persistent cache: no downloads during scene changes) ---------------
  // Blocks already in the persistent Cache Storage need no network at all: a later visit with every block cached
  // starts "ready" immediately and the game reads blocks from disk on demand. Missing blocks are downloaded once,
  // kept in memory for this session and saved to the persistent block cache for the next visit.
  F.enableFullCache = () => { F.cacheMax = Math.max(F.cacheMax, (F.totalBytes || 0) + (64 << 20)); };
  const realStats = () => {
    let n = 0, bytes = 0, total = 0;
    for (const f of F.files) {
      if (f.stub || f.mem) continue;
      const nb = Math.ceil(f.size / BLOCK);
      for (let b = 0; b < nb; b++) {
        total++;
        const k = key(f.id, b);
        if (PC.have.has(k) || F.cache.has(k)) { n++; bytes += blockBytes(f.id, b); }
      }
    }
    return { n, bytes, total };
  };
  F.realStats = realStats;
  F.updateFullBtn = () => {
    const b = F.fullBtn; if (!b) return;
    const mb = n => Math.round((n || 0) / 1048576);
    if (F.fullState === "busy") { b.textContent = `Loading full game data... ${mb(F.fullDone)} / ${mb(F.totalBytes)} MB`; b.disabled = true; }
    else if (F.fullState === "done") { b.textContent = `Full game data ready (${mb(F.totalBytes)} MB)`; b.classList.add("done"); b.disabled = true; }
    else if (F.fullState === "err") { b.textContent = `Full download failed - click to retry`; b.classList.add("err"); b.classList.remove("done"); b.disabled = false; }
    else { b.textContent = `Download all game data (${mb(F.totalBytes)} MB)`; b.classList.remove("done", "err"); b.disabled = false; }
  };
  F.preloadAll = async () => {
    const start = realStats();
    // missing blocks only; group consecutive blocks of one 16 MB part into Range requests up to 8 MB
    // (about 140 requests for 1.09 GB when nothing is cached yet)
    const jobs = [];
    for (const f of F.files) {
      if (f.stub || f.mem) continue;
      const L = layout(f);
      let i = 0;
      while (i < L.length) {
        const k = key(f.id, i);
        if (F.cache.has(k) || PC.have.has(k) || F.pending.has(k)) { i++; continue; }
        const part = L[i].part, off0 = L[i].off;
        let j = i, bytes = 0;
        while (j < L.length && L[j].part === part && (j === i || bytes + L[j].len <= (8 << 20))) {
          const kj = key(f.id, j);
          if (F.cache.has(kj) || PC.have.has(kj) || F.pending.has(kj)) break;
          bytes += L[j].len; j++;
        }
        const last = L[j - 1];
        jobs.push({ f, part, from: off0, to: last.off + last.len, blocks: Array.from({ length: j - i }, (_, x) => i + x) });
        i = j;
      }
    }
    const stat = F.lastPreload = { startBlocks: start.n, startBytes: start.bytes, netReq: 0, netBytes: 0, blocks: 0 };
    // register pending promises up front so game reads / boot prefetch wait for them instead of downloading again
    for (const job of jobs) {
      const raw = new Promise((res, rej) => {
        job.fail = rej;
        job.start = () => {
          job.started = true;
          (async () => {
            let lastErr = null;
            for (let attempt = 0; attempt < 4; attempt++) {
              try {
                if (attempt) await new Promise(r => setTimeout(r, 500 << (attempt - 1)));
                const r = await fetchPart(job.f.id, job.part, job.from, job.to);
                let buf = r.buf;
                if (r.status == 200 && buf.length >= job.to) buf = buf.slice(job.from, job.to);
                if (buf.length != job.to - job.from) throw new Error(`HTTP ${r.status}: ${buf.length} bytes for ${url(job.f.id, job.part)}`);
                stat.netReq++; stat.netBytes += buf.length;
                res(buf); return;
              } catch (e) { lastErr = e; }
            }
            job.fail(lastErr || new Error("download failed"));
          })();
        };
      });
      raw.catch(() => {});
      job.promises = job.blocks.map(b => {
        const k = key(job.f.id, b), e = layout(job.f)[b];
        const pr = raw.then(buf => unpack(job.f, b, buf.slice(e.off - job.from, e.off - job.from + e.len)))
          .then(async v => {
            F.pending.delete(k); F.failed.delete(k);
            const w = put(k, v); if (w) await w;
            F.fullDone = Math.min(F.totalBytes, (F.fullDone || 0) + blockBytes(job.f.id, b));
            stat.blocks++; F.updateFullBtn(); Module.uewWake();
            return v;
          }, e => {
            F.pending.delete(k); F.failed.add(k); Module.uewWake(); throw e;
          });
        pr.catch(() => {});
        F.pending.set(k, pr);
        return pr;
      });
    }
    let next = 0, failed = null;
    const worker = async () => {
      for (;;) {
        if (failed) return;
        const job = jobs[next++]; if (!job) return;
        try { job.start(); await Promise.all(job.promises); }
        catch (e) { failed = failed || e; }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (failed) {
      // jobs a worker never picked up must not leave their pending blocks waiting forever
      for (const job of jobs) if (!job.started) job.fail(failed);
      throw failed;
    }
    await pcFlush();
    F.fullDone = F.totalBytes;
    F.updateFullBtn();
  };
  F.startPreload = () => {
    if (!F.fullWanted) {
      F.fullWanted = true;
      try { localStorage.setItem("uewFull", "1"); } catch (e) {}
    }
    if (F.fullState === "busy" || F.fullState === "done") return;
    // ask the browser not to evict the data cache (best effort)
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then(g => { PC.persisted = g; }, () => {}); } catch (e) {}
    F.failed.clear();
    const st = realStats();
    if (st.n === st.total) {
      F.fullState = "done"; F.fullDone = F.totalBytes; F.updateFullBtn();
      console.log(`[files] full game data: all ${st.total} blocks (${st.bytes >> 20} MB) are local - 0 downloads needed`);
      return;
    }
    F.enableFullCache();
    F.fullState = "busy"; F.fullDone = st.bytes; F.updateFullBtn();
    F.preloadAll().then(() => {
      F.fullState = "done"; F.updateFullBtn();
      const p = F.lastPreload || { netReq: 0, netBytes: 0, startBytes: 0 }, info = F.pcacheInfo();
      console.log(`[files] full game data ready (${F.totalBytes >> 20} MB): ${p.startBytes >> 20} MB already local, downloaded ${p.netBytes >> 20} MB in ${p.netReq} requests, persistent cache ${info.cachedBlocks}/${F.totalBlocks} blocks (${info.cachedBytes >> 20} MB)`);
    }, e => {
      F.fullState = "err"; F.updateFullBtn();
      console.log("[files] full game download failed: " + (e && e.message || e));
    });
  };
  F.fullUI = () => {
    if (typeof document === "undefined" || !document.body || F.fullOff) return;
    if (!F.fullBtn) {
      const css = document.createElement("style");
      css.textContent = "#uewFullBtn { position: fixed; left: 50%; top: 8px; transform: translateX(-50%); z-index: 40; font: 600 12px/1.25 system-ui, sans-serif; color: #fff0f8; background: rgba(26,8,31,.72); border: 1px solid rgba(255,84,168,.65); border-radius: 999px; padding: 6px 12px; cursor: pointer; touch-action: manipulation; white-space: nowrap; -webkit-tap-highlight-color: transparent; } #uewFullBtn:hover { background: rgba(46,12,54,.85); } #uewFullBtn.done { border-color: rgba(120,255,170,.6); color: #c8ffd9; cursor: default; } #uewFullBtn.err { border-color: #ff6a6a; color: #ffd0d0; }";
      document.head.appendChild(css);
      const b = document.createElement("button");
      b.id = "uewFullBtn"; b.type = "button";
      b.title = "Download all game data once and keep it cached in this browser (about 1.1 GB disk): no downloads during scene changes";
      b.addEventListener("click", () => { if (F.fullState === "busy" || F.fullState === "done") return; F.startPreload(); });
      document.body.appendChild(b);
      F.fullBtn = b;
    }
    F.updateFullBtn();
    if (F.fullWanted) F.startPreload();
    // the pill is only a loading-time status / download button: once the game has presented its first frames,
    // hide it (if a download is still running, keep it visible until it finishes, then hide)
    if (!F.fullWatch) {
      F.fullWatch = setInterval(() => {
        if (F.fullState === "busy") return;
        if (((Module.uewPresents | 0) > 0) || F.fullHidden) {
          clearInterval(F.fullWatch); F.fullWatch = null;
          F.fullHidden = true;
          if (F.fullBtn) F.fullBtn.style.display = "none";
        }
      }, 250);
    }
  };

  F.boot = () => {
    try {
      const q = new URLSearchParams(location.search);
      // low memory mode also trims the JS-side file block cache (682 MB default) unless ?cachemb= asks for a size:
      // evicted blocks are re-fetched from the (local) server on demand, so a smaller cache costs load time, not correctness
      if (q.get("lowq") && !q.get("cachemb")) F.cacheMax = 256 << 20;
      // PUKEY_GODDESS_SHOT_TRICK: UE 5.8 defaults to AudioMixerWasapi, whose device cache is not usable here; the
      // XAudio2 platform path (with the device-info shims in hle_gamehooks.c) opens the stream reliably.
      const cfg = "/game/Users/Player/AppData/Local/PUKEY_GODDESS_SHOT_TRICK/Saved/Config/Windows/";
      let eng = "[ConsoleVariables]\nau.AudioMixerModuleName=AudioMixerXAudio2\nau.UseThreadedDeviceSwap=0\nau.DisableDeviceSwap=1\n[Audio]\nAudioMixerModuleName=AudioMixerXAudio2\n";
      // ?cvars=r.ShadowQuality=0,r.PostProcessAAQuality=0 : extra UE console variables (Engine.ini [SystemSettings])
      const cvars = q.get("cvars");
      if (cvars) {
        const list = cvars.split(/[,;]/).map(s => s.trim()).filter(Boolean);
        if (list.length) eng += "[SystemSettings]\n" + list.join("\n") + "\n";
      }
      F.addVirtual(cfg + "Engine.ini", eng);
      // ?lowq=1 / lowq=med: force low or medium scalability (faster on weak GPUs; shadows stay at medium as UE expects)
      if (q.get("lowq")) {
        const lv = q.get("lowq") === "med" ? 1 : 0;
        const groups = ["ShadowQuality=1", "PostProcessQuality=" + lv, "EffectsQuality=" + lv, "FoliageQuality=" + lv,
          "ViewDistanceQuality=" + lv, "AntiAliasingQuality=" + lv, "ReflectionQuality=" + lv, "GlobalIlluminationQuality=" + lv,
          "ShadingQuality=" + lv, "LandscapeQuality=" + lv].join("\n");
        F.addVirtual(cfg + "GameUserSettings.ini", "[ScalabilityGroups]\n" + groups + "\n");
        F.addVirtual(cfg + "Scalability.ini", "[PostProcessQuality@0]\nr.EyeAdaptationQuality=2\nr.Tonemapper.Quality=5\n" +
          "[PostProcessQuality@1]\nr.EyeAdaptationQuality=2\nr.Tonemapper.Quality=5\n");
      }
      // ?full=1 (or the top button / remembered choice): all game data must be local (persistent disk cache or
      // this session); when every real block is already in the persistent cache the button is simply "ready"
      // (0 downloads) and the game reads blocks from disk on demand. ?full=0 turns the automatic choice and the
      // button off; ?pcache=0 disables the persistent disk cache.
      F.fullOff = q.get("full") === "0";
      if (q.get("full") === "1") { try { localStorage.setItem("uewFull", "1"); } catch (e) {} }
      else if (F.fullOff) { try { localStorage.setItem("uewFull", "0"); } catch (e) {} }
      F.totalBytes = F.files.reduce((a, f) => a + (f.stub || f.mem ? 0 : f.size), 0);
      F.totalBlocks = realStats().total;
      let want = q.get("full") === "1";
      if (q.get("full") === null) { try { want = localStorage.getItem("uewFull") === "1"; } catch (e) {} }
      F.fullWanted = want && !F.fullOff;
      if (F.fullWanted) {
        const st = realStats();
        if (st.n === st.total) {
          F.fullState = "done"; F.fullDone = F.totalBytes;
          console.log(`[files] full game data: all ${st.total} blocks (${st.bytes >> 20} MB) already cached on disk - 0 downloads needed`);
        } else {
          F.enableFullCache();
          F.fullDone = st.bytes;
        }
      }
      F.fullUI();
    } catch (e) { console.log("[files] override failed: " + e); }
    T.key = "uewBoot:" + location.pathname + ":" + F.files.length + ":" + F.files.reduce((a, f) => (a + f.size) % 1e15, 0);
    let saved = "";
    try { saved = localStorage.getItem(T.key) || ""; } catch (e) {}
    // the game image is read whole at startup: fetch it now, alongside the code download and compile
    const img = !E && F.byPath.get("/image.bin");
    if (img && !saved) blocks(img.id, 0, Math.floor((img.size - 1) / BLOCK));
    T.plan = saved && !E ? saved.split(",").map(r => r.split(":").map(Number)) : [];
    pump();
    const t = setInterval(() => { if ((Module.uewPresents | 0) >= 300) { clearInterval(t); save(); } }, 1000);
  };

  const copy = (bufs, b0, off, len, dst) => {
    let done = 0;
    for (let i = 0; i < bufs.length; i++) {
      const s = i ? 0 : off - b0 * BLOCK, n = Math.min(bufs[i].length - s, len - done);
      HEAPU8.set(bufs[i].subarray(s, s + n), dst + done);
      done += n;
    }
    return done;
  };

  F.readCached = (id, off, len, dst) => {
    if (!len) return 0;
    const b0 = Math.floor(off / BLOCK), b1 = Math.floor((off + len - 1) / BLOCK), bufs = [];
    for (let b = b0; b <= b1; b++) {
      const v = get(key(id, b));
      if (!v) return -1;
      bufs.push(v);
    }
    touch(id, b0, b1);
    ahead(id, off, len);
    return copy(bufs, b0, off, len, dst);
  };

  // non-blocking form for green threads: start the downloads, poll ready() (true once every block is in, or one failed)
  F.failed = new Set();
  F.start = (id, off, len) => {
    const b0 = Math.floor(off / BLOCK), b1 = Math.floor((off + len - 1) / BLOCK);
    // a miss in a big file (pak reads hop around): the blocks after it usually follow soon, fetch them in the same request
    const last = Math.floor((F.files[id].size - 1) / BLOCK);
    blocks(id, b0, Math.min(last, b1 + 7));
    touch(id, b0, b1);
    ahead(id, off, len);
  };
  F.ready = (id, off, len) => {
    const b0 = Math.floor(off / BLOCK), b1 = Math.floor((off + len - 1) / BLOCK);
    for (let b = b0; b <= b1; b++) {
      const k = key(id, b);
      if (F.failed.has(k)) return 1;
      if (!get(k)) return 0;
    }
    return 1;
  };

  // debug: which files were downloaded most, and how often blocks came down again after leaving the cache
  F.report = () => {
    const paths = new Map();
    for (const [p, f] of F.byPath) paths.set(f.id, p);
    return [`boot plan ${T.plan.length} runs, at ${T.pos}, ${T.q.length} ahead, recorded ${T.order.length} blocks (${T.rec ? "still recording" : "saved"})`, `${F.requests} requests, ${(F.fetchMs / F.requests).toFixed(1)} ms each on average, up to ${F.maxInflight} at once`].concat([...(F.per || [])].sort((x, y) => y[1].bytes - x[1].bytes).slice(0, 15)
      .map(([id, e]) => `${(e.bytes / 1048576).toFixed(0)} MB in ${e.n} (${e.uniq.size} distinct blocks of ${Math.ceil(F.files[id].size / BLOCK)}) ${paths.get(id)}`)).join("\n");
  };

  F.read = async (id, off, len, dst) => {
    const b0 = Math.floor(off / BLOCK), b1 = Math.floor((off + len - 1) / BLOCK), want = [];
    for (let b = b0; b <= b1; b++) want.push(block(id, b));
    touch(id, b0, b1);
    ahead(id, off, len);
    try {
      return copy(await Promise.all(want), b0, off, len, dst);
    } catch (e) {
      err(`[files] ${e.message}`);
      return -1;
    }
  };

  // the index (and the boot plan's downloads) start now, alongside the wasm download and compile; the persistent
  // cache is opened (and its block list loaded) before boot so every read path can consult it synchronously
  const index = (E ? Promise.resolve(E.index) : fetch(F.base + "index.txt").then(r => r.ok ? r.text() : null))
    .then(async t => {
      if (t) {
        F.load(t);
        F.dataVer = hash53(t);
        try { await F.pcacheOpen(); } catch (e) { console.log("[files] persistent cache: " + (e && e.message || e)); }
        F.boot();
      } else err("[files] no data/index.txt, game files unavailable");
    })
    .catch(e => err(`[files] ${e.message}`));
  Module.preRun = [].concat(Module.preRun || []);
  Module.preRun.push(() => {
    addRunDependency("uew-files");
    index.finally(() => removeRunDependency("uew-files"));
  });
})();
