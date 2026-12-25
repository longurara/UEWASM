// Game files fetched on demand in 1 MB blocks (host_remote.c). data/index.txt lists every file;
// data/<id> is its first part and data/<id>.<n> the rest.
(() => {
  if (typeof ENVIRONMENT_IS_PTHREAD != "undefined" && ENVIRONMENT_IS_PTHREAD) return;   // page-side only; worker threads skip it
  const BLOCK = 1 << 20;
  const F = Module.uewFiles = {
    base: Module.uewDataUrl || "data/", part: 16 << 20, cacheMax: (+new URLSearchParams(location.search).get("cachemb") || Module.uewCacheMB || 640) << 20,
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

  const get = k => {
    const v = F.cache.get(k);
    if (v) { F.cache.delete(k); F.cache.set(k, v); }
    return v;
  };
  F.seen = new Set(); F.refetched = 0; F.fetched = 0; F.puts = 0;
  // ?cachetrace=1: every block the game reads (its key) and every block that arrives (-key-1), in order, to replay
  // against other cache sizes and policies offline
  const TR = F.trace = new URLSearchParams(location.search).get("cachetrace") ? [] : null;
  const put = (k, buf) => {
    if (F.cache.has(k)) return;
    if (TR) TR.push(-k - 1);
    // a block downloaded before and evicted since: what a too-small cache costs
    if (F.seen.has(k)) F.refetched += buf.byteLength; else F.seen.add(k);
    F.cache.set(k, buf);
    F.cacheBytes += buf.byteLength;
    // every 128 blocks (128 MiB): what the cache costs and what a too-small one re-downloads (uewasm-cli test reads this)
    if (++F.puts % 128 === 0) console.log(`[files] cache ${F.cacheBytes >> 20} MB of ${F.cacheMax >> 20} MB; ${F.fetched >> 20} MB downloaded, ${F.refetched >> 20} MB refetched`);
    while (F.cacheBytes > F.cacheMax) {
      const [k0, v0] = F.cache.entries().next().value;
      F.cache.delete(k0);
      F.cacheBytes -= v0.byteLength;
    }
  };
  const name = (id, part) => part ? `${id}.${part}` : `${id}`;
  const url = (id, part) => F.base + name(id, part);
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
      p = download(F.files[id], b).then(buf => { F.pending.delete(k); F.failed.delete(k); put(k, buf); Module.uewWake(); return buf; },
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
  // ---- optional "download all game data" (no on-demand downloads during scene changes) --------------------------
  // All real data blocks are fetched once into the block cache; the cache limit is raised so nothing is evicted.
  F.enableFullCache = () => { F.cacheMax = Math.max(F.cacheMax, (F.totalBytes || 0) + (64 << 20)); };
  F.updateFullBtn = () => {
    const b = F.fullBtn; if (!b) return;
    const mb = n => Math.round((n || 0) / 1048576);
    if (F.fullState === "busy") { b.textContent = `Loading full game data... ${mb(F.fullDone)} / ${mb(F.totalBytes)} MB`; b.disabled = true; }
    else if (F.fullState === "done") { b.textContent = `Full game data ready (${mb(F.totalBytes)} MB)`; b.classList.add("done"); b.disabled = true; }
    else if (F.fullState === "err") { b.textContent = `Full download failed - click to retry`; b.classList.add("err"); b.classList.remove("done"); b.disabled = false; }
    else { b.textContent = `Download all game data (${mb(F.totalBytes)} MB)`; b.classList.remove("done", "err"); b.disabled = false; }
  };
  F.preloadAll = async () => {
    // Range requests group consecutive blocks of one 16 MB part, up to 8 MB each (about 140 requests for 1.09 GB)
    const jobs = [];
    for (const f of F.files) {
      if (f.stub || f.mem) continue;
      const L = layout(f);
      let i = 0;
      while (i < L.length) {
        const part = L[i].part, off0 = L[i].off;
        let j = i, bytes = 0;
        while (j < L.length && L[j].part === part && (j === i || bytes + L[j].len <= (8 << 20))) { bytes += L[j].len; j++; }
        const last = L[j - 1];
        jobs.push({ f, part, b0: i, b1: j - 1, from: off0, to: last.off + last.len });
        i = j;
      }
    }
    const cached = j => { for (let b = j.b0; b <= j.b1; b++) if (!F.cache.has(key(j.f.id, b))) return false; return true; };
    const jb = j => j.to - j.from;
    const todo = jobs.filter(j => !cached(j));
    F.fullDone = F.totalBytes - todo.reduce((a, j) => a + jb(j), 0);
    F.updateFullBtn();
    let next = 0, failed = null;
    const worker = async () => {
      for (;;) {
        if (failed) return;
        const j = todo[next++]; if (!j) return;
        let ok = false, lastErr = null;
        for (let attempt = 0; attempt < 4 && !ok; attempt++) {
          try {
            if (attempt) await new Promise(r => setTimeout(r, 500 << (attempt - 1)));
            const r = await fetchPart(j.f.id, j.part, j.from, j.to);
            let buf = r.buf;
            if (r.status === 200 && buf.length >= j.to) buf = buf.subarray(j.from, j.to);
            if (buf.length !== j.to - j.from) throw new Error(`HTTP ${r.status}: ${buf.length} bytes for ${url(j.f.id, j.part)}`);
            const L = layout(j.f);
            for (let b = j.b0; b <= j.b1; b++) {
              const k = key(j.f.id, b);
              if (F.cache.has(k)) continue;
              const e = L[b];
              put(k, await unpack(j.f, b, buf.subarray(e.off - j.from, e.off - j.from + e.len)));
            }
            ok = true;
          } catch (e) { lastErr = e; }
        }
        if (!ok) { failed = lastErr || new Error("download failed"); return; }
        F.fullDone = Math.min(F.totalBytes, (F.fullDone || 0) + jb(j));
        F.updateFullBtn();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (failed) throw failed;
  };
  F.startPreload = () => {
    if (!F.fullWanted) {
      F.fullWanted = true;
      try { localStorage.setItem("uewFull", "1"); } catch (e) {}
    }
    if (F.fullState === "busy" || F.fullState === "done") return;
    F.enableFullCache();
    F.fullState = "busy"; F.fullDone = 0; F.updateFullBtn();
    F.preloadAll().then(() => {
      F.fullState = "done"; F.updateFullBtn();
      console.log(`[files] full game data loaded: ${F.cacheBytes >> 20} MB in cache (${F.totalBytes >> 20} MB of game data)`);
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
      b.title = "Download all game data once and keep it in memory: no downloads during scene changes (uses about 1.1 GB RAM)";
      b.addEventListener("click", () => { if (F.fullState === "busy" || F.fullState === "done") return; F.startPreload(); });
      document.body.appendChild(b);
      F.fullBtn = b;
    }
    F.updateFullBtn();
    if (F.fullWanted) F.startPreload();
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
      // ?full=1 (or the top button / remembered choice): download all real game data into memory up front;
      // ?full=0 turns the automatic choice and button off
      F.fullOff = q.get("full") === "0";
      if (q.get("full") === "1") { try { localStorage.setItem("uewFull", "1"); } catch (e) {} }
      else if (F.fullOff) { try { localStorage.setItem("uewFull", "0"); } catch (e) {} }
      F.totalBytes = F.files.reduce((a, f) => a + (f.stub || f.mem ? 0 : f.size), 0);
      let want = q.get("full") === "1";
      if (q.get("full") === null) { try { want = localStorage.getItem("uewFull") === "1"; } catch (e) {} }
      F.fullWanted = want && !F.fullOff;
      if (F.fullWanted) F.enableFullCache();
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

  // the index (and the boot plan's downloads) start now, alongside the wasm download and compile
  const index = (E ? Promise.resolve(E.index) : fetch(F.base + "index.txt").then(r => r.ok ? r.text() : null))
    .then(t => { if (t) { F.load(t); F.boot(); } else err("[files] no data/index.txt, game files unavailable"); })
    .catch(e => err(`[files] ${e.message}`));
  Module.preRun = [].concat(Module.preRun || []);
  Module.preRun.push(() => {
    addRunDependency("uew-files");
    index.finally(() => removeRunDependency("uew-files"));
  });
})();
