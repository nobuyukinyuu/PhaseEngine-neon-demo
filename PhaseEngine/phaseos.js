/* ==========================================================================
   PhaseOS 1.0 — Virtual Desktop, Pixel-Locked Window Manager & Audio Suite
   Bi-directionally wired to PhaseEngine DSP, WebAudio Stereo Bus & WebMIDI
   ========================================================================== */
(function () {
    "use strict";

    var BASE_W = 1280;
    var BASE_H = 720;
    var TITLE_H = 28;

    var state = {
        scale: "1", // "1" | "2" | "3" | "4" | "fit"
        wallpaper: "wp-grid",
        zCounter: 20,
        focusedId: "phaseengine",
        windows: {}, // id -> { id, title, el, x, y, w, h, minimized, open, closable, onFrame, onClose }
        drag: null,
        startOpen: false,

        // PhaseScope Pro state
        scopePhosphor: true,
        scopeFreeze: false,
        scopeSplit: false,
        scopeXyMode: "ms", // "ms" (Goniometer) | "xy" (L-R X/Y)
        scopeAutoGain: true,
        scopeTimeMs: 10,   // 2 | 5 | 10 | 25

        // SpectraView RTA state
        rtaMode: "split",  // "split" | "rta" | "waterfall"
        rtaChan: "sum",    // "sum" | "lr" | "ms"
        rtaPeakHold: true,
        rtaFreeze: false,

        // Chord & Scale Pad state
        chordMode: "chords", // "chords" | "scale"
        chordScale: 0,
        chordRoot: 0,
        chordOct: 4,
        chordVel: 108,
        chordInv: 0,       // 0 | 1 | 2
        chordStrumMs: 0,   // 0 | 20 | 45 | 80
        chordBass: false,
        chordHold: false,
        heldNotes: new Set(),
        heldPadIndex: -1,
        strumTimers: [],

        // FM Ratio & Sideband Lab state
        fmC: 1.0,
        fmM: 2.0,
        fmBeta: 2.8,
        fmBaseMidi: 60,
        fmCarOp: 6,
        fmModOp: 5,
        fmLastRecipe: null,

        // PhasePad state
        notesTab: "patch"  // "patch" (voice.desc) | "session" (localStorage)
    };

    var NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

    var CHORD_PADS = [
        { name: "Major",   sub: "1-3-5",     iv: [0, 4, 7] },
        { name: "Minor",   sub: "1-b3-5",    iv: [0, 3, 7] },
        { name: "Maj7",    sub: "1-3-5-7",   iv: [0, 4, 7, 11] },
        { name: "Min7",    sub: "1-b3-5-b7", iv: [0, 3, 7, 10] },
        { name: "Dom7",    sub: "1-3-5-b7",  iv: [0, 4, 7, 10] },
        { name: "Sus4",    sub: "1-4-5",     iv: [0, 5, 7] },
        { name: "Add9",    sub: "1-3-5-9",   iv: [0, 4, 7, 14] },
        { name: "Dim7",    sub: "1-b3-b5-6", iv: [0, 3, 6, 9] },
        { name: "Power 5", sub: "1-5-8",     iv: [0, 7, 12] },
        { name: "FM Bell", sub: "1-5-9-12",  iv: [0, 7, 14, 19] },
        { name: "OctBass", sub: "-12 / 0",   iv: [-12, 0] },
        { name: "Lush 9",  sub: "1-3-7-9",   iv: [0, 4, 11, 14] }
    ];

    var SCALES = [
        { name: "Major (Ionian)",     steps: [0, 2, 4, 5, 7, 9, 11], degs: ["I", "ii", "iii", "IV", "V", "vi", "vii°"] },
        { name: "Natural Minor",      steps: [0, 2, 3, 5, 7, 8, 10], degs: ["i", "ii°", "III", "iv", "v", "VI", "VII"] },
        { name: "Dorian",             steps: [0, 2, 3, 5, 7, 9, 10], degs: ["i", "ii", "III", "IV", "v", "vi°", "VII"] },
        { name: "Phrygian",           steps: [0, 1, 3, 5, 7, 8, 10], degs: ["i", "II", "III", "iv", "v°", "VI", "vii"] },
        { name: "Lydian",             steps: [0, 2, 4, 6, 7, 9, 11], degs: ["I", "II", "iii", "iv°", "V", "vi", "vii"] },
        { name: "Mixolydian",         steps: [0, 2, 4, 5, 7, 9, 10], degs: ["I", "ii", "iii°", "IV", "v", "vi", "VII"] },
        { name: "Minor Pentatonic",   steps: [0, 3, 5, 7, 10, 12, 15], degs: ["i", "bIII", "iv", "v", "bVII", "i8", "bIII8"] },
        { name: "Blues",              steps: [0, 3, 5, 6, 7, 10, 12], degs: ["i", "bIII", "iv", "bV", "v", "bVII", "i8"] }
    ];

    var FM_RECIPES = [
        { name: "DX7 E.Piano (Tine)", c: 1.0, m: 14.0, beta: 2.2, mod_tl: 240, mod_fb: 2, car_rates: [31, 8, 2, 36],  mod_rates: [31, 18, 6, 40], note: "High integer M=14 adds glassy bell-tine attack over C=1 warm body." },
        { name: "Warm Electric Bass", c: 1.0, m: 1.0,  beta: 3.4, mod_tl: 150, mod_fb: 4, car_rates: [31, 11, 2, 44], mod_rates: [31, 20, 4, 48], note: "1:1 generates full saw-like harmonics; snappy mod decay adds punch." },
        { name: "Clarinet / Hollow",  c: 1.0, m: 2.0,  beta: 2.5, mod_tl: 210, mod_fb: 1, car_rates: [24, 6, 0, 38],  mod_rates: [22, 8, 0, 38],  note: "1:2 generates odd harmonics only (1, 3, 5, 7...) like a woodwind." },
        { name: "Tubular Bell",       c: 1.0, m: 1.414,beta: 4.2, mod_tl: 120, mod_fb: 2, car_rates: [31, 7, 3, 24],  mod_rates: [31, 10, 4, 28], note: "1:sqrt(2) creates rich inharmonic metallic partials for bells & chimes." },
        { name: "YM2612 Slap Bass",   c: 1.0, m: 3.0,  beta: 4.8, mod_tl: 105, mod_fb: 6, car_rates: [31, 14, 3, 46], mod_rates: [31, 23, 6, 52], note: "1:3 with strong feedback & fast decay nails Mega Drive slap funk." },
        { name: "Clangorous Gong",    c: 1.0, m: 2.756,beta: 6.0, mod_tl: 85,  mod_fb: 7, car_rates: [28, 4, 2, 16],  mod_rates: [26, 6, 2, 20],  note: "Irrational ratio 1:2.756 spreads dense metallic sidebands." }
    ];

    function $(id) { return document.getElementById(id); }

    function escHtml(s) {
        return String(s || "").replace(/[&<>"]/g, function (c) {
            return c === "&" ? "&amp;" : (c === "<" ? "&lt;" : (c === ">" ? "&gt;" : "&quot;"));
        });
    }

    function hzToNoteLabel(hz) {
        if (!hz || hz < 16) return "--";
        var midi = Math.round(69 + 12 * Math.log2(hz / 440));
        var name = NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
        return name;
    }

    // Bessel function J_n(x) via converging power series (accurate for |x| <= 12, n = 0..16)
    function besselJ(n, x) {
        var an = Math.abs(n);
        var sign = (n < 0 && (an % 2 === 1)) ? -1 : 1;
        var half = x * 0.5;
        var term = 1.0;
        for (var i = 1; i <= an; i++) term *= half / i;
        var sum = term;
        var half2 = half * half;
        for (var k = 1; k <= 28; k++) {
            term *= -half2 / (k * (k + an));
            sum += term;
            if (Math.abs(term) < 1e-7) break;
        }
        return sign * sum;
    }

    function desktopRect() {
        var d = $("pos-desktop");
        return d ? d.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight - 40 };
    }

    function clampWinPos(wObj, x, y) {
        var dr = desktopRect();
        var minVisX = Math.min(140, wObj.w || 280);
        var nx = Math.max(-(wObj.w - minVisX), Math.min(dr.width - minVisX, x));
        var ny = Math.max(0, Math.min(dr.height - TITLE_H, y));
        return { x: Math.round(nx), y: Math.round(ny) };
    }

    function applyWinStyle(wObj) {
        if (!wObj || !wObj.el) return;
        wObj.el.style.left = wObj.x + "px";
        wObj.el.style.top = wObj.y + "px";
        if (wObj.w) wObj.el.style.width = wObj.w + "px";
        if (wObj.h) wObj.el.style.height = wObj.h + "px";
    }

    function focusWindow(id) {
        var wObj = state.windows[id];
        if (!wObj || !wObj.open) return;
        if (wObj.minimized) {
            wObj.minimized = false;
            wObj.el.classList.remove("is-minimized");
        }
        state.zCounter++;
        wObj.el.style.zIndex = String(state.zCounter);
        state.focusedId = id;
        Object.keys(state.windows).forEach(function (k) {
            var o = state.windows[k];
            if (o && o.el) o.el.classList.toggle("is-focused", k === id);
        });
        var cv = $("canvas");
        if (id === "phaseengine") {
            if (cv) cv.focus();
        } else {
            if (cv && document.activeElement === cv) cv.blur();
            if (id === "tracker" && wObj.el) {
                var trShell = wObj.el.querySelector(".pos-tr-shell");
                if (trShell) trShell.focus();
            }
        }
        renderTaskbar();
    }

    function minimizeWindow(id) {
        var wObj = state.windows[id];
        if (!wObj || !wObj.open) return;
        wObj.minimized = true;
        wObj.el.classList.add("is-minimized");
        wObj.el.classList.remove("is-focused");
        if (state.focusedId === id) {
            state.focusedId = null;
            var best = null, bestZ = -1;
            Object.keys(state.windows).forEach(function (k) {
                var o = state.windows[k];
                if (o && o.open && !o.minimized) {
                    var z = parseInt(o.el.style.zIndex || "0", 10);
                    if (z > bestZ) { bestZ = z; best = k; }
                }
            });
            if (best) focusWindow(best);
        }
        renderTaskbar();
    }

    function closeWindow(id) {
        var wObj = state.windows[id];
        if (!wObj) return;
        if (!wObj.closable) {
            minimizeWindow(id);
            return;
        }
        if (typeof wObj.onClose === "function") {
            try { wObj.onClose(); } catch (e) {}
        }
        wObj.open = false;
        wObj.minimized = false;
        if (wObj.el && wObj.el.parentNode) {
            wObj.el.parentNode.removeChild(wObj.el);
        }
        wObj.el = null;
        if (state.focusedId === id) state.focusedId = null;
        renderTaskbar();
    }

    function centerWindow(id) {
        var wObj = state.windows[id];
        if (!wObj || !wObj.el) return;
        var dr = desktopRect();
        var cx = Math.floor((dr.width - wObj.w) / 2);
        var cy = Math.floor((dr.height - wObj.h) / 2);
        if (cy < 0) cy = 0;
        if (cx < 0) cx = Math.max(-(wObj.w - dr.width), cx);
        var pos = clampWinPos(wObj, cx, cy);
        wObj.x = pos.x;
        wObj.y = pos.y;
        applyWinStyle(wObj);
    }

    function setScale(mode) {
        var valid = { "1": 1, "2": 2, "3": 3, "4": 4, "fit": 1 };
        if (!valid[String(mode)]) mode = "1";
        state.scale = String(mode);
        try { window.localStorage.setItem("phaseos_scale", state.scale); } catch (e) {}
        applyPhaseEngineScale(true);
        syncScaleButtons();
    }

    function syncScaleButtons() {
        var btns = document.querySelectorAll("[data-set-scale]");
        for (var i = 0; i < btns.length; i++) {
            var b = btns[i];
            b.classList.toggle("is-active", b.getAttribute("data-set-scale") === state.scale);
        }
    }

    function applyPhaseEngineScale(recenter) {
        var wObj = state.windows.phaseengine;
        var appC = $("app-container");
        var cv = $("canvas");
        if (!wObj || !appC || !cv) return;

        if (cv.width !== BASE_W) cv.width = BASE_W;
        if (cv.height !== BASE_H) cv.height = BASE_H;

        var dr = desktopRect();
        var cw, ch, badgeText;
        if (state.scale === "fit") {
            var availW = Math.max(320, dr.width - 16);
            var availH = Math.max(180, dr.height - TITLE_H - 16);
            var ratio = Math.min(availW / BASE_W, availH / BASE_H);
            cw = Math.max(320, Math.floor(BASE_W * ratio));
            ch = Math.max(180, Math.floor(BASE_H * ratio));
            badgeText = cw + "×" + ch + " · Fit";
        } else {
            var mult = parseInt(state.scale, 10) || 1;
            cw = BASE_W * mult;
            ch = BASE_H * mult;
            badgeText = cw + "×" + ch + " · " + mult + "×";
        }

        appC.style.width = cw + "px";
        appC.style.height = ch + "px";
        wObj.w = cw + 2;
        wObj.h = ch + TITLE_H + 2;

        var badge = $("pos-pe-scale-badge");
        if (badge) badge.textContent = badgeText;

        if (recenter) {
            centerWindow("phaseengine");
        } else {
            var p = clampWinPos(wObj, wObj.x, wObj.y);
            wObj.x = p.x;
            wObj.y = p.y;
            applyWinStyle(wObj);
        }
    }

    function setWallpaper(wpClass) {
        var desk = $("pos-desktop");
        if (!desk) return;
        desk.classList.remove("wp-grid", "wp-obsidian", "wp-teal", "wp-crt");
        desk.classList.add(wpClass);
        state.wallpaper = wpClass;
        try { window.localStorage.setItem("phaseos_wallpaper", wpClass); } catch (e) {}
        var wbs = document.querySelectorAll("[data-set-wp]");
        for (var i = 0; i < wbs.length; i++) {
            wbs[i].classList.toggle("is-active", wbs[i].getAttribute("data-set-wp") === wpClass);
        }
    }

    function toggleStartMenu(force) {
        state.startOpen = (typeof force === "boolean") ? force : !state.startOpen;
        var m = $("pos-start-menu");
        var b = $("pos-start-btn");
        if (m) m.classList.toggle("is-open", state.startOpen);
        if (b) b.classList.toggle("is-open", state.startOpen);
    }

    function renderTaskbar() {
        var list = $("pos-task-list");
        if (!list) return;
        list.innerHTML = "";
        Object.keys(state.windows).forEach(function (id) {
            var wObj = state.windows[id];
            if (!wObj || !wObj.open) return;
            var btn = document.createElement("button");
            btn.className = "pos-task-pill" +
                (state.focusedId === id && !wObj.minimized ? " is-focused" : "") +
                (wObj.minimized ? " is-minimized" : "");
            btn.title = wObj.title;
            btn.innerHTML = '<span class="pos-dot"></span><span>' + wObj.shortTitle + '</span>';
            btn.addEventListener("click", function () {
                if (wObj.minimized) {
                    focusWindow(id);
                } else if (state.focusedId === id) {
                    minimizeWindow(id);
                } else {
                    focusWindow(id);
                }
            });
            list.appendChild(btn);
        });
    }

    // ======================== External App Plugin Registry (PhaseOS 2.0) ========================
    var externalApps = {};
    var externalAppOrder = [];

    function registerApp(def) {
        if (!def || !def.id) return;
        externalApps[def.id] = def;
        if (externalAppOrder.indexOf(def.id) < 0) externalAppOrder.push(def.id);
    }

    function resizeWindow(id, w, h) {
        var wObj = state.windows[id];
        if (!wObj || !wObj.el || id === "phaseengine") return;
        var dr = desktopRect();
        wObj.w = Math.max(wObj.minW || 340, Math.min(dr.width - 8, Math.round(w)));
        wObj.h = Math.max(wObj.minH || 180, Math.min(dr.height - 8, Math.round(h)));
        var p = clampWinPos(wObj, wObj.x, wObj.y);
        wObj.x = p.x; wObj.y = p.y;
        applyWinStyle(wObj);
        if (typeof wObj.onResize === "function") wObj.onResize(wObj.w, wObj.h);
    }

    function toggleMaximizeWindow(id) {
        var wObj = state.windows[id];
        if (!wObj || !wObj.el || id === "phaseengine") return;
        var dr = desktopRect();
        if (wObj.maximized && wObj.prevRect) {
            wObj.x = wObj.prevRect.x; wObj.y = wObj.prevRect.y;
            wObj.w = wObj.prevRect.w; wObj.h = wObj.prevRect.h;
            wObj.maximized = false;
        } else {
            wObj.prevRect = { x: wObj.x, y: wObj.y, w: wObj.w, h: wObj.h };
            wObj.x = 6; wObj.y = 6;
            wObj.w = Math.max(360, Math.floor(dr.width - 12));
            wObj.h = Math.max(240, Math.floor(dr.height - 12));
            wObj.maximized = true;
        }
        applyWinStyle(wObj);
        if (typeof wObj.onResize === "function") wObj.onResize(wObj.w, wObj.h);
    }

    // ======================== Window Creation Helper ========================
    function openCompanionApp(id, opts) {
        toggleStartMenu(false);
        toggleWorkspaceMenu(false);
        if (id === "phaseengine") {
            focusWindow("phaseengine");
            return;
        }
        var existing = state.windows[id];
        if (existing && existing.open && existing.el) {
            focusWindow(id);
            if (opts && typeof existing.onMessage === "function") {
                try { existing.onMessage(opts); } catch (e) {}
            }
            return;
        }

        var defs = {
            scope:    { title: "PhaseScope Pro — Stereo Scope & Vectorscope", shortTitle: "PhaseScope", w: 504, h: 372, minW: 280, minH: 260, resizable: true, build: buildScopeApp },
            spectrum: { title: "SpectraView RTA & Waterfall",                 shortTitle: "SpectraView", w: 504, h: 364, minW: 340, minH: 240, resizable: true, build: buildSpectrumApp },
            chords:   { title: "Chord & Scale Pad + MIDI Monitor",            shortTitle: "Chord Pad",   w: 468, h: 446, build: buildChordsApp },
            audio:    { title: "AudioWorklet Engine & PhaseOS Setup",         shortTitle: "Audio / OS",  w: 452, h: 506, build: buildAudioSettingsApp },
            fmlab:    { title: "FM Ratio & Sideband Lab",                     shortTitle: "FM Ratio Lab",w: 472, h: 468, build: buildFmLabApp },
            notes:    { title: "PhasePad — Patch & Session Notes",            shortTitle: "PhasePad",    w: 420, h: 356, build: buildNotesApp }
        };
        var def = defs[id] || externalApps[id];
        if (!def) return;

        var dr = desktopRect();
        var openCount = Object.keys(state.windows).filter(function (k) { return state.windows[k].open; }).length;
        var winW = Math.min(def.w, Math.max(320, dr.width - 16));
        var winH = Math.min(def.h, Math.max(220, dr.height - 16));
        var sx = Math.min(Math.max(16, dr.width - winW - 24 - ((openCount * 22) % 120)), Math.max(16, dr.width - winW - 16));
        var sy = Math.min(Math.max(12, 16 + ((openCount * 24) % 110)), Math.max(12, dr.height - winH - 12));

        var el = document.createElement("div");
        el.className = "pos-win";
        el.id = "win-" + id;
        el.setAttribute("data-win", id);
        var maxBtnHtml = def.resizable ? '<button class="pos-btn-sm" data-max-win="' + id + '" title="Maximize / Restore">□</button>' : '';
        var gripHtml = def.resizable ? '<div class="pos-win-resize" data-resize-win="' + id + '" title="Drag to resize"></div>' : '';
        el.innerHTML =
            '<div class="pos-win-bar" data-drag-win="' + id + '">' +
                '<div class="pos-win-title"><span>' + def.title + '</span></div>' +
                '<div class="pos-win-ctrls">' +
                    maxBtnHtml +
                    '<button class="pos-btn-sm" data-min-win="' + id + '" title="Minimize">—</button>' +
                    '<button class="pos-btn-sm is-danger" data-close-win="' + id + '" title="Close">×</button>' +
                '</div>' +
            '</div>' +
            '<div class="pos-win-body"></div>' +
            gripHtml;

        $("pos-windows").appendChild(el);

        var wObj = {
            id: id,
            title: def.title,
            shortTitle: def.shortTitle,
            el: el,
            x: Math.round(sx),
            y: Math.round(sy),
            w: Math.round(winW),
            h: Math.round(winH),
            minW: def.minW || 340,
            minH: def.minH || 200,
            resizable: !!def.resizable,
            maximized: false,
            prevRect: null,
            minimized: false,
            open: true,
            closable: true,
            onFrame: null,
            onResize: null,
            onClose: null,
            onMessage: null
        };
        var clamped = clampWinPos(wObj, wObj.x, wObj.y);
        wObj.x = clamped.x; wObj.y = clamped.y;
        applyWinStyle(wObj);
        state.windows[id] = wObj;

        var hooks = def.build(el.querySelector(".pos-win-body"), wObj);
        if (typeof hooks === "function") {
            wObj.onFrame = hooks;
        } else if (hooks && typeof hooks === "object") {
            wObj.onFrame = hooks.onFrame || null;
            wObj.onResize = hooks.onResize || null;
            wObj.onClose = hooks.onClose || null;
            wObj.onMessage = hooks.onMessage || null;
        }
        focusWindow(id);
        if (opts && typeof wObj.onMessage === "function") {
            try { wObj.onMessage(opts); } catch (e) {}
        }
    }

    // ======================== App 1: PhaseScope Pro (True Stereo Scope & M/S Goniometer) ========================
    function buildScopeApp(body, wObj) {
        body.innerHTML =
            '<div class="pos-app-pad">' +
                '<div class="pos-row-between" style="margin-bottom:4px;flex-wrap:wrap;gap:4px;">' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button id="sc-tb" class="pos-btn-sm" title="Cycle Oscilloscope Timebase">10ms</button>' +
                        '<button id="sc-split" class="pos-btn-sm" title="Overlay vs L/R Split">Overlay</button>' +
                        '<button id="sc-phos" class="pos-btn-sm is-active" title="Phosphor Persistence">Glow</button>' +
                        '<button id="sc-frz" class="pos-btn-sm" title="Freeze Trace">Freeze</button>' +
                    '</div>' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button id="sc-xym" class="pos-btn-sm is-active" title="Toggle M/S Goniometer vs L/R X-Y">M/S</button>' +
                        '<button id="sc-ag" class="pos-btn-sm is-active" title="Auto-Gain Vectorscope">Auto</button>' +
                        '<span id="sc-st-badge" class="pos-win-badge">IDLE</span>' +
                    '</div>' +
                '</div>' +
                '<div class="pos-scope-canvases">' +
                    '<canvas id="sc-wave" class="pos-canvas-box" width="302" height="202" style="flex:1;min-width:0;height:202px;"></canvas>' +
                    '<canvas id="sc-xy" class="pos-canvas-box" width="174" height="202" style="width:174px;height:202px;flex:0 0 auto;"></canvas>' +
                '</div>' +
                '<div class="pos-row-between" style="margin-top:5px;gap:8px;font-size:10px;color:#8ca8b8;">' +
                    '<span id="sc-peak-l" style="min-width:68px;">L: -inf dB</span>' +
                    '<span id="sc-peak-r" style="min-width:68px;">R: -inf dB</span>' +
                    '<div style="flex:1;display:flex;align-items:center;gap:4px;">' +
                        '<span style="color:#eb7c78;">-1</span>' +
                        '<div style="position:relative;flex:1;height:8px;background:#07121c;border:1px solid #1b384a;border-radius:3px;overflow:hidden;">' +
                            '<div style="position:absolute;left:50%;top:0;bottom:0;width:1px;background:#3a647a;"></div>' +
                            '<div id="sc-corr-bar" style="position:absolute;top:1px;bottom:1px;left:50%;width:0%;background:#37d775;"></div>' +
                        '</div>' +
                        '<span style="color:#37d775;">+1</span>' +
                    '</div>' +
                    '<span id="sc-corr" style="min-width:86px;text-align:right;color:#cfe4f0;">Corr -- · W 0%</span>' +
                '</div>' +
                '<div class="pos-row-between" style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(111,208,241,0.12);">' +
                    '<span style="font-size:9.5px;color:#7ca0b6;">Quick Stereo Width:</span>' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button id="sc-fx-ch" class="pos-btn-sm" title="Toggle Master Stereo Chorus on PhaseEngine">+Chorus</button>' +
                        '<button id="sc-fx-uni" class="pos-btn-sm" title="Toggle 3-Voice Stereo Unison on active Part">+Unison 3v</button>' +
                        '<button id="sc-fx-rev" class="pos-btn-sm" title="Toggle Stereo Freeverb on PhaseEngine">+Reverb</button>' +
                        '<button id="sc-fx-mono" class="pos-btn-sm" title="Reset Chorus/Reverb/Unison to dry mono">Dry Mono</button>' +
                    '</div>' +
                '</div>' +
            '</div>';

        var tbList = [2, 5, 10, 25];
        var tbBtn = body.querySelector("#sc-tb");
        var spBtn = body.querySelector("#sc-split");
        var phBtn = body.querySelector("#sc-phos");
        var frzBtn = body.querySelector("#sc-frz");
        var xymBtn = body.querySelector("#sc-xym");
        var agBtn = body.querySelector("#sc-ag");
        var chBtn = body.querySelector("#sc-fx-ch");
        var uniBtn = body.querySelector("#sc-fx-uni");
        var revBtn = body.querySelector("#sc-fx-rev");

        tbBtn.textContent = state.scopeTimeMs + "ms";
        spBtn.textContent = state.scopeSplit ? "L/R Split" : "Overlay";
        spBtn.classList.toggle("is-active", state.scopeSplit);
        phBtn.classList.toggle("is-active", state.scopePhosphor);
        frzBtn.classList.toggle("is-active", state.scopeFreeze);
        xymBtn.textContent = state.scopeXyMode === "ms" ? "M/S" : "L/R X-Y";
        agBtn.classList.toggle("is-active", state.scopeAutoGain);

        tbBtn.addEventListener("click", function () {
            var idx = (tbList.indexOf(state.scopeTimeMs) + 1) % tbList.length;
            state.scopeTimeMs = tbList[idx];
            tbBtn.textContent = state.scopeTimeMs + "ms";
        });
        spBtn.addEventListener("click", function () {
            state.scopeSplit = !state.scopeSplit;
            spBtn.textContent = state.scopeSplit ? "L/R Split" : "Overlay";
            spBtn.classList.toggle("is-active", state.scopeSplit);
        });
        phBtn.addEventListener("click", function () {
            state.scopePhosphor = !state.scopePhosphor;
            phBtn.classList.toggle("is-active", state.scopePhosphor);
        });
        frzBtn.addEventListener("click", function () {
            state.scopeFreeze = !state.scopeFreeze;
            frzBtn.classList.toggle("is-active", state.scopeFreeze);
        });
        xymBtn.addEventListener("click", function () {
            state.scopeXyMode = state.scopeXyMode === "ms" ? "xy" : "ms";
            xymBtn.textContent = state.scopeXyMode === "ms" ? "M/S" : "L/R X-Y";
        });
        agBtn.addEventListener("click", function () {
            state.scopeAutoGain = !state.scopeAutoGain;
            agBtn.classList.toggle("is-active", state.scopeAutoGain);
        });

        chBtn.addEventListener("click", function () {
            var audio = window.PhaseOSAudio;
            if (!audio || !audio.sendCommand) return;
            var es = audio.getEngineState ? audio.getEngineState() : null;
            var cur = es && es.fx ? es.fx.chorusMix : 0;
            var next = cur > 0.05 ? 0.0 : 0.45;
            audio.sendCommand({ cmd: "set_global_fx", fx: { chorus_mix: next, chorus_depth: 0.62, chorus_rate: 0.72 }, label: next > 0 ? "Stereo Chorus ON (45%)" : "Stereo Chorus OFF" });
        });
        uniBtn.addEventListener("click", function () {
            var audio = window.PhaseOSAudio;
            if (!audio || !audio.sendCommand) return;
            var es = audio.getEngineState ? audio.getEngineState() : null;
            var cur = es && es.stereo ? es.stereo.unisonVoices : 1;
            var next = cur > 1 ? 1 : 3;
            audio.sendCommand({ cmd: "set_part_stereo", stereo: { unison_voices: next, unison_detune: 16, unison_spread: 0.85 }, label: next > 1 ? "Stereo Unison 3v ON" : "Unison OFF (1v)" });
        });
        revBtn.addEventListener("click", function () {
            var audio = window.PhaseOSAudio;
            if (!audio || !audio.sendCommand) return;
            var es = audio.getEngineState ? audio.getEngineState() : null;
            var cur = es && es.fx ? es.fx.reverbMix : 0;
            var next = cur > 0.05 ? 0.0 : 0.35;
            audio.sendCommand({ cmd: "set_global_fx", fx: { reverb_mix: next, reverb_size: 0.76, reverb_damp: 0.42 }, label: next > 0 ? "Stereo Reverb ON (35%)" : "Stereo Reverb OFF" });
        });
        body.querySelector("#sc-fx-mono").addEventListener("click", function () {
            var audio = window.PhaseOSAudio;
            if (!audio || !audio.sendCommand) return;
            audio.sendCommand({ cmd: "set_global_fx", fx: { chorus_mix: 0, delay_mix: 0, reverb_mix: 0 }, label: "FX Dry Mono" });
            audio.sendCommand({ cmd: "set_part_stereo", stereo: { pan: 0, unison_voices: 1 } });
        });

        var waveCv = body.querySelector("#sc-wave");
        var xyCv = body.querySelector("#sc-xy");
        var wCtx = waveCv.getContext("2d");
        var xyCtx = xyCv.getContext("2d");
        var bufL = new Float32Array(2048);
        var bufR = new Float32Array(2048);
        var corrEl = body.querySelector("#sc-corr");
        var corrBar = body.querySelector("#sc-corr-bar");
        var stBadge = body.querySelector("#sc-st-badge");
        var plEl = body.querySelector("#sc-peak-l");
        var prEl = body.querySelector("#sc-peak-r");

        function updateCompact(w) {
            if (wObj && wObj.el) wObj.el.classList.toggle("is-compact", (w || wObj.w) < 440);
        }
        updateCompact(wObj ? wObj.w : 504);

        var onFrame = function () {
            var audio = window.PhaseOSAudio;
            var es = audio && audio.getEngineState ? audio.getEngineState() : null;
            if (es) {
                chBtn.classList.toggle("is-active", es.fx && es.fx.chorusMix > 0.04);
                uniBtn.classList.toggle("is-active", es.stereo && es.stereo.unisonVoices > 1);
                revBtn.classList.toggle("is-active", es.fx && es.fx.reverbMix > 0.04);
            }
            if (state.scopeFreeze) return;

            var an = audio && audio.getAnalysers ? audio.getAnalysers() : null;
            var st = audio && audio.getStatus ? audio.getStatus() : null;
            var sr = (st && st.sampleRate) ? st.sampleRate : 48000;
            var hasAudio = an && an.left && an.right;
            if (hasAudio) {
                an.left.getFloatTimeDomainData(bufL);
                an.right.getFloatTimeDomainData(bufR);
            } else {
                bufL.fill(0); bufR.fill(0);
            }

            // Oscilloscope background + graticule
            var W = waveCv.width, H = waveCv.height;
            wCtx.fillStyle = state.scopePhosphor ? "rgba(2, 8, 13, 0.36)" : "#02080d";
            wCtx.fillRect(0, 0, W, H);
            wCtx.strokeStyle = "rgba(111, 208, 241, 0.12)";
            wCtx.lineWidth = 1;
            wCtx.beginPath();
            if (state.scopeSplit) {
                wCtx.moveTo(0, H * 0.25); wCtx.lineTo(W, H * 0.25);
                wCtx.moveTo(0, H * 0.50); wCtx.lineTo(W, H * 0.50);
                wCtx.moveTo(0, H * 0.75); wCtx.lineTo(W, H * 0.75);
            } else {
                wCtx.moveTo(0, H * 0.5); wCtx.lineTo(W, H * 0.5);
            }
            wCtx.moveTo(W * 0.5, 0); wCtx.lineTo(W * 0.5, H);
            wCtx.stroke();

            // Zero-crossing trigger on L+R mono sum
            var span = Math.max(96, Math.min(1024, Math.round((state.scopeTimeMs / 1000) * sr)));
            var trig = 0;
            var maxTrig = 2048 - span - 1;
            for (var i = 1; i < maxTrig; i++) {
                var m0 = bufL[i - 1] + bufR[i - 1];
                var m1 = bufL[i] + bufR[i];
                if (m0 <= 0 && m1 > 0.003) { trig = i; break; }
            }

            var drawWave = function (buf, col, midY, ampY) {
                wCtx.strokeStyle = col;
                wCtx.lineWidth = 1.5;
                wCtx.beginPath();
                for (var x = 0; x < W; x++) {
                    var idx = trig + Math.floor((x / W) * span);
                    var v = buf[idx & 2047] || 0;
                    var y = midY - v * ampY;
                    if (x === 0) wCtx.moveTo(x, y); else wCtx.lineTo(x, y);
                }
                wCtx.stroke();
            };
            if (state.scopeSplit) {
                drawWave(bufL, "#00e8ff", H * 0.25, H * 0.22);
                drawWave(bufR, "#ffd45c", H * 0.75, H * 0.22);
                wCtx.fillStyle = "rgba(0,232,255,0.7)"; wCtx.font = "9px monospace"; wCtx.fillText("L", 4, 11);
                wCtx.fillStyle = "rgba(255,212,92,0.8)"; wCtx.fillText("R", 4, H * 0.5 + 11);
            } else {
                drawWave(bufR, "rgba(255, 212, 92, 0.80)", H * 0.5, H * 0.44);
                drawWave(bufL, "#00e8ff", H * 0.5, H * 0.44);
            }

            // Compute Stereo Correlation, Mid/Side Energy & Peak on latest 1024 samples
            var sumLR = 0, sumLL = 0, sumRR = 0, sumM2 = 0, sumS2 = 0, pkL = 0, pkR = 0;
            var startJ = 1024;
            for (var j = startJ; j < 2048; j++) {
                var l = bufL[j], r = bufR[j];
                var m = (l + r) * 0.5;
                var s = (r - l) * 0.5;
                sumLR += l * r; sumLL += l * l; sumRR += r * r;
                sumM2 += m * m; sumS2 += s * s;
                if (Math.abs(l) > pkL) pkL = Math.abs(l);
                if (Math.abs(r) > pkR) pkR = Math.abs(r);
            }
            var pkMax = Math.max(pkL, pkR);
            var isSilent = pkMax < 0.0005;

            // True Vectorscope / M-S Goniometer (1024 consecutive samples + ±45° L/R & M/S axes!)
            var XW = xyCv.width, XH = xyCv.height;
            xyCtx.fillStyle = state.scopePhosphor ? "rgba(2, 8, 13, 0.26)" : "#02080d";
            xyCtx.fillRect(0, 0, XW, XH);
            var cx = XW * 0.5, cy = XH * 0.5, rad = Math.min(cx, cy) * 0.84;

            // Outer circle + M/S crosshairs + ±45° L/R diagonal guides
            xyCtx.strokeStyle = "rgba(111, 208, 241, 0.14)";
            xyCtx.lineWidth = 1;
            xyCtx.beginPath();
            xyCtx.arc(cx, cy, rad, 0, Math.PI * 2);
            xyCtx.moveTo(cx - rad, cy); xyCtx.lineTo(cx + rad, cy);
            xyCtx.moveTo(cx, cy - rad); xyCtx.lineTo(cx, cy + rad);
            var d45 = rad * 0.7071;
            xyCtx.moveTo(cx - d45, cy - d45); xyCtx.lineTo(cx + d45, cy + d45);
            xyCtx.moveTo(cx + d45, cy - d45); xyCtx.lineTo(cx - d45, cy + d45);
            xyCtx.stroke();

            xyCtx.fillStyle = "rgba(140, 190, 215, 0.65)";
            xyCtx.font = "9px monospace";
            if (state.scopeXyMode === "ms") {
                xyCtx.fillText("M", cx - 3, cy - rad - 3);
                xyCtx.fillText("L", cx - d45 - 9, cy - d45 + 3);
                xyCtx.fillText("R", cx + d45 + 3, cy - d45 + 3);
                xyCtx.fillText("-S", 3, cy + 3);
                xyCtx.fillText("+S", XW - 15, cy + 3);
            } else {
                xyCtx.fillText("+R", cx - 6, cy - rad - 3);
                xyCtx.fillText("-L", 3, cy + 3);
                xyCtx.fillText("+L", XW - 15, cy + 3);
            }

            if (!isSilent) {
                var gain = state.scopeAutoGain ? Math.min(6.0, Math.max(0.85, 0.72 / Math.max(0.04, pkMax))) : 0.85;
                var widthRatio = Math.sqrt(sumS2 / Math.max(1e-9, sumM2 + sumS2));
                xyCtx.strokeStyle = widthRatio > 0.12 ? "#37f098" : "#6fd0f1";
                xyCtx.lineWidth = 1.25;
                xyCtx.beginPath();
                for (var k = startJ; k < 2048; k++) {
                    var sl = bufL[k], sr2 = bufR[k];
                    var px, py;
                    if (state.scopeXyMode === "ms") {
                        // Standard Goniometer: +L = -45° (up-left), +R = +45° (up-right), Mono = vertical M axis
                        px = cx + (sr2 - sl) * 0.7071 * gain * rad;
                        py = cy - (sl + sr2) * 0.7071 * gain * rad;
                    } else {
                        px = cx + sl * gain * rad;
                        py = cy - sr2 * gain * rad;
                    }
                    if (k === startJ) xyCtx.moveTo(px, py); else xyCtx.lineTo(px, py);
                }
                xyCtx.stroke();
            }

            var denom = Math.sqrt(sumLL * sumRR);
            var widthPct = isSilent ? 0 : Math.min(100, Math.round(Math.sqrt(sumS2 / Math.max(1e-9, sumM2 + sumS2)) * 141.4));
            if (isSilent) {
                stBadge.textContent = "IDLE";
                stBadge.style.color = "#8ca8b8";
                corrEl.textContent = "Corr -- · W 0%";
                corrBar.style.left = "50%"; corrBar.style.width = "0%";
            } else {
                var corr = denom > 1e-8 ? Math.max(-1, Math.min(1, sumLR / denom)) : 0;
                var isStereo = (widthPct >= 6 || Math.abs(pkL - pkR) > pkMax * 0.08);
                stBadge.textContent = isStereo ? "STEREO" : "MONO (L=R)";
                stBadge.style.color = isStereo ? "#37d775" : "#ffd45c";
                corrEl.textContent = "C " + (corr >= 0 ? "+" : "") + corr.toFixed(2) + " · W " + widthPct + "%";
                if (corr >= 0) {
                    corrBar.style.left = "50%";
                    corrBar.style.width = (corr * 50).toFixed(1) + "%";
                    corrBar.style.background = "#37d775";
                } else {
                    var wPct = (-corr * 50);
                    corrBar.style.left = (50 - wPct).toFixed(1) + "%";
                    corrBar.style.width = wPct.toFixed(1) + "%";
                    corrBar.style.background = "#eb7c78";
                }
            }
            plEl.textContent = "L: " + (pkL > 1e-5 ? (20 * Math.log10(pkL)).toFixed(1) + " dB" : "-inf dB");
            prEl.textContent = "R: " + (pkR > 1e-5 ? (20 * Math.log10(pkR)).toFixed(1) + " dB" : "-inf dB");
        };
        return { onFrame: onFrame, onResize: updateCompact };
    }

    // ======================== App 2: SpectraView RTA + Waterfall ========================
    function buildSpectrumApp(body) {
        body.innerHTML =
            '<div class="pos-app-pad">' +
                '<div class="pos-row-between" style="margin-bottom:4px;">' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button class="pos-btn-sm is-active" data-rta="split">Split</button>' +
                        '<button class="pos-btn-sm" data-rta="rta">RTA</button>' +
                        '<button class="pos-btn-sm" data-rta="waterfall">Waterfall</button>' +
                        '<button id="sp-ch" class="pos-btn-sm" title="Toggle Sum / L-R / M-S">Sum</button>' +
                    '</div>' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button id="sp-pk" class="pos-btn-sm is-active" title="Peak Hold">Peak</button>' +
                        '<button id="sp-clr" class="pos-btn-sm" title="Reset Peaks">Clr</button>' +
                        '<button id="sp-frz" class="pos-btn-sm" title="Freeze Spectrum">Freeze</button>' +
                    '</div>' +
                '</div>' +
                '<canvas id="sp-cv" class="pos-canvas-box" width="480" height="236" style="width:480px;height:236px;cursor:crosshair;"></canvas>' +
                '<div class="pos-row-between" style="font-size:9.5px;color:#7ca0b6;margin-top:3px;">' +
                    '<span>30 Hz</span><span>120 Hz</span><span>500 Hz</span><span>2 kHz</span><span>6 kHz</span><span>20 kHz</span>' +
                '</div>' +
                '<div class="pos-row-between" style="font-size:10px;color:#cfe4f0;margin-top:4px;">' +
                    '<span id="sp-dom">Peak: --</span>' +
                    '<span id="sp-hov" style="color:#6fd0f1;">Hover spectrum to measure Hz &amp; Note</span>' +
                '</div>' +
            '</div>';

        var modeBtns = body.querySelectorAll("[data-rta]");
        for (var i = 0; i < modeBtns.length; i++) {
            modeBtns[i].classList.toggle("is-active", modeBtns[i].getAttribute("data-rta") === state.rtaMode);
            modeBtns[i].addEventListener("click", function () {
                state.rtaMode = this.getAttribute("data-rta");
                for (var k = 0; k < modeBtns.length; k++) {
                    modeBtns[k].classList.toggle("is-active", modeBtns[k].getAttribute("data-rta") === state.rtaMode);
                }
            });
        }

        var chList = ["sum", "lr", "ms"];
        var chLbls = { sum: "Sum", lr: "L/R", ms: "M/S" };
        var chBtn = body.querySelector("#sp-ch");
        var pkBtn = body.querySelector("#sp-pk");
        var frzBtn = body.querySelector("#sp-frz");
        var domEl = body.querySelector("#sp-dom");
        var hovEl = body.querySelector("#sp-hov");
        chBtn.textContent = chLbls[state.rtaChan] || "Sum";
        pkBtn.classList.toggle("is-active", state.rtaPeakHold);
        frzBtn.classList.toggle("is-active", state.rtaFreeze);

        var cv = body.querySelector("#sp-cv");
        var ctx = cv.getContext("2d");
        var wfCv = document.createElement("canvas");
        wfCv.width = cv.width; wfCv.height = cv.height;
        var wfCtx = wfCv.getContext("2d");
        wfCtx.fillStyle = "#02080d";
        wfCtx.fillRect(0, 0, wfCv.width, wfCv.height);

        var bands = 64;
        var fMin = 30, fMax = 20000;
        var logSpan = Math.log(fMax / fMin);
        var freqM = new Uint8Array(1024);
        var freqL = new Uint8Array(1024);
        var freqR = new Uint8Array(1024);
        var peaks = new Float32Array(bands);
        var hoverX = -1, hoverY = -1;

        chBtn.addEventListener("click", function () {
            state.rtaChan = chList[(chList.indexOf(state.rtaChan) + 1) % chList.length];
            chBtn.textContent = chLbls[state.rtaChan];
        });
        pkBtn.addEventListener("click", function () {
            state.rtaPeakHold = !state.rtaPeakHold;
            pkBtn.classList.toggle("is-active", state.rtaPeakHold);
            if (!state.rtaPeakHold) peaks.fill(0);
        });
        body.querySelector("#sp-clr").addEventListener("click", function () { peaks.fill(0); });
        frzBtn.addEventListener("click", function () {
            state.rtaFreeze = !state.rtaFreeze;
            frzBtn.classList.toggle("is-active", state.rtaFreeze);
        });

        cv.addEventListener("pointermove", function (ev) {
            var r = cv.getBoundingClientRect();
            hoverX = Math.max(0, Math.min(cv.width, ev.clientX - r.left));
            hoverY = Math.max(0, Math.min(cv.height, ev.clientY - r.top));
            var hz = fMin * Math.exp((hoverX / cv.width) * logSpan);
            hovEl.textContent = (hz >= 1000 ? (hz / 1000).toFixed(2) + " kHz" : Math.round(hz) + " Hz") + " (" + hzToNoteLabel(hz) + ")";
        });
        cv.addEventListener("pointerleave", function () {
            hoverX = -1; hoverY = -1;
            hovEl.textContent = "Hover spectrum to measure Hz & Note";
        });

        function sampleBand(arr, f0Hz, f1Hz, binHz) {
            var b0 = f0Hz / binHz;
            var b1 = f1Hz / binHz;
            if (b1 - b0 < 1.0) {
                var mid = (b0 + b1) * 0.5;
                var i0 = Math.max(0, Math.min(arr.length - 1, Math.floor(mid)));
                var i1 = Math.min(arr.length - 1, i0 + 1);
                var frac = mid - i0;
                return (arr[i0] * (1 - frac) + arr[i1] * frac) / 255.0;
            }
            var mx = 0;
            var k0 = Math.max(0, Math.floor(b0));
            var k1 = Math.min(arr.length - 1, Math.ceil(b1));
            for (var k = k0; k <= k1; k++) {
                if (arr[k] > mx) mx = arr[k];
            }
            return mx / 255.0;
        }

        function heatColor(v) {
            if (v < 0.25) return "rgb(" + Math.round(v * 20) + "," + Math.round(16 + v * 280) + "," + Math.round(32 + v * 520) + ")";
            if (v < 0.55) { var t = (v - 0.25) / 0.30; return "rgb(" + Math.round(5 + t * 50) + "," + Math.round(86 + t * 140) + "," + Math.round(162 + t * 80) + ")"; }
            if (v < 0.82) { var t2 = (v - 0.55) / 0.27; return "rgb(" + Math.round(55 + t2 * 200) + "," + Math.round(226 + t2 * 20) + "," + Math.round(242 - t2 * 160) + ")"; }
            var t3 = (v - 0.82) / 0.18;
            return "rgb(255," + Math.round(246 - t3 * 126) + "," + Math.round(82 + t3 * 38) + ")";
        }

        // Cache single vertical gradient per RTA height
        var cachedGradH = -1;
        var cachedGrad = null;

        return function () {
            if (state.rtaFreeze) return;
            var audio = window.PhaseOSAudio;
            var an = audio && audio.getAnalysers ? audio.getAnalysers() : null;
            var st = audio && audio.getStatus ? audio.getStatus() : null;
            var sr = (st && st.sampleRate) ? st.sampleRate : 48000;
            var fftSize = (an && an.mono && an.mono.fftSize) ? an.mono.fftSize : 2048;
            var binHz = sr / fftSize;

            if (an && an.mono) an.mono.getByteFrequencyData(freqM); else freqM.fill(0);
            if (an && an.left && an.right) {
                an.left.getByteFrequencyData(freqL);
                an.right.getByteFrequencyData(freqR);
            } else {
                freqL.fill(0); freqR.fill(0);
            }

            // Dominant FFT peak readout
            var bestBin = -1, bestVal = 18;
            for (var bi = 1; bi < freqM.length; bi++) {
                if (freqM[bi] > bestVal) { bestVal = freqM[bi]; bestBin = bi; }
            }
            if (bestBin > 0) {
                var pkHz = bestBin * binHz;
                var pkDb = -100 + (bestVal / 255) * 90;
                domEl.textContent = "Peak: " + hzToNoteLabel(pkHz) + " (" + (pkHz >= 1000 ? (pkHz / 1000).toFixed(2) + "kHz" : Math.round(pkHz) + "Hz") + ") " + pkDb.toFixed(0) + "dB";
            } else {
                domEl.textContent = "Peak: --";
            }

            var W = cv.width, H = cv.height;
            var vals = new Float32Array(bands);
            var vals2 = new Float32Array(bands);
            for (var b = 0; b < bands; b++) {
                var f0 = fMin * Math.exp((b / bands) * logSpan);
                var f1 = fMin * Math.exp(((b + 1) / bands) * logSpan);
                if (state.rtaChan === "lr") {
                    vals[b] = sampleBand(freqL, f0, f1, binHz);
                    vals2[b] = sampleBand(freqR, f0, f1, binHz);
                } else if (state.rtaChan === "ms") {
                    var vL = sampleBand(freqL, f0, f1, binHz);
                    var vR = sampleBand(freqR, f0, f1, binHz);
                    vals[b] = (vL + vR) * 0.5;
                    vals2[b] = Math.min(1.0, Math.abs(vL - vR) * 2.5);
                } else {
                    vals[b] = sampleBand(freqM, f0, f1, binHz);
                }
                if (state.rtaPeakHold) {
                    peaks[b] = Math.max(vals[b], peaks[b] * 0.985);
                } else {
                    peaks[b] = Math.max(vals[b], peaks[b] * 0.90);
                }
            }

            // Advance waterfall downward by 2px
            wfCtx.drawImage(wfCv, 0, 0, W, H - 2, 0, 2, W, H - 2);
            var bw = W / bands;
            for (var b2 = 0; b2 < bands; b2++) {
                wfCtx.fillStyle = vals[b2] < 0.02 ? "#02080d" : heatColor(vals[b2]);
                wfCtx.fillRect(Math.floor(b2 * bw), 0, Math.ceil(bw) + 1, 2);
            }

            ctx.fillStyle = "#02080d";
            ctx.fillRect(0, 0, W, H);

            var rtaH = state.rtaMode === "rta" ? H : (state.rtaMode === "split" ? Math.floor(H * 0.56) : 0);
            if (rtaH > 0) {
                if (cachedGradH !== rtaH) {
                    cachedGradH = rtaH;
                    cachedGrad = ctx.createLinearGradient(0, rtaH, 0, 4);
                    cachedGrad.addColorStop(0, "#104a72");
                    cachedGrad.addColorStop(0.55, "#00aae4");
                    cachedGrad.addColorStop(1, "#ffff66");
                }
                ctx.strokeStyle = "rgba(111, 208, 241, 0.10)";
                for (var g = 1; g < 4; g++) {
                    var gy = Math.floor((rtaH * g) / 4);
                    ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke();
                }
                var barW = Math.max(2, Math.floor(bw) - 1);
                for (var b3 = 0; b3 < bands; b3++) {
                    var bh = Math.round(vals[b3] * (rtaH - 6));
                    var bx = Math.floor(b3 * bw);
                    ctx.fillStyle = cachedGrad;
                    ctx.fillRect(bx + 1, rtaH - bh, barW, bh);

                    if (state.rtaChan !== "sum") {
                        var bh2 = Math.round(vals2[b3] * (rtaH - 6));
                        ctx.fillStyle = state.rtaChan === "lr" ? "rgba(255, 212, 92, 0.55)" : "rgba(55, 240, 152, 0.72)";
                        ctx.fillRect(bx + 1, rtaH - bh2, barW, Math.max(0, bh2));
                    }

                    var py = rtaH - Math.round(peaks[b3] * (rtaH - 6));
                    ctx.fillStyle = "#ffffff";
                    ctx.fillRect(bx + 1, py - 1, barW, 1);
                }
            }

            if (state.rtaMode !== "rta") {
                var wfY = state.rtaMode === "split" ? rtaH + 2 : 0;
                var wfH = H - wfY;
                ctx.drawImage(wfCv, 0, 0, W, wfH, 0, wfY, W, wfH);
                if (state.rtaMode === "split") {
                    ctx.fillStyle = "#18465a";
                    ctx.fillRect(0, rtaH, W, 2);
                }
            }

            // Interactive hover crosshair
            if (hoverX >= 0) {
                ctx.strokeStyle = "rgba(255, 255, 102, 0.45)";
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(hoverX, 0); ctx.lineTo(hoverX, H);
                ctx.stroke();
            }
        };
    }

    // ======================== App 3: Chord & Scale Pad + Fixed MIDI Monitor ========================
    function clearStrumTimers() {
        for (var i = 0; i < state.strumTimers.length; i++) clearTimeout(state.strumTimers[i]);
        state.strumTimers = [];
    }

    function releaseHeldChord() {
        clearStrumTimers();
        var audio = window.PhaseOSAudio;
        state.heldNotes.forEach(function (n) {
            if (audio && audio.noteOff) audio.noteOff(n, 0);
        });
        state.heldNotes.clear();
        state.heldPadIndex = -1;
        var pads = document.querySelectorAll(".pos-chord-pad");
        for (var i = 0; i < pads.length; i++) pads[i].classList.remove("is-held");
    }

    function getActivePadDefs() {
        if (state.chordMode === "chords") return CHORD_PADS;
        var sc = SCALES[state.chordScale] || SCALES[0];
        var st = sc.steps;
        var out = [];
        // 7 diatonic triads + 5 colorful diatonic 7ths/octaves = 12 pads
        for (var d = 0; d < 7; d++) {
            var n0 = st[d];
            var n2 = st[(d + 2) % st.length] + ((d + 2 >= st.length) ? 12 : 0);
            var n4 = st[(d + 4) % st.length] + ((d + 4 >= st.length) ? 12 : 0);
            var rootNm = NOTE_NAMES[(state.chordRoot + n0) % 12];
            out.push({ name: sc.degs[d] + " (" + rootNm + ")", sub: "Triad", iv: [n0, n2, n4] });
        }
        var extraDegs = [0, 3, 4, 5, 1];
        for (var e = 0; e < extraDegs.length; e++) {
            var ed = extraDegs[e];
            var e0 = st[ed];
            var e2 = st[(ed + 2) % st.length] + ((ed + 2 >= st.length) ? 12 : 0);
            var e4 = st[(ed + 4) % st.length] + ((ed + 4 >= st.length) ? 12 : 0);
            var e6 = st[(ed + 6) % st.length] + ((ed + 6 >= st.length) ? 12 : 0);
            out.push({ name: sc.degs[ed] + "7", sub: "7th", iv: [e0, e2, e4, e6] });
        }
        return out;
    }

    function triggerChordPad(idx, padEl) {
        var audio = window.PhaseOSAudio;
        if (!audio || !audio.noteOn) return;
        if (state.chordHold && state.heldPadIndex === idx) {
            releaseHeldChord();
            return;
        }
        releaseHeldChord();
        var defs = getActivePadDefs();
        var def = defs[idx];
        if (!def) return;

        var iv = def.iv.slice();
        // Apply inversion (shift lowest notes up by +12)
        for (var inv = 0; inv < state.chordInv && iv.length > 1; inv++) {
            iv.push(iv.shift() + 12);
        }
        if (state.chordBass) {
            iv.unshift(iv[0] - 12);
        }

        var base = (state.chordOct + 1) * 12 + state.chordRoot;
        var strum = state.chordStrumMs || 0;
        iv.forEach(function (semi, k) {
            var n = Math.max(24, Math.min(108, base + semi));
            if (strum <= 0 || k === 0) {
                audio.noteOn(n, state.chordVel, 0);
                state.heldNotes.add(n);
            } else {
                var tid = setTimeout(function () {
                    if (state.heldPadIndex === idx) {
                        audio.noteOn(n, state.chordVel, 0);
                        state.heldNotes.add(n);
                    }
                }, k * strum);
                state.strumTimers.push(tid);
            }
        });
        state.heldPadIndex = idx;
        if (padEl) padEl.classList.add("is-held");
    }

    function buildChordsApp(body, wObj) {
        wObj.onClose = releaseHeldChord;

        var rootOpts = NOTE_NAMES.map(function (n, i) {
            return '<option value="' + i + '"' + (i === state.chordRoot ? " selected" : "") + '>' + n + '</option>';
        }).join("");
        var scaleOpts = SCALES.map(function (s, i) {
            return '<option value="' + i + '"' + (i === state.chordScale ? " selected" : "") + '>' + s.name + '</option>';
        }).join("");

        body.innerHTML =
            '<div class="pos-app-pad">' +
                '<div class="pos-row-between" style="margin-bottom:4px;">' +
                    '<div class="pos-row" style="gap:5px;">' +
                        '<button id="ch-m-ch" class="pos-btn-sm">Chords</button>' +
                        '<button id="ch-m-sc" class="pos-btn-sm">Scale</button>' +
                        '<label>Key <select id="ch-root" class="pos-select">' + rootOpts + '</select></label>' +
                        '<label>Oct <select id="ch-oct" class="pos-select"><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option></select></label>' +
                    '</div>' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button id="ch-hold" class="pos-btn-sm">Hold</button>' +
                        '<button id="ch-stop" class="pos-btn-sm is-danger">Stop</button>' +
                    '</div>' +
                '</div>' +
                '<div class="pos-row-between" style="margin-bottom:5px;font-size:10px;">' +
                    '<div class="pos-row" style="gap:5px;">' +
                        '<select id="ch-scale" class="pos-select" style="display:none;">' + scaleOpts + '</select>' +
                        '<button id="ch-inv" class="pos-btn-sm" title="Chord Inversion">Root</button>' +
                        '<button id="ch-strum" class="pos-btn-sm" title="Strum Delay">Strum 0ms</button>' +
                        '<button id="ch-bass" class="pos-btn-sm" title="Add -1 Octave Bass">+Bass</button>' +
                    '</div>' +
                    '<label style="color:#8ca8b8;">Vel <input id="ch-vel" type="range" min="25" max="127" value="' + state.chordVel + '" style="width:68px;vertical-align:middle;"></label>' +
                '</div>' +
                '<div id="ch-grid" class="pos-pad-grid"></div>' +
                '<div class="pos-row-between" style="margin-top:4px;">' +
                    '<div class="pos-label" style="margin:0;">Live MIDI &amp; Synth Trigger Monitor</div>' +
                    '<button id="ch-clrlog" class="pos-btn-sm">Clear</button>' +
                '</div>' +
                '<div id="ch-log" class="pos-log">Waiting for note / WebMIDI / Synth events...</div>' +
            '</div>';

        var gridEl = body.querySelector("#ch-grid");
        var mChBtn = body.querySelector("#ch-m-ch");
        var mScBtn = body.querySelector("#ch-m-sc");
        var scaleSel = body.querySelector("#ch-scale");
        var octSel = body.querySelector("#ch-oct");
        var holdBtn = body.querySelector("#ch-hold");
        var invBtn = body.querySelector("#ch-inv");
        var strumBtn = body.querySelector("#ch-strum");
        var bassBtn = body.querySelector("#ch-bass");

        octSel.value = String(state.chordOct);
        holdBtn.classList.toggle("is-active", state.chordHold);
        bassBtn.classList.toggle("is-active", state.chordBass);
        var invNames = ["Root", "1st Inv", "2nd Inv"];
        var strumList = [0, 20, 45, 80];
        invBtn.textContent = invNames[state.chordInv] || "Root";
        strumBtn.textContent = "Strum " + state.chordStrumMs + "ms";

        function rebuildPads() {
            mChBtn.classList.toggle("is-active", state.chordMode === "chords");
            mScBtn.classList.toggle("is-active", state.chordMode === "scale");
            scaleSel.style.display = state.chordMode === "scale" ? "inline-block" : "none";
            var defs = getActivePadDefs();
            gridEl.innerHTML = defs.map(function (p, i) {
                return '<button class="pos-chord-pad" data-pad="' + i + '">' + escHtml(p.name) + '<small>' + escHtml(p.sub) + '</small></button>';
            }).join("");
            var pads = gridEl.querySelectorAll(".pos-chord-pad");
            for (var i = 0; i < pads.length; i++) {
                (function (btn, idx) {
                    btn.addEventListener("pointerdown", function (ev) {
                        ev.preventDefault();
                        triggerChordPad(idx, btn);
                    });
                    var up = function () {
                        if (!state.chordHold && state.heldPadIndex === idx) releaseHeldChord();
                    };
                    btn.addEventListener("pointerup", up);
                    btn.addEventListener("pointerleave", up);
                    btn.addEventListener("pointercancel", up);
                })(pads[i], i);
            }
        }

        mChBtn.addEventListener("click", function () { state.chordMode = "chords"; releaseHeldChord(); rebuildPads(); });
        mScBtn.addEventListener("click", function () { state.chordMode = "scale"; releaseHeldChord(); rebuildPads(); });
        scaleSel.addEventListener("change", function () { state.chordScale = parseInt(this.value, 10) || 0; releaseHeldChord(); rebuildPads(); });
        body.querySelector("#ch-root").addEventListener("change", function () { state.chordRoot = parseInt(this.value, 10) || 0; if (state.chordMode === "scale") rebuildPads(); });
        octSel.addEventListener("change", function () { state.chordOct = parseInt(this.value, 10) || 4; });
        body.querySelector("#ch-vel").addEventListener("input", function () { state.chordVel = parseInt(this.value, 10) || 108; });

        invBtn.addEventListener("click", function () {
            state.chordInv = (state.chordInv + 1) % 3;
            invBtn.textContent = invNames[state.chordInv];
        });
        strumBtn.addEventListener("click", function () {
            state.chordStrumMs = strumList[(strumList.indexOf(state.chordStrumMs) + 1) % strumList.length];
            strumBtn.textContent = "Strum " + state.chordStrumMs + "ms";
        });
        bassBtn.addEventListener("click", function () {
            state.chordBass = !state.chordBass;
            bassBtn.classList.toggle("is-active", state.chordBass);
        });
        holdBtn.addEventListener("click", function () {
            state.chordHold = !state.chordHold;
            holdBtn.classList.toggle("is-active", state.chordHold);
            if (!state.chordHold) releaseHeldChord();
        });
        body.querySelector("#ch-stop").addEventListener("click", function () {
            releaseHeldChord();
            if (window.PhaseOSAudio && window.PhaseOSAudio.panic) window.PhaseOSAudio.panic();
        });
        body.querySelector("#ch-clrlog").addEventListener("click", function () {
            if (window.PhaseOSAudio && window.PhaseOSAudio.clearMidiLog) window.PhaseOSAudio.clearMidiLog();
            logEl.textContent = "MIDI log cleared.";
            lastSeq = -1;
        });

        rebuildPads();

        var logEl = body.querySelector("#ch-log");
        var lastSeq = -1;
        return function () {
            var audio = window.PhaseOSAudio;
            if (!audio || !audio.getMidiLog) return;
            var seq = audio.getMidiLogSeq ? audio.getMidiLogSeq() : audio.getMidiLog().length;
            if (seq === lastSeq) return;
            lastSeq = seq;
            var entries = audio.getMidiLog();
            if (entries.length === 0) {
                logEl.textContent = "Waiting for note / WebMIDI / Synth events...";
                return;
            }
            var lines = [];
            for (var j = entries.length - 1; j >= Math.max(0, entries.length - 18); j--) {
                var e = entries[j];
                var nName = NOTE_NAMES[((e.note % 12) + 12) % 12] + (Math.floor(e.note / 12) - 1);
                var col = e.source === "WebMIDI" ? "#ffff66" : (e.source === "PhaseOS" ? "#37d775" : "#6fd0f1");
                var detail = e.kind === "PANIC" ? "" : (" " + nName + " (#" + e.note + ") vel=" + e.vel);
                lines.push('<span style="color:' + col + ';">[' + escHtml(e.source) + ']</span> ' + escHtml(e.kind + detail));
            }
            logEl.innerHTML = lines.join("<br>");
        };
    }

    // ======================== App 4: AudioWorklet Engine & PhaseOS Settings ========================
    function buildAudioSettingsApp(body) {
        var initGain = (window.PhaseOSAudio && window.PhaseOSAudio.getStatus) ? window.PhaseOSAudio.getStatus().gain : 1.0;
        body.innerHTML =
            '<div class="pos-app-pad">' +
                '<div class="pos-card">' +
                    '<div class="pos-row-between">' +
                        '<span class="pos-label" style="margin:0;">Dedicated Off-Thread WASM DSP</span>' +
                        '<span id="ao-mode" class="pos-win-badge">DSP Worklet</span>' +
                    '</div>' +
                    '<div class="pos-row-between" style="margin:5px 0 3px 0;font-size:10px;">' +
                        '<span id="ao-buf-txt">Quantum: 2.7 ms · Voices: 0</span>' +
                        '<span id="ao-und-txt" style="color:#37d775;">Underruns: 0</span>' +
                    '</div>' +
                    '<div class="pos-meter-track"><div id="ao-buf-fill" class="pos-meter-fill"></div></div>' +
                    '<div class="pos-row-between" style="margin-top:5px;font-size:9.5px;color:#8ca8b8;">' +
                        '<span id="ao-lat-txt">Latency: -- ms · Jitter: 0.0 ms</span>' +
                        '<span id="ao-midi-txt" style="color:#6fd0f1;">WebMIDI: 0 inputs</span>' +
                    '</div>' +
                    '<div class="pos-row-between" style="margin-top:7px;">' +
                        '<span style="font-size:10px;color:#8ca8b8;">On Window Blur:</span>' +
                        '<div class="pos-row" style="gap:4px;">' +
                            '<button class="pos-btn-sm" data-blur-mode="stop" title="Stop hung notes &amp; pause Play Mode when switching windows">Auto-Stop</button>' +
                            '<button class="pos-btn-sm" data-blur-mode="mute" title="Smoothly mute audio while unfocused">Mute</button>' +
                            '<button class="pos-btn-sm" data-blur-mode="keep" title="Keep playing in background (watchdog still stops hung notes)">Keep BG</button>' +
                        '</div>' +
                    '</div>' +
                    '<div class="pos-row-between" style="margin-top:7px;">' +
                        '<label style="font-size:10px;color:#8ca8b8;">Output Trim <input id="ao-gain" type="range" min="0" max="1.25" step="0.02" value="' + initGain.toFixed(2) + '" style="width:108px;vertical-align:middle;"> <span id="ao-gain-db" style="color:#cfe4f0;">0.0 dB</span></label>' +
                        '<div class="pos-row" style="gap:4px;">' +
                            '<button id="ao-resume" class="pos-btn-sm">Resume</button>' +
                            '<button id="ao-reset-u" class="pos-btn-sm">Reset 0</button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
                '<div class="pos-card">' +
                    '<div class="pos-row-between" style="margin-bottom:5px;">' +
                        '<span class="pos-label" style="margin:0;">PhaseEngine Live Quick Rack</span>' +
                        '<span id="ao-voice-nm" style="font-size:10px;color:#ffff66;">--</span>' +
                    '</div>' +
                    '<div class="pos-row" style="gap:5px;flex-wrap:wrap;">' +
                        '<button id="ao-qr-play" class="pos-btn-sm">Play Seq</button>' +
                        '<button id="ao-qr-rec" class="pos-btn-sm">REC</button>' +
                        '<button id="ao-qr-ch" class="pos-btn-sm">Chorus</button>' +
                        '<button id="ao-qr-dl" class="pos-btn-sm">Delay</button>' +
                        '<button id="ao-qr-rv" class="pos-btn-sm">Reverb</button>' +
                        '<button id="ao-qr-uni" class="pos-btn-sm">Unison 3v</button>' +
                    '</div>' +
                '</div>' +
                '<div class="pos-card">' +
                    '<div class="pos-label">PhaseEngine Crisp Pixel Scale</div>' +
                    '<div class="pos-row" style="gap:5px;margin-bottom:4px;">' +
                        '<button class="pos-btn-sm" data-set-scale="1">1× (1280×720)</button>' +
                        '<button class="pos-btn-sm" data-set-scale="2">2× (2560×1440)</button>' +
                        '<button class="pos-btn-sm" data-set-scale="3">3×</button>' +
                        '<button class="pos-btn-sm" data-set-scale="4">4×</button>' +
                        '<button class="pos-btn-sm" data-set-scale="fit">Fit</button>' +
                    '</div>' +
                    '<div style="font-size:9.5px;color:#8ca8b8;">Integer modes lock crisp nearest-neighbor pixels. Drag titlebar to move.</div>' +
                '</div>' +
                '<div class="pos-card">' +
                    '<div class="pos-label">PhaseOS Desktop Theme</div>' +
                    '<div class="pos-row-between">' +
                        '<div class="pos-row" style="gap:4px;">' +
                            '<button class="pos-btn-sm" data-set-wp="wp-grid">Synth Grid</button>' +
                            '<button class="pos-btn-sm" data-set-wp="wp-obsidian">Obsidian</button>' +
                            '<button class="pos-btn-sm" data-set-wp="wp-teal">Cyber Teal</button>' +
                            '<button class="pos-btn-sm" data-set-wp="wp-crt">CRT</button>' +
                        '</div>' +
                        '<button id="ao-reset-win" class="pos-btn-sm">Reset Layout</button>' +
                    '</div>' +
                '</div>' +
            '</div>';

        var blurBtns = body.querySelectorAll("[data-blur-mode]");
        for (var bi = 0; bi < blurBtns.length; bi++) {
            blurBtns[bi].addEventListener("click", function () {
                var m = this.getAttribute("data-blur-mode");
                if (window.PhaseOSAudio && window.PhaseOSAudio.setBlurMode) window.PhaseOSAudio.setBlurMode(m);
            });
        }
        var gainIn = body.querySelector("#ao-gain");
        var gainDb = body.querySelector("#ao-gain-db");
        function fmtDb(g) { return g <= 0.001 ? "-inf dB" : (20 * Math.log10(g)).toFixed(1) + " dB"; }
        gainDb.textContent = fmtDb(initGain);
        gainIn.addEventListener("input", function () {
            var gv = parseFloat(this.value);
            gainDb.textContent = fmtDb(gv);
            if (window.PhaseOSAudio && window.PhaseOSAudio.setGain) window.PhaseOSAudio.setGain(gv);
        });
        body.querySelector("#ao-resume").addEventListener("click", function () {
            if (window.PhaseOSAudio && window.PhaseOSAudio.resume) window.PhaseOSAudio.resume();
        });
        body.querySelector("#ao-reset-u").addEventListener("click", function () {
            if (window.PhaseOSAudio && window.PhaseOSAudio.resetUnderruns) window.PhaseOSAudio.resetUnderruns();
        });
        body.querySelector("#ao-reset-win").addEventListener("click", function () {
            centerWindow("phaseengine");
            var idx = 0;
            Object.keys(state.windows).forEach(function (k) {
                if (k === "phaseengine") return;
                var o = state.windows[k];
                if (o && o.open && o.el) {
                    var dr = desktopRect();
                    var p = clampWinPos(o, Math.max(16, dr.width - o.w - 20 - idx * 24), 20 + idx * 28);
                    o.x = p.x; o.y = p.y; applyWinStyle(o);
                    idx++;
                }
            });
            focusWindow("phaseengine");
        });

        // Quick Rack controls wired directly to PhaseEngine
        var qrPlay = body.querySelector("#ao-qr-play");
        var qrRec  = body.querySelector("#ao-qr-rec");
        var qrCh   = body.querySelector("#ao-qr-ch");
        var qrDl   = body.querySelector("#ao-qr-dl");
        var qrRv   = body.querySelector("#ao-qr-rv");
        var qrUni  = body.querySelector("#ao-qr-uni");
        qrPlay.addEventListener("click", function () { if (window.PhaseOSAudio && window.PhaseOSAudio.sendCommand) window.PhaseOSAudio.sendCommand({ cmd: "toggle_audition" }); });
        qrRec.addEventListener("click", function () { if (window.PhaseOSAudio && window.PhaseOSAudio.sendCommand) window.PhaseOSAudio.sendCommand({ cmd: "toggle_rec" }); });
        qrCh.addEventListener("click", function () {
            var a = window.PhaseOSAudio; if (!a || !a.sendCommand) return;
            var es = a.getEngineState ? a.getEngineState() : null;
            var on = !(es && es.fx && es.fx.chorusMix > 0.04);
            a.sendCommand({ cmd: "set_global_fx", fx: { chorus_mix: on ? 0.42 : 0 }, label: on ? "Chorus ON" : "Chorus OFF" });
        });
        qrDl.addEventListener("click", function () {
            var a = window.PhaseOSAudio; if (!a || !a.sendCommand) return;
            var es = a.getEngineState ? a.getEngineState() : null;
            var on = !(es && es.fx && es.fx.delayMix > 0.04);
            a.sendCommand({ cmd: "set_global_fx", fx: { delay_mix: on ? 0.34 : 0 }, label: on ? "Delay ON" : "Delay OFF" });
        });
        qrRv.addEventListener("click", function () {
            var a = window.PhaseOSAudio; if (!a || !a.sendCommand) return;
            var es = a.getEngineState ? a.getEngineState() : null;
            var on = !(es && es.fx && es.fx.reverbMix > 0.04);
            a.sendCommand({ cmd: "set_global_fx", fx: { reverb_mix: on ? 0.35 : 0 }, label: on ? "Reverb ON" : "Reverb OFF" });
        });
        qrUni.addEventListener("click", function () {
            var a = window.PhaseOSAudio; if (!a || !a.sendCommand) return;
            var es = a.getEngineState ? a.getEngineState() : null;
            var on = !(es && es.stereo && es.stereo.unisonVoices > 1);
            a.sendCommand({ cmd: "set_part_stereo", stereo: { unison_voices: on ? 3 : 1, unison_spread: 0.85 }, label: on ? "Unison 3v ON" : "Unison OFF" });
        });

        var wpBtns = body.querySelectorAll("[data-set-wp]");
        for (var j = 0; j < wpBtns.length; j++) {
            wpBtns[j].classList.toggle("is-active", wpBtns[j].getAttribute("data-set-wp") === state.wallpaper);
            wpBtns[j].addEventListener("click", function () { setWallpaper(this.getAttribute("data-set-wp")); });
        }
        syncScaleButtons();

        var modeEl = body.querySelector("#ao-mode");
        var bufTxt = body.querySelector("#ao-buf-txt");
        var undTxt = body.querySelector("#ao-und-txt");
        var latTxt = body.querySelector("#ao-lat-txt");
        var midiTxt = body.querySelector("#ao-midi-txt");
        var bufFill = body.querySelector("#ao-buf-fill");
        var vNmEl = body.querySelector("#ao-voice-nm");

        return function () {
            var audio = window.PhaseOSAudio;
            if (!audio || !audio.getStatus) return;
            var st = audio.getStatus();
            var bm = st.blurMode || "stop";
            for (var bk = 0; bk < blurBtns.length; bk++) {
                blurBtns[bk].classList.toggle("is-active", blurBtns[bk].getAttribute("data-blur-mode") === bm);
            }
            var isDspWk = (st.mode === "dsp-worklet");
            var srK = Math.round(st.sampleRate / 1000);
            var label = isDspWk ? ("DSP Worklet · " + srK + "kHz")
                      : (st.mode === "scriptprocessor" ? "Fallback 4096 · " + srK + "kHz" : "Starting...");
            modeEl.textContent = label + (st.state !== "running" ? " (" + st.state + ")" : "");
            bufTxt.textContent = isDspWk
                ? ("Quantum: " + st.quantumMs + " ms · Voices: " + st.activeVoices + " · Off-Thread")
                : ("Buffer: " + st.bufferMs + " ms · Voices: " + st.activeVoices);
            undTxt.textContent = "Underruns: " + st.underruns;
            undTxt.style.color = st.underruns > 0 ? "#eb7c78" : "#37d775";
            var loadBar = st.cpuLoadPct > 0 ? Math.min(100, st.cpuLoadPct) : Math.min(100, 8 + st.activeVoices * 6);
            bufFill.style.width = loadBar.toFixed(1) + "%";
            latTxt.textContent = "Base " + (st.baseLatencyMs || st.quantumMs) + "ms · Out " + (st.outputLatencyMs || st.quantumMs) + "ms · MaxJit " + (st.maxJitterMs || 0) + "ms";
            var nMidi = st.midiInputs ? st.midiInputs.length : 0;
            midiTxt.textContent = nMidi > 0 ? ("MIDI: " + st.midiInputs[0].slice(0, 16) + (nMidi > 1 ? " +" + (nMidi - 1) : "")) : "WebMIDI: 0 inputs";

            var es = audio.getEngineState ? audio.getEngineState() : null;
            if (es) {
                vNmEl.textContent = "P" + es.part + " · " + es.voiceName + " (" + es.opCount + "-op)";
                qrPlay.classList.toggle("is-active", !!es.auditionPlaying);
                qrPlay.textContent = es.auditionPlaying ? "Stop Seq" : "Play Seq";
                qrRec.classList.toggle("is-active", !!es.recording);
                qrRec.textContent = es.recording ? "Stop REC" : "REC";
                qrCh.classList.toggle("is-active", !!(es.fx && es.fx.chorusMix > 0.04));
                qrDl.classList.toggle("is-active", !!(es.fx && es.fx.delayMix > 0.04));
                qrRv.classList.toggle("is-active", !!(es.fx && es.fx.reverbMix > 0.04));
                qrUni.classList.toggle("is-active", !!(es.stereo && es.stereo.unisonVoices > 1));
            }
        };
    }

    // ======================== App 5: FM Ratio & Sideband Lab (100% Connected to PhaseEngine!) ========================
    function buildFmLabApp(body) {
        var recipesHtml = FM_RECIPES.map(function (r, idx) {
            return '<button class="pos-recipe-btn" data-fm-rec="' + idx + '"><strong>' + r.name + '</strong> <span style="color:#6fd0f1;">(' + r.c + ':' + r.m + ')</span></button>';
        }).join("");

        body.innerHTML =
            '<div class="pos-app-pad">' +
                '<div class="pos-card">' +
                    '<div class="pos-row-between" style="margin-bottom:5px;">' +
                        '<span class="pos-label" style="margin:0;">Bessel Sideband Explorer</span>' +
                        '<div class="pos-row" style="gap:4px;">' +
                            '<label style="font-size:10px;color:#8ca8b8;">Car <select id="fm-car-op" class="pos-select"></select></label>' +
                            '<label style="font-size:10px;color:#8ca8b8;">Mod <select id="fm-mod-op" class="pos-select"></select></label>' +
                        '</div>' +
                    '</div>' +
                    '<div class="pos-row-between" style="margin-bottom:5px;font-size:10px;">' +
                        '<label>C <input id="fm-c" type="number" step="0.25" min="0.25" max="32" value="' + state.fmC + '" class="pos-input" style="width:54px;"></label>' +
                        '<label>M <input id="fm-m" type="number" step="0.01" min="0.25" max="32" value="' + state.fmM + '" class="pos-input" style="width:62px;"></label>' +
                        '<label>β <input id="fm-beta" type="range" min="0" max="10" step="0.1" value="' + state.fmBeta + '" style="width:74px;vertical-align:middle;"> <span id="fm-bval" style="color:#ffff66;">' + state.fmBeta.toFixed(1) + '</span></label>' +
                        '<label>Note <input id="fm-midi" type="number" min="24" max="96" value="' + state.fmBaseMidi + '" class="pos-input" style="width:46px;"></label>' +
                    '</div>' +
                    '<canvas id="fm-spec" class="pos-canvas-box" width="430" height="106" style="width:430px;height:106px;"></canvas>' +
                    '<div id="fm-out" style="margin-top:4px;font-size:10px;line-height:1.45;color:#cfe4f0;"></div>' +
                    '<div class="pos-row-between" style="margin-top:6px;">' +
                        '<div class="pos-row" style="gap:5px;">' +
                            '<button id="fm-apply" class="pos-btn-sm is-active" title="Write C &amp; M ratios directly into the selected PhaseEngine operators">Apply Ratios to Synth</button>' +
                            '<button id="fm-apply-rec" class="pos-btn-sm" title="Apply full recipe (C/M ratios + Mod TL/FB/Envelopes) and audition">Apply Full Recipe</button>' +
                        '</div>' +
                        '<button id="fm-aud" class="pos-btn-sm" title="Apply &amp; trigger short preview note on PhaseEngine">Audition</button>' +
                    '</div>' +
                '</div>' +
                '<div class="pos-card">' +
                    '<div class="pos-label">Classic FM Ratio Recipes (Click to preview, Apply to write to Synth)</div>' +
                    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">' + recipesHtml + '</div>' +
                    '<div id="fm-tip" style="margin-top:5px;font-size:9.5px;color:#8ca8b8;line-height:1.4;">Cyan = harmonic sidebands, Coral = reflected/negative-phase partials.</div>' +
                '</div>' +
            '</div>';

        var cIn = body.querySelector("#fm-c");
        var mIn = body.querySelector("#fm-m");
        var bIn = body.querySelector("#fm-beta");
        var bVal = body.querySelector("#fm-bval");
        var nIn = body.querySelector("#fm-midi");
        var carSel = body.querySelector("#fm-car-op");
        var modSel = body.querySelector("#fm-mod-op");
        var specCv = body.querySelector("#fm-spec");
        var sCtx = specCv.getContext("2d");
        var outEl = body.querySelector("#fm-out");
        var tipEl = body.querySelector("#fm-tip");
        var lastOpSig = "";

        [cIn, mIn, nIn].forEach(function (inp) {
            inp.addEventListener("keydown", function (ev) { ev.stopPropagation(); });
            inp.addEventListener("keyup", function (ev) { ev.stopPropagation(); });
        });

        function populateOps(ops) {
            var list = ops && ops.length ? ops : [
                { idx: 1, mult: 1, isCarrier: false }, { idx: 2, mult: 1, isCarrier: false },
                { idx: 3, mult: 1, isCarrier: false }, { idx: 4, mult: 1, isCarrier: false },
                { idx: 5, mult: 1, isCarrier: false }, { idx: 6, mult: 1, isCarrier: true }
            ];
            var sig = list.map(function (o) { return o.idx + ":" + (o.isCarrier ? "C" : "M") + ":" + (o.conn || 0); }).join(",");
            if (sig === lastOpSig) return;
            lastOpSig = sig;
            // Pick a real connected Mod->Car pair if current selection has a carrier as modulator
            var curCar = list.find(function (o) { return o.idx === state.fmCarOp; });
            var curMod = list.find(function (o) { return o.idx === state.fmModOp; });
            if (!curCar || !curMod || curMod.isCarrier || curCar.idx === curMod.idx) {
                var foundCar = null, foundMod = null;
                for (var c = list.length - 1; c >= 0; c--) {
                    if (list[c].isCarrier) {
                        var carBit = 1 << (list[c].idx - 1);
                        for (var m = 0; m < list.length; m++) {
                            if (m !== c && ((list[m].conn || 0) & carBit)) {
                                foundCar = list[c].idx; foundMod = list[m].idx; break;
                            }
                        }
                        if (foundCar) break;
                    }
                }
                if (foundCar && foundMod) {
                    state.fmCarOp = foundCar;
                    state.fmModOp = foundMod;
                } else {
                    state.fmCarOp = list[list.length - 1].idx;
                    state.fmModOp = list[0].idx;
                }
            }

            var mkOpts = function (selVal) {
                return list.map(function (o) {
                    var tag = o.isCarrier ? "Car" : "Mod";
                    return '<option value="' + o.idx + '"' + (o.idx === selVal ? " selected" : "") + '>Op' + o.idx + ' (' + tag + ')</option>';
                }).join("");
            };
            carSel.innerHTML = mkOpts(state.fmCarOp);
            modSel.innerHTML = mkOpts(state.fmModOp);
        }

        carSel.addEventListener("change", function () { state.fmCarOp = parseInt(this.value, 10) || 1; });
        modSel.addEventListener("change", function () { state.fmModOp = parseInt(this.value, 10) || 2; });

        function drawBesselSpectrum(fc, fm, beta) {
            var W = specCv.width, H = specCv.height;
            sCtx.fillStyle = "#02080d";
            sCtx.fillRect(0, 0, W, H);
            var maxHz = Math.max(4000, fc + fm * 7);
            sCtx.strokeStyle = "rgba(111,208,241,0.12)";
            sCtx.lineWidth = 1;
            for (var g = 1; g <= 4; g++) {
                var gx = Math.floor((W * g) / 5);
                sCtx.beginPath(); sCtx.moveTo(gx, 0); sCtx.lineTo(gx, H - 14); sCtx.stroke();
            }
            sCtx.beginPath(); sCtx.moveTo(0, H - 14); sCtx.lineTo(W, H - 14); sCtx.stroke();

            var maxOrder = Math.min(14, Math.max(4, Math.ceil(beta + 3)));
            for (var n = -maxOrder; n <= maxOrder; n++) {
                var amp = besselJ(n, beta);
                var mag = Math.abs(amp);
                if (mag < 0.015) continue;
                var rawF = fc + n * fm;
                var reflected = rawF < 0;
                var f = Math.abs(rawF);
                if (f > maxHz) continue;
                var x = Math.round((f / maxHz) * (W - 14)) + 7;
                var h = Math.max(3, Math.round(mag * (H - 24)));
                sCtx.strokeStyle = (n === 0) ? "#ffff66" : (reflected ? "#eb7c78" : "#00e0ff");
                sCtx.lineWidth = (n === 0) ? 2.5 : 1.8;
                sCtx.beginPath();
                sCtx.moveTo(x, H - 14);
                sCtx.lineTo(x, H - 14 - h);
                sCtx.stroke();
                if (mag > 0.22) {
                    sCtx.fillStyle = sCtx.strokeStyle;
                    sCtx.font = "8.5px monospace";
                    sCtx.fillText((n === 0 ? "Fc" : (n > 0 ? "+" + n : String(n))), x - 6, Math.max(9, H - 16 - h));
                }
            }
            sCtx.fillStyle = "#7ca0b6";
            sCtx.font = "9px monospace";
            sCtx.fillText("0 Hz", 4, H - 3);
            sCtx.fillText((maxHz * 0.5 / 1000).toFixed(1) + " kHz", W * 0.46, H - 3);
            sCtx.fillText((maxHz / 1000).toFixed(1) + " kHz", W - 44, H - 3);
        }

        function updateFm() {
            var c = Math.max(0.25, parseFloat(cIn.value) || 1);
            var m = Math.max(0.25, parseFloat(mIn.value) || 1);
            var beta = Math.max(0, Math.min(10, parseFloat(bIn.value) || 0));
            var midi = Math.max(24, Math.min(108, parseInt(nIn.value, 10) || 60));
            state.fmC = c; state.fmM = m; state.fmBeta = beta; state.fmBaseMidi = midi;
            bVal.textContent = beta.toFixed(1);
            var f0 = 440 * Math.pow(2, (midi - 69) / 12);
            var fc = f0 * c, fm = f0 * m;
            var ratio = m / c;
            var nearInt = Math.abs(ratio - Math.round(ratio)) < 0.015;
            var nearHalf = Math.abs((ratio * 2) - Math.round(ratio * 2)) < 0.02;
            var cls = nearInt ? (Math.round(ratio) % 2 === 0 ? "Odd-Harmonic Hollow (Woodwind)" : "Full Harmonic Series (Saw/Brass)")
                    : (nearHalf ? "Sub-Octave Gritty" : "Inharmonic Metallic (Bell/Perc)");
            var nn = NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
            outEl.innerHTML =
                '<strong>' + nn + '</strong> (' + f0.toFixed(1) + 'Hz) · Fc=' + fc.toFixed(1) + 'Hz, Fm=' + fm.toFixed(1) + 'Hz · ' +
                '<span style="color:#37d775;">' + cls + '</span>';
            drawBesselSpectrum(fc, fm, beta);
        }

        function sendToSynth(fullRecipe, audition) {
            var audio = window.PhaseOSAudio;
            if (!audio || !audio.sendCommand) return;
            var payload = {
                cmd: "apply_fm_ratio",
                car_op: state.fmCarOp,
                mod_op: state.fmModOp,
                c_ratio: state.fmC,
                m_ratio: state.fmM,
                audition: !!audition,
                audition_note: state.fmBaseMidi
            };
            if (fullRecipe && state.fmLastRecipe) {
                var r = state.fmLastRecipe;
                payload.recipe = r.name;
                payload.mod_tl = r.mod_tl;
                payload.mod_fb = r.mod_fb;
                payload.car_rates = r.car_rates;
                payload.mod_rates = r.mod_rates;
            }
            audio.sendCommand(payload);
            tipEl.textContent = "Applied C=" + state.fmC + " -> Op" + state.fmCarOp + ", M=" + state.fmM + " -> Op" + state.fmModOp + (fullRecipe && state.fmLastRecipe ? (" [" + state.fmLastRecipe.name + "]") : "") + "!";
        }

        cIn.addEventListener("input", updateFm);
        mIn.addEventListener("input", updateFm);
        bIn.addEventListener("input", updateFm);
        nIn.addEventListener("input", updateFm);

        body.querySelector("#fm-apply").addEventListener("click", function () { sendToSynth(false, false); });
        body.querySelector("#fm-apply-rec").addEventListener("click", function () { sendToSynth(true, true); });
        body.querySelector("#fm-aud").addEventListener("click", function () { sendToSynth(false, true); });

        var rBtns = body.querySelectorAll("[data-fm-rec]");
        for (var i = 0; i < rBtns.length; i++) {
            rBtns[i].addEventListener("click", function () {
                var rec = FM_RECIPES[parseInt(this.getAttribute("data-fm-rec"), 10)];
                if (!rec) return;
                state.fmLastRecipe = rec;
                cIn.value = rec.c; mIn.value = rec.m; bIn.value = rec.beta;
                tipEl.textContent = rec.name + ": " + rec.note;
                updateFm();
            });
        }
        populateOps(window.PhaseOSAudio && window.PhaseOSAudio.getEngineState ? (window.PhaseOSAudio.getEngineState() || {}).ops : null);
        updateFm();

        return function () {
            var es = window.PhaseOSAudio && window.PhaseOSAudio.getEngineState ? window.PhaseOSAudio.getEngineState() : null;
            if (es && es.ops) populateOps(es.ops);
        };
    }

    // ======================== App 6: PhasePad — Patch Notes (voice.desc) + Session Pad ========================
    function buildNotesApp(body) {
        var savedSession = "";
        try { savedSession = window.localStorage.getItem("phaseos_notes") || ""; } catch (e) {}
        if (!savedSession) {
            savedSession = "PhaseEngine Session Scratchpad\n------------------------------\n• Patch ideas & mix notes:\n  - ";
        }
        body.innerHTML =
            '<div class="pos-app-pad">' +
                '<div class="pos-row-between" style="margin-bottom:5px;">' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button id="np-t-patch" class="pos-btn-sm">Patch Notes (Voice)</button>' +
                        '<button id="np-t-sess" class="pos-btn-sm">Session Pad</button>' +
                    '</div>' +
                    '<div class="pos-row" style="gap:4px;">' +
                        '<button id="np-snap" class="pos-btn-sm" title="Insert current PhaseEngine patch summary">+ Snapshot</button>' +
                        '<button id="np-cpy" class="pos-btn-sm">Copy</button>' +
                        '<button id="np-exp" class="pos-btn-sm">.txt</button>' +
                    '</div>' +
                '</div>' +
                '<textarea id="np-text" class="pos-textarea" spellcheck="false" style="flex:1;"></textarea>' +
                '<div class="pos-row-between" style="font-size:10px;color:#8ca8b8;margin-top:4px;">' +
                    '<span id="np-stat">Synced with PhaseEngine voice.desc</span>' +
                    '<button id="np-clear" class="pos-btn-sm">Clear</button>' +
                '</div>' +
            '</div>';

        var ta = body.querySelector("#np-text");
        var stEl = body.querySelector("#np-stat");
        var tPatch = body.querySelector("#np-t-patch");
        var tSess = body.querySelector("#np-t-sess");
        var lastSyncedDesc = null;
        var lastSyncedVoice = null;
        var editingFocused = false;
        var lastLocalEditMs = 0;

        function refreshTabUi() {
            tPatch.classList.toggle("is-active", state.notesTab === "patch");
            tSess.classList.toggle("is-active", state.notesTab === "session");
            if (state.notesTab === "patch") {
                var es = window.PhaseOSAudio && window.PhaseOSAudio.getEngineState ? window.PhaseOSAudio.getEngineState() : null;
                var desc = (es && typeof es.voiceDesc === "string") ? es.voiceDesc : "";
                ta.value = desc;
                lastSyncedDesc = desc;
                lastSyncedVoice = es ? es.voiceName : null;
                stEl.textContent = es ? ("Synced to Voice: " + es.voiceName + " (saved in .phv/.phproj)") : "Synced to active voice.desc";
            } else {
                ta.value = savedSession;
                stEl.textContent = "Session Scratchpad (auto-saved in browser)";
            }
        }

        tPatch.addEventListener("click", function () { state.notesTab = "patch"; refreshTabUi(); });
        tSess.addEventListener("click", function () { state.notesTab = "session"; refreshTabUi(); });

        ta.addEventListener("focus", function () { editingFocused = true; });
        ta.addEventListener("blur", function () { editingFocused = false; });
        ta.addEventListener("keydown", function (ev) { ev.stopPropagation(); });
        ta.addEventListener("keyup", function (ev) { ev.stopPropagation(); });
        ta.addEventListener("input", function () {
            if (state.notesTab === "patch") {
                lastSyncedDesc = ta.value;
                lastLocalEditMs = Date.now();
                if (window.PhaseOSAudio && window.PhaseOSAudio.sendCommand) {
                    window.PhaseOSAudio.sendCommand({ cmd: "set_voice_desc", desc: ta.value });
                }
                stEl.textContent = "Updated voice.desc (" + ta.value.length + " chars)";
            } else {
                savedSession = ta.value;
                try { window.localStorage.setItem("phaseos_notes", savedSession); } catch (e) {}
                stEl.textContent = "Saved (" + savedSession.length + " chars)";
            }
        });

        body.querySelector("#np-snap").addEventListener("click", function () {
            var es = window.PhaseOSAudio && window.PhaseOSAudio.getEngineState ? window.PhaseOSAudio.getEngineState() : null;
            if (!es) { stEl.textContent = "Waiting for PhaseEngine state..."; return; }
            var opsTxt = (es.ops || []).map(function (o) {
                return "Op" + o.idx + "[" + o.intentName + (o.isCarrier ? " CAR" : " MOD") + " x" + o.mult + " TL=" + o.tl + (o.mute ? " MUTE" : "") + "]";
            }).join(", ");
            var snap = "\n=== " + es.voiceName + " (Part " + es.part + ", " + es.opCount + "-op) ===\n" +
                "Ops: " + opsTxt + "\n" +
                "Stereo: Pan=" + (es.stereo ? es.stereo.pan.toFixed(2) : "0") + " Unison=" + (es.stereo ? es.stereo.unisonVoices : 1) + "v" +
                " | FX: Ch=" + Math.round(((es.fx && es.fx.chorusMix) || 0) * 100) + "% Dly=" + Math.round(((es.fx && es.fx.delayMix) || 0) * 100) + "% Rev=" + Math.round(((es.fx && es.fx.reverbMix) || 0) * 100) + "%\n";
            ta.value = (ta.value ? ta.value + "\n" : "") + snap.trim() + "\n";
            ta.dispatchEvent(new Event("input"));
        });

        body.querySelector("#np-cpy").addEventListener("click", function () {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(ta.value).then(function () { stEl.textContent = "Copied to clipboard!"; }).catch(function () {});
            }
        });

        body.querySelector("#np-exp").addEventListener("click", function () {
            var es = window.PhaseOSAudio && window.PhaseOSAudio.getEngineState ? window.PhaseOSAudio.getEngineState() : null;
            var nm = (state.notesTab === "patch" && es && es.voiceName) ? es.voiceName.replace(/[^\w\-]+/g, "_") + "_notes.txt" : "PhaseEngine_SessionNotes.txt";
            var blob = new Blob([ta.value], { type: "text/plain" });
            var a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = nm;
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
            stEl.textContent = "Exported " + nm;
        });

        body.querySelector("#np-clear").addEventListener("click", function () {
            ta.value = "";
            ta.dispatchEvent(new Event("input"));
            stEl.textContent = "Cleared";
        });

        refreshTabUi();

        return function () {
            if (state.notesTab !== "patch" || editingFocused || (Date.now() - lastLocalEditMs) < 900) return;
            var es = window.PhaseOSAudio && window.PhaseOSAudio.getEngineState ? window.PhaseOSAudio.getEngineState() : null;
            if (!es) return;
            if (es.voiceName !== lastSyncedVoice || (es.voiceDesc || "") !== lastSyncedDesc) {
                lastSyncedVoice = es.voiceName;
                lastSyncedDesc = es.voiceDesc || "";
                ta.value = lastSyncedDesc;
                stEl.textContent = "Synced to Voice: " + es.voiceName + " (saved in .phv/.phproj)";
            }
        };
    }

    // ======================== Global Event Wiring ========================
    function bindGlobalEvents() {
        var shield = $("pos-drag-shield");

        // Prevent middle-click browser autoscroll on #canvas so Wiring Grid Middle-Drag works cleanly!
        var canvasEl = $("canvas");
        if (canvasEl) {
            canvasEl.addEventListener("mousedown", function (ev) {
                if (ev.button === 1) ev.preventDefault();
            }, { passive: false });
            canvasEl.addEventListener("auxclick", function (ev) {
                if (ev.button === 1) ev.preventDefault();
            }, { passive: false });
        }

        document.addEventListener("click", function (ev) {
            var t = ev.target;
            var launch = t.closest && t.closest("[data-launch]");
            if (launch) {
                var lTab = launch.getAttribute("data-launch-tab");
                openCompanionApp(launch.getAttribute("data-launch"), lTab ? { tab: lTab } : null);
                return;
            }
            var scaleBtn = t.closest && t.closest("[data-set-scale]");
            if (scaleBtn) {
                setScale(scaleBtn.getAttribute("data-set-scale"));
                toggleStartMenu(false);
                return;
            }
            var maxBtn = t.closest && t.closest("[data-max-win]");
            if (maxBtn) {
                toggleMaximizeWindow(maxBtn.getAttribute("data-max-win"));
                return;
            }
            var minBtn = t.closest && t.closest("[data-min-win]");
            if (minBtn) {
                minimizeWindow(minBtn.getAttribute("data-min-win"));
                return;
            }
            var closeBtn = t.closest && t.closest("[data-close-win]");
            if (closeBtn) {
                closeWindow(closeBtn.getAttribute("data-close-win"));
                return;
            }
            var centerBtn = t.closest && t.closest("[data-center-win]");
            if (centerBtn) {
                centerWindow(centerBtn.getAttribute("data-center-win"));
                return;
            }
            var wsBtn = t.closest && t.closest("[data-ws-preset]");
            if (wsBtn) {
                applyWorkspace(wsBtn.getAttribute("data-ws-preset"));
                toggleWorkspaceMenu(false);
                return;
            }
            if (state.startOpen && !t.closest("#pos-start-menu") && !t.closest("#pos-start-btn")) {
                toggleStartMenu(false);
            }
            if (state.wsOpen && !t.closest("#pos-ws-menu") && !t.closest("#pos-ws-btn")) {
                toggleWorkspaceMenu(false);
            }
        });

        document.addEventListener("pointerdown", function (ev) {
            var winEl = ev.target.closest && ev.target.closest(".pos-win");
            if (winEl) {
                var wid = winEl.getAttribute("data-win");
                if (wid) focusWindow(wid);
            }
            var grip = ev.target.closest && ev.target.closest("[data-resize-win]");
            if (grip) {
                var rId = grip.getAttribute("data-resize-win");
                var rwObj = state.windows[rId];
                if (!rwObj) return;
                rwObj.maximized = false;
                state.drag = {
                    mode: "resize",
                    id: rId,
                    startX: ev.clientX,
                    startY: ev.clientY,
                    origW: rwObj.w,
                    origH: rwObj.h
                };
                if (shield) shield.style.display = "block";
                ev.preventDefault();
                return;
            }
            var bar = ev.target.closest && ev.target.closest("[data-drag-win]");
            if (bar && !ev.target.closest("button")) {
                var dragId = bar.getAttribute("data-drag-win");
                var wObj = state.windows[dragId];
                if (!wObj) return;
                wObj.maximized = false;
                state.drag = {
                    mode: "move",
                    id: dragId,
                    startX: ev.clientX,
                    startY: ev.clientY,
                    origX: wObj.x,
                    origY: wObj.y
                };
                if (shield) shield.style.display = "block";
                ev.preventDefault();
            }
        });

        document.addEventListener("dblclick", function (ev) {
            var bar = ev.target.closest && ev.target.closest("[data-drag-win]");
            if (bar && !ev.target.closest("button")) {
                var id = bar.getAttribute("data-drag-win");
                var wObj = state.windows[id];
                if (wObj && wObj.resizable) toggleMaximizeWindow(id);
                else centerWindow(id);
            }
        });

        window.addEventListener("pointermove", function (ev) {
            if (!state.drag) return;
            var wObj = state.windows[state.drag.id];
            if (!wObj) return;
            var dx = ev.clientX - state.drag.startX;
            var dy = ev.clientY - state.drag.startY;
            if (state.drag.mode === "resize") {
                resizeWindow(state.drag.id, state.drag.origW + dx, state.drag.origH + dy);
            } else {
                var p = clampWinPos(wObj, state.drag.origX + dx, state.drag.origY + dy);
                wObj.x = p.x;
                wObj.y = p.y;
                applyWinStyle(wObj);
            }
        });

        function endDrag() {
            if (!state.drag) return;
            state.drag = null;
            if (shield) shield.style.display = "none";
        }
        window.addEventListener("pointerup", endDrag);
        window.addEventListener("pointercancel", endDrag);

        var startBtn = $("pos-start-btn");
        if (startBtn) startBtn.addEventListener("click", function () { toggleStartMenu(); });

        var wsOpenBtn = $("pos-ws-btn");
        if (wsOpenBtn) wsOpenBtn.addEventListener("click", function () { toggleWorkspaceMenu(); });

        var npBtn = $("pos-tb-nowplaying");
        if (npBtn) npBtn.addEventListener("click", function () { openCompanionApp(npBtn.getAttribute("data-np-app") || "player"); });

        var tbAudio = $("pos-tb-audio");
        if (tbAudio) {
            tbAudio.addEventListener("click", function () {
                if (window.PhaseOSAudio && window.PhaseOSAudio.resume) window.PhaseOSAudio.resume();
                openCompanionApp("audio");
            });
        }

        var tbVu = $("pos-tb-vu");
        if (tbVu) {
            tbVu.style.cursor = "pointer";
            tbVu.title = "Open PhaseScope Pro Stereo Scope & Vectorscope";
            tbVu.addEventListener("click", function () { openCompanionApp("scope"); });
        }

        var tbPanic = $("pos-tb-panic");
        if (tbPanic) {
            tbPanic.addEventListener("click", function () {
                releaseHeldChord();
                if (window.PhaseTrackerEngine && window.PhaseTrackerEngine.stop) window.PhaseTrackerEngine.stop();
                if (window.PhaseOSAudio && window.PhaseOSAudio.panic) window.PhaseOSAudio.panic();
            });
        }

        // Universal PhaseOS 2.0 Drag-and-Drop Overlay & Smart File Router
        var dragDepth = 0;
        var dropOv = $("pos-drop-overlay");
        window.addEventListener("dragenter", function (ev) {
            if (ev.dataTransfer && ev.dataTransfer.types && ev.dataTransfer.types.indexOf("Files") >= 0) {
                dragDepth++;
                if (dropOv) dropOv.classList.add("is-active");
            }
        });
        window.addEventListener("dragover", function (ev) {
            if (ev.dataTransfer && ev.dataTransfer.types && ev.dataTransfer.types.indexOf("Files") >= 0) {
                ev.preventDefault();
                ev.dataTransfer.dropEffect = "copy";
            }
        });
        window.addEventListener("dragleave", function () {
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0 && dropOv) dropOv.classList.remove("is-active");
        });
        window.addEventListener("drop", function (ev) {
            dragDepth = 0;
            if (dropOv) dropOv.classList.remove("is-active");
            if (!ev.dataTransfer || !ev.dataTransfer.files || !ev.dataTransfer.files.length) return;
            ev.preventDefault();
            var winEl = ev.target && ev.target.closest && ev.target.closest(".pos-win");
            var targetId = winEl ? winEl.getAttribute("data-win") : state.focusedId;
            routeDroppedFiles(Array.from(ev.dataTransfer.files), targetId);
        });

        function fitWinToDesktop(o) {
            if (!o || !o.open || !o.el || o.id === "phaseengine") return;
            var dr = desktopRect();
            var maxW = Math.max(o.minW || 280, Math.floor(dr.width - 16));
            var maxH = Math.max(o.minH || 180, Math.floor(dr.height - 16));
            if (o.w > maxW) o.w = maxW;
            if (o.h > maxH) o.h = maxH;
            var maxX = Math.max(8, Math.floor(dr.width - o.w - 8));
            var maxY = Math.max(8, Math.floor(dr.height - o.h - 8));
            o.x = Math.max(8, Math.min(o.x, maxX));
            o.y = Math.max(8, Math.min(o.y, maxY));
            applyWinStyle(o);
            if (typeof o.onResize === "function") o.onResize(o.w, o.h);
        }

        window.addEventListener("resize", function () {
            applyPhaseEngineScale(state.scale === "fit");
            Object.keys(state.windows).forEach(function (id) {
                if (id === "phaseengine") return;
                fitWinToDesktop(state.windows[id]);
            });
        });
    }

    // ======================== PhaseOS 2.0 Launchers, Workspaces, Drop Router & Toasts ========================
    function toggleWorkspaceMenu(force) {
        state.wsOpen = (typeof force === "boolean") ? force : !state.wsOpen;
        var m = $("pos-ws-menu");
        var b = $("pos-ws-btn");
        if (m) m.classList.toggle("is-open", state.wsOpen);
        if (b) b.classList.toggle("is-open", state.wsOpen);
    }

    function showToast(msg, kind) {
        var stack = $("pos-toast-stack");
        if (!stack) return;
        var el = document.createElement("div");
        el.className = "pos-toast" + (kind === "warn" ? " is-warn" : "");
        el.textContent = String(msg || "");
        stack.appendChild(el);
        setTimeout(function () {
            el.style.opacity = "0";
            el.style.transition = "opacity 0.25s";
            setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
        }, 3200);
    }

    function setNowPlaying(info) {
        var btn = $("pos-tb-nowplaying");
        var txt = $("pos-tb-np-txt");
        if (!btn || !txt) return;
        if (!info || info.active === false) {
            btn.hidden = true;
            return;
        }
        btn.hidden = false;
        btn.setAttribute("data-np-app", info.app || "player");
        var prefix = info.sub ? (info.sub + " · ") : (info.time ? (info.time + " · ") : "");
        txt.textContent = prefix + String(info.title || "Playing");
    }

    function routeDroppedFiles(files, targetWinId) {
        var F = window.PhaseFormats;
        var E = window.PhaseTrackerEngine;
        files.forEach(function (file, idx) {
            var ext = String(file.name || "").split(".").pop().toLowerCase();
            file.arrayBuffer().then(function (ab) {
                var u8 = new Uint8Array(ab);
                if (ext === "phv" || ext === "phproj" || ext === "syx" || ext === "opm" || ext === "bti" || ext === "btb") {
                    if (window.PhaseOSAudio && window.PhaseOSAudio.injectPendingFile) {
                        window.PhaseOSAudio.injectPendingFile(file.name, u8);
                        focusWindow("phaseengine");
                        showToast("Loaded " + file.name + " into PhaseEngine!");
                    }
                } else if (ext === "wav" || ext === "raw") {
                    if ((targetWinId === "waveforge" && window.PhaseWaveForge) || targetWinId === "tracker") {
                        var ensure = (window.PhaseOSAudio && window.PhaseOSAudio.ensureAudioContext)
                            ? window.PhaseOSAudio.ensureAudioContext()
                            : Promise.resolve(window.PhaseOSAudio && window.PhaseOSAudio.getAudioGraph ? window.PhaseOSAudio.getAudioGraph() : null);
                        ensure.then(function (graph) {
                            if (graph && graph.ctx) {
                                return graph.ctx.decodeAudioData(ab.slice(0)).then(function (dec) {
                                    var ch0 = new Float32Array(dec.getChannelData(0));
                                    if (targetWinId === "tracker") {
                                        openCompanionApp("tracker", { tab: "samples", importWav: { name: file.name.replace(/\.\w+$/, ""), samples: ch0, sampleRate: dec.sampleRate || 48000 } });
                                        showToast("Imported " + file.name + " -> Global Sample Bank!");
                                    } else {
                                        window.PhaseWaveForge.sliceFloat32(ch0, file.name.replace(/\.\w+$/, ""));
                                    }
                                });
                            }
                        }).catch(function (err) {
                            showToast("Could not decode WAV: " + String(err), "warn");
                        });
                    } else if (window.PhaseOSAudio && window.PhaseOSAudio.injectPendingFile) {
                        window.PhaseOSAudio.injectPendingFile(file.name, u8);
                        focusWindow("phaseengine");
                        showToast("Loaded PCM WAV '" + file.name + "' into PhaseEngine (drop on Tracker or WaveForge!)");
                    }
                } else if (ext === "phtrk" || ext === "vgm" || ext === "vgz" || ext === "mid" || ext === "midi" || ext === "smf" || (F && F.isOpenMptExt(ext))) {
                    if (E) {
                        E.addPlaylistFile(file.name, u8, idx === 0).then(function () {
                            if (targetWinId === "tracker") {
                                openCompanionApp("tracker");
                            } else {
                                openCompanionApp("player");
                            }
                            showToast("Playing " + file.name + " [" + ext.toUpperCase() + "]");
                        }).catch(function (err) {
                            showToast("Could not load " + file.name + ": " + String(err), "warn");
                        });
                    }
                } else {
                    showToast("Unsupported file: " + file.name, "warn");
                }
            });
        });
    }

    function applyWorkspace(preset) {
        var dr = desktopRect();
        var railW = 90;
        var closeAllCompanions = function () {
            Object.keys(state.windows).forEach(function (id) {
                if (id !== "phaseengine" && state.windows[id].open) closeWindow(id);
            });
        };
        if (preset === "default" || preset === "clear") {
            closeAllCompanions();
            setScale(dr.width >= 1310 && dr.height >= 770 ? "1" : "fit");
            focusWindow("phaseengine");
            showToast("Workspace: Default Synth");
            return;
        }
        if (preset === "tracker") {
            closeAllCompanions();
            minimizeWindow("phaseengine");
            openCompanionApp("tracker");
            openCompanionApp("scope");
            var tw = state.windows.tracker, sw = state.windows.scope;
            var scopeW = dr.width >= 1360 ? 320 : 284;
            var trkW = Math.max(680, dr.width - railW - scopeW - 18);
            if (tw) { tw.x = railW; tw.y = 8; resizeWindow("tracker", trkW, Math.max(430, dr.height - 16)); }
            if (sw) { sw.x = Math.min(dr.width - scopeW - 6, railW + trkW + 8); sw.y = 8; resizeWindow("scope", scopeW, Math.min(390, dr.height - 16)); }
            focusWindow("tracker");
            showToast("Workspace: PhaseTracker Studio");
        } else if (preset === "tracker_synth") {
            closeAllCompanions();
            setScale("fit");
            var peW = state.windows.phaseengine;
            openCompanionApp("tracker");
            var tw2 = state.windows.tracker;
            var availW = dr.width - railW - 18;
            var leftW = Math.max(480, Math.floor(availW * 0.46));
            var leftCw = Math.max(320, leftW - 2);
            var leftCh = Math.min(dr.height - TITLE_H - 22, Math.max(180, Math.round(leftCw * (BASE_H / BASE_W))));
            var leftH = leftCh + TITLE_H + 2;
            if (peW) {
                peW.minimized = false;
                if (peW.el) peW.el.classList.remove("is-minimized");
                var appC2 = $("app-container");
                if (appC2) {
                    appC2.style.width = leftCw + "px";
                    appC2.style.height = leftCh + "px";
                }
                var badge2 = $("pos-pe-scale-badge");
                if (badge2) badge2.textContent = leftCw + "×" + leftCh + " · Split";
                peW.x = railW; peW.y = Math.max(8, Math.floor((dr.height - leftH) * 0.5));
                peW.w = leftW; peW.h = leftH;
                applyWinStyle(peW);
            }
            if (tw2) {
                var rX = railW + leftW + 8;
                var rW = Math.max(540, dr.width - rX - 8);
                tw2.x = rX; tw2.y = 8;
                resizeWindow("tracker", rW, Math.max(430, dr.height - 16));
            }
            focusWindow("tracker");
            renderTaskbar();
            showToast("Workspace: Tracker + Voice Synth Split");
        } else if (preset === "jukebox") {
            closeAllCompanions();
            minimizeWindow("phaseengine");
            openCompanionApp("player");
            openCompanionApp("scope");
            openCompanionApp("spectrum");
            var pw = state.windows.player, sc = state.windows.scope, sp = state.windows.spectrum;
            var plW = Math.min(500, Math.max(440, Math.floor((dr.width - railW - 22) * 0.48)));
            var rightX = railW + plW + 10;
            var rightW = Math.max(340, Math.min(520, dr.width - rightX - 10));
            var availH = Math.max(480, dr.height - 20);
            var topH = Math.min(368, Math.floor((availH - 8) * 0.50));
            var botH = Math.min(364, availH - topH - 8);
            if (pw) { pw.x = railW; pw.y = 10; resizeWindow("player", plW, Math.min(550, availH)); }
            if (sc) { sc.x = rightX; sc.y = 10; resizeWindow("scope", rightW, topH); }
            if (sp) { sp.x = rightX; sp.y = 10 + topH + 8; resizeWindow("spectrum", rightW, botH); }
            focusWindow("player");
            showToast("Workspace: Hi-Fi Jukebox");
        } else if (preset === "wavetable") {
            closeAllCompanions();
            setScale("fit");
            openCompanionApp("waveforge");
            openCompanionApp("patchlab");
            var wf = state.windows.waveforge, pl = state.windows.patchlab;
            var gap = 10;
            var totalW = dr.width - railW - 12;
            var wfW = Math.min(640, Math.max(540, Math.floor((totalW - gap) * 0.54)));
            var plLabW = Math.min(540, Math.max(460, totalW - wfW - gap));
            var hBoth = Math.min(440, dr.height - 24);
            if (wf) { wf.x = railW; wf.y = 14; resizeWindow("waveforge", wfW, hBoth); }
            if (pl) { pl.x = Math.min(dr.width - plLabW - 8, railW + wfW + gap); pl.y = 14; resizeWindow("patchlab", plLabW, hBoth); }
            focusWindow("waveforge");
            showToast("Workspace: Wavetable & PatchLab");
        }
    }

    function populateLaunchersFromRegistry() {
        var icons = $("pos-icons");
        var pinned = $("pos-tb-pinned");
        var smLeft = $("pos-sm-col-left");
        var smRight = $("pos-sm-col-right");

        var catalog = [
            { id: "phaseengine", shortTitle: "PhaseEngine", title: "PhaseEngine 1.0", desc: "8-Op FM / Morph / PCM Synth", category: "Core Synth", col: "left", img: "icon.png", pinned: true },
            { id: "scope",       shortTitle: "PhaseScope",  title: "PhaseScope Pro",  desc: "Oscilloscope & Goniometer",   category: "Analysis & Utility", col: "right", glyph: "∿" },
            { id: "spectrum",    shortTitle: "SpectraView", title: "SpectraView RTA", desc: "64-Band + Waterfall",         category: "Analysis & Utility", col: "right", glyph: "▊" },
            { id: "chords",      shortTitle: "Chord Pad",   title: "Chord & Scale Pad", desc: "Poly Pads + MIDI Log",      category: "Sequencing & Playback", col: "left", glyph: "♫" },
            { id: "fmlab",       shortTitle: "FM Ratio Lab",title: "FM Ratio Lab",    desc: "Bessel Sidebands & Recipes",  category: "Sound Design", col: "right", glyph: "ƒ" },
            { id: "audio",       shortTitle: "Audio / OS",  title: "Audio & OS Settings", desc: "Worklet / Scale / Theme", category: "Analysis & Utility", col: "right", glyph: "⚙" },
            { id: "notes",       shortTitle: "PhasePad",    title: "PhasePad Notes",  desc: "Patch & Session Notes",       category: "Analysis & Utility", col: "right", glyph: "✎" }
        ];

        // Splice registered flagship apps right at the top of their categories!
        externalAppOrder.forEach(function (id) {
            var d = externalApps[id];
            if (d) catalog.splice(1, 0, d);
        });

        if (icons) {
            icons.innerHTML = catalog.map(function (a) {
                var gl = a.img ? '<img src="' + a.img + '" alt="">' : escHtml(a.glyph || "◆");
                var colStyle = a.accent ? (' style="color:' + a.accent + ';"') : "";
                return '<button class="pos-desk-icon" data-launch="' + a.id + '" title="' + escHtml(a.title) + '">' +
                    '<span class="pos-desk-glyph"' + colStyle + '>' + gl + '</span>' +
                    '<span>' + escHtml(a.shortTitle) + '</span></button>';
            }).join("");
        }

        if (pinned) {
            pinned.innerHTML = catalog.filter(function (a) { return a.pinned; }).map(function (a) {
                var gl = a.img ? '<img src="' + a.img + '" alt="">' : escHtml(a.glyph || "◆");
                var colStyle = a.accent ? (' style="color:' + a.accent + ';"') : "";
                return '<button class="pos-pin-btn" data-launch="' + a.id + '" title="' + escHtml(a.title) + '"' + colStyle + '>' + gl + '</button>';
            }).join("");
        }

        if (smLeft && smRight) {
            var trackerSubStrip =
                '<div class="pos-sm-substrip">' +
                    '<button class="pos-micro-btn" data-launch="tracker" data-launch-tab="patterns">Pat</button>' +
                    '<button class="pos-micro-btn" data-launch="tracker" data-launch-tab="instruments">Ins</button>' +
                    '<button class="pos-micro-btn" data-launch="tracker" data-launch-tab="phrases">Phr</button>' +
                    '<button class="pos-micro-btn" data-launch="tracker" data-launch-tab="samples">Smp</button>' +
                    '<button class="pos-micro-btn" data-launch="tracker" data-launch-tab="buses">Bus</button>' +
                    '<button class="pos-micro-btn" data-launch="tracker" data-launch-tab="replayer">FMOD</button>' +
                '</div>';
            var renderCol = function (colName, catOrder) {
                return catOrder.map(function (cat) {
                    var items = catalog.filter(function (a) { return a.col === colName && a.category === cat; });
                    if (!items.length) return "";
                    return '<div class="pos-sm-cat">' + escHtml(cat) + '</div>' + items.map(function (a) {
                        var gl = a.img ? '<img src="' + a.img + '" alt="">' : escHtml(a.glyph || "◆");
                        var colStyle = a.accent ? (' style="color:' + a.accent + ';"') : "";
                        return '<button class="pos-sm-item" data-launch="' + a.id + '">' +
                            '<span class="pos-sm-glyph"' + colStyle + '>' + gl + '</span>' +
                            '<span class="pos-sm-meta"><strong>' + escHtml(a.shortTitle) + '</strong><span class="desc">' + escHtml(a.desc || "") + '</span></span>' +
                            '</button>' + (a.id === "tracker" ? trackerSubStrip : "");
                    }).join("");
                }).join("");
            };
            var wsQuickHtml =
                '<div class="pos-sm-cat">Workspaces</div>' +
                '<button class="pos-sm-item" data-ws-preset="tracker"><span class="pos-sm-glyph" style="color:var(--amber);">▦</span><span class="pos-sm-meta"><strong>PhaseTracker Studio</strong><span class="desc">PhaseTracker 2.0 + PhaseScope</span></span></button>' +
                '<button class="pos-sm-item" data-ws-preset="tracker_synth"><span class="pos-sm-glyph" style="color:var(--cyan);">⚡</span><span class="pos-sm-meta"><strong>Tracker + Voice Synth</strong><span class="desc">PhaseEngine + PhaseTracker Split</span></span></button>' +
                '<button class="pos-sm-item" data-ws-preset="jukebox"><span class="pos-sm-glyph" style="color:var(--mint);">▶</span><span class="pos-sm-meta"><strong>Hi-Fi Jukebox</strong><span class="desc">PhasePlayer + Scope + RTA</span></span></button>' +
                '<button class="pos-sm-item" data-ws-preset="wavetable"><span class="pos-sm-glyph" style="color:var(--violet);">≋</span><span class="pos-sm-meta"><strong>Wavetable &amp; PatchLab</strong><span class="desc">WaveForge + PatchLab Side-by-Side</span></span></button>';
            smLeft.innerHTML = renderCol("left", ["Core Synth", "Sequencing & Playback"]) + wsQuickHtml;
            smRight.innerHTML = renderCol("right", ["Sound Design", "Analysis & Utility"]);
        }
    }

    // ======================== Live 60fps UI & Taskbar Meter Loop ========================
    function startTickLoop() {
        var vuCv = $("pos-tb-vu");
        var vuCtx = vuCv ? vuCv.getContext("2d") : null;
        var vuBufL = new Float32Array(2048);
        var vuBufR = new Float32Array(2048);
        var peakL = 0, peakR = 0;
        var clockEl = $("pos-tb-clock");
        var ledEl = $("pos-audio-led");
        var audTxt = $("pos-audio-txt");
        var frameCount = 0;

        function tick() {
            frameCount++;
            Object.keys(state.windows).forEach(function (id) {
                var o = state.windows[id];
                if (o && o.open && !o.minimized && typeof o.onFrame === "function") {
                    o.onFrame();
                }
            });

            // Taskbar live stereo VU meter (reads latest 256 samples of 2048-frame buffer!)
            var audio = window.PhaseOSAudio;
            var an = audio && audio.getAnalysers ? audio.getAnalysers() : null;
            if (vuCtx) {
                var pL = 0, pR = 0;
                if (an && an.left && an.right) {
                    an.left.getFloatTimeDomainData(vuBufL);
                    an.right.getFloatTimeDomainData(vuBufR);
                    for (var i = 1792; i < 2048; i += 2) {
                        var al = Math.abs(vuBufL[i]), ar = Math.abs(vuBufR[i]);
                        if (al > pL) pL = al;
                        if (ar > pR) pR = ar;
                    }
                }
                peakL = Math.max(pL, peakL * 0.86);
                peakR = Math.max(pR, peakR * 0.86);

                var W = vuCv.width, H = vuCv.height;
                vuCtx.fillStyle = "#03080e";
                vuCtx.fillRect(0, 0, W, H);
                var drawBar = function (y, h, val) {
                    var bw = Math.round(Math.min(1, val * 1.15) * (W - 4));
                    var g = vuCtx.createLinearGradient(2, 0, W - 2, 0);
                    g.addColorStop(0, "#1c8f68");
                    g.addColorStop(0.65, "#64e8a4");
                    g.addColorStop(0.88, "#ffb443");
                    g.addColorStop(1, "#ff6b72");
                    vuCtx.fillStyle = g;
                    vuCtx.fillRect(2, y, bw, h);
                };
                drawBar(4, 6, peakL);
                drawBar(14, 6, peakR);
            }

            if (frameCount % 15 === 0) {
                if (clockEl) {
                    var now = new Date();
                    clockEl.textContent = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
                }
                if (audio && audio.getStatus && ledEl && audTxt) {
                    var st = audio.getStatus();
                    ledEl.classList.remove("is-warn", "is-err");
                    if (st.state !== "running") {
                        ledEl.classList.add("is-warn");
                        audTxt.textContent = "TAP AUDIO";
                    } else if (st.mode === "dsp-worklet") {
                        audTxt.textContent = "DSP " + Math.round(st.sampleRate / 1000) + "k · " + st.quantumMs + "ms";
                    } else {
                        ledEl.classList.add("is-warn");
                        audTxt.textContent = "SP " + Math.round(st.sampleRate / 1000) + "k";
                    }
                }
            }

            requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
    }

    // ======================== Public PhaseOS 2.0 API ========================
    window.PhaseOS = {
        init: function () {
            try {
                var savedScale = window.localStorage.getItem("phaseos_scale");
                if (savedScale) state.scale = savedScale;
                var savedWp = window.localStorage.getItem("phaseos_wallpaper");
                if (savedWp) state.wallpaper = savedWp;
            } catch (e) {}

            var peEl = $("win-phaseengine");
            state.windows.phaseengine = {
                id: "phaseengine",
                title: "PhaseEngine 1.0 Synthesizer",
                shortTitle: "PhaseEngine",
                el: peEl,
                x: 0,
                y: 0,
                w: BASE_W + 2,
                h: BASE_H + TITLE_H + 2,
                minimized: false,
                open: true,
                closable: false,
                onFrame: null,
                onClose: null
            };

            populateLaunchersFromRegistry();
            setWallpaper(state.wallpaper);
            applyPhaseEngineScale(true);
            syncScaleButtons();
            bindGlobalEvents();
            focusWindow("phaseengine");
            renderTaskbar();
            startTickLoop();
        },

        onEngineReady: function () {
            applyPhaseEngineScale(false);
            focusWindow("phaseengine");
        },

        applyLayout: function () {
            applyPhaseEngineScale(false);
        },

        onWindowBlur: function (mode) {
            if (mode === "stop") {
                releaseHeldChord();
                if (window.PhaseTrackerEngine && window.PhaseTrackerEngine.pause) {
                    window.PhaseTrackerEngine.pause();
                }
            }
        },

        registerApp: registerApp,
        resizeWindow: resizeWindow,
        applyWorkspace: applyWorkspace,
        routeDroppedFiles: routeDroppedFiles,
        toast: showToast,
        setNowPlaying: setNowPlaying,
        setScale: setScale,
        openApp: openCompanionApp,
        getState: function () {
            return {
                scale: state.scale,
                wallpaper: state.wallpaper,
                focusedId: state.focusedId,
                registeredApps: externalAppOrder.slice(),
                openWindows: Object.keys(state.windows).filter(function (k) { return state.windows[k].open && !state.windows[k].minimized; })
            };
        }
    };
})();
