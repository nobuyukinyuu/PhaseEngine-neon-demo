/* ==========================================================================
   PhaseOS 2.0 Flagship Apps — Sound Design Suite
   3. WaveForge — 3D Waterfall Wavetable Studio, 32-Harmonic FFT Drawbars,
                  Math/CZ-PD/ResoBlast Morph Baker, WAV Auto-Slicer & ZStd PHV
   4. PatchLab  — 4-Corner 2D XY Morph Pad w/ Auto-Orbit, Topology-Aware FM
                  DNA Breeder (8 Offspring Cards), Op Diff/Transplant & Ripper
   ========================================================================== */
(function () {
    "use strict";

    function esc(s) {
        return String(s || "").replace(/[&<>"]/g, function (c) {
            return c === "&" ? "&amp;" : (c === "<" ? "&lt;" : (c === ">" ? "&gt;" : "&quot;"));
        });
    }

    function int16ToBase64(arr) {
        var bytes = new Uint8Array(arr.length * 2);
        for (var i = 0; i < arr.length; i++) {
            var v = Math.max(-32768, Math.min(32767, arr[i] | 0));
            bytes[i * 2] = v & 0xFF;
            bytes[i * 2 + 1] = (v >> 8) & 0xFF;
        }
        var bin = "";
        for (var j = 0; j < bytes.length; j += 8192) {
            bin += String.fromCharCode.apply(null, bytes.subarray(j, Math.min(bytes.length, j + 8192)));
        }
        return btoa(bin);
    }

    function base64ToInt16(b64) {
        var bin = atob(b64 || "");
        var n = bin.length >> 1;
        var out = new Int16Array(n);
        for (var i = 0; i < n; i++) {
            var v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
            out[i] = (v >= 32768) ? (v - 65536) : v;
        }
        return out;
    }

    // ==================== 3. WAVEFORGE — WAVETABLE & MORPH STUDIO ====================
    var WF_LEN = 256;
    var WF_HARMS = 32;

    function normalizeWave(f) {
        var mx = 0.0001;
        for (var i = 0; i < f.length; i++) mx = Math.max(mx, Math.abs(f[i]));
        var out = new Float32Array(f.length);
        for (var j = 0; j < f.length; j++) out[j] = (f[j] / mx) * 0.96;
        return out;
    }

    function floatToI16(f) {
        var o = new Int16Array(f.length);
        for (var i = 0; i < f.length; i++) o[i] = Math.max(-32767, Math.min(32767, Math.round(f[i] * 32767)));
        return o;
    }

    function computeHarmonics(wave) {
        var amps = new Float32Array(WF_HARMS);
        var N = wave.length;
        for (var k = 1; k <= WF_HARMS; k++) {
            var re = 0, im = 0;
            var step = (2 * Math.PI * k) / N;
            for (var n = 0; n < N; n++) {
                var a = step * n;
                re += wave[n] * Math.cos(a);
                im -= wave[n] * Math.sin(a);
            }
            amps[k - 1] = Math.min(1.0, (2 / N) * Math.hypot(re, im));
        }
        return amps;
    }

    function synthFromHarmonics(amps) {
        var out = new Float32Array(WF_LEN);
        for (var n = 0; n < WF_LEN; n++) {
            var ph = (n / WF_LEN) * Math.PI * 2;
            var s = 0;
            for (var k = 0; k < WF_HARMS; k++) {
                if (amps[k] > 0.002) s += amps[k] * Math.sin(ph * (k + 1));
            }
            out[n] = s;
        }
        return normalizeWave(out);
    }

    function bakeMorphRecipe(kind, count, customExpr) {
        var nFrames = Math.max(4, Math.min(32, count || 16));
        var frames = [];
        var customFn = null;
        if (kind === "custom") {
            if (!customExpr || !String(customExpr).trim()) {
                throw new Error("Enter a formula such as sin(x + 3*t*sin(2*x))");
            }
            customFn = new Function("x", "t", "sin", "cos", "tan", "abs", "pow", "sign", "PI", "return (" + customExpr + ");");
            // Dry-run validate expression before baking
            var testV = customFn(1.0, 0.5, Math.sin, Math.cos, Math.tan, Math.abs, Math.pow, Math.sign, Math.PI);
            if (typeof testV !== "number" || !isFinite(testV)) {
                throw new Error("Formula returned non-numeric value: " + String(testV));
            }
        }
        for (var f = 0; f < nFrames; f++) {
            var t = nFrames > 1 ? f / (nFrames - 1) : 0;
            var w = new Float32Array(WF_LEN);
            for (var i = 0; i < WF_LEN; i++) {
                var u = i / WF_LEN;
                var x = u * Math.PI * 2;
                var s = 0;
                if (kind === "cz_reso") {
                    // Casio CZ Resonant Phase Distortion sweep!
                    var reso = 1.0 + t * 9.5;
                    var win = 1.0 - u;
                    s = Math.cos(x * reso) * win;
                } else if (kind === "resoblast") {
                    // Nobuyuki's ResoBlast Exponent Resonant Shaper: sign(s) * |s|^p
                    var base = Math.sin(x + 1.8 * t * Math.sin(2 * x));
                    var p = 0.28 + t * 3.8;
                    s = (base >= 0 ? 1 : -1) * Math.pow(Math.abs(base), p);
                } else if (kind === "self_fm") {
                    s = Math.sin(x + (0.2 + 4.2 * t) * Math.sin(2 * x) + 1.2 * t * Math.sin(3 * x));
                } else if (kind === "vowel") {
                    var f1 = 2.0 + t * 4.0, f2 = 6.0 + (1 - t) * 7.0;
                    s = 0.55 * Math.sin(x) + 0.35 * Math.sin(x * f1) * Math.exp(-u * 1.4) + 0.25 * Math.sin(x * f2) * Math.exp(-u * 2.2);
                } else if (kind === "opz") {
                    // Faithful Yamaha TX81Z / OPZ W1..W8 distinct waveforms!
                    var wIdx = Math.min(7, Math.floor(t * 8));
                    var s0 = Math.sin(x);
                    if (wIdx === 0) s = s0; // W1: Sine
                    else if (wIdx === 1) s = (u < 0.25 || (u >= 0.5 && u < 0.75)) ? Math.sin(x) * Math.abs(Math.sin(x)) : -Math.sin(x) * Math.abs(Math.sin(x)); // W2: Soft-clipped alternating
                    else if (wIdx === 2) s = (u < 0.5) ? s0 : 0; // W3: Half-sine
                    else if (wIdx === 3) s = (u < 0.25 || (u >= 0.5 && u < 0.75)) ? Math.abs(Math.sin(x * 2)) : 0; // W4: Quarter-windowed rectified
                    else if (wIdx === 4) s = (u < 0.5) ? Math.sin(x * 2) : 0; // W5: Double-sine first half
                    else if (wIdx === 5) s = (u < 0.5) ? (u < 0.25 ? Math.sin(x * 2) : -Math.sin(x * 2)) : 0; // W6: Alternating double-sine half
                    else if (wIdx === 6) s = (u < 0.5) ? Math.abs(Math.sin(x * 2)) : 0; // W7: Rectified double-sine half
                    else s = Math.pow(Math.sin(x), 3); // W8: Cubic sine
                } else if (kind === "custom" && customFn) {
                    var v = customFn(x, t, Math.sin, Math.cos, Math.tan, Math.abs, Math.pow, Math.sign, Math.PI);
                    s = isFinite(v) ? Math.max(-2, Math.min(2, v)) : 0;
                } else {
                    // PWM / Harmonic Sweep
                    var duty = 0.1 + 0.8 * t;
                    s = (u < duty ? 0.85 : -0.85) * 0.65 + 0.35 * Math.sin(x * (1 + Math.floor(t * 4)));
                }
                w[i] = s;
            }
            frames.push(normalizeWave(w));
        }
        return frames;
    }

    function buildWaveForge(body) {
        var banks = bakeMorphRecipe("cz_reso", 16);
        var curBank = 0;
        var harms = computeHarmonics(banks[0]);
        var drawingWave = false, lastPt = null;
        var drawingHarm = false;
        var dragging3d = false;
        var sweepPlaying = false;
        var sweepPhase = 0;
        var lastPushedMorph = false;
        var reqSeq = 100;

        body.innerHTML =
            '<div class="pos-wf-shell">' +
              '<div class="pos-wf-top">' +
                '<div class="pos-row" style="gap:4px;">' +
                  '<select id="wf-recipe" class="pos-mini-sel" title="Multi-Frame Morph Baker">' +
                    '<option value="cz_reso">CZ Phase Distortion Sweep (16)</option>' +
                    '<option value="resoblast">ResoBlast Exponent Baker (16)</option>' +
                    '<option value="self_fm">Self-FM Harmonic Sweep (16)</option>' +
                    '<option value="opz">Yamaha TX81Z OPZ W1–W8 (8)</option>' +
                    '<option value="vowel">Formant Vocal Morph (16)</option>' +
                    '<option value="pwm">PWM Harmonic Morph (16)</option>' +
                  '</select>' +
                  '<button class="pos-mini-btn is-amber" id="wf-bake">⚡ Bake Bank</button>' +
                  '<button class="pos-mini-btn" id="wf-wav-btn" title="Slice .WAV into Morph Wavetables">📂 Slice .WAV</button>' +
                  '<input id="wf-wav-inp" type="file" accept=".wav,.ogg,.mp3,.flac" style="display:none">' +
                '</div>' +
                '<div class="pos-row" style="gap:4px;margin-left:auto;">' +
                  '<button class="pos-mini-btn" id="wf-pull" title="Pull Active Voice Wavetables">↓ Pull</button>' +
                  '<button class="pos-mini-btn is-mint" id="wf-aud">▶ Audition</button>' +
                '</div>' +
              '</div>' +
              '<div class="pos-wf-formula-row">' +
                '<span class="pos-mono-tab" style="color:var(--violet);">f(x,t)=</span>' +
                '<input id="wf-expr" type="text" value="sin(x + 3.2*t*sin(2*x)) * cos(x*0.5*t)" spellcheck="false">' +
                '<button class="pos-mini-btn" id="wf-eval">Eval 16f</button>' +
              '</div>' +
              '<div class="pos-wf-main">' +
                '<div class="pos-wf-left">' +
                  '<div class="pos-subhdr"><span>256-SAMPLE CYCLE · BANK <strong id="wf-bk-lbl">01/16</strong></span>' +
                    '<div class="pos-row" style="gap:3px;">' +
                      '<button class="pos-micro-btn" data-wf-op="smooth">Smooth</button>' +
                      '<button class="pos-micro-btn" data-wf-op="fold">Fold</button>' +
                      '<button class="pos-micro-btn" data-wf-op="crush">8-Bit</button>' +
                      '<button class="pos-micro-btn" data-wf-op="norm">Norm</button>' +
                      '<button class="pos-micro-btn" data-wf-op="dc">DC0</button>' +
                    '</div>' +
                  '</div>' +
                  '<canvas id="wf-wave-cv" width="380" height="120"></canvas>' +
                  '<div class="pos-subhdr"><span>32-PARTIAL HARMONIC FFT DRAWBARS</span>' +
                    '<div class="pos-row" style="gap:3px;">' +
                      '<button class="pos-micro-btn" data-wf-tpl="saw">Saw</button>' +
                      '<button class="pos-micro-btn" data-wf-tpl="sqr">Odd</button>' +
                      '<button class="pos-micro-btn" data-wf-tpl="org">Organ</button>' +
                      '<button class="pos-micro-btn" data-wf-tpl="bell">Bell</button>' +
                    '</div>' +
                  '</div>' +
                  '<canvas id="wf-fft-cv" width="380" height="88"></canvas>' +
                '</div>' +
                '<div class="pos-wf-right">' +
                  '<div class="pos-subhdr"><span>3D MORPH WATERFALL</span><span id="wf-cnt-lbl" class="pos-mono-tab">16f</span></div>' +
                  '<canvas id="wf-3d-cv" width="210" height="176" style="cursor:ns-resize;" title="Drag vertically to scrub morph frames live!"></canvas>' +
                  '<div class="pos-row" style="gap:4px;align-items:center;">' +
                    '<button class="pos-micro-btn is-mint" id="wf-sweep-btn" title="Animate live morph frame sweep">▶ Sweep</button>' +
                    '<label class="pos-wf-scrub-lbl" style="flex:1;">Scrub <input id="wf-scrub" type="range" min="0" max="15" value="0"></label>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div class="pos-wf-footer">' +
                '<button class="pos-btn is-primary" id="wf-push-wave" title="Send wavetable bank to active carrier operator (OSC_WAVE)">→ Push to Active Op</button>' +
                '<button class="pos-btn is-amber" id="wf-push-morph" title="Auto-configure carrier as MORPH across all frames + ZStd ready!">✦ Auto-Wire Morph Op</button>' +
                '<button class="pos-btn is-mint" id="wf-export-phv" title="Save active voice as ZStandard FORMAT 12 .PHV">⬇ Export ZStd .PHV</button>' +
              '</div>' +
            '</div>';

        var waveCv = body.querySelector("#wf-wave-cv");
        var waveCtx = waveCv.getContext("2d");
        var fftCv = body.querySelector("#wf-fft-cv");
        var fftCtx = fftCv.getContext("2d");
        var wf3dCv = body.querySelector("#wf-3d-cv");
        var wf3dCtx = wf3dCv.getContext("2d");
        var scrub = body.querySelector("#wf-scrub");
        var sweepBtn = body.querySelector("#wf-sweep-btn");
        var bkLbl = body.querySelector("#wf-bk-lbl");
        var cntLbl = body.querySelector("#wf-cnt-lbl");

        function getActivePart0() {
            var eng = (window.PhaseOSAudio && window.PhaseOSAudio.getEngineState) ? window.PhaseOSAudio.getEngineState() : null;
            return eng ? Math.max(0, (eng.part || 1) - 1) : 0;
        }

        function pushLiveBankToWorklet(bankIdx) {
            if (!window.PhaseOSAudio || !window.PhaseOSAudio.dspSetWavetable) return;
            window.PhaseOSAudio.dspSetWavetable(getActivePart0(), bankIdx, floatToI16(banks[bankIdx]));
        }

        function setCurBankLive(idx) {
            curBank = Math.max(0, Math.min(banks.length - 1, idx | 0));
            harms = computeHarmonics(banks[curBank]);
            if (window.PhaseOSAudio && window.PhaseOSAudio.dspOpParamRt) {
                var part0 = getActivePart0();
                window.PhaseOSAudio.dspOpParamRt(part0, -1, 4, curBank);
            }
            drawAll();
        }

        function commitAllToLua(autoMorph, label) {
            if (!window.PhaseOSAudio) return;
            lastPushedMorph = !!autoMorph;
            var part1 = getActivePart0() + 1;
            // Instant zero-copy worklet push first
            if (window.PhaseOSAudio.dspSetWavetablesBulk) {
                window.PhaseOSAudio.dspSetWavetablesBulk(part1 - 1, banks.map(floatToI16));
            }
            var b64List = banks.map(function (w) { return int16ToBase64(floatToI16(w)); });
            window.PhaseOSAudio.sendCommand({
                cmd: "set_wavetables",
                part: part1,
                op_idx: "auto",
                set_osc_wave: !autoMorph,
                select_bank: curBank,
                auto_morph: !!autoMorph,
                morph_step_ms: 95,
                banks_b64: b64List,
                push_undo: true,
                label: label || ("WaveForge " + banks.length + "f")
            }, "waveforge:" + part1);
            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast(label || "Pushed " + banks.length + " wavetable frames to PhaseEngine!");
        }

        function drawAll() {
            scrub.max = String(Math.max(0, banks.length - 1));
            scrub.value = String(curBank);
            bkLbl.textContent = String(curBank + 1).padStart(2, "0") + "/" + String(banks.length).padStart(2, "0");
            cntLbl.textContent = banks.length + "f · " + WF_LEN + "s";

            // 1. Waveform Editor Canvas
            var W = waveCv.width, H = waveCv.height;
            waveCtx.fillStyle = "#11151a";
            waveCtx.fillRect(0, 0, W, H);
            waveCtx.strokeStyle = "#222c36";
            waveCtx.lineWidth = 1;
            waveCtx.beginPath();
            waveCtx.moveTo(0, H * 0.5); waveCtx.lineTo(W, H * 0.5);
            waveCtx.moveTo(W * 0.5, 0); waveCtx.lineTo(W * 0.5, H);
            waveCtx.stroke();

            var wArr = banks[curBank];
            waveCtx.strokeStyle = "#5cd6ff";
            waveCtx.lineWidth = 2;
            waveCtx.beginPath();
            for (var i = 0; i < WF_LEN; i++) {
                var px = (i / (WF_LEN - 1)) * W;
                var py = H * 0.5 - wArr[i] * (H * 0.43);
                if (i === 0) waveCtx.moveTo(px, py); else waveCtx.lineTo(px, py);
            }
            waveCtx.stroke();

            // 2. 32-Harmonic FFT Bars
            var FW = fftCv.width, FH = fftCv.height;
            fftCtx.fillStyle = "#11151a";
            fftCtx.fillRect(0, 0, FW, FH);
            var bw = FW / WF_HARMS;
            for (var k = 0; k < WF_HARMS; k++) {
                var bh = Math.max(2, harms[k] * (FH - 12));
                fftCtx.fillStyle = (k === 0) ? "#ffb443" : ((k % 2 === 1) ? "#64e8a4" : "#5cd6ff");
                fftCtx.fillRect(k * bw + 1, FH - 8 - bh, Math.max(3, bw - 2), bh);
            }

            // 3. 3D Perspective Phosphor Waterfall
            var WW = wf3dCv.width, WH = wf3dCv.height;
            wf3dCtx.fillStyle = "#0e1217";
            wf3dCtx.fillRect(0, 0, WW, WH);
            var nB = banks.length;
            for (var b = nB - 1; b >= 0; b--) {
                var frac = nB > 1 ? b / (nB - 1) : 0;
                var x0 = 10 + frac * 34;
                var spanW = WW - 54;
                var baseY = WH - 16 - frac * (WH - 44);
                var isCur = (b === curBank);
                wf3dCtx.beginPath();
                for (var s = 0; s < WF_LEN; s += 4) {
                    var sx = x0 + (s / (WF_LEN - 1)) * spanW;
                    var sy = baseY - banks[b][s] * (isCur ? 16 : 11);
                    if (s === 0) wf3dCtx.moveTo(sx, sy); else wf3dCtx.lineTo(sx, sy);
                }
                wf3dCtx.strokeStyle = isCur ? "#ffb443" : ("rgba(92,214,255," + (0.22 + (1 - frac) * 0.45).toFixed(2) + ")");
                wf3dCtx.lineWidth = isCur ? 2.2 : 1.0;
                wf3dCtx.stroke();
            }
        }

        // Interactive Waveform Drawing
        function drawWaveAt(ev) {
            var rect = waveCv.getBoundingClientRect();
            var ix = Math.max(0, Math.min(WF_LEN - 1, Math.round(((ev.clientX - rect.left) / rect.width) * (WF_LEN - 1))));
            var val = Math.max(-1, Math.min(1, 1 - ((ev.clientY - rect.top) / rect.height) * 2));
            var w = banks[curBank];
            if (lastPt) {
                var x0 = lastPt.x, x1 = ix, v0 = lastPt.v, v1 = val;
                var steps = Math.max(1, Math.abs(x1 - x0));
                for (var k = 0; k <= steps; k++) {
                    var t = k / steps;
                    w[Math.round(x0 + (x1 - x0) * t)] = v0 + (v1 - v0) * t;
                }
            } else {
                w[ix] = val;
            }
            lastPt = { x: ix, v: val };
            harms = computeHarmonics(w);
            pushLiveBankToWorklet(curBank);
            drawAll();
        }
        waveCv.addEventListener("pointerdown", function (ev) { drawingWave = true; lastPt = null; waveCv.setPointerCapture(ev.pointerId); drawWaveAt(ev); });
        waveCv.addEventListener("pointermove", function (ev) { if (drawingWave) drawWaveAt(ev); });
        waveCv.addEventListener("pointerup", function () { drawingWave = false; lastPt = null; });

        // Interactive 32-Harmonic FFT Drawbars
        function drawHarmAt(ev) {
            var rect = fftCv.getBoundingClientRect();
            var idx = Math.max(0, Math.min(WF_HARMS - 1, Math.floor(((ev.clientX - rect.left) / rect.width) * WF_HARMS)));
            var amp = Math.max(0, Math.min(1, 1 - (ev.clientY - rect.top) / rect.height));
            harms[idx] = amp < 0.04 ? 0 : amp;
            banks[curBank] = synthFromHarmonics(harms);
            pushLiveBankToWorklet(curBank);
            drawAll();
        }
        fftCv.addEventListener("pointerdown", function (ev) { drawingHarm = true; fftCv.setPointerCapture(ev.pointerId); drawHarmAt(ev); });
        fftCv.addEventListener("pointermove", function (ev) { if (drawingHarm) drawHarmAt(ev); });
        fftCv.addEventListener("pointerup", function () { drawingHarm = false; });

        // Direct 3D Waterfall vertical drag-scrubbing!
        function scrub3dAt(ev) {
            var rect = wf3dCv.getBoundingClientRect();
            var frac = Math.max(0, Math.min(1, 1 - ((ev.clientY - rect.top) / Math.max(1, rect.height))));
            setCurBankLive(Math.round(frac * (banks.length - 1)));
        }
        function stopSweepUi() {
            sweepPlaying = false;
            sweepBtn.textContent = "▶ Sweep";
            sweepBtn.classList.remove("is-amber");
            sweepBtn.classList.add("is-mint");
        }
        wf3dCv.addEventListener("pointerdown", function (ev) { dragging3d = true; stopSweepUi(); wf3dCv.setPointerCapture(ev.pointerId); scrub3dAt(ev); });
        wf3dCv.addEventListener("pointermove", function (ev) { if (dragging3d) scrub3dAt(ev); });
        wf3dCv.addEventListener("pointerup", function () { dragging3d = false; });

        // Slice any Float32 audio into 16 single-cycle morph wavetable banks!
        function sliceFloat32(f32, label) {
            if (!f32 || f32.length < 32) {
                if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Audio clip is too short to slice into wavetables", "warn");
                return;
            }
            var nFrames = 16;
            var maxStart = Math.max(0, f32.length - WF_LEN);
            var out = [];
            for (var f = 0; f < nFrames; f++) {
                var start = Math.floor((f / Math.max(1, nFrames - 1)) * maxStart);
                // Snap to rising zero-crossing for phase-locked smooth morphing!
                for (var z = start; z < Math.min(maxStart, start + 256); z++) {
                    if (f32[z] <= 0 && f32[z + 1] > 0) { start = z; break; }
                }
                var frame = new Float32Array(WF_LEN);
                for (var i = 0; i < WF_LEN; i++) frame[i] = f32[Math.min(f32.length - 1, start + i)] || 0;
                out.push(normalizeWave(frame));
            }
            banks = out;
            curBank = 0;
            harms = computeHarmonics(banks[0]);
            drawAll();
            commitAllToLua(true, "Sliced '" + (label || "WAV") + "' -> 16 Morph Banks");
        }
        window.PhaseWaveForge = { sliceFloat32: sliceFloat32 };

        // Buttons & Transforms
        body.querySelector("#wf-bake").onclick = function () {
            var kind = body.querySelector("#wf-recipe").value;
            banks = bakeMorphRecipe(kind, kind === "opz" ? 8 : 16);
            curBank = 0; harms = computeHarmonics(banks[0]); drawAll();
            commitAllToLua(true, "Baked " + kind.toUpperCase() + " (" + banks.length + "f)");
        };
        body.querySelector("#wf-eval").onclick = function () {
            var expr = body.querySelector("#wf-expr").value;
            try {
                banks = bakeMorphRecipe("custom", 16, expr);
                curBank = 0; harms = computeHarmonics(banks[0]); drawAll();
                commitAllToLua(true, "Baked Formula Morph (16f)");
            } catch (err) {
                if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Formula error: " + String(err.message || err), "warn");
            }
        };
        body.querySelector("#wf-wav-btn").onclick = function () { body.querySelector("#wf-wav-inp").click(); };
        body.querySelector("#wf-wav-inp").onchange = function (ev) {
            var file = ev.target.files && ev.target.files[0];
            ev.target.value = "";
            if (!file) return;
            var ensure = (window.PhaseOSAudio && window.PhaseOSAudio.ensureAudioContext)
                ? window.PhaseOSAudio.ensureAudioContext()
                : Promise.resolve(window.PhaseOSAudio && window.PhaseOSAudio.getAudioGraph ? window.PhaseOSAudio.getAudioGraph() : null);
            Promise.all([file.arrayBuffer(), ensure]).then(function (res) {
                var ab = res[0], graph = res[1];
                if (!graph || !graph.ctx) throw new Error("WebAudio context unavailable");
                return graph.ctx.decodeAudioData(ab.slice(0)).then(function (decoded) {
                    sliceFloat32(decoded.getChannelData(0), file.name.replace(/\.\w+$/, ""));
                });
            }).catch(function (err) {
                if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Could not decode WAV: " + String(err.message || err), "warn");
            });
        };
        scrub.oninput = function () {
            stopSweepUi();
            setCurBankLive(Number(scrub.value) | 0);
        };
        sweepBtn.onclick = function () {
            sweepPlaying = !sweepPlaying;
            sweepBtn.textContent = sweepPlaying ? "■ Sweep" : "▶ Sweep";
            sweepBtn.classList.toggle("is-amber", sweepPlaying);
            sweepBtn.classList.toggle("is-mint", !sweepPlaying);
        };
        body.querySelectorAll("[data-wf-op]").forEach(function (b) {
            b.onclick = function () {
                var op = b.getAttribute("data-wf-op"), w = banks[curBank];
                if (op === "smooth") {
                    var c = new Float32Array(WF_LEN);
                    for (var i = 0; i < WF_LEN; i++) c[i] = (w[(i - 1 + WF_LEN) % WF_LEN] + w[i] * 2 + w[(i + 1) % WF_LEN]) * 0.25;
                    banks[curBank] = c;
                } else if (op === "fold") {
                    for (var j = 0; j < WF_LEN; j++) w[j] = Math.sin(w[j] * 2.6);
                } else if (op === "crush") {
                    for (var k = 0; k < WF_LEN; k++) w[k] = Math.round(w[k] * 12) / 12;
                } else if (op === "norm") {
                    banks[curBank] = normalizeWave(w);
                } else if (op === "dc") {
                    var avg = 0; for (var m = 0; m < WF_LEN; m++) avg += w[m]; avg /= WF_LEN;
                    for (var m2 = 0; m2 < WF_LEN; m2++) w[m2] = Math.max(-1, Math.min(1, w[m2] - avg));
                }
                harms = computeHarmonics(banks[curBank]);
                pushLiveBankToWorklet(curBank);
                drawAll();
            };
        });
        body.querySelectorAll("[data-wf-tpl]").forEach(function (b) {
            b.onclick = function () {
                var t = b.getAttribute("data-wf-tpl");
                harms.fill(0);
                if (t === "saw") for (var k = 0; k < WF_HARMS; k++) harms[k] = 1 / (k + 1);
                else if (t === "sqr") for (var k2 = 0; k2 < WF_HARMS; k2 += 2) harms[k2] = 1 / (k2 + 1);
                else if (t === "org") { harms[0] = 1; harms[1] = 0.85; harms[2] = 0.7; harms[3] = 0.6; harms[5] = 0.45; harms[7] = 0.35; }
                else if (t === "bell") { harms[0] = 0.9; harms[2] = 0.6; harms[6] = 0.75; harms[10] = 0.5; harms[15] = 0.35; }
                banks[curBank] = synthFromHarmonics(harms);
                pushLiveBankToWorklet(curBank);
                drawAll();
            };
        });
        body.querySelector("#wf-push-wave").onclick = function () { commitAllToLua(false, "Pushed WaveBank (" + banks.length + "f)"); };
        body.querySelector("#wf-push-morph").onclick = function () {
            commitAllToLua(true, "Auto-Wired Morph Op (" + banks.length + "f)");
            if (window.PhaseOSAudio) {
                window.PhaseOSAudio.noteOn(48, 114, 0);
                window.PhaseOSAudio.noteOn(55, 108, 0);
                window.PhaseOSAudio.noteOn(60, 108, 0);
                setTimeout(function () {
                    window.PhaseOSAudio.noteOff(48, 0); window.PhaseOSAudio.noteOff(55, 0); window.PhaseOSAudio.noteOff(60, 0);
                }, 1400);
            }
        };
        body.querySelector("#wf-export-phv").onclick = function () {
            commitAllToLua(lastPushedMorph, "Saved ZStd FORMAT 12 .PHV");
            setTimeout(function () {
                if (window.PhaseOSAudio) window.PhaseOSAudio.sendCommand({ cmd: "export_phv_zstd" });
            }, 120);
        };
        body.querySelector("#wf-aud").onclick = function () {
            if (!window.PhaseOSAudio) return;
            window.PhaseOSAudio.noteOn(52, 114, 0);
            setTimeout(function () { window.PhaseOSAudio.noteOff(52, 0); }, 700);
        };
        body.querySelector("#wf-pull").onclick = function () {
            if (!window.PhaseOSAudio) return;
            reqSeq++;
            window.PhaseOSAudio.sendCommand({ cmd: "request_wavetables", reqId: reqSeq });
        };

        var unsubReply = (window.PhaseOSAudio && window.PhaseOSAudio.onReply) ? window.PhaseOSAudio.onReply(function (msg) {
            if (!msg || msg.kind !== "wavetable_snapshot") return;
            if (!Array.isArray(msg.banks_b64) || msg.banks_b64.length === 0) {
                if (window.PhaseOS && window.PhaseOS.toast) {
                    window.PhaseOS.toast((msg.voiceName || "Active voice") + " has no custom wavetables yet — bake or draw one!", "warn");
                }
                return;
            }
            banks = msg.banks_b64.map(function (b64) {
                var i16 = base64ToInt16(b64);
                var f = new Float32Array(WF_LEN);
                var srcLen = i16.length;
                if (srcLen > 0) {
                    for (var i = 0; i < WF_LEN; i++) {
                        var pos = (i / WF_LEN) * srcLen;
                        var i0 = Math.floor(pos) % srcLen;
                        var i1 = (i0 + 1) % srcLen;
                        var frac = pos - Math.floor(pos);
                        f[i] = (i16[i0] * (1 - frac) + i16[i1] * frac) / 32768.0;
                    }
                }
                return f;
            });
            curBank = 0;
            harms = computeHarmonics(banks[0]);
            drawAll();
            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Pulled " + banks.length + " wavetable banks from " + msg.voiceName);
        }) : function () {};

        drawAll();
        return {
            onFrame: function () {
                if (sweepPlaying && banks.length > 1) {
                    sweepPhase = (sweepPhase + 0.08) % (banks.length * 2 - 2);
                    var idx = Math.round(sweepPhase < banks.length ? sweepPhase : (banks.length * 2 - 2 - sweepPhase));
                    if (idx !== curBank) setCurBankLive(idx);
                }
            },
            onClose: function () {
                sweepPlaying = false;
                unsubReply();
            }
        };
    }

    // ==================== 4. PATCHLAB — 4-CORNER XY MORPH + FM DNA BREEDER + DIFF ====================
    var PHASE_OSC_NAMES = ["Sine", "Triangle", "Saw", "Pulse", "OPZ_W1", "OPZ_W2", "OPZ_W3", "OPZ_W5", "OPZ_W8"];

    function getOpEnv(op) {
        return (op && (op.envelope || op.envelopes)) || null;
    }

    function getOpTl(op) {
        var env = getOpEnv(op);
        if (!env) return 1023;
        if (Array.isArray(env.levels) && typeof env.levels[4] === "number") return env.levels[4];
        if (typeof env.tl === "number") return env.tl;
        return 0;
    }

    function setOpTl(op, val) {
        var env = getOpEnv(op);
        if (!env) return;
        var clamped = Math.max(0, Math.min(1023, Math.round(val)));
        if (Array.isArray(env.levels) && env.levels.length >= 5) env.levels[4] = clamped;
        else env.levels = [0, 0, 0, 0, clamped];
    }

    function isOpHq(voice, opIdx) {
        return !!(voice && voice.algorithm && Array.isArray(voice.algorithm.intent) && voice.algorithm.intent[opIdx] === "FM_HQ");
    }

    function interpolateVoiceJson(vNW, vNE, vSW, vSE, x, y) {
        var pick = [vNW, vNE, vSW, vSE];
        // Pick base topology from corner with the highest operator count so heterogeneous 6-op <-> 2-op morphs smoothly!
        var baseSrc = vNW;
        var maxOps = (vNW && vNW.operators) ? vNW.operators.length : 0;
        for (var pi = 1; pi < 4; pi++) {
            var cnt = (pick[pi] && pick[pi].operators) ? pick[pi].operators.length : 0;
            if (cnt > maxOps) { maxOps = cnt; baseSrc = pick[pi]; }
        }
        var base = JSON.parse(JSON.stringify(baseSrc));
        var wNW = (1 - x) * (1 - y), wNE = x * (1 - y), wSW = (1 - x) * y, wSE = x * y;
        var ws = [wNW, wNE, wSW, wSE];
        var blendNum = function (getter, defVal) {
            var sum = 0, wSum = 0;
            for (var i = 0; i < 4; i++) {
                var val = getter(pick[i]);
                if (typeof val === "number" && isFinite(val)) { sum += val * ws[i]; wSum += ws[i]; }
            }
            return wSum > 0 ? sum / wSum : defVal;
        };

        if (typeof base.gain === "number") {
            base.gain = Number(blendNum(function (v) { return v && v.gain; }, base.gain).toFixed(3));
        }

        var nOps = (base.operators && base.operators.length) || 0;
        for (var oi = 0; oi < nOps; oi++) {
            var op = base.operators[oi];
            if (!op) continue;
            var env = getOpEnv(op);
            var hq = isOpHq(base, oi);
            var maxFb = hq ? 255 : 10;
            var maxRate = hq ? 63 : 31;

            if (env) {
                // Blend TL (levels[4]): missing operators in a corner fade smoothly toward 1023 (silent)!
                var tlBlended = blendNum(function (v) {
                    var o = v && v.operators && v.operators[oi];
                    return o ? getOpTl(o) : 1023;
                }, getOpTl(op));
                setOpTl(op, tlBlended);

                // Blend envelope levels[0..3]
                if (Array.isArray(env.levels)) {
                    for (var lv = 0; lv < 4; lv++) {
                        env.levels[lv] = Math.max(0, Math.min(1023, Math.round(blendNum(function (v) {
                            var oe = getOpEnv(v && v.operators && v.operators[oi]);
                            return (oe && Array.isArray(oe.levels)) ? oe.levels[lv] : undefined;
                        }, env.levels[lv]))));
                    }
                }
                // Blend envelope rates[0..3] (release rate rates[3] spans 0..63 on all ops)
                if (Array.isArray(env.rates)) {
                    for (var r = 0; r < 4; r++) {
                        var rMax = (r === 3 || hq) ? 63 : 31;
                        env.rates[r] = Math.max(0, Math.min(rMax, Math.round(blendNum(function (v) {
                            var oe = getOpEnv(v && v.operators && v.operators[oi]);
                            return (oe && Array.isArray(oe.rates)) ? oe.rates[r] : undefined;
                        }, env.rates[r]))));
                    }
                }
                // Blend feedback (rescaling between FM_HQ 0..255 and FM_OP 0..10)
                env.feedback = Math.max(0, Math.min(maxFb, Math.round(blendNum(function (v) {
                    var o = v && v.operators && v.operators[oi];
                    var oe = getOpEnv(o);
                    if (!oe || typeof oe.feedback !== "number") return undefined;
                    var srcHq = isOpHq(v, oi);
                    if (srcHq === hq) return oe.feedback;
                    return hq ? (oe.feedback * 25.5) : (oe.feedback / 25.5);
                }, env.feedback || 0))));

                if (typeof env.duty === "number") {
                    env.duty = Math.max(0, Math.min(65535, Math.round(blendNum(function (v) {
                        var oe = getOpEnv(v && v.operators && v.operators[oi]);
                        return oe ? oe.duty : undefined;
                    }, env.duty))));
                }
                if (typeof env.cutoff === "number") {
                    env.cutoff = Math.max(20, Math.min(22050, Math.round(blendNum(function (v) {
                        var oe = getOpEnv(v && v.operators && v.operators[oi]);
                        return oe ? oe.cutoff : undefined;
                    }, env.cutoff))));
                }
                if (typeof env.resonance === "number") {
                    env.resonance = Number(Math.max(0.7, Math.min(10, blendNum(function (v) {
                        var oe = getOpEnv(v && v.operators && v.operators[oi]);
                        return oe ? oe.resonance : undefined;
                    }, env.resonance))).toFixed(3));
                }
            }
            if (op.increments) {
                op.increments.detune = Number(blendNum(function (v) {
                    return v && v.operators && v.operators[oi] && v.operators[oi].increments && v.operators[oi].increments.detune;
                }, op.increments.detune || 0).toFixed(3));
                op.increments.mult = Number(blendNum(function (v) {
                    return v && v.operators && v.operators[oi] && v.operators[oi].increments && v.operators[oi].increments.mult;
                }, op.increments.mult || 1).toFixed(3));
            }
        }
        base.name = "MorphXY " + Math.round(x * 100) + "/" + Math.round(y * 100);
        return JSON.stringify(base);
    }

    function breedFmChild(vA, vB, mode, seedIdx) {
        var child = JSON.parse(JSON.stringify(seedIdx % 2 === 0 ? vA : vB));
        var other = (seedIdx % 2 === 0) ? vB : vA;
        var nOps = (child.operators && child.operators.length) || 0;
        var musRatios = [0.5, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 12, 14];
        var mutScale = mode === "polish" ? 0.14 : (mode === "ratios" ? 0.35 : 0.65);

        for (var i = 0; i < nOps; i++) {
            var op = child.operators[i];
            var o2 = other.operators && other.operators[i];
            if (!op) continue;
            var env = getOpEnv(op);
            var env2 = getOpEnv(o2);
            var hq = isOpHq(child, i);
            var maxFb = hq ? 255 : 10;
            var maxRate = hq ? 63 : 31;

            if (env && env2 && Math.random() < 0.45) {
                setOpTl(op, (getOpTl(op) + getOpTl(o2)) * 0.5);
            }
            if (env) {
                var isCar = child.algorithm && child.algorithm.connections && child.algorithm.connections[i] === 0;
                if (!isCar) {
                    setOpTl(op, Math.max(0, Math.min(720, getOpTl(op) + (Math.random() - 0.5) * 260 * mutScale)));
                    var fbStep = hq ? 140 : 6;
                    env.feedback = Math.max(0, Math.min(maxFb, Math.round((env.feedback || 0) + (Math.random() - 0.45) * fbStep * mutScale)));
                }
                if (Array.isArray(env.rates) && env.rates.length >= 4) {
                    env.rates[1] = Math.max(1, Math.min(maxRate, Math.round(env.rates[1] + (Math.random() - 0.5) * (maxRate * 0.45) * mutScale)));
                }
            }
            if (op.increments) {
                if (mode === "ratios" && Math.random() < 0.55) {
                    op.increments.mult = musRatios[Math.floor(Math.random() * musRatios.length)];
                } else {
                    op.increments.detune = Math.max(-1.5, Math.min(1.5, Number(((op.increments.detune || 0) + (Math.random() - 0.5) * 0.6 * mutScale).toFixed(3))));
                }
            }
            if (mode === "chaos" && Math.random() < 0.36) {
                // PhaseEngine-exclusive string oscillator mutations (Sine/Saw/Pulse/OPZ_W1..W8)!
                op.oscillator = PHASE_OSC_NAMES[Math.floor(Math.random() * PHASE_OSC_NAMES.length)];
            }
        }
        var prefixes = ["Neo", "Flux", "Hyper", "Crys", "Poly", "Velo", "Phase", "Pulse"];
        child.name = prefixes[seedIdx % prefixes.length] + "_" + String((vA.name || "FM").slice(0, 5)) + (seedIdx + 1);
        return child;
    }

    window.PhasePatchLab = {
        interpolateVoiceJson: interpolateVoiceJson,
        breedFmChild: breedFmChild
    };

    function buildPatchLab(body) {
        var tab = "morph"; // "morph" | "breed" | "diff"
        var corners = {
            nw: { preset: "EpianoDX7.phv", label: "EpianoDX7", obj: null },
            ne: { preset: "CrystalShatter.phv", label: "CrystalShatter", obj: null },
            sw: { preset: "KennyBass.phv", label: "KennyBass", obj: null },
            se: { preset: "ResoBlast.phv", label: "ResoBlast", obj: null }
        };
        var puckX = 0.25, puckY = 0.25;
        var orbitMode = "off"; // "off" | "circle" | "fig8" | "lissajous"
        var orbitPhase = 0;
        var orbitTrail = []; // 32-point phosphor comet tail!
        var holdingChord = false;
        var breedMode = "ratios";
        var children = [];
        var reqMap = {};
        var reqCounter = 500;
        var lastSendMs = 0;

        body.innerHTML =
            '<div class="pos-plab-shell">' +
              '<div class="pos-pl-tabs">' +
                '<button class="pos-tab-btn is-active" data-plab-tab="morph">1. 4-Corner XY Morph</button>' +
                '<button class="pos-tab-btn" data-plab-tab="breed">2. FM DNA Breeder</button>' +
                '<button class="pos-tab-btn" data-plab-tab="diff">3. Op Diff &amp; Transplant</button>' +
              '</div>' +
              '<div id="plab-pane" class="pos-plab-pane"></div>' +
            '</div>';

        var pane = body.querySelector("#plab-pane");

        function requestPreset(presetName, slotKey) {
            if (!window.PhaseOSAudio) return;
            reqCounter++;
            reqMap[reqCounter] = { key: slotKey, keepPreset: true };
            window.PhaseOSAudio.sendCommand({ cmd: "request_preset_json", preset: presetName, reqId: reqCounter });
        }

        function requestActiveToSlot(slotKey) {
            if (!window.PhaseOSAudio) return;
            reqCounter++;
            reqMap[reqCounter] = { key: slotKey, keepPreset: false };
            window.PhaseOSAudio.sendCommand({ cmd: "request_voice_json", reqId: reqCounter });
        }

        var unsubReply = (window.PhaseOSAudio && window.PhaseOSAudio.onReply) ? window.PhaseOSAudio.onReply(function (msg) {
            if (!msg || !msg.reqId || !reqMap[msg.reqId]) return;
            var meta = reqMap[msg.reqId];
            delete reqMap[msg.reqId];
            if (msg.error) {
                if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("PatchLab: " + msg.error, "warn");
                return;
            }
            try {
                var parsed = JSON.parse(msg.phv);
                if (corners[meta.key]) {
                    corners[meta.key].obj = parsed;
                    corners[meta.key].label = msg.name || parsed.name || corners[meta.key].preset.replace(/\.phv$/, "");
                    if (!meta.keepPreset && msg.name) {
                        corners[meta.key].label = msg.name;
                    }
                    if (tab === "morph" || tab === "breed" || tab === "diff") renderTab();
                }
            } catch (e) {}
        }) : function () {};

        // Preload the 4 iconic nobuyuki corners automatically!
        setTimeout(function () {
            requestPreset(corners.nw.preset, "nw");
            requestPreset(corners.ne.preset, "ne");
            requestPreset(corners.sw.preset, "sw");
            requestPreset(corners.se.preset, "se");
        }, 120);

        function pushMorphLive(force) {
            var now = performance.now();
            if (!force && now - lastSendMs < 40) return; // 25 Hz smooth coalesced morphing!
            lastSendMs = now;
            if (!corners.nw.obj || !corners.ne.obj || !corners.sw.obj || !corners.se.obj) return;
            var json = interpolateVoiceJson(corners.nw.obj, corners.ne.obj, corners.sw.obj, corners.se.obj, puckX, puckY);
            if (window.PhaseOSAudio) {
                window.PhaseOSAudio.sendCommand({
                    cmd: "patch_live_update",
                    voice_phv: json,
                    push_undo: false
                }, "patchlab_xy");
            }
        }

        function pushTrailPoint(x, y) {
            orbitTrail.push({ x: x, y: y });
            if (orbitTrail.length > 32) orbitTrail.shift();
        }

        function toggleHoldChord(forceOff) {
            var notes = [48, 55, 60, 64, 67];
            if (forceOff || holdingChord) {
                holdingChord = false;
                if (window.PhaseOSAudio) notes.forEach(function (n) { window.PhaseOSAudio.noteOff(n, 0); });
            } else {
                holdingChord = true;
                if (window.PhaseOSAudio) notes.forEach(function (n) { window.PhaseOSAudio.noteOn(n, 102, 0); });
            }
        }

        function presetSelectHtml(cornerKey) {
            var eng = window.PhaseOSAudio && window.PhaseOSAudio.getEngineState ? window.PhaseOSAudio.getEngineState() : null;
            var list = (eng && Array.isArray(eng.bundledVoices) && eng.bundledVoices.length) ? eng.bundledVoices : [
                "EpianoDX7.phv", "CrystalShatter.phv", "KennyBass.phv", "ResoBlast.phv",
                "SlapBass.phv", "MorphSyn.phv", "PhasedSaw.phv", "AMS_BlessedHarp.phv",
                "BlowViolin.phv", "GrungeGuitar.phv", "rotr_sqr.phv", "GrandDad.phv",
                "SuperSync.phv", "SynClav.phv", "dulcimer.phv", "electric_sitar.phv"
            ];
            return '<select class="pos-mini-sel" data-corner-sel="' + cornerKey + '">' +
                list.map(function (fn) {
                    var sel = (corners[cornerKey].preset === fn) ? " selected" : "";
                    return '<option value="' + esc(fn) + '"' + sel + '>' + esc(fn.replace(/\.phv$/, "")) + '</option>';
                }).join("") +
                '</select>';
        }

        function renderTab() {
            if (tab === "morph") {
                pane.innerHTML =
                    '<div class="pos-xy-corners-top">' +
                      '<div><span class="pos-tag">NW</span> ' + presetSelectHtml("nw") + ' <button class="pos-micro-btn" data-cap="nw" title="Capture Active Voice">Cap</button></div>' +
                      '<div><span class="pos-tag">NE</span> ' + presetSelectHtml("ne") + ' <button class="pos-micro-btn" data-cap="ne">Cap</button></div>' +
                    '</div>' +
                    '<div class="pos-xy-wrap"><canvas id="plab-xy-cv" width="460" height="230"></canvas></div>' +
                    '<div class="pos-xy-corners-top">' +
                      '<div><span class="pos-tag">SW</span> ' + presetSelectHtml("sw") + ' <button class="pos-micro-btn" data-cap="sw">Cap</button></div>' +
                      '<div><span class="pos-tag">SE</span> ' + presetSelectHtml("se") + ' <button class="pos-micro-btn" data-cap="se">Cap</button></div>' +
                    '</div>' +
                    '<div class="pos-plab-ctrls">' +
                      '<button class="pos-btn is-amber' + (holdingChord ? " is-on" : "") + '" id="plab-hold">' + (holdingChord ? "■ Stop Chord" : "♫ Hold Chord & Orbit") + '</button>' +
                      '<select id="plab-orbit" class="pos-mini-sel">' +
                        '<option value="off"' + (orbitMode === "off" ? " selected" : "") + '>Orbit: Manual</option>' +
                        '<option value="circle"' + (orbitMode === "circle" ? " selected" : "") + '>Orbit: Circle</option>' +
                        '<option value="fig8"' + (orbitMode === "fig8" ? " selected" : "") + '>Orbit: Figure-8</option>' +
                        '<option value="lissajous"' + (orbitMode === "lissajous" ? " selected" : "") + '>Orbit: Lissajous</option>' +
                      '</select>' +
                      '<button class="pos-btn is-mint" id="plab-commit" style="margin-left:auto;">★ Commit Undo</button>' +
                    '</div>';

                var xyCv = pane.querySelector("#plab-xy-cv");
                var dragging = false;
                var updatePuck = function (ev) {
                    var rect = xyCv.getBoundingClientRect();
                    puckX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
                    puckY = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
                    pushTrailPoint(puckX, puckY);
                    pushMorphLive(false);
                    drawXyCanvas();
                };
                xyCv.addEventListener("pointerdown", function (ev) { dragging = true; orbitMode = "off"; pane.querySelector("#plab-orbit").value = "off"; xyCv.setPointerCapture(ev.pointerId); updatePuck(ev); });
                xyCv.addEventListener("pointermove", function (ev) { if (dragging) updatePuck(ev); });
                xyCv.addEventListener("pointerup", function () { dragging = false; pushMorphLive(true); });

                pane.querySelectorAll("[data-corner-sel]").forEach(function (sel) {
                    sel.onchange = function () {
                        var k = sel.getAttribute("data-corner-sel");
                        corners[k].preset = sel.value;
                        corners[k].label = sel.value.replace(/\.phv$/, "");
                        requestPreset(sel.value, k);
                    };
                });
                pane.querySelectorAll("[data-cap]").forEach(function (b) {
                    b.onclick = function () { requestActiveToSlot(b.getAttribute("data-cap")); };
                });
                pane.querySelector("#plab-orbit").onchange = function (ev) { orbitMode = ev.target.value; };
                pane.querySelector("#plab-hold").onclick = function () {
                    toggleHoldChord(false);
                    if (holdingChord && orbitMode === "off") orbitMode = "lissajous";
                    renderTab();
                };
                pane.querySelector("#plab-commit").onclick = function () {
                    if (window.PhaseOSAudio) window.PhaseOSAudio.sendCommand({ cmd: "commit_undo", label: "PatchLab XY Morph" });
                    if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Saved XY Morph snapshot to Undo stack!");
                };
                drawXyCanvas();
            } else if (tab === "breed") {
                if (children.length === 0 && corners.nw.obj && corners.ne.obj) {
                    for (var i = 0; i < 8; i++) children.push(breedFmChild(corners.nw.obj, corners.ne.obj, breedMode, i));
                }
                var cards = children.map(function (ch, idx) {
                    var nOps = (ch.operators && ch.operators.length) || 4;
                    var dots = "";
                    for (var o = 0; o < nOps; o++) {
                        var op = ch.operators[o];
                        var col = (ch.algorithm && ch.algorithm.connections && ch.algorithm.connections[o] === 0) ? "#64e8a4" : "#ffb443";
                        dots += '<span class="pos-op-dot" style="background:' + col + ';" title="Op' + (o + 1) + ' ' + esc(op.oscillator || "Sine") + ' M' + (op.increments && op.increments.mult || 1) + ' TL' + getOpTl(op) + '"></span>';
                    }
                    return '<div class="pos-dna-card" data-dna-aud="' + idx + '">' +
                             '<div class="pos-dna-title">' + esc(ch.name) + '</div>' +
                             '<div class="pos-dna-dots">' + dots + ' <span style="margin-left:auto;color:var(--text-dim);">' + nOps + '-op</span></div>' +
                             '<div class="pos-row" style="gap:4px;margin-top:6px;">' +
                               '<button class="pos-micro-btn is-mint" data-dna-play="' + idx + '">▶ Try</button>' +
                               '<button class="pos-micro-btn is-amber" data-dna-send="' + idx + '">→ Synth</button>' +
                               '<button class="pos-micro-btn" data-dna-pa="' + idx + '">★ A</button>' +
                             '</div>' +
                           '</div>';
                }).join("");
                var nameA = (corners.nw.obj && corners.nw.obj.name) || corners.nw.label;
                var nameB = (corners.ne.obj && corners.ne.obj.name) || corners.ne.label;
                pane.innerHTML =
                    '<div class="pos-pl-bar" style="flex-wrap:nowrap;">' +
                      '<span class="pos-mono-tab" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="A: ' + esc(nameA) + ' × B: ' + esc(nameB) + '">A: <strong>' + esc(nameA) + '</strong> × B: <strong>' + esc(nameB) + '</strong></span>' +
                      '<select id="plab-bmode" class="pos-mini-sel">' +
                        '<option value="polish"' + (breedMode === "polish" ? " selected" : "") + '>Musical Polish</option>' +
                        '<option value="ratios"' + (breedMode === "ratios" ? " selected" : "") + '>Harmonic Ratios</option>' +
                        '<option value="chaos"' + (breedMode === "chaos" ? " selected" : "") + '>Hybrid Chaos (OPZ)</option>' +
                      '</select>' +
                      '<button class="pos-btn is-amber" id="plab-breed-go" style="white-space:nowrap;">🧬 Breed 8</button>' +
                    '</div>' +
                    '<div class="pos-dna-grid">' + (cards || '<div style="padding:18px;color:var(--text-dim);">Waiting for corner patches...</div>') + '</div>';

                pane.querySelector("#plab-bmode").onchange = function (ev) { breedMode = ev.target.value; };
                pane.querySelector("#plab-breed-go").onclick = function () {
                    var pA = corners.nw.obj, pB = corners.ne.obj || pA;
                    if (!pA) return;
                    children = [];
                    for (var k = 0; k < 8; k++) children.push(breedFmChild(pA, pB, breedMode, k));
                    renderTab();
                };
                pane.querySelectorAll("[data-dna-play]").forEach(function (b) {
                    b.onclick = function (ev) {
                        ev.stopPropagation();
                        var ch = children[Number(b.getAttribute("data-dna-play"))];
                        if (ch && window.PhaseOSAudio) {
                            window.PhaseOSAudio.sendCommand({ cmd: "patch_live_update", voice_phv: JSON.stringify(ch), audition: true, audition_note: 57, push_undo: false });
                        }
                    };
                });
                pane.querySelectorAll("[data-dna-send]").forEach(function (b) {
                    b.onclick = function (ev) {
                        ev.stopPropagation();
                        var ch = children[Number(b.getAttribute("data-dna-send"))];
                        if (ch && window.PhaseOSAudio) {
                            window.PhaseOSAudio.sendCommand({ cmd: "load_voice_to_part", voice_phv: JSON.stringify(ch), name: ch.name, push_undo: true, label: "FM Breeder: " + ch.name });
                            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Loaded '" + ch.name + "' into PhaseEngine!");
                        }
                    };
                });
                pane.querySelectorAll("[data-dna-pa]").forEach(function (b) {
                    b.onclick = function (ev) {
                        ev.stopPropagation();
                        corners.nw.obj = children[Number(b.getAttribute("data-dna-pa"))];
                        corners.nw.label = corners.nw.obj.name || "Offspring";
                        renderTab();
                    };
                });
            } else if (tab === "diff") {
                var a = corners.nw.obj, b = corners.ne.obj;
                var rows = "";
                var maxO = Math.max((a && a.operators && a.operators.length) || 0, (b && b.operators && b.operators.length) || 0);
                for (var oi = 0; oi < maxO; oi++) {
                    var oa = a && a.operators && a.operators[oi];
                    var ob = b && b.operators && b.operators[oi];
                    var fmtOp = function (o) {
                        if (!o) return "--";
                        var env = getOpEnv(o);
                        var tl = getOpTl(o);
                        var mul = o.increments ? o.increments.mult : 1;
                        var fb = env ? (env.feedback || 0) : 0;
                        var osc = String(o.oscillator || "Sine").slice(0, 4);
                        return osc + " M" + Number(mul).toFixed(2) + " TL" + tl + " FB" + fb;
                    };
                    rows +=
                        '<tr>' +
                          '<td class="pos-mono-tab" style="color:var(--amber);">Op' + (oi + 1) + '</td>' +
                          '<td class="pos-mono-tab">' + fmtOp(oa) + '</td>' +
                          '<td class="pos-mono-tab">' + fmtOp(ob) + '</td>' +
                          '<td>' +
                            '<button class="pos-micro-btn is-mint" data-graft="nw:' + (oi + 1) + '"' + (oa ? '' : ' disabled style="opacity:0.35;pointer-events:none;"') + '>Graft A</button> ' +
                            '<button class="pos-micro-btn is-amber" data-graft="ne:' + (oi + 1) + '"' + (ob ? '' : ' disabled style="opacity:0.35;pointer-events:none;"') + '>Graft B</button>' +
                          '</td>' +
                        '</tr>';
                }
                pane.innerHTML =
                    '<div class="pos-pl-bar">' +
                      '<span class="pos-mono-tab">Comparing <strong>' + esc(corners.nw.label) + '</strong> vs <strong>' + esc(corners.ne.label) + '</strong> — 1-click Operator Organ Transplant</span>' +
                    '</div>' +
                    '<table class="pos-diff-tbl"><thead><tr><th>Op</th><th>Patch A (NW)</th><th>Patch B (NE)</th><th>Transplant → Active</th></tr></thead><tbody>' + rows + '</tbody></table>';
                pane.querySelectorAll("[data-graft]").forEach(function (btn) {
                    btn.onclick = function () {
                        var parts = btn.getAttribute("data-graft").split(":");
                        var src = corners[parts[0]] && corners[parts[0]].obj;
                        var opI = Number(parts[1]);
                        if (src && src.operators && src.operators[opI - 1] && window.PhaseOSAudio) {
                            window.PhaseOSAudio.sendCommand({ cmd: "transplant_op", src_phv: JSON.stringify(src), src_op: opI, dst_op: opI });
                            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Transplanted " + (src.name || "Patch") + " Op" + opI + "!");
                        }
                    };
                });
            }
        }

        function drawXyCanvas() {
            var xyCv = pane.querySelector("#plab-xy-cv");
            if (!xyCv) return;
            var c = xyCv.getContext("2d");
            var W = xyCv.width, H = xyCv.height;
            c.fillStyle = "#10151b";
            c.fillRect(0, 0, W, H);
            // Bilinear corner glow gradients
            var g1 = c.createRadialGradient(0, 0, 10, 0, 0, W * 0.7);
            g1.addColorStop(0, "rgba(92,214,255,0.22)"); g1.addColorStop(1, "rgba(0,0,0,0)");
            c.fillStyle = g1; c.fillRect(0, 0, W, H);
            var g2 = c.createRadialGradient(W, 0, 10, W, 0, W * 0.7);
            g2.addColorStop(0, "rgba(255,180,67,0.22)"); g2.addColorStop(1, "rgba(0,0,0,0)");
            c.fillStyle = g2; c.fillRect(0, 0, W, H);
            var g3 = c.createRadialGradient(0, H, 10, 0, H, W * 0.7);
            g3.addColorStop(0, "rgba(100,232,164,0.20)"); g3.addColorStop(1, "rgba(0,0,0,0)");
            c.fillStyle = g3; c.fillRect(0, 0, W, H);
            var g4 = c.createRadialGradient(W, H, 10, W, H, W * 0.7);
            g4.addColorStop(0, "rgba(184,146,255,0.24)"); g4.addColorStop(1, "rgba(0,0,0,0)");
            c.fillStyle = g4; c.fillRect(0, 0, W, H);

            // Grid lines
            c.strokeStyle = "rgba(255,255,255,0.06)";
            c.lineWidth = 1;
            for (var x = 1; x < 8; x++) { c.beginPath(); c.moveTo((W / 8) * x, 0); c.lineTo((W / 8) * x, H); c.stroke(); }
            for (var y = 1; y < 4; y++) { c.beginPath(); c.moveTo(0, (H / 4) * y); c.lineTo(W, (H / 4) * y); c.stroke(); }

            // On-canvas 4-corner live % blend HUD!
            var pNW = Math.round((1 - puckX) * (1 - puckY) * 100);
            var pNE = Math.round(puckX * (1 - puckY) * 100);
            var pSW = Math.round((1 - puckX) * puckY * 100);
            var pSE = Math.max(0, 100 - pNW - pNE - pSW);
            c.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
            c.textAlign = "left";
            c.fillStyle = "rgba(92,214,255,0.88)";
            c.fillText(corners.nw.label.slice(0, 14) + " " + pNW + "%", 8, 15);
            c.fillStyle = "rgba(100,232,164,0.88)";
            c.fillText(corners.sw.label.slice(0, 14) + " " + pSW + "%", 8, H - 8);
            c.textAlign = "right";
            c.fillStyle = "rgba(255,180,67,0.88)";
            c.fillText(pNE + "% " + corners.ne.label.slice(0, 14), W - 8, 15);
            c.fillStyle = "rgba(184,146,255,0.88)";
            c.fillText(pSE + "% " + corners.se.label.slice(0, 14), W - 8, H - 8);
            c.textAlign = "left";

            // 32-point Phosphor Orbit Comet Tail!
            if (orbitTrail.length > 1) {
                for (var ti = 1; ti < orbitTrail.length; ti++) {
                    var alpha = (ti / orbitTrail.length) * 0.72;
                    c.strokeStyle = "rgba(255, 180, 67, " + alpha.toFixed(2) + ")";
                    c.lineWidth = 1.0 + (ti / orbitTrail.length) * 2.4;
                    c.beginPath();
                    c.moveTo(orbitTrail[ti - 1].x * W, orbitTrail[ti - 1].y * H);
                    c.lineTo(orbitTrail[ti].x * W, orbitTrail[ti].y * H);
                    c.stroke();
                }
            }

            var px = puckX * W, py = puckY * H;
            c.strokeStyle = "rgba(92,214,255,0.32)";
            c.lineWidth = 1;
            c.beginPath();
            c.moveTo(px, 0); c.lineTo(px, H);
            c.moveTo(0, py); c.lineTo(W, py);
            c.stroke();

            // Audio-Reactive Puck Halo!
            var vu = 0;
            if (window.PhaseOSAudio && window.PhaseOSAudio.getPartVus) {
                var vus = window.PhaseOSAudio.getPartVus();
                for (var vi = 0; vi < vus.length; vi++) if (vus[vi] > vu) vu = vus[vi];
            }
            if (vu > 0.02) {
                var haloR = 13 + Math.min(26, vu * 28);
                c.beginPath();
                c.arc(px, py, haloR, 0, Math.PI * 2);
                c.strokeStyle = "rgba(92, 214, 255, " + Math.min(0.65, vu * 0.7).toFixed(2) + ")";
                c.lineWidth = 2;
                c.stroke();
            }

            // Puck
            c.beginPath();
            c.arc(px, py, 11, 0, Math.PI * 2);
            c.fillStyle = "rgba(255,180,67,0.28)";
            c.fill();
            c.strokeStyle = "#ffb443";
            c.lineWidth = 2;
            c.stroke();
            c.beginPath();
            c.arc(px, py, 4, 0, Math.PI * 2);
            c.fillStyle = "#ffffff";
            c.fill();
        }

        body.querySelectorAll("[data-plab-tab]").forEach(function (btn) {
            btn.onclick = function () {
                tab = btn.getAttribute("data-plab-tab");
                body.querySelectorAll("[data-plab-tab]").forEach(function (b) { b.classList.toggle("is-active", b.getAttribute("data-plab-tab") === tab); });
                renderTab();
            };
        });

        renderTab();
        return {
            onFrame: function () {
                if (tab === "morph") {
                    if (orbitMode !== "off") {
                        orbitPhase += 0.022;
                        if (orbitMode === "circle") {
                            puckX = 0.5 + 0.42 * Math.cos(orbitPhase);
                            puckY = 0.5 + 0.42 * Math.sin(orbitPhase);
                        } else if (orbitMode === "fig8") {
                            puckX = 0.5 + 0.44 * Math.sin(orbitPhase);
                            puckY = 0.5 + 0.42 * Math.sin(orbitPhase * 2);
                        } else {
                            puckX = 0.5 + 0.45 * Math.sin(orbitPhase * 1.0);
                            puckY = 0.5 + 0.45 * Math.cos(orbitPhase * 1.5);
                        }
                        pushTrailPoint(puckX, puckY);
                        pushMorphLive(false);
                        drawXyCanvas();
                    } else if (holdingChord) {
                        drawXyCanvas(); // Keep audio-reactive halo pulsing while holding a chord!
                    }
                }
            },
            onClose: function () {
                toggleHoldChord(true);
                unsubReply();
            }
        };
    }

    // ==================== Register Both Sound Design Apps with PhaseOS 2.0 ====================
    if (window.PhaseOS && window.PhaseOS.registerApp) {
        window.PhaseOS.registerApp({
            id: "waveforge",
            title: "WaveForge — Wavetable, FFT & Morph Studio (ZStd v12)",
            shortTitle: "WaveForge",
            desc: "3D Waterfall + FFT + ZStd PHV",
            category: "Sound Design",
            col: "right",
            glyph: "≋",
            accent: "#b892ff",
            pinned: true,
            w: 640, h: 430, minW: 540, minH: 380,
            resizable: true,
            build: buildWaveForge
        });
        window.PhaseOS.registerApp({
            id: "patchlab",
            title: "PatchLab — 4-Corner XY Morph & FM DNA Breeder",
            shortTitle: "PatchLab",
            desc: "XY Morph + DNA Breeder + Diff",
            category: "Sound Design",
            col: "right",
            glyph: "❖",
            accent: "#64e8a4",
            pinned: false,
            w: 540, h: 430, minW: 460, minH: 370,
            resizable: true,
            build: buildPatchLab
        });
    }
})();
