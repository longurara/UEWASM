// Browser-side functions the runtime calls (page, input, audio, files, network, video). With real threads a call
// made on a worker runs on the page's thread (__proxy: 'sync'); single-threaded builds call them directly.
addToLibrary({
  web_input_init__proxy: 'sync',
  web_input_init__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  web_input_init__sig: 'v',
  web_input_init: function () {
    if (Module.uewInput) return;
    const q = Module.uewInput = [];
    const canvas = Module.canvas || (typeof document !== "undefined" && document.getElementById("canvas"));
    if (!canvas) return;
    const codes = { Escape: 0x1B, Tab: 0x09, Enter: 0x0D, Space: 0x20, Backspace: 0x08, ShiftLeft: 0xA0, ShiftRight: 0xA1,
        ControlLeft: 0xA2, ControlRight: 0xA3, AltLeft: 0xA4, AltRight: 0xA5, CapsLock: 0x14, ArrowLeft: 0x25, ArrowUp: 0x26,
        ArrowRight: 0x27, ArrowDown: 0x28, Insert: 0x2D, Delete: 0x2E, Home: 0x24, End: 0x23, PageUp: 0x21, PageDown: 0x22,
        Backquote: 0xC0, Minus: 0xBD, Equal: 0xBB, BracketLeft: 0xDB, BracketRight: 0xDD, Backslash: 0xDC, Semicolon: 0xBA,
        Quote: 0xDE, Comma: 0xBC, Period: 0xBE, Slash: 0xBF };
    const vk = (e) => {
        if (codes[e.code]) return codes[e.code];
        if (/^Key[A-Z]$/.test(e.code)) return e.code.charCodeAt(3);
        if (/^Digit[0-9]$/.test(e.code)) return e.code.charCodeAt(5);
        if (/^F([1-9]|1[0-2])$/.test(e.code)) return 0x6F + parseInt(e.code.slice(1));
        if (/^Numpad[0-9]$/.test(e.code)) return 0x60 + parseInt(e.code.slice(6));
        return 0;
    };
    const generic = (k) => k === 0xA0 || k === 0xA1 ? 0x10 : k === 0xA2 || k === 0xA3 ? 0x11 : k === 0xA4 || k === 0xA5 ? 0x12 : 0;
    const key = (down) => (e) => {
        const k = vk(e);
        if (!k) return;
        e.preventDefault();
        const g = generic(k);
        if (g) q.push([down ? 1 : 2, g, 0, 0, 0]);
        q.push([down ? 1 : 2, k, 0, 0, 0]);
        if (down && e.key.length === 1) q.push([3, e.key.codePointAt(0), 0, 0, 0]);
    };
    window.addEventListener("keydown", key(true));
    window.addEventListener("keyup", key(false));
    const pos = (e) => {
        const r = canvas.getBoundingClientRect();
        return [Math.round((e.clientX - r.left) * canvas.width / r.width), Math.round((e.clientY - r.top) * canvas.height / r.height)];
    };
    canvas.addEventListener("mousemove", (e) => { const [x, y] = pos(e); q.push([4, x, y, e.movementX | 0, e.movementY | 0]); });
    const btn = [0, 2, 1, 3, 4];
    canvas.addEventListener("mousedown", (e) => { e.preventDefault(); q.push([5, btn[e.button] ?? 0, 1, 0, 0]); });
    window.addEventListener("mouseup", (e) => q.push([5, btn[e.button] ?? 0, 0, 0, 0]));
    canvas.addEventListener("wheel", (e) => { e.preventDefault(); q.push([6, e.deltaY < 0 ? 1 : -1, 0, 0, 0]); }, { passive: false });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("focus", () => q.push([8, 1, 0, 0, 0]));
    window.addEventListener("blur", () => q.push([8, 0, 0, 0, 0]));
    // the render size is fixed by the page unless it opts into following the window
    if (Module.uewAutoSize) new ResizeObserver(() => {
        const w = Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio)), h = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio));
        if (w !== canvas.width || h !== canvas.height) { canvas.width = w; canvas.height = h; q.push([7, w, h, 0, 0]); }
    }).observe(canvas);
    // ---- touch controls (phones, tablets) ------------------------------------------------------------------------
    // Modelled on Reflux Player's mobile controls: while walking (3D bar) the left 42% of the screen is a floating stick
    // (drag = WASD), the rest of the screen turns the view (drag = mouse look), a short tap interacts (left click) and
    // round buttons in the corners send E (interact) and Esc (menu). Everywhere else a finger works as the mouse.
    // Shown only on iOS / Android (no overlay on desktop touch-screen laptops, where it would just get in the way).
    // ?touch=1 forces the controls on (for testing on a desktop), ?touch=0 off; ?touchalpha= / ?touchsize= / ?touchlook=.
    (() => {
      if (typeof document === "undefined" || !document.body) return;
      const qsp = new URLSearchParams(location.search);
      const mode = qsp.get("touch");
      const ua = navigator.userAgent || "";
      const ios = /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
      const android = /Android/i.test(ua);
      const mobile = ios || android;
      const on = mode === "1" ? true : mode === "0" ? false : (mode === null || mode === "auto" || mode === "") && mobile;
      if (!on) return;
      const alpha = Math.max(.2, Math.min(1, (parseInt(qsp.get("touchalpha"), 10) || 80) / 100));
      const lookMul = Math.max(.2, Math.min(3, (parseInt(qsp.get("touchlook"), 10) || 100) / 100));
      const sizeMul = Math.max(.6, Math.min(2, parseFloat(qsp.get("touchsize")) || 1));
      const touch = Module.uewTouch = { on: true, mobile, walking: false, stick: { x: 0, y: 0 }, fingers: 0 };
      const dbg = qsp.get("touchdebug") ? (...a) => console.log("[touch] " + a.join(" ")) : () => {};
      const style = document.createElement("style");
      style.textContent =
        "html, body { touch-action: none; overscroll-behavior: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; } " +
        "#uewT { position: fixed; inset: 0; z-index: 20; pointer-events: none; display: none; opacity: " + alpha + "; } " +
        "#uewT.on { display: block; } " +
        "#uewT .ring, #uewT .knob, #uewT .btn { position: absolute; box-sizing: border-box; border-radius: 50%; transform: translate(-50%, -50%); } " +
        "#uewT .ring { border: 2px solid rgba(255,84,168,.6); background: radial-gradient(closest-side, rgba(255,84,168,.06) 55%, rgba(255,84,168,.20) 100%); box-shadow: 0 0 16px rgba(255,84,168,.25); } " +
        "#uewT .ring .in { position: absolute; left: 50%; top: 50%; border-radius: 50%; border: 1px solid rgba(255,240,248,.25); transform: translate(-50%, -50%); } " +
        "#uewT .ring b { position: absolute; color: rgba(255,240,248,.85); font: 700 16px/16px system-ui, sans-serif; transform: translate(-50%, -50%); } " +
        "#uewT .knob { border: 2px solid rgba(255,240,248,.95); background: radial-gradient(closest-side, rgba(28,8,34,.95) 42%, rgba(255,84,168,.95) 100%); box-shadow: 0 0 14px rgba(255,84,168,.55); color: #fff0f8; font: 700 20px/1 system-ui, sans-serif; display: flex; align-items: center; justify-content: center; } " +
        "#uewT .btn { border: 3px solid rgba(255,84,168,.95); background: rgba(26,8,31,.5); box-shadow: 0 0 12px rgba(255,84,168,.25); color: #fff0f8; font: 800 20px/1 system-ui, sans-serif; display: flex; align-items: center; justify-content: center; } " +
        "#uewT .btn.hit { background: rgba(255,84,168,.45); } " +
        "#uewT .btn.menu { flex-direction: column; } " +
        "#uewT .btn.menu b { display: block; background: rgba(255,240,248,.95); border-radius: 2px; } " +
        "#uewRot { position: fixed; inset: 0; z-index: 30; display: none; align-items: center; justify-content: center; background: rgba(0,0,0,.82); color: #fff0f8; font: 600 18px system-ui, sans-serif; text-align: center; padding: 24px; pointer-events: none; }";
      document.head.appendChild(style);
      const T = document.createElement("div"); T.id = "uewT";
      T.innerHTML = `<div class="ring"><div class="in"></div><b style="left:50%;top:6%">+</b><b style="left:94%;top:50%">+</b><b style="left:50%;top:94%">+</b><b style="left:6%;top:50%">+</b></div>` +
                    `<div class="knob">+</div><div class="btn menu"><b></b><b></b><b></b></div><div class="btn key">E</div>`;
      document.body.appendChild(T);
      const ROT = document.createElement("div"); ROT.id = "uewRot"; ROT.textContent = "↻ Rotate to landscape to play";
      document.body.appendChild(ROT);
      const E = { ring: T.querySelector(".ring"), knob: T.querySelector(".knob"), menu: T.querySelector(".menu"), key: T.querySelector(".key") };
      const bars = E.menu.querySelectorAll("b");
      const home = { x: .13, y: .72 }, menuP = { x: .955, y: .10 }, keyP = { x: .88, y: .72 };
      const F = new Map();            // touch identifier -> {job, from, at, t, moved, acc}; job 1 stick, 2 look, 3 menu, 4 E
      let walking = false, uiFinger = null, uiAt = null;
      const VK = { w: 0x57, a: 0x41, s: 0x53, d: 0x44, e: 0x45, esc: 0x1B };
      const held = {};
      const geom = () => { const r = canvas.getBoundingClientRect(); return { r, k: Math.max(.2, Math.min(r.width / 1920, r.height / 1080) * sizeMul) }; };
      const push4 = (x, y, dx, dy) => q.push([4, x | 0, y | 0, dx | 0, dy | 0]);
      const keyEv = (d, vk) => q.push([d ? 1 : 2, vk, 0, 0, 0]);
      const press = (vk) => { keyEv(1, vk); setTimeout(() => keyEv(0, vk), 70); };
      const setKey = (n, v) => { if (!!held[n] === !!v) return; held[n] = v ? 1 : 0; keyEv(v, VK[n]); };
      const release = () => { setKey("w", 0); setKey("a", 0); setKey("s", 0); setKey("d", 0); };
      const clickAt = (x, y) => { push4(x, y, 0, 0); q.push([5, 0, 1, 0, 0]); setTimeout(() => q.push([5, 0, 0, 0, 0]), 70); };
      const toCanvas = (cx, cy) => { const r = canvas.getBoundingClientRect(); return [Math.round((cx - r.left) * canvas.width / (r.width || 1)), Math.round((cy - r.top) * canvas.height / (r.height || 1))]; };
      const walkNow = () => !!(Module.uewWantLock || Module.uewShowCursor === false);
      function draw() {
        const g = geom(); if (!g.r.width) return;
        const rr = 130 * g.k, kr = 48 * g.k, mr = 46 * g.k;
        let ox = home.x * g.r.width, oy = home.y * g.r.height, kx = ox, ky = oy;
        for (const f of F.values()) if (f.job === 1) {
          ox = f.from.x; oy = f.from.y; let dx = f.at.x - f.from.x, dy = f.at.y - f.from.y; const d = Math.hypot(dx, dy);
          if (d > rr) { dx *= rr / d; dy *= rr / d; }
          kx = ox + dx; ky = oy + dy;
        }
        const L = g.r.left, Tp = g.r.top;
        Object.assign(E.ring.style, { left: (L + ox) + "px", top: (Tp + oy) + "px", width: rr * 2 + "px", height: rr * 2 + "px" });
        Object.assign(E.ring.firstElementChild.style, { width: rr * 1.44 + "px", height: rr * 1.44 + "px" });
        E.ring.querySelectorAll("b").forEach(b => { b.style.fontSize = Math.max(9, rr * .16) + "px"; });
        Object.assign(E.knob.style, { left: (L + kx) + "px", top: (Tp + ky) + "px", width: kr * 2 + "px", height: kr * 2 + "px", fontSize: Math.round(kr * .8) + "px" });
        Object.assign(E.menu.style, { left: (L + menuP.x * g.r.width) + "px", top: (Tp + menuP.y * g.r.height) + "px", width: mr * 2 + "px", height: mr * 2 + "px" });
        for (const b of bars) Object.assign(b.style, { width: mr * .8 + "px", height: Math.max(2, mr * .1) + "px", margin: mr * .085 + "px 0" });
        Object.assign(E.key.style, { left: (L + keyP.x * g.r.width) + "px", top: (Tp + keyP.y * g.r.height) + "px", width: mr * 2.1 + "px", height: mr * 2.1 + "px", fontSize: Math.round(mr * .95) + "px" });
      }
      function sync(force) {
        const w = walkNow();
        if (w !== walking || force) {
          walking = w; touch.walking = w; dbg("walk", w ? 1 : 0);
          if (!w) { release(); F.clear(); touch.stick = { x: 0, y: 0 }; E.menu.classList.remove("hit"); E.key.classList.remove("hit"); if (uiFinger !== null) { q.push([5, 0, 0, 0, 0]); uiFinger = null; } uiAt = null; }
          T.classList.toggle("on", w);
          if (w) draw();
        }
        ROT.style.display = (touch.mobile && innerHeight > innerWidth) ? "flex" : "none";
      }
      setInterval(() => sync(false), 80);
      addEventListener("resize", () => sync(true));
      function tStart(e) {
        if (e.target && e.target.closest && e.target.closest("#uewFullBtn")) return;
        sync(false);
        if (walking) {
          const g = geom(); if (!g.r.width) return;
          e.preventDefault(); e.stopPropagation();
          for (const t of e.changedTouches) {
            const x = t.clientX - g.r.left, y = t.clientY - g.r.top;
            if (x < 0 || y < 0 || x > g.r.width || y > g.r.height) continue;
            const has = j => { for (const f of F.values()) if (f.job === j) return true; return false; };
            const mr = 46 * g.k * 1.4;
            let job = 0;
            if (Math.hypot(x - menuP.x * g.r.width, y - menuP.y * g.r.height) < mr) job = 3;
            else if (Math.hypot(x - keyP.x * g.r.width, y - keyP.y * g.r.height) < mr) job = 4;
            else if (x < g.r.width * .42 && !has(1)) job = 1;
            else if (!has(2)) job = 2;
            if (!job) continue;
            F.set(t.identifier, { job, from: { x, y }, at: { x, y }, t: performance.now(), moved: false, acc: { x: 0, y: 0 } });
            dbg("start", t.identifier, "job=" + job, "at=" + Math.round(x) + "," + Math.round(y));
            if (job === 3) E.menu.classList.add("hit"); else if (job === 4) E.key.classList.add("hit");
          }
          touch.fingers = F.size; draw();
        } else {
          // menus and dialogues: a finger is the mouse (down at touch, up on release, drags move the pointer)
          e.preventDefault(); e.stopPropagation();
          for (const t of e.changedTouches) {
            if (uiFinger !== null) break;
            uiFinger = t.identifier; uiAt = toCanvas(t.clientX, t.clientY);
            q.push([4, uiAt[0], uiAt[1], 0, 0]); q.push([5, 0, 1, 0, 0]);
          }
        }
      }
      function tMove(e) {
        if (walking) {
          if (!F.size) return;
          const g = geom(); if (!g.r.width) return;
          let used = false;
          for (const t of e.changedTouches) {
            const f = F.get(t.identifier); if (!f) continue;
            used = true;
            const x = t.clientX - g.r.left, y = t.clientY - g.r.top;
            const dx = x - f.at.x, dy = y - f.at.y; f.at.x = x; f.at.y = y;
            if (Math.hypot(x - f.from.x, y - f.from.y) > 14 * g.k) f.moved = true;
            if (f.job === 1) {
              const rr = 130 * g.k || 1; let vx = (x - f.from.x) / rr, vy = (y - f.from.y) / rr; const d = Math.hypot(vx, vy);
              if (d > 1) { vx /= d; vy /= d; }
              const dead = d < .15, fwd = dead ? 0 : -vy, side = dead ? 0 : vx;
              setKey("w", fwd > .35); setKey("s", fwd < -.35); setKey("d", side > .35); setKey("a", side < -.35);
              touch.stick = { x: dead ? 0 : side, y: fwd };
              dbg("stick", Math.round(vx * 100) / 100, Math.round(vy * 100) / 100, "w" + (held.w ? 1 : 0), "a" + (held.a ? 1 : 0), "s" + (held.s ? 1 : 0), "d" + (held.d ? 1 : 0));
            } else if (f.job === 2 && f.moved) {
              f.acc.x += dx * lookMul; f.acc.y += dy * lookMul;
              const mx = Math.round(f.acc.x), my = Math.round(f.acc.y);
              if (mx || my) { const c = toCanvas(t.clientX, t.clientY); push4(c[0], c[1], mx, my); dbg("look", mx, my, "c=" + c[0] + "," + c[1]); f.acc.x -= mx; f.acc.y -= my; }
            }
          }
          if (used) { e.preventDefault(); e.stopPropagation(); }
          draw();
        } else if (uiFinger !== null) {
          e.preventDefault(); e.stopPropagation();
          for (const t of e.changedTouches) if (t.identifier === uiFinger) { uiAt = toCanvas(t.clientX, t.clientY); push4(uiAt[0], uiAt[1], 0, 0); }
        }
      }
      function tEnd(e) {
        if (walking) {
          if (!F.size) { return; }
          e.preventDefault(); e.stopPropagation();
          for (const t of e.changedTouches) {
            const f = F.get(t.identifier); if (!f) continue;
            F.delete(t.identifier);
            if (f.job === 1) { release(); touch.stick = { x: 0, y: 0 }; }
            else if (f.job === 3) { E.menu.classList.remove("hit"); dbg("end menu", f.moved ? "moved" : "tap", Math.round(performance.now() - f.t)); if (!f.moved && performance.now() - f.t < 400) press(VK.esc); }
            else if (f.job === 4) { E.key.classList.remove("hit"); dbg("end E", f.moved ? "moved" : "tap", Math.round(performance.now() - f.t)); if (!f.moved && performance.now() - f.t < 400) press(VK.e); }
            else { dbg("end look", f.moved ? "moved" : "tap", Math.round(performance.now() - f.t)); if (!f.moved && performance.now() - f.t < 400) { const c = toCanvas(t.clientX, t.clientY); clickAt(c[0], c[1]); } }
          }
          touch.fingers = F.size; draw();
        } else if (uiFinger !== null) {
          e.preventDefault(); e.stopPropagation();
          for (const t of e.changedTouches) if (t.identifier === uiFinger) {
            const c = toCanvas(t.clientX, t.clientY); if (c[0] !== uiAt[0] || c[1] !== uiAt[1]) { push4(c[0], c[1], 0, 0); }
            q.push([5, 0, 0, 0, 0]); uiFinger = null;
          }
        }
      }
      addEventListener("touchstart", tStart, { passive: false, capture: true });
      addEventListener("touchmove", tMove, { passive: false, capture: true });
      addEventListener("touchend", tEnd, { passive: false, capture: true });
      addEventListener("touchcancel", tEnd, { passive: false, capture: true });
    })();
},
  host_gamepad__proxy: 'sync',
  host_gamepad__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  host_gamepad__sig: 'iippp',
  host_gamepad: function (index, buttons, triggers, sticks) {
    const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    const p = Array.from(pads).filter(x => x && x.connected)[index];
    if (!p) return 0;
    const b = p.buttons, on = i => b[i] && b[i].pressed;
    const bits = [[12, 0x1], [13, 0x2], [14, 0x4], [15, 0x8], [9, 0x10], [8, 0x20], [10, 0x40], [11, 0x80], [4, 0x100],
                  [5, 0x200], [16, 0x400], [0, 0x1000], [1, 0x2000], [2, 0x4000], [3, 0x8000]];
    let m = 0;
    for (const [i, bit] of bits) if (on(i)) m |= bit;
    HEAPU16[buttons / 2] = m;
    HEAPU8[triggers] = Math.round((b[6] ? b[6].value : 0) * 255);
    HEAPU8[triggers + 1] = Math.round((b[7] ? b[7].value : 0) * 255);
    const ax = (i, flip) => {
        const v = (p.axes[i] || 0) * (flip ? -1 : 1);
        return Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    };
    HEAP16[sticks / 2] = ax(0); HEAP16[sticks / 2 + 1] = ax(1, true);
    HEAP16[sticks / 2 + 2] = ax(2); HEAP16[sticks / 2 + 3] = ax(3, true);
    return 1;
},
  js_audio_open__proxy: 'sync',
  js_audio_open__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  js_audio_open__sig: 'ii',
  js_audio_open: function (rate) {
    if (Module.uewAudio) return 1;
    if (typeof AudioContext === "undefined" || !globalThis.AudioWorkletNode) return 0;
    const A = Module.uewAudio = { ctx: new AudioContext({ sampleRate: rate, latencyHint: "playback" }), node: null, pushed: 0, start: -1, rate, pending: [], dbg: false, wu: null,
      lastE: -1, slowUntil: 0, underrunUntil: 0, frameMs: 0, lastFrameAt: 0 };
    try { A.dbg = /[?&]audiodebug=1(&|$)/.test(location.search); } catch (e) {}
    const code = `class P extends AudioWorkletProcessor {
        constructor() { super(); this.q = []; this.off = 0; this.empty = 0; this.frames = 0; this.last = 0; this.msgs = 0; this.port.onmessage = (e) => { this.q.push(e.data); this.msgs++; }; }
        process(inp, out) {
            const L = out[0][0], R = out[0][1] || out[0][0];
            let empty = 0;
            for (let i = 0; i < L.length; i++) {
                while (this.q.length && this.off >= this.q[0].length) { this.q.shift(); this.off = 0; }
                if (!this.q.length) { empty++; L[i] = 0; R[i] = 0; continue; }
                const b = this.q[0]; L[i] = b[this.off]; R[i] = b[this.off + 1]; this.off += 2;
            }
            this.frames += L.length; this.empty += empty;
            if (this.frames - this.last >= 4800) {
                this.last = this.frames;
                this.port.postMessage({ f: this.frames, e: this.empty, q: this.q.length, msgs: this.msgs, ct: currentTime });
            }
            return true;
        } }
        registerProcessor("uew-out", P);`;
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    A.ctx.audioWorklet.addModule(url).then(() => {
        A.node = new AudioWorkletNode(A.ctx, "uew-out", { outputChannelCount: [2] });
        A.node.connect(A.ctx.destination);
        A.node.port.onmessage = (e) => { A.wu = e.data; };
        for (const b of A.pending) A.node.port.postMessage(b, [b.buffer]);
        A.pending = [];
    });
    const resume = () => { if (A.ctx.state !== "running") A.ctx.resume(); };
    for (const ev of ["keydown", "mousedown", "touchstart", "pointerdown"]) window.addEventListener(ev, resume, { capture: true });
    return 1;
},
  js_audio_queued__proxy: 'sync',
  js_audio_queued__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  js_audio_queued__sig: 'i',
  js_audio_queued: function () {
    const A = Module.uewAudio;
    if (!A) return 0;
    // a deliberate pause while the picture is frozen waiting for pipelines: keep the mixer asleep and the queued
    // audio intact (currentTime is frozen while the context is suspended). As soon as the context runs again the
    // mixer wakes and refills while the worklet's queue is still there (accounting kept across the pause)
    if (A.hold) {
      if (A.ctx.state !== "running") return A.rate;
      A.hold = false;
    }
    // until the page may play sound, time still passes (games wait for sounds to end) and samples are dropped
    const live = A.ctx.state === "running" && !!A.node;
    const now = live ? A.ctx.currentTime : performance.now() / 1000;
    if (A.live !== live || A.start < 0) { A.live = live; A.start = now; A.pushed = 0; }
    const played = (now - A.start) * A.rate;
    // the worklet ran dry: start counting again from now
    if (A.pushed < played) { A.start = now; A.pushed = 0; return 0; }
    const q = Math.round(A.pushed - played);
    // the worklet's cumulative empty-sample counter grew: an underrun was audible; ask for extra headroom for a while
    if (A.wu) {
        if (A.lastE < 0) A.lastE = A.wu.e;
        else if (A.wu.e > A.lastE) {
            const d = A.wu.e - A.lastE;
            A.lastE = A.wu.e;
            A.underrunUntil = performance.now() + 15000;
            if (A.dbg) console.log(`[audio] worklet underrun +${d} samples: extra buffer headroom for 15 s`);
        }
    }
    if (A.dbg && now - (A.dbgT || 0) >= 5) {
        A.dbgT = now;
        const pnow = performance.now();
        const ex = Math.max(pnow < A.slowUntil ? Math.round(A.rate * 0.25) : 0, pnow < A.underrunUntil ? Math.round(A.rate * 0.5) : 0);
        console.log(`[audio] state=${A.ctx.state} t=${now.toFixed(2)} queued=${(q / A.rate * 1000).toFixed(0)}ms base=${((A.ctx.baseLatency || 0) * 1000).toFixed(0)}ms extra=${Math.round(ex / A.rate * 1000)}ms pushed=${A.pushed} worklet=${JSON.stringify(A.wu)}`);
    }
    return q;
},
  js_audio_extra__proxy: 'sync',
  js_audio_extra__sig: 'i',
  js_audio_extra: function () {
    const A = Module.uewAudio;
    if (!A) return 0;
    const now = performance.now();
    let extra = 0;
    // slow frames (below ~26 fps on average, or a single frame over 75 ms): +250 ms so the worklet rides out long frames
    if (now < A.slowUntil) extra = Math.round(A.rate * 0.25);
    // after an actual underrun: +500 ms until the scene gets smooth again
    if (now < A.underrunUntil) extra = Math.max(extra, Math.round(A.rate * 0.5));
    return extra;
},
  js_audio_restart__proxy: 'sync',
  js_audio_restart__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  js_audio_restart__sig: 'v',
  js_audio_restart: function () { const A = Module.uewAudio; if (A) A.start = -1; },
  js_audio_write__proxy: 'sync',
  js_audio_write__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  js_audio_write__sig: 'vpi',
  js_audio_write: function (frames, count) {
    const A = Module.uewAudio;
    if (!A) return;
    const src = HEAPF32.subarray(frames / 4, frames / 4 + count * 2);
    // loudest recent sample (every 8th), for tests that check sound is really produced
    for (let i = 0; i < src.length; i += 8) { const v = Math.abs(src[i]); if (v > (A.peak || 0)) A.peak = v; }
    if (!A.live) { A.pushed += count; return; }
    const b = new Float32Array(count * 2);
    b.set(src);
    A.pushed += count;
    if (A.node) A.node.port.postMessage(b, [b.buffer]);
    else if (A.pending.length < 64) A.pending.push(b);
},
  // the microphone for DirectSound capture (?mic=1): getUserMedia into its own AudioContext at the rate the game
  // captures at, an AudioWorklet posting mono chunks back, kept here until the runtime reads them (about a second)
  js_mic_open__proxy: 'sync',
  js_mic_open__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  js_mic_open__sig: 'ii',
  js_mic_open: function (rate) {
    if (Module.uewMic) return 1;
    if (typeof AudioContext === "undefined" || !globalThis.AudioWorkletNode || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return 0;
    const M = Module.uewMic = { q: [], off: 0, frames: 0, rate };
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(stream => {
        const ctx = M.ctx = new AudioContext({ sampleRate: rate });
        const code = `class C extends AudioWorkletProcessor {
            process(inp) { const c = inp[0] && inp[0][0]; if (c && c.length) this.port.postMessage(c.slice(0)); return true; } }
            registerProcessor("uew-in", C);`;
        const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        return ctx.audioWorklet.addModule(url).then(() => {
            const node = new AudioWorkletNode(ctx, "uew-in", { numberOfInputs: 1, numberOfOutputs: 0 });
            node.port.onmessage = (e) => {
                M.q.push(e.data); M.frames += e.data.length;
                while (M.frames - M.off > rate) { M.frames -= M.q[0].length; M.q.shift(); M.off = 0; }
            };
            ctx.createMediaStreamSource(stream).connect(node);
            const resume = () => { if (ctx.state !== "running") ctx.resume(); };
            resume();
            for (const ev of ["keydown", "mousedown", "touchstart", "pointerdown"]) window.addEventListener(ev, resume, { capture: true });
            console.log("[dsound] microphone open at " + rate + " Hz");
        });
    }).catch(err => console.log("[dsound] microphone unavailable: " + err));
    return 1;
},
  js_mic_read__proxy: 'sync',
  js_mic_read__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  js_mic_read__sig: 'ipi',
  js_mic_read: function (out, max) {
    const M = Module.uewMic;
    if (!M) return 0;
    let n = 0;
    while (n < max && M.q.length) {
        const b = M.q[0], k = Math.min(max - n, b.length - M.off);
        HEAPF32.set(b.subarray(M.off, M.off + k), out / 4 + n);
        n += k; M.off += k;
        if (M.off >= b.length) { M.frames -= b.length; M.q.shift(); M.off = 0; }
    }
    return n;
},
  host_rumble__proxy: 'sync',
  host_rumble__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  host_rumble__sig: 'viii',
  host_rumble: function (index, lo, hi) {
    const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    const p = Array.from(pads).filter(x => x && x.connected)[index];
    const a = p && p.vibrationActuator;
    if (a && a.playEffect) a.playEffect("dual-rumble", { duration: 200, strongMagnitude: lo / 65535, weakMagnitude: hi / 65535 }).catch(() => {});
},
  web_next_event__proxy: 'sync',
  web_next_event__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  web_next_event__sig: 'ip',
  web_next_event: function (out) {
    const q = Module.uewInput;
    if (!q || !q.length) return 0;
    const e = q.shift();
    for (let i = 0; i < 5; i++) HEAP32[out / 4 + i] = e[i];
    return 1;
},
  host_query_flag__proxy: 'sync',
  // exit from a worker thread unwinds its suspended stacks with these; they end the process, they aren't errors
  host_query_flag__postset: "if (typeof process == 'object' && process.on) process.on('unhandledRejection', e => { if (e == 'unwind' || (e && e.name == 'ExitStatus')) return; throw e; });" +
    "if (typeof addEventListener == 'function') addEventListener('unhandledrejection', e => { if (e.reason == 'unwind' || (e.reason && e.reason.name == 'ExitStatus')) e.preventDefault(); });" +
    // a crash on another core reaches the page as a bare message; print the wasm stack (function names) from where it happened
    "if (typeof ENVIRONMENT_IS_PTHREAD != 'undefined' && ENVIRONMENT_IS_PTHREAD && typeof self != 'undefined' && typeof self.addEventListener == 'function') self.addEventListener('error', e => { if (e.error && e.error.stack) err('[worker crash] ' + e.error.stack); });",
  host_query_flag__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  host_query_flag__sig: 'ip',
  host_query_flag: function (name) {
    if (typeof location === "undefined") return 0;
    const n = UTF8ToString(name), m = new RegExp("[?&]" + n + "=(\\d+)(&|$)").exec(location.search);
    if (m) return +m[1] ? 1 : 0;
    const d = typeof window !== "undefined" && window.uewDefaults;
    return d && d[n] !== undefined ? (d[n] ? 1 : 0) : 0;
},
  // a game opening a web page (an Epic account sign-in, a store link): a new tab, or, when the browser blocks tabs not
  // opened by a click, a bar the player clicks
  host_open_url__proxy: 'sync',
  host_open_url__deps: ['$UTF8ToString'],
  host_open_url__sig: 'ip',
  host_open_url: function (p) {
    if (typeof document === "undefined") return 0;
    const url = UTF8ToString(p);
    if (!/^https?:\/\//i.test(url)) return 0;
    console.log("[web] the game opens " + url);
    let w = null;
    try { w = window.open(url, "_blank", "noopener"); } catch (e) { }
    if (w) return 1;
    const bar = document.createElement("div");
    bar.style.cssText = "position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;background:#1b1f24;color:#e6e6e6;" +
      "font:14px system-ui,sans-serif;padding:10px 14px;border-radius:8px;box-shadow:0 6px 24px #000a;display:flex;gap:12px;align-items:center";
    const host = (() => { try { return new URL(url).host; } catch (e) { return url; } })();
    bar.innerHTML = '<span>The game wants to open <b></b></span><button style="padding:6px 12px;border:0;border-radius:4px;background:#2d73ff;color:#fff;cursor:pointer">Open</button><a href="#" style="color:#9aa">Not now</a>';
    bar.querySelector("b").textContent = host;
    bar.querySelector("button").onclick = () => { window.open(url, "_blank", "noopener"); bar.remove(); };
    bar.querySelector("a").onclick = e => { e.preventDefault(); bar.remove(); };
    document.body.appendChild(bar);
    return 1;
},
  host_query_hex__proxy: 'sync',
  host_query_hex__deps: ['$UTF8ToString'],
  host_query_hex__sig: 'dp',
  host_query_hex: function (name) {
    if (typeof location === "undefined") return 0;
    const m = new RegExp("[?&]" + UTF8ToString(name) + "=([0-9a-fA-F]+)(&|$)").exec(location.search);
    return m ? parseInt(m[1], 16) : 0;
  },
  host_page_int__proxy: 'sync',
  host_page_int__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  host_page_int__sig: 'ip',
  host_page_int: function (name) {
    const v = typeof Module !== "undefined" ? Module[UTF8ToString(name)] : 0;
    return v ? v | 0 : 0;
},
  host_query_int__proxy: 'sync',
  host_query_int__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  host_query_int__sig: 'ip',
  host_query_int: function (name) {
    if (typeof location === "undefined") return 0;
    const n = UTF8ToString(name), m = new RegExp("[?&]" + n + "=(\\d+)").exec(location.search);
    if (m) return +m[1];
    const d = typeof window !== "undefined" && window.uewDefaults;
    return d && d[n] !== undefined ? (+d[n] | 0) : 0;
},
  web_trace_filter__proxy: 'sync',
  web_trace_filter__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  web_trace_filter__sig: 'p',
  web_trace_filter: function () {
    const s = (typeof window !== "undefined" && window.uewTraceOnly) || "";
    return stringToNewUTF8(s ? "," + s + "," : "");
},
  web_canvas_w__proxy: 'sync',
  web_canvas_w__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  web_canvas_w__sig: 'i',
  web_canvas_w: function () { const c = Module.canvas || (typeof document !== "undefined" && document.getElementById("canvas")); return c ? c.width : 1280; },
  web_canvas_h__proxy: 'sync',
  web_canvas_h__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  web_canvas_h__sig: 'i',
  web_canvas_h: function () { const c = Module.canvas || (typeof document !== "undefined" && document.getElementById("canvas")); return c ? c.height : 720; },
  host_show_cursor__proxy: 'sync',
  host_show_cursor__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  host_show_cursor__sig: 'vi',
  host_show_cursor: function (show) { Module.uewShowCursor = !!show; const c = Module.canvas; if (c) c.style.cursor = show ? "default" : "none"; },
  host_lock_pointer__proxy: 'sync',
  host_lock_pointer__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  host_lock_pointer__sig: 'vi',
  host_lock_pointer: function (lock) {
    const c = Module.canvas;
    if (!c || typeof document === "undefined") return;
    Module.uewWantLock = !!lock;
    if (!lock && document.pointerLockElement === c) document.exitPointerLock();
    if (lock && !Module.uewLockHooked) {
        Module.uewLockHooked = true;
        // the browser refuses a lock right after the user left one (Esc); the next click asks again
        c.addEventListener("click", () => {
            if (!Module.uewWantLock || document.pointerLockElement === c) return;
            try { const p = c.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
        });
    }
},
  uew_rf_find__proxy: 'sync',
  uew_rf_find__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_rf_find__sig: 'ippp',
  uew_rf_find: function (path, size, mtime) {
    const f = Module.uewFiles && Module.uewFiles.lookup(UTF8ToString(path));
    if (!f) return -2;
    HEAPF64[size / 8] = f.size || 0;
    HEAPF64[mtime / 8] = f.mtime || 0;
    return f.dir ? -1 : f.id;
},
  uew_rf_list__proxy: 'sync',
  uew_rf_list__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_rf_list__sig: 'pp',
  uew_rf_list: function (path) {
    const s = Module.uewFiles && Module.uewFiles.list(UTF8ToString(path));
    return s == null ? 0 : stringToNewUTF8(s);
},
  uew_rf_read_cached__proxy: 'sync',
  uew_rf_read_cached__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_rf_read_cached__sig: 'iidip',
  uew_rf_read_cached: function (id, off, len, dst) {
    return Module.uewFiles.readCached(id, off, len, dst);
},
  uew_rf_start__proxy: 'sync',
  uew_rf_start__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_rf_start__sig: 'vidi',
  uew_rf_start: function (id, off, len) { Module.uewFiles.start(id, off, len); },
  uew_rf_ready__proxy: 'sync',
  uew_rf_ready__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_rf_ready__sig: 'iidi',
  uew_rf_ready: function (id, off, len) { return Module.uewFiles.ready(id, off, len); },
  inet_claims__proxy: 'sync',
  inet_claims__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  inet_claims__sig: 'ip',
  inet_claims: function (host) {
    const n = Module.uewNet;
    return n && n.http && (!n.claim || n.claim(UTF8ToString(host))) ? 1 : 0;
},
  inet_request__proxy: 'sync',
  inet_request__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  inet_request__sig: 'ippppipp',
  inet_request: function (method, url, headers, body, len, status, hlen) {
    const n = Module.uewNet;
    let r;
    try {
        r = n.http({ method: UTF8ToString(method), url: UTF8ToString(url), headers: UTF8ToString(headers),
                     body: HEAPU8.slice(body, body + len) });
    } catch (e) { console.log("[net] handler failed: " + e); r = { status: 500, headers: {}, body: "" }; }
    r = r || { status: 404, headers: {}, body: "" };
    let b = r.body;
    if (typeof b === "string") b = new TextEncoder().encode(b);
    else if (b && !(b instanceof Uint8Array)) b = new TextEncoder().encode(JSON.stringify(b));
    b = b || new Uint8Array(0);
    let h = "";
    const hs = Object.assign({ "Content-Length": String(b.length) }, r.headers || {});
    for (const k in hs) h += k + ": " + hs[k] + "\r\n";
    n.last = { h: new TextEncoder().encode(h), b };
    HEAP32[status / 4] = r.status || 200;
    HEAP32[hlen / 4] = n.last.h.length;
    return b.length;
},
  inet_take__proxy: 'sync',
  inet_take__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  inet_take__sig: 'vpp',
  inet_take: function (headers, body) {
    const l = Module.uewNet.last;
    HEAPU8.set(l.h, headers);
    HEAPU8.set(l.b, body);
    Module.uewNet.last = null;
},
  // routes: a host name an offline backend takes (Module.uewNet.claim/open), or one the WISP client carries for real
  // (Module.uewNet.wisp, uew_wisp.js); route numbers are what the runtime puts in 127.1.x.y addresses
  net_claim__proxy: 'sync',
  net_claim__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_claim__sig: 'ip',
  net_claim: function (name) {
    const n = Module.uewNet;
    if (!n) return 0;
    const s = UTF8ToString(name);
    const wisp = !(n.claim && n.claim(s));
    if (wisp && !(n.wisp && n.wisp.ok(s))) return 0;
    n.names = n.names || [null];
    let i = n.names.findIndex(r => r && r.name === s && r.wisp === wisp);
    if (i < 0) { i = n.names.length; n.names.push({ name: s, wisp }); }
    return i;
},
  net_claim_ip__proxy: 'sync',
  net_claim_ip__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_claim_ip__sig: 'ip',
  net_claim_ip: function (ip) {
    const n = Module.uewNet;
    const s = UTF8ToString(ip);
    if (!n || !n.wisp || !n.wisp.ok(s)) return 0;
    n.names = n.names || [null];
    let i = n.names.findIndex(r => r && r.name === s && r.wisp);
    if (i < 0) { i = n.names.length; n.names.push({ name: s, wisp: true }); }
    return i;
},
  net_open__proxy: 'sync',
  net_open__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_open__sig: 'iiii',
  net_open: function (route, port, udp) {
    const n = Module.uewNet;
    const r = n && n.names ? n.names[route] : null;
    if (!r) return 0;
    const c = r.wisp ? n.wisp.open(r.name, port, !!udp) : n.open ? n.open(r.name, port) : null;
    if (!c) return 0;
    n.conns = n.conns || [null];
    const id = n.conns.length;
    c.q = []; c.qlen = 0; c.closed = false;
    c.push = data => { if (data && data.length) { c.q.push(data); c.qlen += data.length; } };
    c.end = () => { c.closed = true; };
    n.conns.push(c);
    return id;
},
  // one datagram (bridged UDP keeps each packet as it arrived)
  net_recv1__proxy: 'sync',
  net_recv1__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_recv1__sig: 'iipi',
  net_recv1: function (id, p, cap) {
    const c = Module.uewNet.conns[id];
    if (!c) return -1;
    if (!c.q.length) return c.closed ? -1 : 0;
    const d = c.q.shift();
    c.qlen -= d.length;
    const k = Math.min(cap, d.length);
    HEAPU8.set(d.subarray(0, k), p);
    return k;
},
  net_send__proxy: 'sync',
  net_send__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_send__sig: 'vipi',
  net_send: function (id, p, n) {
    const c = Module.uewNet.conns[id];
    if (c && c.send) c.send(HEAPU8.slice(p, p + n));
},
  net_avail__proxy: 'sync',
  net_avail__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_avail__sig: 'ii',
  net_avail: function (id) {
    const c = Module.uewNet && Module.uewNet.conns ? Module.uewNet.conns[id] : null;
    if (!c) return -1;
    return c.qlen ? c.qlen : c.closed ? -1 : 0;
},
  net_recv__proxy: 'sync',
  net_recv__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_recv__sig: 'iipi',
  net_recv: function (id, p, cap) {
    const c = Module.uewNet.conns[id];
    if (!c) return -1;
    if (!c.qlen) return c.closed ? -1 : 0;
    let n = 0;
    while (n < cap && c.q.length) {
        const d = c.q[0], k = Math.min(cap - n, d.length);
        HEAPU8.set(d.subarray(0, k), p + n);
        n += k;
        if (k == d.length) c.q.shift(); else c.q[0] = d.subarray(k);
    }
    c.qlen -= n;
    return n;
},
  net_close__proxy: 'sync',
  net_close__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  net_close__sig: 'vi',
  net_close: function (id) {
    const c = Module.uewNet && Module.uewNet.conns ? Module.uewNet.conns[id] : null;
    if (c) { if (c.close) c.close(); Module.uewNet.conns[id] = null; }
},
  uew_vpx_available__proxy: 'sync',
  uew_vpx_available__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_vpx_available__sig: 'i',
  uew_vpx_available: function () {
    if (typeof VideoDecoder !== "function" || typeof EncodedVideoChunk !== "function") return 0;
    if (typeof location !== "undefined" && /[?&]swvideo=1/.test(location.search)) return 0;
    return Module.uewHwVideo === false ? 0 : 1;
},
  uew_vpx_open__proxy: 'sync',
  uew_vpx_open__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_vpx_open__sig: 'ii',
  uew_vpx_open: function (vp9) {
    const V = Module.uewVpx || (Module.uewVpx = { n: 0, s: new Map() });
    const id = ++V.n, s = { vp9, ready: [], err: false, ts: 0 };
    try {
        s.dec = new VideoDecoder({
            output: f => {
                const rect = f.visibleRect, cs = f.colorSpace || {}, fmt = f.format;
                if (fmt !== "I420" && fmt !== "NV12") {
                    if (!V.fmtLogged) { V.fmtLogged = 1; console.log("[video] decoder gives " + fmt + " pictures; using the software decoder"); }
                    f.close(); s.err = true; return;
                }
                let buf;
                try { buf = new Uint8Array(f.allocationSize({ rect })); } catch (e) { f.close(); s.err = true; return; }
                const item = { buf, layout: null, fmt, w: rect.width, h: rect.height, matrix: cs.matrix || "", full: !!cs.fullRange };
                s.ready.push(item);
                f.copyTo(buf, { rect }).then(layout => { item.layout = layout; f.close(); }, () => { f.close(); s.err = true; });
            },
            error: e => { s.err = true; if (!V.errLogged) { V.errLogged = 1; console.log("[video] hardware decoder failed (" + e.message + "); using the software decoder"); } },
        });
    } catch (e) { return 0; }
    V.s.set(id, s);
    return id;
},
  uew_vpx_decode__proxy: 'sync',
  uew_vpx_decode__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_vpx_decode__sig: 'iipii',
  uew_vpx_decode: function (id, p, n, key) {
    const s = Module.uewVpx.s.get(id);
    if (!s || s.err) return -1;
    try {
        if (s.dec.state === "unconfigured") {
            if (!key) return -1;
            s.dec.configure({ codec: s.vp9 ? "vp09.00.10.08" : "vp8", optimizeForLatency: true, hardwareAcceleration: "prefer-hardware" });
        }
        s.dec.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: ++s.ts, data: HEAPU8.slice(p, p + n) }));
        return 0;
    } catch (e) { s.err = true; return -1; }
},
  uew_vpx_poll__proxy: 'sync',
  uew_vpx_poll__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_vpx_poll__sig: 'ii',
  uew_vpx_poll: function (id) {
    const s = Module.uewVpx.s.get(id);
    if (!s || s.err) return 2;
    return s.ready.length && s.ready[0].layout ? 1 : 0;
},
  uew_vpx_info__proxy: 'sync',
  uew_vpx_info__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_vpx_info__sig: 'iip',
  uew_vpx_info: function (id, out) {
    const s = Module.uewVpx.s.get(id), f = s && s.ready[0];
    if (!f) return 0;
    out /= 4;
    HEAP32[out] = f.w; HEAP32[out + 1] = f.h;
    HEAP32[out + 2] = f.matrix === "bt709" ? 2 : f.matrix === "bt470bg" ? 1 : f.matrix === "smpte170m" ? 3 : f.matrix === "smpte240m" ? 4 : f.matrix.startsWith("bt2020") ? 5 : f.matrix === "rgb" ? 7 : 0;
    HEAP32[out + 3] = f.full ? 1 : 0;
    return 1;
},
  uew_vpx_take__proxy: 'sync',
  uew_vpx_take__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_vpx_take__sig: 'vipipipi',
  uew_vpx_take: function (id, y, ys, u, us, v, vs) {
    const s = Module.uewVpx.s.get(id), f = s && s.ready.shift();
    if (!f) return;
    const L = f.layout, b = f.buf, w = f.w, h = f.h, cw = (w + 1) >> 1, ch = (h + 1) >> 1, H = HEAPU8;
    for (let r = 0; r < h; r++) H.set(b.subarray(L[0].offset + r * L[0].stride, L[0].offset + r * L[0].stride + w), y + r * ys);
    if (f.fmt === "I420") {
        for (let r = 0; r < ch; r++) {
            H.set(b.subarray(L[1].offset + r * L[1].stride, L[1].offset + r * L[1].stride + cw), u + r * us);
            H.set(b.subarray(L[2].offset + r * L[2].stride, L[2].offset + r * L[2].stride + cw), v + r * vs);
        }
    } else {
        for (let r = 0; r < ch; r++) {
            let o = L[1].offset + r * L[1].stride, du = u + r * us, dv = v + r * vs;
            for (let x = 0; x < cw; x++, o += 2) { H[du + x] = b[o]; H[dv + x] = b[o + 1]; }
        }
    }
},
  uew_vpx_close__proxy: 'sync',
  uew_vpx_close__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_vpx_close__sig: 'vi',
  uew_vpx_close: function (id) {
    const V = Module.uewVpx, s = V && V.s.get(id);
    if (!s) return;
    try { if (s.dec.state !== "closed") s.dec.close(); } catch (e) {}
    V.s.delete(id);
},
  uew_mf_open__proxy: 'sync',
  uew_mf_open__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_mf_open__sig: 'iiiii',
  uew_mf_open: function (codec, w, h, stride) {
    const M = Module.uewMf || (Module.uewMf = { n: 0, s: new Map() });
    if (M.dbg === undefined) M.dbg = typeof location !== 'undefined' && /[?&]mfdebug=1(&|$)/.test(location.search);
    if (!Module.uewMfUtil) {
      const U = {};
      // walk Annex B NAL units: cb(nal_type, payload_start, payload_end) with absolute offsets into b
      U.nalScan = (b, cb) => {
        const n = b.length;
        const findStart = (from) => { for (let j = from; j + 3 <= n; j++) { if (b[j] === 0 && b[j + 1] === 0) { if (b[j + 2] === 1) return [j, j + 3]; if (j + 4 <= n && b[j + 2] === 0 && b[j + 3] === 1) return [j, j + 4]; } } return null; };
        let st = findStart(0);
        while (st) {
          const ps = st[1], nx = findStart(ps);
          let pe = nx ? nx[0] : n;
          while (pe > ps && b[pe - 1] === 0) pe--;
          if (pe > ps) cb(b[ps] & 0x1f, ps + 1, pe);
          st = nx;
        }
      };
      U.parseSps = (nal) => {
        const ep = [];
        for (let i = 1; i < nal.length; i++) {
          if (i + 2 < nal.length && nal[i] === 0 && nal[i + 1] === 0 && nal[i + 2] === 3) { ep.push(0, 0); i += 2; }
          else ep.push(nal[i]);
        }
        let bit = 0; const total = ep.length * 8;
        const u1 = () => { const v = bit < total ? (ep[bit >> 3] >> (7 - (bit & 7))) & 1 : 0; bit++; return v; };
        const un = (k) => { let v = 0; for (let i = 0; i < k; i++) v = (v << 1) | u1(); return v; };
        const ue = () => { let z = 0; while (bit < total && u1() === 0) z++; if (z === 0) return 0; return ((1 << z) - 1) + un(z); };
        const se = () => { const k = ue(); return (k & 1) ? ((k + 1) >> 1) : -(k >> 1); };
        const profile = un(8), cons = un(8), level = un(8); ue();
        if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
          const cf = ue(); if (cf === 3) u1(); ue(); ue(); u1();
          if (u1()) {
            const cnt = cf !== 3 ? 8 : 12;
            for (let i = 0; i < cnt; i++) if (u1()) {
              let last = 8, next = 8;
              for (let j = 0; j < (i < 6 ? 16 : 64); j++) { if (next) next = (last + se() + 256) % 256; last = next || last; }
            }
          }
        }
        ue(); const poct = ue();
        if (poct === 0) ue();
        else if (poct === 1) { u1(); se(); se(); const k = ue(); for (let i = 0; i < k; i++) se(); }
        ue(); u1();
        const wmb = ue() + 1, hmu = ue() + 1, fmo = u1();
        if (!fmo) u1();
        u1();
        let cl = 0, cr = 0, ct = 0, cb2 = 0;
        if (u1()) { cl = ue(); cr = ue(); ct = ue(); cb2 = ue(); }
        const w = wmb * 16 - (cl + cr) * 2;
        const h = (2 - fmo) * hmu * 16 - (ct + cb2) * 2 * (2 - fmo);
        const hex = (v) => ('0' + (v & 255).toString(16)).slice(-2);
        return { w, h, codec: 'avc1.' + hex(profile) + hex(cons) + hex(level) };
      };
      U.findSps = (b) => { let r = null; U.nalScan(b, (t, s, e) => { if (t === 7 && !r) r = b.slice(s - 1, e); }); return r; };
      U.isKey = (b) => { let k = false; U.nalScan(b, (t) => { if (t === 5) k = true; }); return k; };
      Module.uewMfUtil = U;
    }
    const id = ++M.n;
    const st = { codec, w, h, stride, dec: null, err: false, ready: [], codecStr: '', configured: false };
    try {
      if (codec === 0 && typeof VideoDecoder === 'function') {
        st.dec = new VideoDecoder({
            output: f => {
                if (!M.outLogged) { M.outLogged = 1; if (M && M.dbg) console.log('[mf] video output callback entered fmt=' + f.format + ' ts=' + f.timestamp); }
                let rect; try { rect = f.visibleRect; } catch (e) { rect = { x: 0, y: 0, width: f.codedWidth, height: f.codedHeight }; }
                const w = rect.width, h = rect.height, fmt = f.format;
                if (fmt !== 'I420' && fmt !== 'NV12') { if (!M.fmtLogged) { M.fmtLogged = 1; if (M && M.dbg) console.log('[mf] decoder output format ' + fmt + ' unsupported'); } f.close(); return; }
                let buf; try { buf = new Uint8Array(f.allocationSize({ rect })); } catch (e) { f.close(); return; }
                const item = { buf, layout: null, w, h, fmt, ts: f.timestamp, dur: f.duration || 0 };
                st.outCount = (st.outCount || 0) + 1;
                if (M && M.dbg) console.log('[mf] video output #' + st.outCount + ' ' + w + 'x' + h + ' fmt=' + fmt + ' ts=' + f.timestamp + ' dur=' + f.duration);
                st.ready.push(item);
                f.copyTo(buf, { rect }).then(layout => { item.layout = layout; f.close(); }, () => { f.close(); st.err = true; });
            },
            error: e => { st.err = true; if (M && M.dbg) console.log('[mf] VideoDecoder error: ' + (e && e.message)); },
        });
      } else if (codec === 2 && typeof AudioDecoder === 'function') {
        st.dec = new AudioDecoder({
            output: a => {
                try {
                  const ch = a.numberOfChannels, frames = a.numberOfFrames;
                  const buf = new Float32Array(frames * ch);
                  for (let c = 0; c < ch; c++) a.copyTo(buf.subarray(c * frames, (c + 1) * frames), { planeIndex: c, format: 'f32-planar' });
                  if (!M.aoutLogged) { M.aoutLogged = 1; if (M && M.dbg) console.log('[mf] audio output first: ' + frames + ' frames ' + ch + 'ch ' + a.sampleRate + 'Hz fmt=' + a.format + ' ts=' + a.timestamp + ' dur=' + a.duration); }
                  st.ready.push({ audio: true, buf, frames, ch, sr: a.sampleRate, ts: a.timestamp, dur: a.duration || 0, layout: true });
                } catch (e) { if (!M.aerrLogged) { M.aerrLogged = 1; if (M && M.dbg) console.log('[mf] AudioData copy error: ' + e); } }
                try { a.close(); } catch (e) {}
            },
            error: e => { st.err = true; if ((M.aerrLogged || 0) < 4) { M.aerrLogged = (M.aerrLogged || 0) + 1; if (M && M.dbg) console.log('[mf] AudioDecoder error: ' + (e && e.message)); } },
        });
      }
    } catch (e) { st.err = true; if (!M.errLogged) { M.errLogged = 1; if (M && M.dbg) console.log('[mf] decoder create failed: ' + e); } }
    M.s.set(id, st);
    if (w && h) if (M && M.dbg) console.log('[mf] browser decoder open codec=' + codec + ' ' + w + 'x' + h);
    return id;
  },
  uew_mf_audio_init__proxy: 'sync',
  uew_mf_audio_init__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_mf_audio_init__sig: 'iiiipi',
  uew_mf_audio_init: function (id, sr, ch, p, n) {
    const M = Module.uewMf, st = M && M.s.get(id);
    if (!st || st.codec !== 2) return 0;
    try {
      st.sr = sr || 48000; st.ch = ch || 2;
      let asc = null;
      if (p && n) asc = HEAPU8.slice(p, p + n);
      let aot = 2;
      if (asc && asc.length) aot = (asc[0] >> 3) & 0x1f;
      if (aot === 31 && asc.length >= 2) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5));
      st.codecStr = 'mp4a.40.' + aot;
      if (st.dec && !st.configured && st.dec.state !== 'closed') {
        const cfg = { codec: st.codecStr, sampleRate: st.sr, numberOfChannels: st.ch };
        if (asc && asc.length) cfg.description = asc;
        st.dec.configure(cfg);
        st.configured = true;
      }
      if (M && M.dbg) console.log('[mf] audio decoder configured: ' + st.codecStr + ' ' + st.sr + 'Hz ch=' + st.ch + ' asc=' + (asc ? Array.from(asc).map(function (x) { return ('0' + x.toString(16)).slice(-2); }).join('') : '-'));
      return 1;
    } catch (e) { if (M && M.dbg) console.log('[mf] audio configure failed: ' + e); return 0; }
  },
  uew_mf_set_extra__proxy: 'sync',
  uew_mf_set_extra__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_mf_set_extra__sig: 'iipi',
  uew_mf_set_extra: function (id, p, n) {
    const M = Module.uewMf, st = M && M.s.get(id);
    if (!st || !p || !n || !Module.uewMfUtil) return 0;
    try {
      const b = HEAPU8.slice(p, p + n);
      const sps = Module.uewMfUtil.findSps(b);
      if (!sps) return 0;
      const info = Module.uewMfUtil.parseSps(sps);
      st.codecStr = info.codec; st.w = info.w; st.h = info.h;
      if (st.dec && !st.configured) {
        st.dec.configure({ codec: st.codecStr, optimizeForLatency: true, hardwareAcceleration: 'prefer-software', avc: { format: 'annexb' } });
        st.configured = true;
        if (M && M.dbg) console.log('[mf] video configured: ' + st.codecStr + ' state=' + st.dec.state);
      }
      if (M && M.dbg) console.log('[mf] extra: ' + st.codecStr + ' ' + st.w + 'x' + st.h);
      return ((st.w & 0xffff) << 16) | (st.h & 0xffff);
    } catch (e) { if (M && M.dbg) console.log('[mf] sps parse failed: ' + e); return 0; }
  },
  uew_mf_decode__proxy: 'sync',
  uew_mf_decode__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_mf_decode__sig: 'iipiii',
  uew_mf_decode: function (id, p, n, tsUs, durUs) {
    const M = Module.uewMf, st = M && M.s.get(id);
    if (!st || st.err || !st.dec) return -1;
    if (st.codec === 2) {
      try {
        if (!st.configured) { if (!M.anoCfg) { M.anoCfg = 1; if (M && M.dbg) console.log('[mf] audio decode before configure'); } return -1; }
        const data = HEAPU8.slice(p, p + n);
        const init = { type: 'key', timestamp: tsUs < 0 ? 0 : tsUs, data };
        if (durUs > 0) init.duration = durUs;
        st.dec.decode(new EncodedAudioChunk(init));
        if (!st.inLogged) { st.inLogged = 1; if (M && M.dbg) console.log('[mf] audio first input len=' + n + ' ts=' + tsUs + ' dur=' + durUs + ' hdr=' + Array.from(data.subarray(0, Math.min(8, data.length))).map(function (x) { return ('0' + x.toString(16)).slice(-2); }).join('')); }
        return 0;
      } catch (e) { if (!M.adecErr) { M.adecErr = 1; if (M && M.dbg) console.log('[mf] audio decode error: ' + e); } return -1; }
    }
    if (st.codec !== 0 || !st.dec || !Module.uewMfUtil) return -1;
    try {
      const data = HEAPU8.slice(p, p + n);
      const key = Module.uewMfUtil.isKey(data);
      if (!st.configured) {
        const sps = Module.uewMfUtil.findSps(data);
        if (!sps) return -1;
        const info = Module.uewMfUtil.parseSps(sps);
        st.codecStr = info.codec; st.w = info.w; st.h = info.h;
        st.dec.configure({ codec: st.codecStr, optimizeForLatency: true, hardwareAcceleration: 'prefer-software', avc: { format: 'annexb' } });
        st.configured = true;
        if (M && M.dbg) console.log('[mf] configured from stream: ' + st.codecStr + ' ' + st.w + 'x' + st.h);
      }
      const init = { type: key ? 'key' : 'delta', timestamp: tsUs < 0 ? 0 : tsUs, data };
      if (durUs > 0) init.duration = durUs;
      st.dec.decode(new EncodedVideoChunk(init));
      if (!st.inLogged) { st.inLogged = 1; if (M && M.dbg) console.log('[mf] video first input len=' + n + ' key=' + key + ' ts=' + tsUs + ' state=' + st.dec.state + ' q=' + st.dec.decodeQueueSize); }
      return 0;
    } catch (e) { st.err = true; if (!M.errLogged) { M.errLogged = 1; if (M && M.dbg) console.log('[mf] decode error: ' + e); } return -1; }
  },
  uew_mf_peek__proxy: 'sync',
  uew_mf_peek__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_mf_peek__sig: 'iip',
  uew_mf_peek: function (id, out) {
    const M = Module.uewMf, st = M && M.s.get(id);
    if (st && st.codec === 0 && st.dec) {
      const now = performance.now();
      if (!st.lastLog || now - st.lastLog > 1500) {
        st.lastLog = now; st.peekLogs = (st.peekLogs || 0) + 1;
        if (st.peekLogs <= 12) if (M && M.dbg) console.log('[mf] video status t=' + Math.round(now) + ' state=' + st.dec.state + ' q=' + st.dec.decodeQueueSize + ' ready=' + st.ready.length + ' in=' + (st.inCount || 0) + ' out=' + (st.outCount || 0));
      }
    }
    const f = st && st.ready.length ? st.ready[0] : null;
    if (!f || !f.layout) return 0;
    if (out) {
      out /= 4;
      if (f.audio) { HEAP32[out] = f.frames * f.ch * 2; HEAP32[out + 1] = f.ts | 0; HEAP32[out + 2] = f.dur | 0; HEAP32[out + 3] = f.frames; }
      else { HEAP32[out] = f.w; HEAP32[out + 1] = f.h; HEAP32[out + 2] = f.ts | 0; HEAP32[out + 3] = f.dur | 0; }
    }
    return 1;
  },
  uew_mf_take__proxy: 'sync',
  uew_mf_take__deps: ['$UTF8ToString', '$stringToNewUTF8'],
  uew_mf_take__sig: 'iipip',
  uew_mf_take: function (id, dst, stride, out) {
    const M = Module.uewMf, st = M && M.s.get(id);
    if (!st || !st.ready.length) return 0;
    const f = st.ready[0];
    if (!f || !f.layout) return 0;
    st.ready.shift();
    const H = HEAPU8;
    if (f.audio) {
      const b = f.buf, frames = f.frames, ch = f.ch, n = frames * ch;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < ch; c++) {
          let v = b[c * frames + i]; v = v < -1 ? -1 : v > 1 ? 1 : v;
          const sv = Math.round(v * 32767);
          H[dst + (i * ch + c) * 2] = sv & 255; H[dst + (i * ch + c) * 2 + 1] = (sv >> 8) & 255;
        }
      }
      if (out) { out /= 4; HEAP32[out] = n * 2; HEAP32[out + 1] = f.ts | 0; HEAP32[out + 2] = f.dur | 0; HEAP32[out + 3] = frames; }
      return 1;
    }
    const L = f.layout, b = f.buf, w = f.w, h = f.h;
    const cw = (w + 1) >> 1, ch = (h + 1) >> 1;
    for (let r = 0; r < h; r++) H.set(b.subarray(L[0].offset + r * L[0].stride, L[0].offset + r * L[0].stride + w), dst + r * stride);
    const uv = dst + stride * h;
    if (f.fmt === 'I420') {
      for (let r = 0; r < ch; r++) {
        const uo = L[1].offset + r * L[1].stride, vo = L[2].offset + r * L[2].stride, d = uv + r * stride;
        for (let x = 0; x < cw; x++) { H[d + 2 * x] = b[uo + x]; H[d + 2 * x + 1] = b[vo + x]; }
      }
    } else {
      for (let r = 0; r < ch; r++) H.set(b.subarray(L[1].offset + r * L[1].stride, L[1].offset + r * L[1].stride + cw * 2), uv + r * stride);
    }
    if (out) { out /= 4; HEAP32[out] = w; HEAP32[out + 1] = h; HEAP32[out + 2] = f.ts | 0; HEAP32[out + 3] = f.dur | 0; }
    return 1;
  },
  uew_mf_pending__proxy: 'sync',
  uew_mf_pending__sig: 'ii',
  uew_mf_pending: function (id) {
    const M = Module.uewMf, st = M && M.s.get(id);
    return st && st.ready.length && st.ready[0].layout ? 1 : 0;
  },
  uew_mf_close__proxy: 'sync',
  uew_mf_close__sig: 'vi',
  uew_mf_close: function (id) {
    const M = Module.uewMf, st = M && M.s.get(id);
    if (!st) return;
    try { if (st.dec && st.dec.state !== "closed") st.dec.close(); } catch (e) {}
    M.s.delete(id);
  },
  uew_js_frame_request__proxy: 'sync',
  uew_js_frame_request__sig: 'vp',
  uew_js_frame_request: function (seq) {
    if (!Module.uewWatchdog && typeof setInterval !== "undefined" && typeof document !== "undefined") {
      // a game that stops presenting while the page is visible: log what every thread is doing, once per stall
      let last = -1, since = performance.now(), dumped = false;
      Module.uewWatchdog = setInterval(() => {
        const n = Module.uewPresents || 0, now = performance.now();
        if (n !== last || document.visibilityState !== "visible") { last = n; since = now; dumped = false; return; }
        if (!dumped && n > 600 && now - since > 8000 && Module._uew_threads) {
          dumped = true;
          console.log("[watchdog] no frame for 8 s; threads:");
          Module._uew_threads();
        }
      }, 1000);
    }
    Module.uewFrameSeqPtr = seq;
    if (Module.uewFramePending) return;
    Module.uewFramePending = 1;
    const go = () => {
      Module.uewFramePending = 0;
      { const rn = performance.now(); Module.uewRafDt = Module.uewRafLast ? rn - Module.uewRafLast : 0; Module.uewRafLast = rn; Module.uewRafAt = rn; Module.uewRafN = (Module.uewRafN | 0) + 1; }
      Module.uewFrameSeq = (Module.uewFrameSeq | 0) + 1;
      // the count lives in wasm memory, so threads on every core see it
      HEAP32[Module.uewFrameSeqPtr / 4] = Module.uewFrameSeq;
      const w = Module.uewIdleWake;
      if (w) { Module.uewIdleWake = null; w(); }
      const A = Module.uewAudio;
      if (A) {
        const t = performance.now();
        if (A.lastFrameAt) {
          const dt = t - A.lastFrameAt;
          A.frameMs = A.frameMs ? A.frameMs * 0.8 + dt * 0.2 : dt;
          if (dt > 75 || A.frameMs > 38) {
            if (t >= A.slowUntil) {
              A.slowUntil = t + 10000;
              if (A.dbg) console.log(`[audio] slow frame (${dt.toFixed(0)} ms, avg ${A.frameMs.toFixed(0)} ms): extra buffer headroom for 10 s`);
            }
          }
        }
        A.lastFrameAt = t;
      }
    };
    (typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame : setTimeout)(go);
  },
});
