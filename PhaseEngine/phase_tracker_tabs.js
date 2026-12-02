/* ==========================================================================
   PhaseTrackerTabs — Modular Architecture Tabs (2..6) for PhaseTracker 2.0
   Aligned directly to nobuyuki's 7-entity design:
     Tab 2: Instruments (Voice Map Keyboard Splits, Unison, Default Phrases, Bus)
     Tab 3: Phrases     (3-Way Live-Synced MML <-> Tracker <-> Piano Roll / Graph)
     Tab 4: Samples     (Global Shared Sample Bank + WAV Drop + PCM / WaveForge)
     Tab 5: Audio Buses (Godot/FMOD Vertical Mixer + Real C++ DSP 4-Slot FX Stack)
     Tab 6: Replayer    (FMOD-Style Snapshots, RTPCs, Quantized Cues & Export API)
   ========================================================================== */
(function () {
    "use strict";

    function esc(s) {
        return String(s === undefined || s === null ? "" : s)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

    function createTabsController(opts) {
        var F = window.PhaseFormats;
        var E = window.PhaseTrackerEngine;
        var toast = opts.toast || function () {};
        var onJumpTab = opts.onJumpTab || function () {};
        var onJumpVoice = opts.onJumpVoice || function () {};
        var onModuleChanged = opts.onModuleChanged || function () {};

        var st = {
            instIdx: 0,
            zoneIdx: 0,
            phrIdx: 0,
            phrFilter: "all",
            phrView: "split", // "mml" | "tracker" | "graph" | "split"
            phrAudInst: 1,
            smpIdx: 0,
            cueQuant: "bar",
            codeLang: "js",
            auditionHandle: null,
            auditionTimer: null,
            busVuCtxs: [],
            repGraphCv: null,
            busHoldL: new Float32Array(8),
            busHoldR: new Float32Array(8)
        };

        var panes = opts.panes; // { instruments, phrases, samples, buses, replayer }

        function getSong() {
            var snap = E.getSnapshot();
            return F.upgradePhtrkV1ToV2(snap.song);
        }

        function stopAudition() {
            if (st.auditionTimer) {
                clearTimeout(st.auditionTimer);
                st.auditionTimer = null;
            }
            if (st.auditionHandle) {
                try { st.auditionHandle.stop(); } catch (e) {}
                st.auditionHandle = null;
            }
        }

        // =========================================================================
        // TAB 2: INSTRUMENTS (Voice Map Splits, Unison, Default Phrases, Bus)
        // =========================================================================
        function renderInstruments() {
            var host = panes.instruments;
            if (!host) return;
            var song = getSong();
            var insts = song.instruments || [];
            if (st.instIdx >= insts.length) st.instIdx = Math.max(0, insts.length - 1);
            var inst = insts[st.instIdx];
            if (!inst) return;
            if (!Array.isArray(inst.voiceMap) || !inst.voiceMap.length) {
                inst.voiceMap = [{ voiceId: (song.voices[0] && song.voices[0].id) || "v_01", sampleSlot: -1, keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 127, transpose: 0, detuneCents: 0, gain: 1, pan: 0, weight: 1 }];
            }
            if (st.zoneIdx >= inst.voiceMap.length) st.zoneIdx = 0;
            var zone = inst.voiceMap[st.zoneIdx];

            var listHtml = insts.map(function (it, idx) {
                var bCol = (F.BUS_PALETTE[it.defaultBus || 0] || F.BUS_PALETTE[0]).color;
                var hasPhr = it.defaultPhrases && Object.keys(it.defaultPhrases).some(function (k) { return !!it.defaultPhrases[k]; });
                return '<button class="pos-tr-rail-item' + (idx === st.instIdx ? ' is-active' : '') + '" data-ins-sel="' + idx + '">' +
                    '<span style="color:#ffb443;font-weight:700;">I' + String(idx + 1).padStart(2, "0") + '</span>' +
                    '<span class="pos-tr-rail-name" title="' + esc(it.name) + '">' + esc(it.name) + '</span>' +
                    (hasPhr ? '<span style="color:#b892ff;font-size:10px;" title="Has Default Phrases">♦</span>' : '') +
                    '<span class="pos-flow-dot" style="background:' + bCol + ';" title="Bus ' + (it.defaultBus || 0) + '"></span>' +
                    '<span class="pos-tr-rail-tag">' + (it.voiceMap ? it.voiceMap.length : 1) + 'V</span>' +
                '</button>';
            }).join("");

            var busOpts = (song.buses || F.BUS_PALETTE).map(function (b, idx) {
                return '<option value="' + idx + '"' + ((inst.defaultBus | 0) === idx ? ' selected' : '') + '>B' + idx + ': ' + esc(b.name) + '</option>';
            }).join("");

            var voiceOpts = (song.voices || []).map(function (v, idx) {
                return '<option value="' + esc(v.id) + '"' + (zone.voiceId === v.id ? ' selected' : '') + '>V' + String(idx + 1).padStart(2, "0") + ': ' + esc(v.name) + '</option>';
            }).join("");

            var splitModes = [
                ["single", "Single"], ["keyzone", "Keyzone Split"], ["velocity", "Velocity Split"],
                ["layer", "Multi-Layer"], ["round_robin", "Round-Robin"], ["random", "Weighted Rand"]
            ].map(function (m) {
                return '<option value="' + m[0] + '"' + (inst.splitMode === m[0] ? ' selected' : '') + '>' + m[1] + '</option>';
            }).join("");

            var phraseSlots = [
                ["note", "Melodic Trigger", "melodic"],
                ["arp", "Arpeggio / Chord", "macro"],
                ["vol", "Volume Macro", "macro"],
                ["pitch", "Pitch / Vibrato", "macro"],
                ["fb", "FM Feedback", "macro"],
                ["cutoff", "Filter Cutoff", "macro"],
                ["morph", "WT Morph Pos", "macro"],
                ["duty", "Duty / CZ PD", "macro"],
                ["pan", "Stereo Pan", "macro"]
            ];

            var phrRows = phraseSlots.map(function (ps) {
                var slotKey = ps[0], label = ps[1], reqKind = ps[2];
                var curId = (inst.defaultPhrases && inst.defaultPhrases[slotKey]) || "";
                var optsHtml = '<option value="">— None —</option>' + (song.phrases || []).filter(function (p) {
                    return reqKind === "melodic" ? p.kind === "melodic" : p.kind !== "melodic";
                }).map(function (p) {
                    return '<option value="' + esc(p.id) + '"' + (curId === p.id ? ' selected' : '') + '>' + esc(p.name) + ' (' + esc(p.target) + ')</option>';
                }).join("");
                return '<tr>' +
                    '<td style="color:#9ec0d8;white-space:nowrap;">' + esc(label) + '</td>' +
                    '<td><select class="pos-hw-inp" style="width:100%;" data-ins-phr="' + slotKey + '">' + optsHtml + '</select></td>' +
                    '<td style="width:52px;text-align:right;">' +
                        (curId ? '<button class="pos-btn-sm" data-ins-edit-phr="' + esc(curId) + '" title="Edit Phrase in Phrases Tab">✎</button>' : '<span style="color:#4d6070;">—</span>') +
                    '</td>' +
                '</tr>';
            }).join("");

            // Interactive 2-octave test keyboard (C3..B4 = MIDI 48..71)
            var kbdHtml = "";
            var noteNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
            for (var mn = 48; mn <= 71; mn++) {
                var pc = mn % 12;
                var blk = [1, 3, 6, 8, 10].indexOf(pc) >= 0;
                kbdHtml += '<div class="pos-mk-key' + (blk ? ' is-blk' : '') + '" data-ins-key="' + mn + '">' + (pc === 0 ? ("C" + (Math.floor(mn / 12) - 1)) : (blk ? "" : noteNames[pc])) + '</div>';
            }

            host.innerHTML =
                '<div class="pos-tr-split">' +
                    '<div class="pos-tr-rail">' +
                        '<div class="pos-tr-rail-hdr">' +
                            '<span>INSTRUMENTS (' + insts.length + ')</span>' +
                            '<span style="display:flex;gap:2px;">' +
                                '<button class="pos-btn-sm" id="ins-add" title="New Instrument">+</button>' +
                                '<button class="pos-btn-sm" id="ins-dup" title="Duplicate">Dup</button>' +
                            '</span>' +
                        '</div>' +
                        '<div class="pos-tr-rail-list">' + listHtml + '</div>' +
                        '<div style="padding:5px;border-top:1px solid #26313c;">' +
                            '<button class="pos-tr-voice-jump" id="ins-jump-voice" style="width:100%;">⚡ Edit Voice in PhaseEngine</button>' +
                        '</div>' +
                    '</div>' +
                    '<div class="pos-tr-detail">' +
                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-row" style="justify-content:space-between;">' +
                                '<div class="pos-hw-row" style="flex:1;min-width:0;">' +
                                    '<span style="color:#ffb443;font-weight:700;">I' + String(st.instIdx + 1).padStart(2, "0") + '</span>' +
                                    '<input class="pos-hw-inp" id="ins-name" style="width:165px;" value="' + esc(inst.name) + '">' +
                                    '<label class="pos-hw-lbl">Bus <select class="pos-hw-inp" id="ins-bus">' + busOpts + '</select></label>' +
                                    '<label class="pos-hw-lbl">Split <select class="pos-hw-inp" id="ins-split">' + splitModes + '</select></label>' +
                                    '<label class="pos-hw-lbl">Mode <select class="pos-hw-inp" id="ins-playmode">' +
                                        '<option value="poly"' + (inst.playMode === "poly" ? ' selected' : '') + '>Poly</option>' +
                                        '<option value="mono_retrig"' + (inst.playMode === "mono_retrig" ? ' selected' : '') + '>Mono Retrig</option>' +
                                        '<option value="mono_legato"' + (inst.playMode === "mono_legato" ? ' selected' : '') + '>Mono Legato</option>' +
                                    '</select></label>' +
                                '</div>' +
                                '<button class="pos-btn-sm is-active" id="ins-trig-phr" title="Audition Instrument with Default Phrases">▶ Audition</button>' +
                            '</div>' +
                            '<div class="pos-hw-row">' +
                                '<label class="pos-hw-lbl">Unison <select class="pos-hw-inp" id="ins-uni-v">' +
                                    [1, 2, 3, 4, 6].map(function (u) { return '<option value="' + u + '"' + ((inst.unison.voices | 0) === u ? ' selected' : '') + '>' + u + 'v</option>'; }).join("") +
                                '</select></label>' +
                                '<label class="pos-hw-lbl">Detune <input class="pos-hw-inp pos-mono-tab" id="ins-uni-det" type="number" min="0" max="60" style="width:44px;" value="' + (inst.unison.detuneCents | 0) + '">ct</label>' +
                                '<label class="pos-hw-lbl">Spread <input type="range" id="ins-uni-spr" min="0" max="100" value="' + Math.round((inst.unison.spread || 0.75) * 100) + '" style="width:68px;accent-color:#5cd6ff;"></label>' +
                                '<label class="pos-hw-lbl">Glide <input class="pos-hw-inp pos-mono-tab" id="ins-glide" type="number" min="0" max="2000" style="width:48px;" value="' + (inst.glideMs | 0) + '">ms</label>' +
                                '<label class="pos-hw-lbl">Gain <input type="range" id="ins-gain" min="10" max="150" value="' + Math.round((inst.defaultGain || 0.9) * 100) + '" style="width:62px;accent-color:#64e8a4;"></label>' +
                            '</div>' +
                        '</div>' +

                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-card-hdr">' +
                                '<span>Voice Map &amp; Keyzone Split Editor (' + inst.voiceMap.length + ' zone' + (inst.voiceMap.length > 1 ? 's' : '') + ') — Drag handles to adjust key split</span>' +
                                '<span style="display:flex;gap:4px;">' +
                                    '<button class="pos-btn-sm" id="ins-add-zone">+ Add Zone</button>' +
                                    (inst.voiceMap.length > 1 ? '<button class="pos-btn-sm is-danger" id="ins-del-zone">× Zone</button>' : '') +
                                '</span>' +
                            '</div>' +
                            '<canvas id="ins-vmap-cv" class="pos-hw-cv" height="96"></canvas>' +
                            '<div class="pos-hw-row">' +
                                '<span style="color:#ffb443;font-weight:700;">Z' + (st.zoneIdx + 1) + '</span>' +
                                '<label class="pos-hw-lbl">Voice <select class="pos-hw-inp" id="ins-z-voice">' + voiceOpts + '</select></label>' +
                                '<label class="pos-hw-lbl">Key <input class="pos-hw-inp pos-mono-tab" id="ins-z-klo" type="number" min="0" max="127" style="width:42px;" value="' + (zone.keyLow | 0) + '">–<input class="pos-hw-inp pos-mono-tab" id="ins-z-khi" type="number" min="0" max="127" style="width:42px;" value="' + (zone.keyHigh | 0) + '"></label>' +
                                '<label class="pos-hw-lbl">Vel <input class="pos-hw-inp pos-mono-tab" id="ins-z-vlo" type="number" min="0" max="127" style="width:40px;" value="' + (zone.velLow | 0) + '">–<input class="pos-hw-inp pos-mono-tab" id="ins-z-vhi" type="number" min="0" max="127" style="width:40px;" value="' + (zone.velHigh | 0) + '"></label>' +
                                '<label class="pos-hw-lbl">Tr <input class="pos-hw-inp pos-mono-tab" id="ins-z-tr" type="number" min="-48" max="48" style="width:40px;" value="' + (zone.transpose | 0) + '"></label>' +
                                '<label class="pos-hw-lbl">Pan <input class="pos-hw-inp pos-mono-tab" id="ins-z-pan" type="number" step="0.1" min="-1" max="1" style="width:44px;" value="' + (zone.pan || 0).toFixed(1) + '"></label>' +
                            '</div>' +
                        '</div>' +

                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-card-hdr"><span>Default Phrase / Macro Bindings (Reusable Phrase Bank)</span><span style="color:#b892ff;">Overridable per-note in Patterns</span></div>' +
                            '<table class="pos-phr-tbl"><tbody>' + phrRows + '</tbody></table>' +
                        '</div>' +

                        '<div class="pos-mini-kbd" id="ins-test-kbd">' + kbdHtml + '</div>' +
                    '</div>' +
                '</div>';

            // Wire Instrument rail
            host.querySelectorAll("[data-ins-sel]").forEach(function (b) {
                b.addEventListener("click", function () {
                    st.instIdx = parseInt(b.getAttribute("data-ins-sel"), 10) || 0;
                    st.zoneIdx = 0;
                    renderInstruments();
                });
            });
            host.querySelector("#ins-add").addEventListener("click", function () {
                var n = insts.length + 1;
                var v0 = song.voices[0] || F.createVoiceEntry(0);
                insts.push(F.createInstrumentEntry(n, v0.id, v0.preset, "Instrument " + n, 0));
                st.instIdx = insts.length - 1;
                st.zoneIdx = 0;
                E.syncV2Banks();
                onModuleChanged();
                renderInstruments();
            });
            host.querySelector("#ins-dup").addEventListener("click", function () {
                var copy = JSON.parse(JSON.stringify(inst));
                copy.idx = insts.length + 1;
                copy.id = "inst_" + String(copy.idx).padStart(2, "0");
                copy.name = inst.name + " Copy";
                insts.push(copy);
                st.instIdx = insts.length - 1;
                E.syncV2Banks();
                onModuleChanged();
                renderInstruments();
            });
            host.querySelector("#ins-jump-voice").addEventListener("click", function () {
                var vIdx = (song.voices || []).findIndex(function (v) { return v.id === zone.voiceId; });
                onJumpVoice(vIdx >= 0 ? vIdx : 0);
            });

            // Header edits
            host.querySelector("#ins-name").addEventListener("change", function (ev) {
                inst.name = ev.target.value || ("Inst " + (st.instIdx + 1));
                onModuleChanged();
                renderInstruments();
            });
            host.querySelector("#ins-bus").addEventListener("change", function (ev) {
                inst.defaultBus = clamp(parseInt(ev.target.value, 10) || 0, 0, 7);
                inst.color = (F.BUS_PALETTE[inst.defaultBus] || F.BUS_PALETTE[0]).color;
                E.syncV2Banks();
                onModuleChanged();
                renderInstruments();
            });
            host.querySelector("#ins-split").addEventListener("change", function (ev) {
                inst.splitMode = ev.target.value;
                onModuleChanged();
                renderInstruments();
            });
            host.querySelector("#ins-playmode").addEventListener("change", function (ev) {
                inst.playMode = ev.target.value;
                E.syncV2Banks();
            });
            host.querySelector("#ins-uni-v").addEventListener("change", function (ev) {
                inst.unison.voices = clamp(parseInt(ev.target.value, 10) || 1, 1, 6);
                E.syncV2Banks();
            });
            host.querySelector("#ins-uni-det").addEventListener("change", function (ev) {
                inst.unison.detuneCents = clamp(Number(ev.target.value) || 0, 0, 60);
                E.syncV2Banks();
            });
            host.querySelector("#ins-uni-spr").addEventListener("input", function (ev) {
                inst.unison.spread = clamp(Number(ev.target.value) / 100, 0, 1);
                E.syncV2Banks();
            });
            host.querySelector("#ins-glide").addEventListener("change", function (ev) {
                inst.glideMs = clamp(Number(ev.target.value) || 0, 0, 2000);
                E.syncV2Banks();
            });
            host.querySelector("#ins-gain").addEventListener("input", function (ev) {
                inst.defaultGain = clamp(Number(ev.target.value) / 100, 0.1, 1.5);
            });

            // Zone edits
            host.querySelector("#ins-add-zone").addEventListener("click", function () {
                if (inst.voiceMap.length >= 6) return;
                var nextV = song.voices[inst.voiceMap.length % song.voices.length] || song.voices[0];
                inst.voiceMap.push({ voiceId: nextV.id, sampleSlot: -1, keyLow: 48, keyHigh: 96, velLow: 0, velHigh: 127, transpose: 0, detuneCents: 0, gain: 0.9, pan: 0, weight: 1 });
                if (inst.splitMode === "single") inst.splitMode = "keyzone";
                st.zoneIdx = inst.voiceMap.length - 1;
                E.syncV2Banks();
                renderInstruments();
            });
            var delZ = host.querySelector("#ins-del-zone");
            if (delZ) {
                delZ.addEventListener("click", function () {
                    if (inst.voiceMap.length <= 1) return;
                    inst.voiceMap.splice(st.zoneIdx, 1);
                    st.zoneIdx = Math.max(0, st.zoneIdx - 1);
                    E.syncV2Banks();
                    renderInstruments();
                });
            }
            host.querySelector("#ins-z-voice").addEventListener("change", function (ev) {
                zone.voiceId = ev.target.value;
                var vObj = (song.voices || []).find(function (v) { return v.id === zone.voiceId; });
                if (vObj && st.zoneIdx === 0) inst.preset = vObj.preset;
                E.syncV2Banks();
                onModuleChanged();
                drawVoiceMapCanvas(host.querySelector("#ins-vmap-cv"), inst, song);
            });
            host.querySelector("#ins-z-klo").addEventListener("change", function (ev) { zone.keyLow = clamp(parseInt(ev.target.value, 10) || 0, 0, zone.keyHigh); drawVoiceMapCanvas(host.querySelector("#ins-vmap-cv"), inst, song); });
            host.querySelector("#ins-z-khi").addEventListener("change", function (ev) { zone.keyHigh = clamp(parseInt(ev.target.value, 10) || 127, zone.keyLow, 127); drawVoiceMapCanvas(host.querySelector("#ins-vmap-cv"), inst, song); });
            host.querySelector("#ins-z-vlo").addEventListener("change", function (ev) { zone.velLow = clamp(parseInt(ev.target.value, 10) || 0, 0, zone.velHigh); });
            host.querySelector("#ins-z-vhi").addEventListener("change", function (ev) { zone.velHigh = clamp(parseInt(ev.target.value, 10) || 127, zone.velLow, 127); });
            host.querySelector("#ins-z-tr").addEventListener("change", function (ev) { zone.transpose = clamp(parseInt(ev.target.value, 10) || 0, -48, 48); });
            host.querySelector("#ins-z-pan").addEventListener("change", function (ev) { zone.pan = clamp(Number(ev.target.value) || 0, -1, 1); });

            // Default Phrase bindings
            host.querySelectorAll("[data-ins-phr]").forEach(function (sel) {
                sel.addEventListener("change", function () {
                    var k = sel.getAttribute("data-ins-phr");
                    if (!inst.defaultPhrases) inst.defaultPhrases = {};
                    inst.defaultPhrases[k] = sel.value || null;
                    onModuleChanged();
                    renderInstruments();
                });
            });
            host.querySelectorAll("[data-ins-edit-phr]").forEach(function (btn) {
                btn.addEventListener("click", function () {
                    var pid = btn.getAttribute("data-ins-edit-phr");
                    var pi = (song.phrases || []).findIndex(function (p) { return p.id === pid; });
                    if (pi >= 0) st.phrIdx = pi;
                    onJumpTab("phrases");
                });
            });

            // Audition button & test keyboard
            host.querySelector("#ins-trig-phr").addEventListener("click", function () {
                stopAudition();
                st.auditionHandle = E.auditionInstrument(st.instIdx + 1, 60, 112, null);
                st.auditionTimer = setTimeout(stopAudition, 1200);
            });
            host.querySelectorAll("[data-ins-key]").forEach(function (kEl) {
                var midi = parseInt(kEl.getAttribute("data-ins-key"), 10);
                var down = function () {
                    kEl.classList.add("is-down");
                    stopAudition();
                    st.auditionHandle = E.auditionInstrument(st.instIdx + 1, midi, 112, null);
                };
                var up = function () {
                    kEl.classList.remove("is-down");
                    stopAudition();
                };
                kEl.addEventListener("pointerdown", down);
                kEl.addEventListener("pointerup", up);
                kEl.addEventListener("pointerleave", up);
            });

            // Interactive Voice Map Canvas (drag handles!)
            var cv = host.querySelector("#ins-vmap-cv");
            drawVoiceMapCanvas(cv, inst, song);
            wireVoiceMapDrag(cv, inst, song);
        }

        function drawVoiceMapCanvas(cv, inst, song) {
            if (!cv) return;
            var dpr = Math.min(2, window.devicePixelRatio || 1);
            var w = Math.max(280, cv.clientWidth || 520);
            var h = 96;
            cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
            var ctx = cv.getContext("2d");
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = "#0a0e13"; ctx.fillRect(0, 0, w, h);

            var loM = 24, hiM = 96, span = hiM - loM; // C1..C7
            var mToX = function (m) { return clamp((m - loM) / span, 0, 1) * w; };
            var colors = ["#ffb443", "#5cd6ff", "#64e8a4", "#b892ff", "#ff6b72", "#4de2d8"];

            // Piano strip (bottom 32px)
            var ky = h - 32;
            for (var m = loM; m < hiM; m++) {
                var x0 = mToX(m), x1 = mToX(m + 1);
                var pc = m % 12;
                var blk = [1, 3, 6, 8, 10].indexOf(pc) >= 0;
                ctx.fillStyle = blk ? "#10161e" : "#222c37";
                ctx.fillRect(x0, ky, Math.max(1, x1 - x0 - 0.5), 32);
                if (pc === 0) {
                    ctx.fillStyle = "#7c9ab0"; ctx.font = "700 8px monospace";
                    ctx.fillText("C" + (Math.floor(m / 12) - 1), x0 + 2, h - 4);
                }
            }

            // Zone bars (top 60px)
            var vmap = inst.voiceMap || [];
            var rowH = Math.min(18, Math.floor(56 / Math.max(1, vmap.length)));
            for (var zi = 0; zi < vmap.length; zi++) {
                var z = vmap[zi];
                var xA = mToX(z.keyLow);
                var xB = Math.max(xA + 10, mToX(z.keyHigh + 1));
                var yA = 4 + zi * (rowH + 2);
                var col = colors[zi % colors.length];
                ctx.fillStyle = zi === st.zoneIdx ? col : (col + "66");
                ctx.globalAlpha = zi === st.zoneIdx ? 0.34 : 0.22;
                ctx.fillRect(xA, yA, xB - xA, rowH);
                ctx.globalAlpha = 1;
                ctx.strokeStyle = col; ctx.lineWidth = zi === st.zoneIdx ? 1.5 : 1;
                ctx.strokeRect(xA + 0.5, yA + 0.5, xB - xA - 1, rowH - 1);
                // Left/Right drag handles
                ctx.fillStyle = col;
                ctx.fillRect(xA, yA, 4, rowH);
                ctx.fillRect(xB - 4, yA, 4, rowH);
                var vObj = (song.voices || []).find(function (v) { return v.id === z.voiceId; });
                ctx.fillStyle = "#eef6fc"; ctx.font = "700 9.5px monospace";
                ctx.fillText("Z" + (zi + 1) + " " + (vObj ? vObj.name : z.voiceId) + " [" + F.midiToTrackerNote(z.keyLow) + ".." + F.midiToTrackerNote(z.keyHigh) + "]", xA + 7, yA + rowH - 4);
            }
        }

        function wireVoiceMapDrag(cv, inst, song) {
            if (!cv) return;
            var drag = null;
            var loM = 24, hiM = 96, span = hiM - loM;
            cv.addEventListener("pointerdown", function (ev) {
                var rect = cv.getBoundingClientRect();
                var x = ev.clientX - rect.left, y = ev.clientY - rect.top;
                var vmap = inst.voiceMap || [];
                var rowH = Math.min(18, Math.floor(56 / Math.max(1, vmap.length)));
                var zi = clamp(Math.floor((y - 4) / (rowH + 2)), 0, vmap.length - 1);
                st.zoneIdx = zi;
                var z = vmap[zi];
                var xA = clamp((z.keyLow - loM) / span, 0, 1) * rect.width;
                var xB = clamp((z.keyHigh + 1 - loM) / span, 0, 1) * rect.width;
                var edge = Math.abs(x - xA) < 10 ? "lo" : (Math.abs(x - xB) < 10 ? "hi" : "move");
                drag = { zi: zi, edge: edge, startX: x, origLo: z.keyLow, origHi: z.keyHigh, w: rect.width };
                try { cv.setPointerCapture(ev.pointerId); } catch (_) {}
                drawVoiceMapCanvas(cv, inst, song);
            });
            cv.addEventListener("pointermove", function (ev) {
                if (!drag) return;
                var rect = cv.getBoundingClientRect();
                var dxM = Math.round(((ev.clientX - rect.left - drag.startX) / Math.max(1, drag.w)) * span);
                var z = inst.voiceMap[drag.zi];
                if (!z) return;
                if (drag.edge === "lo") z.keyLow = clamp(drag.origLo + dxM, 0, z.keyHigh);
                else if (drag.edge === "hi") z.keyHigh = clamp(drag.origHi + dxM, z.keyLow, 127);
                else {
                    var width = drag.origHi - drag.origLo;
                    var nl = clamp(drag.origLo + dxM, 0, 127 - width);
                    z.keyLow = nl; z.keyHigh = nl + width;
                }
                drawVoiceMapCanvas(cv, inst, song);
            });
            var endDrag = function () {
                if (!drag) return;
                drag = null;
                renderInstruments();
            };
            cv.addEventListener("pointerup", endDrag);
            cv.addEventListener("pointercancel", endDrag);
        }

        // =========================================================================
        // TAB 3: PHRASES (3-Way Live Sync: MML <-> Tracker <-> Piano Roll / Graph)
        // =========================================================================
        function renderPhrases() {
            var host = panes.phrases;
            if (!host) return;
            var song = getSong();
            var list = song.phrases || [];
            if (!list.length) {
                list.push(F.createPhrase({ idx: 1, name: "Default Arp", kind: "macro", target: "arp", mml: "0 4 7 | 12 7 4" }));
                E.syncV2Banks();
            }
            if (st.phrIdx >= list.length) st.phrIdx = 0;
            var phr = list[st.phrIdx];

            var railItems = list.map(function (p, idx) {
                if (st.phrFilter === "macro" && p.kind === "melodic") return "";
                if (st.phrFilter === "melodic" && p.kind !== "melodic") return "";
                var isMel = p.kind === "melodic";
                var tagCol = isMel ? "#5cd6ff" : "#b892ff";
                return '<button class="pos-tr-rail-item' + (idx === st.phrIdx ? ' is-active' : '') + '" data-phr-sel="' + idx + '">' +
                    '<span style="color:' + tagCol + ';font-weight:700;">' + (isMel ? 'P' : 'M') + String(idx + 1).padStart(2, "0") + '</span>' +
                    '<span class="pos-tr-rail-name" title="' + esc(p.name) + '">' + esc(p.name) + '</span>' +
                    '<span class="pos-tr-rail-tag">' + (isMel ? (p.lengthSteps + 'st') : ((p.steps ? p.steps.length : 0) + 'st')) + '</span>' +
                '</button>';
            }).join("");

            var targetOpts = Object.keys(F.MACRO_TARGETS).map(function (k) {
                return '<option value="' + k + '"' + (phr.target === k ? ' selected' : '') + '>' + F.MACRO_TARGETS[k].label + '</option>';
            }).join("");

            var instOpts = (song.instruments || []).map(function (ins, i) {
                return '<option value="' + (i + 1) + '"' + (st.phrAudInst === (i + 1) ? ' selected' : '') + '>I' + String(i + 1).padStart(2, "0") + ' ' + esc(ins.name) + '</option>';
            }).join("");

            var isMel = phr.kind === "melodic";
            var mmlCardHtml =
                '<div class="pos-hw-card" style="' + (st.phrView === "mml" || st.phrView === "split" ? '' : 'display:none;') + '">' +
                    '<div class="pos-hw-card-hdr">' +
                        '<span>MML Source (' + (isMel ? 'PMD Melodic MML' : 'BambooTracker / Furnace Macro MML') + ')</span>' +
                        '<span class="pos-mml-status is-ok" id="phr-mml-stat">✓ VALID · ' + (isMel ? (phr.events.length + ' notes') : (phr.steps.length + ' steps')) + '</span>' +
                    '</div>' +
                    '<textarea class="pos-mml-ta" id="phr-mml-ta" spellcheck="false">' + esc(phr.mml) + '</textarea>' +
                    '<div class="pos-hw-row">' +
                        (isMel
                            ? '<button class="pos-btn-sm" data-mml-ins="l1 o4 c e g > c < g e">Arp Maj</button>' +
                              '<button class="pos-btn-sm" data-mml-ins="l1 o4 c d+ g | a+ g d+ / c2">Min7 Loop</button>' +
                              '<button class="pos-btn-sm" data-mml-ins="l1 o4 c d e f g a b > c">Scale Up</button>'
                            : '<button class="pos-btn-sm" data-mml-ins="0 3 7 | 12 7 3 / 15 19">Min7 Arp</button>' +
                              '<button class="pos-btn-sm" data-mml-ins="64 56 48 36 28 | 24 / 16 8 0">Pluck Vol</button>' +
                              '<button class="pos-btn-sm" data-mml-ins="0..255:16 | 255..40:16">Ramp Sweep</button>' +
                              '<button class="pos-btn-sm" data-mml-ins="0:4 | 0 12 22 12 0 -12 -22 -12">Delayed Vib</button>') +
                    '</div>' +
                '</div>';

            var graphCardHtml =
                '<div class="pos-hw-card" style="' + (st.phrView === "graph" || st.phrView === "split" ? '' : 'display:none;') + '">' +
                    '<div class="pos-hw-card-hdr">' +
                        '<span>' + (isMel ? 'Piano Roll View (Click/Drag to add or move notes)' : 'Automation Bar Graph (Click/Drag to sculpt curve)') + '</span>' +
                        '<span style="color:#5cd6ff;">| Loop: ' + (phr.loopStart >= 0 ? phr.loopStart : 'Off') + ' · / Rel: ' + (phr.releaseStart >= 0 ? phr.releaseStart : 'Off') + '</span>' +
                    '</div>' +
                    '<canvas id="phr-graph-cv" class="pos-hw-cv" height="176"></canvas>' +
                '</div>';

            var trkRowsHtml = "";
            if (st.phrView === "tracker") {
                if (isMel) {
                    for (var sIdx = 0; sIdx < Math.max(8, phr.lengthSteps || 8); sIdx++) {
                        var evAt = (phr.events || []).find(function (e) { return e.step === sIdx; });
                        var nStr = evAt ? F.midiToTrackerNote(60 + evAt.note) : "---";
                        trkRowsHtml += '<tr>' +
                            '<td class="pos-mono-tab" style="color:#6e889c;">' + String(sIdx).padStart(2, "0") +
                            (phr.loopStart === sIdx ? ' <span style="color:#5cd6ff;">|L</span>' : '') +
                            (phr.releaseStart === sIdx ? ' <span style="color:#ff6b72;">/R</span>' : '') + '</td>' +
                            '<td style="color:#9ee3ff;font-weight:700;">' + nStr + '</td>' +
                            '<td>' + (evAt ? ('v' + (evAt.vel | 0)) : '..') + '</td>' +
                            '<td>' + (evAt ? ('len ' + evAt.dur) : '..') + '</td>' +
                            '<td><button class="pos-btn-sm" data-phr-set-loop="' + sIdx + '">|L</button> <button class="pos-btn-sm" data-phr-set-rel="' + sIdx + '">/R</button></td>' +
                        '</tr>';
                    }
                } else {
                    for (var mIdx = 0; mIdx < (phr.steps || []).length; mIdx++) {
                        var sv = phr.steps[mIdx].v;
                        trkRowsHtml += '<tr>' +
                            '<td class="pos-mono-tab" style="color:#6e889c;">' + String(mIdx).padStart(2, "0") +
                            (phr.loopStart === mIdx ? ' <span style="color:#5cd6ff;">|L</span>' : '') +
                            (phr.releaseStart === mIdx ? ' <span style="color:#ff6b72;">/R</span>' : '') + '</td>' +
                            '<td><input class="pos-hw-inp pos-mono-tab" type="number" style="width:68px;" data-phr-step-v="' + mIdx + '" value="' + sv + '"></td>' +
                            '<td><button class="pos-btn-sm" data-phr-set-loop="' + mIdx + '">|L</button> <button class="pos-btn-sm" data-phr-set-rel="' + mIdx + '">/R</button></td>' +
                        '</tr>';
                    }
                }
            }
            var trackerCardHtml =
                '<div class="pos-hw-card" style="' + (st.phrView === "tracker" ? 'flex:1;min-height:0;overflow-y:auto;' : 'display:none;') + '">' +
                    '<div class="pos-hw-card-hdr"><span>Tracker Mini-Pattern View (1:1 synced with MML &amp; Graph)</span></div>' +
                    '<table class="pos-phr-tbl"><thead><tr><th>Step</th><th>' + (isMel ? 'Note' : 'Value') + '</th>' + (isMel ? '<th>Vel</th><th>Dur</th>' : '') + '<th>Markers</th></tr></thead><tbody>' + trkRowsHtml + '</tbody></table>' +
                '</div>';

            host.innerHTML =
                '<div class="pos-tr-split">' +
                    '<div class="pos-tr-rail">' +
                        '<div class="pos-tr-rail-hdr">' +
                            '<span>PHRASES (' + list.length + ')</span>' +
                            '<span style="display:flex;gap:2px;">' +
                                '<button class="pos-btn-sm" id="phr-add-mac" title="New Macro Phrase">+M</button>' +
                                '<button class="pos-btn-sm" id="phr-add-mel" title="New Melodic Phrase">+P</button>' +
                            '</span>' +
                        '</div>' +
                        '<div style="display:flex;gap:2px;padding:3px 5px;border-bottom:1px solid #222d37;">' +
                            '<button class="pos-btn-sm' + (st.phrFilter === "all" ? ' is-active' : '') + '" data-phr-flt="all" style="flex:1;">All</button>' +
                            '<button class="pos-btn-sm' + (st.phrFilter === "macro" ? ' is-active' : '') + '" data-phr-flt="macro" style="flex:1;">Macro</button>' +
                            '<button class="pos-btn-sm' + (st.phrFilter === "melodic" ? ' is-active' : '') + '" data-phr-flt="melodic" style="flex:1;">Melodic</button>' +
                        '</div>' +
                        '<div class="pos-tr-rail-list">' + railItems + '</div>' +
                    '</div>' +
                    '<div class="pos-tr-detail">' +
                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-row" style="justify-content:space-between;">' +
                                '<div class="pos-hw-row">' +
                                    '<input class="pos-hw-inp" id="phr-name" style="width:148px;" value="' + esc(phr.name) + '">' +
                                    '<select class="pos-hw-inp" id="phr-kind">' +
                                        '<option value="macro"' + (!isMel ? ' selected' : '') + '>Macro Automation</option>' +
                                        '<option value="melodic"' + (isMel ? ' selected' : '') + '>Melodic Phrase</option>' +
                                    '</select>' +
                                    (!isMel ? '<label class="pos-hw-lbl">Target <select class="pos-hw-inp" id="phr-target">' + targetOpts + '</select></label>' : '') +
                                    '<label class="pos-hw-lbl">Div <input class="pos-hw-inp pos-mono-tab" id="phr-div" type="number" min="1" max="16" style="width:36px;" value="' + (phr.clockDiv || 1) + '"></label>' +
                                '</div>' +
                                '<div class="pos-hw-row">' +
                                    '<select class="pos-hw-inp" id="phr-aud-inst" style="max-width:128px;">' + instOpts + '</select>' +
                                    '<button class="pos-btn-sm is-active" id="phr-aud-go">▶ Audition</button>' +
                                '</div>' +
                            '</div>' +
                            '<div class="pos-hw-row" style="justify-content:space-between;">' +
                                '<div class="pos-hw-row">' +
                                    '<button class="pos-btn-sm' + (st.phrView === "split" ? ' is-active' : '') + '" data-phr-view="split">Split (MML + Visual)</button>' +
                                    '<button class="pos-btn-sm' + (st.phrView === "mml" ? ' is-active' : '') + '" data-phr-view="mml">MML</button>' +
                                    '<button class="pos-btn-sm' + (st.phrView === "tracker" ? ' is-active' : '') + '" data-phr-view="tracker">Tracker</button>' +
                                    '<button class="pos-btn-sm' + (st.phrView === "graph" ? ' is-active' : '') + '" data-phr-view="graph">' + (isMel ? 'Piano Roll' : 'Bar Graph') + '</button>' +
                                '</div>' +
                                '<div class="pos-hw-row">' +
                                    '<label class="pos-hw-lbl">|Loop <input class="pos-hw-inp pos-mono-tab" id="phr-loop" type="number" min="-1" max="127" style="width:40px;" value="' + (phr.loopStart !== undefined ? phr.loopStart : -1) + '"></label>' +
                                    '<label class="pos-hw-lbl">/Rel <input class="pos-hw-inp pos-mono-tab" id="phr-rel" type="number" min="-1" max="127" style="width:40px;" value="' + (phr.releaseStart !== undefined ? phr.releaseStart : -1) + '"></label>' +
                                '</div>' +
                            '</div>' +
                        '</div>' +
                        mmlCardHtml +
                        graphCardHtml +
                        trackerCardHtml +
                    '</div>' +
                '</div>';

            // Wire rail & controls
            host.querySelectorAll("[data-phr-sel]").forEach(function (b) {
                b.addEventListener("click", function () { st.phrIdx = parseInt(b.getAttribute("data-phr-sel"), 10) || 0; renderPhrases(); });
            });
            host.querySelectorAll("[data-phr-flt]").forEach(function (b) {
                b.addEventListener("click", function () { st.phrFilter = b.getAttribute("data-phr-flt"); renderPhrases(); });
            });
            host.querySelectorAll("[data-phr-view]").forEach(function (b) {
                b.addEventListener("click", function () { st.phrView = b.getAttribute("data-phr-view"); renderPhrases(); });
            });
            host.querySelector("#phr-add-mac").addEventListener("click", function () {
                list.push(F.createPhrase({ idx: list.length + 1, name: "Macro " + (list.length + 1), kind: "macro", target: "arp", mml: "0 4 7 | 12 7 4" }));
                st.phrIdx = list.length - 1;
                E.syncV2Banks(); onModuleChanged(); renderPhrases();
            });
            host.querySelector("#phr-add-mel").addEventListener("click", function () {
                list.push(F.createPhrase({ idx: list.length + 1, name: "Phrase " + (list.length + 1), kind: "melodic", mml: "l1 o4 c e g > c < g e" }));
                st.phrIdx = list.length - 1;
                E.syncV2Banks(); onModuleChanged(); renderPhrases();
            });
            host.querySelector("#phr-name").addEventListener("change", function (ev) { phr.name = ev.target.value || "Phrase"; onModuleChanged(); renderPhrases(); });
            host.querySelector("#phr-kind").addEventListener("change", function (ev) {
                phr.kind = ev.target.value;
                if (phr.kind === "melodic") {
                    phr.target = "note";
                    phr.mml = "l1 o4 c e g > c < g e";
                    var mp = F.parseMelodicMml(phr.mml);
                    phr.events = mp.events; phr.lengthSteps = mp.lengthSteps; phr.loopStart = mp.loopStart; phr.releaseStart = mp.releaseStart;
                } else {
                    phr.target = "arp";
                    phr.mml = "0 4 7 | 12 7 4";
                    var cp = F.parseMacroMml(phr.mml, phr.target, phr.mode);
                    phr.steps = cp.steps; phr.lengthSteps = cp.steps.length; phr.loopStart = cp.loopStart; phr.releaseStart = cp.releaseStart;
                }
                E.syncV2Banks(); renderPhrases();
            });
            var tgtSel = host.querySelector("#phr-target");
            if (tgtSel) {
                tgtSel.addEventListener("change", function (ev) {
                    phr.target = ev.target.value;
                    var cp = F.parseMacroMml(phr.mml, phr.target, phr.mode);
                    if (cp.ok) { phr.steps = cp.steps; phr.loopStart = cp.loopStart; phr.releaseStart = cp.releaseStart; }
                    renderPhrases();
                });
            }
            host.querySelector("#phr-div").addEventListener("change", function (ev) { phr.clockDiv = clamp(parseInt(ev.target.value, 10) || 1, 1, 16); });
            host.querySelector("#phr-loop").addEventListener("change", function (ev) {
                phr.loopStart = parseInt(ev.target.value, 10);
                phr.mml = phr.kind === "melodic" ? F.serializeMelodicMml(phr) : F.serializeMacroMml(phr);
                renderPhrases();
            });
            host.querySelector("#phr-rel").addEventListener("change", function (ev) {
                phr.releaseStart = parseInt(ev.target.value, 10);
                phr.mml = phr.kind === "melodic" ? F.serializeMelodicMml(phr) : F.serializeMacroMml(phr);
                renderPhrases();
            });
            host.querySelector("#phr-aud-inst").addEventListener("change", function (ev) { st.phrAudInst = parseInt(ev.target.value, 10) || 1; });
            host.querySelector("#phr-aud-go").addEventListener("click", function () {
                stopAudition();
                st.auditionHandle = E.auditionInstrument(st.phrAudInst, 60, 114, phr.id);
                st.auditionTimer = setTimeout(stopAudition, 1500);
            });

            // Live MML text parsing -> instant Graph sync!
            var ta = host.querySelector("#phr-mml-ta");
            var stat = host.querySelector("#phr-mml-stat");
            var cv = host.querySelector("#phr-graph-cv");
            if (ta) {
                var parseTimer = null;
                var applyMmlText = function () {
                    var txt = ta.value;
                    var res = phr.kind === "melodic" ? F.parseMelodicMml(txt) : F.parseMacroMml(txt, phr.target, phr.mode);
                    if (res.ok) {
                        phr.mml = txt;
                        if (phr.kind === "melodic") {
                            phr.events = res.events; phr.lengthSteps = res.lengthSteps;
                        } else {
                            phr.steps = res.steps; phr.lengthSteps = res.steps.length;
                        }
                        phr.loopStart = res.loopStart;
                        phr.releaseStart = res.releaseStart;
                        if (stat) { stat.className = "pos-mml-status is-ok"; stat.textContent = "✓ VALID · " + (phr.kind === "melodic" ? (phr.events.length + " notes") : (phr.steps.length + " steps")); }
                        drawPhraseCanvas(cv, phr);
                    } else if (stat) {
                        stat.className = "pos-mml-status is-err"; stat.textContent = "✗ " + res.error;
                    }
                };
                ta.addEventListener("input", function () {
                    if (parseTimer) clearTimeout(parseTimer);
                    parseTimer = setTimeout(applyMmlText, 70);
                });
                ta.addEventListener("blur", function () {
                    if (ta.value !== phr.mml) applyMmlText();
                });
            }
            host.querySelectorAll("[data-mml-ins]").forEach(function (b) {
                b.addEventListener("click", function () {
                    if (ta) { ta.value = b.getAttribute("data-mml-ins"); ta.dispatchEvent(new Event("blur")); }
                });
            });

            // Tracker mini-pattern inline edits
            host.querySelectorAll("[data-phr-step-v]").forEach(function (inp) {
                inp.addEventListener("change", function () {
                    var idx = parseInt(inp.getAttribute("data-phr-step-v"), 10);
                    if (phr.steps && phr.steps[idx]) {
                        phr.steps[idx].v = parseInt(inp.value, 10) || 0;
                        phr.mml = F.serializeMacroMml(phr);
                    }
                });
            });
            host.querySelectorAll("[data-phr-set-loop]").forEach(function (b) {
                b.addEventListener("click", function () {
                    phr.loopStart = parseInt(b.getAttribute("data-phr-set-loop"), 10);
                    phr.mml = phr.kind === "melodic" ? F.serializeMelodicMml(phr) : F.serializeMacroMml(phr);
                    renderPhrases();
                });
            });
            host.querySelectorAll("[data-phr-set-rel]").forEach(function (b) {
                b.addEventListener("click", function () {
                    phr.releaseStart = parseInt(b.getAttribute("data-phr-set-rel"), 10);
                    phr.mml = phr.kind === "melodic" ? F.serializeMelodicMml(phr) : F.serializeMacroMml(phr);
                    renderPhrases();
                });
            });

            if (cv && (st.phrView === "graph" || st.phrView === "split")) {
                drawPhraseCanvas(cv, phr);
                wirePhraseCanvasEdit(cv, phr, ta, stat);
            }
        }

        function drawPhraseCanvas(cv, phr) {
            if (!cv) return;
            var dpr = Math.min(2, window.devicePixelRatio || 1);
            var w = Math.max(260, cv.clientWidth || 540);
            var h = 176;
            cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
            var ctx = cv.getContext("2d");
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = "#0a0e13"; ctx.fillRect(0, 0, w, h);

            if (phr.kind === "melodic") {
                var nSteps = Math.max(8, phr.lengthSteps || 8);
                var leftPad = 34;
                var gw = w - leftPad;
                var sw = gw / nSteps;
                var loN = -12, hiN = 24, nRange = hiN - loN;
                var rowH = (h - 18) / nRange;
                // Pitch rows
                for (var p = loN; p < hiN; p++) {
                    var y = 14 + (hiN - 1 - p) * rowH;
                    var pc = ((p % 12) + 12) % 12;
                    ctx.fillStyle = [1, 3, 6, 8, 10].indexOf(pc) >= 0 ? "#0e1319" : "#141b22";
                    ctx.fillRect(leftPad, y, gw, Math.max(1, rowH - 0.5));
                    if (pc === 0) {
                        ctx.fillStyle = "#6e8da3"; ctx.font = "700 8.5px monospace";
                        ctx.fillText(F.midiToTrackerNote(60 + p), 3, y + rowH);
                    }
                }
                // Step grid
                for (var s = 0; s <= nSteps; s++) {
                    var gx = Math.floor(leftPad + s * sw) + 0.5;
                    ctx.strokeStyle = (s % 4 === 0) ? "#2b3846" : "#1a232d";
                    ctx.beginPath(); ctx.moveTo(gx, 14); ctx.lineTo(gx, h); ctx.stroke();
                }
                // Loop & Release vertical lines
                if (phr.loopStart >= 0) {
                    var lx = leftPad + phr.loopStart * sw;
                    ctx.strokeStyle = "#5cd6ff"; ctx.lineWidth = 2;
                    ctx.beginPath(); ctx.moveTo(lx, 0); ctx.lineTo(lx, h); ctx.stroke();
                    ctx.fillStyle = "#5cd6ff"; ctx.font = "700 9px monospace"; ctx.fillText("|LOOP", lx + 3, 10);
                }
                if (phr.releaseStart >= 0) {
                    var rx = leftPad + phr.releaseStart * sw;
                    ctx.strokeStyle = "#ff6b72"; ctx.lineWidth = 2;
                    ctx.beginPath(); ctx.moveTo(rx, 0); ctx.lineTo(rx, h); ctx.stroke();
                    ctx.fillStyle = "#ff6b72"; ctx.font = "700 9px monospace"; ctx.fillText("/REL", rx + 3, 10);
                }
                ctx.lineWidth = 1;
                // Notes
                (phr.events || []).forEach(function (ev) {
                    var nx = leftPad + ev.step * sw + 1;
                    var nw = Math.max(6, ev.dur * sw - 2);
                    var ny = 14 + (hiN - 1 - clamp(ev.note, loN, hiN - 1)) * rowH;
                    ctx.fillStyle = "#5cd6ff";
                    ctx.fillRect(nx, ny, nw, Math.max(4, rowH));
                    ctx.strokeStyle = "#d9f5ff"; ctx.strokeRect(nx + 0.5, ny + 0.5, nw - 1, Math.max(3, rowH - 1));
                });
            } else {
                var info = F.MACRO_TARGETS[phr.target] || F.MACRO_TARGETS.vol;
                var steps = phr.steps || [];
                var cnt = Math.max(1, steps.length);
                var padL = 36, padT = 16, padB = 16;
                var plotW = w - padL - 6, plotH = h - padT - padB;
                var bw = plotW / cnt;
                var zeroY = info.bipolar ? (padT + plotH * (info.max / (info.max - info.min))) : (padT + plotH);

                // Zero / reference line
                ctx.strokeStyle = "#2b3947"; ctx.beginPath();
                ctx.moveTo(padL, Math.floor(zeroY) + 0.5); ctx.lineTo(w - 4, Math.floor(zeroY) + 0.5); ctx.stroke();
                ctx.fillStyle = "#7a95aa"; ctx.font = "700 8.5px monospace";
                ctx.fillText(String(info.max), 3, padT + 7);
                ctx.fillText(String(info.min), 3, padT + plotH);

                for (var i = 0; i < steps.length; i++) {
                    var v = steps[i].v;
                    var norm = (v - info.min) / Math.max(1, info.max - info.min);
                    var yVal = padT + (1 - norm) * plotH;
                    var bx = padL + i * bw + 1;
                    var barW = Math.max(3, bw - 2);
                    ctx.fillStyle = (phr.releaseStart >= 0 && i >= phr.releaseStart) ? "#ff6b72" : ((phr.loopStart >= 0 && i >= phr.loopStart) ? "#5cd6ff" : "#b892ff");
                    var yTop = Math.min(zeroY, yVal);
                    var bH = Math.max(2, Math.abs(zeroY - yVal));
                    ctx.fillRect(bx, yTop, barW, bH);
                    if (bw >= 18) {
                        ctx.fillStyle = "#d8e9f6"; ctx.font = "700 8.5px monospace";
                        ctx.fillText(String(v), bx + 2, h - 4);
                    }
                }
                if (phr.loopStart >= 0) {
                    var lx2 = padL + phr.loopStart * bw;
                    ctx.strokeStyle = "#5cd6ff"; ctx.lineWidth = 2;
                    ctx.beginPath(); ctx.moveTo(lx2, 0); ctx.lineTo(lx2, h); ctx.stroke();
                    ctx.fillStyle = "#5cd6ff"; ctx.font = "700 9px monospace"; ctx.fillText("|LOOP", lx2 + 3, 10);
                }
                if (phr.releaseStart >= 0) {
                    var rx2 = padL + phr.releaseStart * bw;
                    ctx.strokeStyle = "#ff6b72"; ctx.lineWidth = 2;
                    ctx.beginPath(); ctx.moveTo(rx2, 0); ctx.lineTo(rx2, h); ctx.stroke();
                    ctx.fillStyle = "#ff6b72"; ctx.font = "700 9px monospace"; ctx.fillText("/REL", rx2 + 3, 10);
                }
            }
        }

        function wirePhraseCanvasEdit(cv, phr, ta, stat) {
            if (!cv) return;
            var painting = false;
            var applyPt = function (ev) {
                var rect = cv.getBoundingClientRect();
                var x = ev.clientX - rect.left, y = ev.clientY - rect.top;
                if (phr.kind === "melodic") {
                    var nSteps = Math.max(8, phr.lengthSteps || 8);
                    var leftPad = 34, gw = rect.width - leftPad;
                    var step = clamp(Math.floor((x - leftPad) / (gw / nSteps)), 0, nSteps - 1);
                    var loN = -12, hiN = 24, nRange = hiN - loN;
                    var note = clamp(hiN - 1 - Math.floor(((y - 14) / (rect.height - 18)) * nRange), loN, hiN - 1);
                    var existing = (phr.events || []).find(function (e) { return e.step === step; });
                    if (existing) existing.note = note;
                    else phr.events.push({ step: step, note: note, dur: 1, vel: 56, gate: 0.875, tie: false, params: null });
                    phr.events.sort(function (a, b) { return a.step - b.step; });
                    phr.mml = F.serializeMelodicMml(phr);
                } else {
                    if (!phr.steps || !phr.steps.length) return;
                    var info = F.MACRO_TARGETS[phr.target] || F.MACRO_TARGETS.vol;
                    var padL = 36, padT = 16, padB = 16;
                    var plotW = rect.width - padL - 6, plotH = rect.height - padT - padB;
                    var idx = clamp(Math.floor(((x - padL) / Math.max(1, plotW)) * phr.steps.length), 0, phr.steps.length - 1);
                    var norm = clamp(1 - (y - padT) / Math.max(1, plotH), 0, 1);
                    phr.steps[idx].v = Math.round(info.min + norm * (info.max - info.min));
                    phr.mml = F.serializeMacroMml(phr);
                }
                if (ta) ta.value = phr.mml;
                if (stat) { stat.className = "pos-mml-status is-ok"; stat.textContent = "✓ SYNCED FROM CANVAS"; }
                drawPhraseCanvas(cv, phr);
            };
            cv.addEventListener("pointerdown", function (ev) {
                painting = true;
                try { cv.setPointerCapture(ev.pointerId); } catch (_) {}
                applyPt(ev);
            });
            cv.addEventListener("pointermove", function (ev) { if (painting) applyPt(ev); });
            var stopPaint = function () { painting = false; };
            cv.addEventListener("pointerup", stopPaint);
            cv.addEventListener("pointercancel", stopPaint);
        }

        // =========================================================================
        // TAB 4: GLOBAL SHARED SAMPLE BANK
        // =========================================================================
        function ensureSampleFloat(sm) {
            if (!sm) return null;
            if (!sm.pcmFloat && sm.recipe) sm.pcmFloat = F.synthesizeSampleRecipe(sm.recipe, sm.sampleRate || 48000);
            return sm.pcmFloat || null;
        }

        function auditionSampleFloat(f32, sr) {
            if (!f32 || !f32.length || !window.PhaseOSAudio) return;
            var g = window.PhaseOSAudio.getAudioGraph();
            if (!g || !g.ctx) return;
            var buf = g.ctx.createBuffer(1, f32.length, sr || 48000);
            buf.getChannelData(0).set(f32);
            var src = g.ctx.createBufferSource();
            src.buffer = buf;
            src.connect(g.masterGain || g.ctx.destination);
            src.start();
        }

        function importWavSample(info) {
            var song = getSong();
            var idx = song.samples.length;
            song.samples.push({
                id: "smp_" + String(idx + 1).padStart(2, "0"),
                slot: idx % 64,
                name: info.name || ("Sample " + (idx + 1)),
                sampleRate: info.sampleRate || 48000,
                rootNote: 60, fineTuneCents: 0, loopMode: 0, loopStart: 0, loopEnd: 0,
                pcmFloat: info.samples
            });
            st.smpIdx = idx;
            E.syncSamples();
            renderSamples();
        }

        function renderSamples() {
            var host = panes.samples;
            if (!host) return;
            var song = getSong();
            var smps = song.samples || [];
            if (st.smpIdx >= smps.length) st.smpIdx = Math.max(0, smps.length - 1);
            var sm = smps[st.smpIdx] || null;
            var f32 = ensureSampleFloat(sm);

            var railHtml = smps.length ? smps.map(function (s, idx) {
                var arr = ensureSampleFloat(s);
                var dur = arr ? (arr.length / (s.sampleRate || 48000)).toFixed(2) + "s" : "0s";
                return '<button class="pos-tr-rail-item' + (idx === st.smpIdx ? ' is-active' : '') + '" data-smp-sel="' + idx + '">' +
                    '<span style="color:#64e8a4;font-weight:700;">S' + String(idx + 1).padStart(2, "0") + '</span>' +
                    '<span class="pos-tr-rail-name">' + esc(s.name) + '</span>' +
                    '<span class="pos-tr-rail-tag">' + dur + '</span>' +
                '</button>';
            }).join("") : '<div style="padding:10px;font-size:10px;color:#6f8698;">Drop any .WAV onto PhaseTracker or generate procedural FM percussion below!</div>';

            host.innerHTML =
                '<div class="pos-tr-split">' +
                    '<div class="pos-tr-rail">' +
                        '<div class="pos-tr-rail-hdr"><span>SAMPLE BANK (' + smps.length + '/64)</span><button class="pos-btn-sm" id="smp-load-wav">📂 WAV</button></div>' +
                        '<div class="pos-tr-rail-list">' + railHtml + '</div>' +
                        '<div style="padding:5px;border-top:1px solid #26313c;display:grid;grid-template-columns:1fr 1fr;gap:3px;">' +
                            '<button class="pos-btn-sm" data-smp-gen="fm_kick">+ Kick</button>' +
                            '<button class="pos-btn-sm" data-smp-gen="fm_snare">+ Snare</button>' +
                            '<button class="pos-btn-sm" data-smp-gen="fm_hat">+ Hat</button>' +
                            '<button class="pos-btn-sm" data-smp-gen="orch_hit">+ Hit</button>' +
                        '</div>' +
                    '</div>' +
                    '<div class="pos-tr-detail">' +
                        (sm ? (
                            '<div class="pos-hw-card">' +
                                '<div class="pos-hw-row" style="justify-content:space-between;">' +
                                    '<div class="pos-hw-row">' +
                                        '<span style="color:#64e8a4;font-weight:700;">S' + String(st.smpIdx + 1).padStart(2, "0") + ' · PCM Slot ' + (sm.slot | 0) + '</span>' +
                                        '<input class="pos-hw-inp" id="smp-name" style="width:160px;" value="' + esc(sm.name) + '">' +
                                        '<span class="pos-mono-tab" style="color:#8da8bc;font-size:10px;">' + (f32 ? f32.length : 0) + ' smp · ' + (sm.sampleRate || 48000) + ' Hz</span>' +
                                    '</div>' +
                                    '<button class="pos-btn-sm is-active" id="smp-play">▶ Audition</button>' +
                                '</div>' +
                            '</div>' +
                            '<div class="pos-hw-card">' +
                                '<div class="pos-hw-card-hdr"><span>Waveform Inspector (Drag &amp; drop .WAV anywhere on PhaseTracker)</span></div>' +
                                '<canvas id="smp-wave-cv" class="pos-hw-cv" height="168"></canvas>' +
                                '<div class="pos-hw-row">' +
                                    '<button class="pos-btn-sm" id="smp-norm">Normalize</button>' +
                                    '<button class="pos-btn-sm" id="smp-rev">Reverse</button>' +
                                    '<button class="pos-btn-sm" id="smp-sync-pcm">→ Sync PhaseEngine PCM</button>' +
                                    '<button class="pos-btn-sm" id="smp-to-wf">≋ Slice in WaveForge</button>' +
                                    '<button class="pos-btn-sm is-danger" id="smp-del" style="margin-left:auto;">× Delete</button>' +
                                '</div>' +
                            '</div>'
                        ) : '<div class="pos-hw-card" style="padding:18px;text-align:center;color:#7e97aa;">No sample selected. Generate an FM sample on the left or drop a .WAV file!</div>') +
                    '</div>' +
                '</div>';

            host.querySelectorAll("[data-smp-sel]").forEach(function (b) {
                b.addEventListener("click", function () { st.smpIdx = parseInt(b.getAttribute("data-smp-sel"), 10) || 0; renderSamples(); });
            });
            host.querySelectorAll("[data-smp-gen]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var kind = b.getAttribute("data-smp-gen");
                    var names = { fm_kick: "909 FM Kick", fm_snare: "CPS1 FM Snare", fm_hat: "Metal FM Hat", orch_hit: "FM Orch Hit" };
                    var idx = smps.length;
                    smps.push({ id: "smp_" + (idx + 1), slot: idx % 64, name: names[kind] || kind, sampleRate: 48000, rootNote: 60, recipe: { kind: kind, durSec: kind === "fm_hat" ? 0.12 : 0.28 } });
                    st.smpIdx = idx;
                    E.syncSamples();
                    renderSamples();
                    toast("Generated " + names[kind] + " -> PCM Slot " + (idx % 64));
                });
            });
            host.querySelector("#smp-load-wav").addEventListener("click", function () {
                var inp = document.createElement("input");
                inp.type = "file"; inp.accept = ".wav,.ogg,.mp3";
                inp.onchange = function () {
                    var file = inp.files && inp.files[0];
                    if (!file) return;
                    file.arrayBuffer().then(function (ab) {
                        var audio = window.PhaseOSAudio;
                        if (audio && audio.ensureAudioContext) audio.ensureAudioContext();
                        var g = audio && audio.getAudioGraph ? audio.getAudioGraph() : null;
                        if (!g || !g.ctx) { toast("Audio engine not ready yet — click once and retry", "warn"); return; }
                        g.ctx.decodeAudioData(ab.slice(0)).then(function (dec) {
                            importWavSample({ name: file.name.replace(/\.\w+$/, ""), samples: new Float32Array(dec.getChannelData(0)), sampleRate: dec.sampleRate || 48000 });
                            toast("Imported " + file.name + " into Global Sample Bank!");
                        }).catch(function (err) {
                            toast("Could not decode audio: " + (err && err.message ? err.message : "unsupported format"), "warn");
                        });
                    });
                };
                inp.click();
            });

            if (sm) {
                var wcv = host.querySelector("#smp-wave-cv");
                drawSampleWave(wcv, f32);
                host.querySelector("#smp-name").addEventListener("change", function (ev) { sm.name = ev.target.value || "Sample"; renderSamples(); });
                host.querySelector("#smp-play").addEventListener("click", function () { auditionSampleFloat(f32, sm.sampleRate); });
                host.querySelector("#smp-norm").addEventListener("click", function () {
                    if (!f32) return;
                    var pk = 0.001;
                    for (var i = 0; i < f32.length; i++) if (Math.abs(f32[i]) > pk) pk = Math.abs(f32[i]);
                    for (var j = 0; j < f32.length; j++) f32[j] = clamp(f32[j] / pk * 0.96, -1, 1);
                    E.syncSamples(); drawSampleWave(wcv, f32); toast("Normalized " + sm.name);
                });
                host.querySelector("#smp-rev").addEventListener("click", function () {
                    if (!f32) return;
                    f32.reverse(); E.syncSamples(); drawSampleWave(wcv, f32); toast("Reversed " + sm.name);
                });
                host.querySelector("#smp-sync-pcm").addEventListener("click", function () {
                    E.syncSamples(); toast("Synced Global Sample Bank -> PhaseEngine PCM DSP!");
                });
                host.querySelector("#smp-to-wf").addEventListener("click", function () {
                    if (!f32) return;
                    if (window.PhaseOS && window.PhaseOS.openApp) window.PhaseOS.openApp("waveforge");
                    if (window.PhaseWaveForge && window.PhaseWaveForge.sliceFloat32) {
                        window.PhaseWaveForge.sliceFloat32(f32, sm.name);
                    }
                });
                host.querySelector("#smp-del").addEventListener("click", function () {
                    smps.splice(st.smpIdx, 1);
                    st.smpIdx = Math.max(0, st.smpIdx - 1);
                    renderSamples();
                });
            }
        }

        function drawSampleWave(cv, f32) {
            if (!cv) return;
            var dpr = Math.min(2, window.devicePixelRatio || 1);
            var w = Math.max(260, cv.clientWidth || 540), h = 168;
            cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
            var ctx = cv.getContext("2d");
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = "#0a0e13"; ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = "#22303d"; ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
            if (!f32 || !f32.length) return;
            var step = Math.max(1, Math.floor(f32.length / w));
            ctx.fillStyle = "rgba(100, 232, 164, 0.32)";
            ctx.strokeStyle = "#64e8a4";
            for (var x = 0; x < w; x++) {
                var i0 = Math.floor((x / w) * f32.length);
                var mn = 1, mx = -1;
                for (var k = 0; k < step && i0 + k < f32.length; k++) {
                    var v = f32[i0 + k];
                    if (v < mn) mn = v; if (v > mx) mx = v;
                }
                var y1 = (0.5 - mx * 0.45) * h, y2 = (0.5 - mn * 0.45) * h;
                ctx.fillRect(x, y1, 1, Math.max(1.5, y2 - y1));
            }
        }

        // =========================================================================
        // TAB 5: AUDIO BUSES (Godot AudioBus x FMOD Vertical Mixer + Real C++ FX)
        // =========================================================================
        function buildBusStripHtml(bus, idx, song) {
            var isMaster = idx === 0;
            // Find which Instruments & Channels route here
            var pills = [];
            (song.instruments || []).forEach(function (ins, ii) {
                if ((ins.defaultBus | 0) === idx) pills.push("I" + String(ii + 1).padStart(2, "0") + ":" + ins.name.slice(0, 7));
            });
            (song.channelCfg || []).forEach(function (ch, ci) {
                if (ch.busOverride === idx) pills.push("CH" + String(ci + 1).padStart(2, "0"));
            });
            if (isMaster) pills = ["ALL BUSES -> OUT"];
            var pillsHtml = pills.length
                ? pills.slice(0, 6).map(function (t) { return '<span class="pos-bus-src-pill">' + esc(t) + '</span>'; }).join("")
                : '<span style="font-size:9px;color:#4f6476;">No sources</span>';

            var fxCards = (bus.fx || []).map(function (sl, sIdx) {
                if (!sl || !sl.enabled || !sl.type) return "";
                var def = F.BUS_FX_DEFS[sl.type] || F.BUS_FX_DEFS[0];
                var modeOpts = def.modes.map(function (m, mi) {
                    return '<option value="' + mi + '"' + ((sl.mode | 0) === mi ? ' selected' : '') + '>' + m + '</option>';
                }).join("");
                var paramSliders = def.params.map(function (pd, pi) {
                    var curV = sl.p && sl.p[pi] !== undefined ? sl.p[pi] : pd.def;
                    var pct = pd.log
                        ? Math.round((Math.log(clamp(curV, pd.min, pd.max) / pd.min) / Math.log(pd.max / pd.min)) * 100)
                        : Math.round(((clamp(curV, pd.min, pd.max) - pd.min) / Math.max(0.001, pd.max - pd.min)) * 100);
                    var disp = pd.unit === "Hz" ? (Math.round(curV) + "Hz") : (pd.unit === "ms" ? (Math.round(curV) + "ms") : (pd.unit === "%" ? (Math.round(curV * 100) + "%") : (curV.toFixed(1) + pd.unit)));
                    return '<div class="pos-bus-fx-sl">' +
                        '<span style="width:36px;">' + pd.name + '</span>' +
                        '<input type="range" min="0" max="100" value="' + pct + '" data-bus-fxp="' + idx + ':' + sIdx + ':' + pi + '">' +
                        '<span class="pos-mono-tab" style="width:34px;text-align:right;" data-bus-fxv="' + idx + ':' + sIdx + ':' + pi + '">' + disp + '</span>' +
                    '</div>';
                }).join("");
                return '<div class="pos-bus-fx-card' + (sl.bypass ? ' is-bypassed' : '') + '">' +
                    '<div style="display:flex;align-items:center;justify-content:space-between;gap:3px;">' +
                        '<span style="color:' + bus.color + ';font-weight:700;">' + esc(def.label) + '</span>' +
                        '<span style="display:flex;gap:2px;">' +
                            '<button class="pos-btn-sm' + (!sl.bypass ? ' is-active' : '') + '" data-bus-fxbyp="' + idx + ':' + sIdx + '" title="Toggle Bypass">●</button>' +
                            '<button class="pos-btn-sm is-danger" data-bus-fxdel="' + idx + ':' + sIdx + '" title="Remove FX">×</button>' +
                        '</span>' +
                    '</div>' +
                    '<div style="display:flex;gap:3px;align-items:center;">' +
                        '<select class="pos-hw-inp" style="flex:1;font-size:9px;padding:1px 3px;" data-bus-fxmode="' + idx + ':' + sIdx + '">' + modeOpts + '</select>' +
                        '<span style="font-size:8.5px;color:#7c97ab;">Mix</span>' +
                        '<input type="range" min="0" max="100" value="' + Math.round((sl.mix === undefined ? 1 : sl.mix) * 100) + '" style="width:42px;accent-color:#64e8a4;" data-bus-fxmix="' + idx + ':' + sIdx + '">' +
                    '</div>' +
                    paramSliders +
                '</div>';
            }).join("");

            var addFxOpts = '<option value="">+ Add FX Slot...</option>' + F.BUS_FX_DEFS.slice(1).map(function (d) {
                return '<option value="' + d.type + '">' + d.label + '</option>';
            }).join("");

            var dbVal = bus.gain <= 0.001 ? "-inf" : ((20 * Math.log10(bus.gain)).toFixed(1) + "dB");

            return '<div class="pos-bus-strip' + (isMaster ? ' is-master' : '') + '">' +
                '<div class="pos-bus-top-bar" style="background:' + bus.color + ';"></div>' +
                '<div class="pos-bus-hdr">' +
                    '<span style="color:' + bus.color + ';">B' + idx + '</span>' +
                    '<input value="' + esc(bus.name) + '" data-bus-name="' + idx + '"' + (isMaster ? ' readonly' : '') + '>' +
                '</div>' +
                '<div class="pos-bus-pills">' + pillsHtml + '</div>' +
                '<div class="pos-bus-meter-zone">' +
                    '<canvas class="pos-bus-vu-cv" data-bus-vu="' + idx + '" width="22" height="100"></canvas>' +
                    '<div class="pos-bus-fader-col">' +
                        '<div style="display:flex;justify-content:space-between;font-size:9.5px;"><span style="color:#8da6b8;">Gain</span><span class="pos-mono-tab" style="color:#64e8a4;" data-bus-db="' + idx + '">' + dbVal + '</span></div>' +
                        '<input type="range" min="0" max="160" value="' + Math.round((bus.gain || 0) * 100) + '" style="width:100%;accent-color:' + bus.color + ';" data-bus-gain="' + idx + '">' +
                        '<div style="display:flex;align-items:center;gap:3px;font-size:9px;color:#8da6b8;"><span>Pan</span><input type="range" min="-100" max="100" value="' + Math.round((bus.pan || 0) * 100) + '" style="flex:1;min-width:0;accent-color:#5cd6ff;" data-bus-pan="' + idx + '"></div>' +
                        (!isMaster ? '<div style="display:flex;align-items:center;gap:3px;font-size:9px;color:#4de2d8;"><span>Snd</span><input type="range" min="0" max="100" value="' + Math.round((bus.sendLevel || 0) * 100) + '" style="flex:1;min-width:0;accent-color:#4de2d8;" data-bus-send="' + idx + '"></div>' : '<div style="font-size:9px;color:#5cd6ff;">OUT -> DAC</div>') +
                        '<div style="display:flex;gap:3px;">' +
                            '<button class="pos-btn-sm' + (bus.mute ? ' is-danger' : '') + '" style="flex:1;padding:1px 0;" data-bus-mute="' + idx + '">M</button>' +
                            (!isMaster ? '<button class="pos-btn-sm' + (bus.solo ? ' is-active' : '') + '" style="flex:1;padding:1px 0;" data-bus-solo="' + idx + '">S</button>' : '') +
                            '<button class="pos-btn-sm' + (bus.bypassFx ? ' is-danger' : '') + '" style="flex:1;padding:1px 0;" data-bus-byp="' + idx + '" title="Bypass All Bus FX">FX</button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
                '<div class="pos-bus-fx-rack">' +
                    fxCards +
                    '<select class="pos-hw-inp" style="width:100%;font-size:9.5px;margin-top:2px;" data-bus-addfx="' + idx + '">' + addFxOpts + '</select>' +
                '</div>' +
            '</div>';
        }

        function renderBuses() {
            var host = panes.buses;
            if (!host) return;
            var song = getSong();
            var buses = song.buses || F.createDefaultBuses();
            var subHtml = "";
            for (var b = 1; b < 8; b++) subHtml += buildBusStripHtml(buses[b], b, song);
            var masterHtml = buildBusStripHtml(buses[0], 0, song);

            host.innerHTML =
                '<div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;background:#13181e;border-bottom:1px solid #26313c;font:700 10px var(--mono);flex-shrink:0;">' +
                    '<span style="color:#8db0c8;">REAL C++ MULTI-BUS DSP MIXER (8 BUSES × 4-SLOT FX STACK · ZERO-LATENCY DAG · SOLO-IN-PLACE)</span>' +
                    '<span style="display:flex;gap:5px;">' +
                        '<button class="pos-btn-sm" id="bus-solo-clr">Clear Solo</button>' +
                        '<button class="pos-btn-sm" id="bus-sync-all">⚡ Sync All to DSP</button>' +
                    '</span>' +
                '</div>' +
                '<div class="pos-bus-deck">' +
                    '<div class="pos-bus-strips">' + subHtml + '</div>' +
                    '<div class="pos-bus-master-wrap">' + masterHtml + '</div>' +
                '</div>';

            // Cache VU canvases for zero-alloc 60fps metering
            st.busVuCtxs = new Array(8);
            host.querySelectorAll("[data-bus-vu]").forEach(function (cv) {
                var bi = parseInt(cv.getAttribute("data-bus-vu"), 10);
                st.busVuCtxs[bi] = cv.getContext("2d");
            });

            host.querySelector("#bus-solo-clr").addEventListener("click", function () {
                for (var i = 1; i < 8; i++) { buses[i].solo = false; E.setBusFlags(i, null, false, null); }
                renderBuses();
            });
            host.querySelector("#bus-sync-all").addEventListener("click", function () {
                E.syncBuses(); toast("Synced all 8 Audio Buses & FX stacks to C++ DSP!");
            });

            host.querySelectorAll("[data-bus-name]").forEach(function (inp) {
                inp.addEventListener("change", function () {
                    var bi = parseInt(inp.getAttribute("data-bus-name"), 10);
                    buses[bi].name = inp.value.slice(0, 14) || ("BUS " + bi);
                    E.setBusConfig(bi, buses[bi]);
                    onModuleChanged();
                });
            });
            host.querySelectorAll("[data-bus-gain]").forEach(function (sl) {
                sl.addEventListener("input", function () {
                    var bi = parseInt(sl.getAttribute("data-bus-gain"), 10);
                    var g = Number(sl.value) / 100;
                    E.setBusMix(bi, g, -2, -1, -1, -1);
                    var dbEl = host.querySelector('[data-bus-db="' + bi + '"]');
                    if (dbEl) dbEl.textContent = g <= 0.001 ? "-inf" : ((20 * Math.log10(g)).toFixed(1) + "dB");
                });
            });
            host.querySelectorAll("[data-bus-pan]").forEach(function (sl) {
                sl.addEventListener("input", function () {
                    var bi = parseInt(sl.getAttribute("data-bus-pan"), 10);
                    E.setBusMix(bi, -1, Number(sl.value) / 100, -1, -1, -1);
                });
            });
            host.querySelectorAll("[data-bus-send]").forEach(function (sl) {
                sl.addEventListener("input", function () {
                    var bi = parseInt(sl.getAttribute("data-bus-send"), 10);
                    E.setBusMix(bi, -1, -2, Number(sl.value) / 100, buses[bi].sendBus || 5, -1);
                });
            });
            host.querySelectorAll("[data-bus-mute]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var bi = parseInt(b.getAttribute("data-bus-mute"), 10);
                    E.setBusFlags(bi, !buses[bi].mute, null, null);
                    renderBuses();
                });
            });
            host.querySelectorAll("[data-bus-solo]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var bi = parseInt(b.getAttribute("data-bus-solo"), 10);
                    E.setBusFlags(bi, null, !buses[bi].solo, null);
                    renderBuses();
                });
            });
            host.querySelectorAll("[data-bus-byp]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var bi = parseInt(b.getAttribute("data-bus-byp"), 10);
                    E.setBusFlags(bi, null, null, !buses[bi].bypassFx);
                    renderBuses();
                });
            });
            host.querySelectorAll("[data-bus-addfx]").forEach(function (sel) {
                sel.addEventListener("change", function () {
                    var bi = parseInt(sel.getAttribute("data-bus-addfx"), 10);
                    var fxType = parseInt(sel.value, 10) || 0;
                    if (!fxType) return;
                    var emptySlot = buses[bi].fx.findIndex(function (s) { return !s || !s.enabled || !s.type; });
                    if (emptySlot < 0) { toast("Max 4 FX slots per bus!", "warn"); sel.value = ""; return; }
                    var slotObj = F.createDefaultFxSlot(fxType);
                    E.setBusFxSlot(bi, emptySlot, slotObj);
                    onModuleChanged();
                    renderBuses();
                });
            });
            host.querySelectorAll("[data-bus-fxbyp]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var pts = b.getAttribute("data-bus-fxbyp").split(":");
                    var bi = +pts[0], si = +pts[1];
                    var next = buses[bi].fx[si].bypass ? 0 : 1;
                    E.setBusFxParam(bi, si, 7, next);
                    onModuleChanged();
                    renderBuses();
                });
            });
            host.querySelectorAll("[data-bus-fxdel]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var pts = b.getAttribute("data-bus-fxdel").split(":");
                    var bi = +pts[0], si = +pts[1];
                    E.setBusFxSlot(bi, si, F.createDefaultFxSlot(0));
                    onModuleChanged();
                    renderBuses();
                });
            });
            host.querySelectorAll("[data-bus-fxmode]").forEach(function (sel) {
                sel.addEventListener("change", function () {
                    var pts = sel.getAttribute("data-bus-fxmode").split(":");
                    E.setBusFxParam(+pts[0], +pts[1], 5, parseInt(sel.value, 10) || 0);
                });
            });
            host.querySelectorAll("[data-bus-fxmix]").forEach(function (sl) {
                sl.addEventListener("input", function () {
                    var pts = sl.getAttribute("data-bus-fxmix").split(":");
                    E.setBusFxParam(+pts[0], +pts[1], 4, Number(sl.value) / 100);
                });
            });
            host.querySelectorAll("[data-bus-fxp]").forEach(function (sl) {
                sl.addEventListener("input", function () {
                    var pts = sl.getAttribute("data-bus-fxp").split(":");
                    var bi = +pts[0], si = +pts[1], pi = +pts[2];
                    var fx = buses[bi].fx[si];
                    var pd = F.BUS_FX_DEFS[fx.type].params[pi];
                    var pct = Number(sl.value) / 100;
                    var val = pd.log ? (pd.min * Math.pow(pd.max / pd.min, pct)) : (pd.min + (pd.max - pd.min) * pct);
                    E.setBusFxParam(bi, si, pi, val);
                    var vEl = host.querySelector('[data-bus-fxv="' + bi + ':' + si + ':' + pi + '"]');
                    if (vEl) vEl.textContent = pd.unit === "Hz" ? (Math.round(val) + "Hz") : (pd.unit === "ms" ? (Math.round(val) + "ms") : (pd.unit === "%" ? (Math.round(val * 100) + "%") : (val.toFixed(1) + pd.unit)));
                });
            });
        }

        function drawBusVusFrame() {
            var a = window.PhaseOSAudio;
            var meters = (a && a.getBusMeters) ? a.getBusMeters() : null;
            for (var b = 0; b < 8; b++) {
                var ctx = st.busVuCtxs[b];
                if (!ctx) continue;
                var pl = meters ? clamp(meters[b * 4 + 0], 0, 1.2) : 0;
                var pr = meters ? clamp(meters[b * 4 + 1], 0, 1.2) : 0;
                st.busHoldL[b] = Math.max(pl, st.busHoldL[b] * 0.96);
                st.busHoldR[b] = Math.max(pr, st.busHoldR[b] * 0.96);
                ctx.fillStyle = "#080c10"; ctx.fillRect(0, 0, 22, 100);
                var drawBar = function (x, val, hold) {
                    var segs = 20;
                    var lit = Math.round(clamp(val, 0, 1) * segs);
                    for (var i = 0; i < segs; i++) {
                        var y = 96 - i * 4.8;
                        ctx.fillStyle = i < lit ? (i >= 17 ? "#ff6b72" : (i >= 13 ? "#ffb443" : "#64e8a4")) : "#141d25";
                        ctx.fillRect(x, y, 7, 3.4);
                    }
                    if (hold > 0.02) {
                        var hy = 98 - Math.round(clamp(hold, 0, 1) * 95);
                        ctx.fillStyle = hold >= 0.95 ? "#ff6b72" : "#e8f6ff";
                        ctx.fillRect(x, hy, 7, 1.5);
                    }
                };
                drawBar(3, pl, st.busHoldL[b]);
                drawBar(12, pr, st.busHoldR[b]);
            }
        }

        // =========================================================================
        // TAB 6: REPLAYER (FMOD-Style Game Audio Middleware Console & Export API)
        // =========================================================================
        function renderReplayer() {
            var host = panes.replayer;
            if (!host) return;
            var song = getSong();
            var rep = E.getReplayer();
            var tel = rep ? rep.getTelemetry() : { activeSnapshotId: null, pendingCue: null };
            var snaps = (song.replayer && song.replayer.snapshots) || [];
            var params = (song.replayer && song.replayer.params) || [];
            var cues = song.cues || [];
            var slug = String(song.title || "module").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
            var firstParam = params[0] ? params[0].id : "intensity";
            var firstSnap = snaps[1] ? snaps[1].id : (snaps[0] ? snaps[0].id : "snap_default");
            var firstCue = cues[1] ? cues[1].name : (cues[0] ? cues[0].name : "Start");

            var codeSnippets = {
                js: 'import PhaseReplayer from "./phase_replayer.js";\n' +
                    'const rep = PhaseReplayer.create(phaseDspBridge);\n' +
                    'rep.loadModule(await fetch("' + slug + '.phtrk").then(r => r.json()));\n' +
                    'rep.setParam("' + firstParam + '", 0.85);\n' +
                    'rep.applySnapshot("' + firstSnap + '");\n' +
                    'rep.queueCue("' + firstCue + '", "' + st.cueQuant + '");',
                cpp: '// Portable C++17 PhaseEngineDSP + Multi-Bus Replayer\n' +
                     'phase::PhaseEngineDSP dsp;\n' +
                     'dsp.init(48000);\n' +
                     'dsp.set_part_bus(0, 1); // Route Bass Voice -> BUS 1\n' +
                     'dsp.set_bus_mix(1, 0.95f, 0.0f, 0.35f, 5, 0);\n' +
                     'dsp.render_interleaved(out_stereo, 128);',
                lua: '-- Defold / Lua PhaseEngine Multi-Bus Integration\n' +
                     'phase_native.dsp_set_part_bus(0, 1)\n' +
                     'phase_native.dsp_set_bus_mix(1, 0.95, 0.0, 0.35, 5, 0)\n' +
                     'phase_native.dsp_set_bus_fx_param(3, 0, 0, 2400.0)\n' +
                     'local meters = phase_native.dsp_bus_telemetry()'
            };

            var snapPads = snaps.map(function (sn) {
                var act = tel.activeSnapshotId === sn.id;
                return '<button class="pos-snap-pad' + (act ? ' is-active' : '') + '" data-rep-snap="' + esc(sn.id) + '">' +
                    '<span>' + esc(sn.name) + '</span>' +
                    '<span style="font-size:9px;color:#7e98ac;">Fade ' + (sn.fadeMs || 300) + 'ms</span>' +
                '</button>';
            }).join("");

            var paramSliders = params.map(function (pm) {
                var pct = Math.round(((pm.value - (pm.min || 0)) / Math.max(0.001, (pm.max || 1) - (pm.min || 0))) * 100);
                return '<div style="display:flex;flex-direction:column;gap:2px;">' +
                    '<div style="display:flex;justify-content:space-between;font-size:10px;">' +
                        '<span style="color:#c9e1f2;font-weight:700;">' + esc(pm.name) + '</span>' +
                        '<span class="pos-mono-tab" style="color:#b892ff;" data-rep-pv="' + esc(pm.id) + '">' + Number(pm.value).toFixed(2) + '</span>' +
                    '</div>' +
                    '<input type="range" min="0" max="100" value="' + pct + '" style="width:100%;accent-color:#b892ff;" data-rep-param="' + esc(pm.id) + '">' +
                '</div>';
            }).join("");

            var cuePads = cues.map(function (cu) {
                var qd = tel.pendingCue && tel.pendingCue.order === cu.order;
                return '<button class="pos-cue-pad' + (qd ? ' is-queued' : '') + '" style="border-left-color:' + (cu.color || "#5cd6ff") + ';" data-rep-cue="' + cu.order + '">' +
                    '<span>' + String(cu.order).padStart(2, "0") + ' · ' + esc(cu.name) + '</span>' +
                    '<span style="font-size:9px;color:' + (qd ? '#ffb443' : '#7b97ab') + ';">' + (qd ? 'QUEUED' : 'JUMP ▸') + '</span>' +
                '</button>';
            }).join("");

            var jsonSizeKb = (F.exportPhtrk(song).length / 1024).toFixed(1);

            host.innerHTML =
                '<div class="pos-rep-grid">' +
                    '<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">' +
                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-card-hdr"><span>Mix Snapshots (FMOD-Style)</span><button class="pos-btn-sm" id="rep-cap-snap">+ Capture</button></div>' +
                            '<div class="pos-snap-grid">' + snapPads + '</div>' +
                        '</div>' +
                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-card-hdr"><span>Continuous RTPC Game Parameters</span><span style="color:#b892ff;">Live C++ DSP</span></div>' +
                            (paramSliders || '<div style="font-size:10px;color:#6f889c;">No RTPC parameters defined.</div>') +
                        '</div>' +
                    '</div>' +

                    '<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">' +
                        '<div class="pos-hw-card" style="flex:1;">' +
                            '<div class="pos-hw-card-hdr"><span>Quantized Section / Cue Matrix</span><button class="pos-btn-sm" id="rep-add-cue">+ Cue Here</button></div>' +
                            '<div class="pos-hw-row" style="margin-bottom:4px;">' +
                                '<span style="font-size:9.5px;color:#8aa4b8;">Quantize:</span>' +
                                ["immediate", "beat", "bar", "pattern"].map(function (q) {
                                    return '<button class="pos-btn-sm' + (st.cueQuant === q ? ' is-active' : '') + '" data-rep-q="' + q + '">' + q + '</button>';
                                }).join("") +
                            '</div>' +
                            '<div style="display:flex;flex-direction:column;gap:4px;">' + cuePads + '</div>' +
                        '</div>' +
                    '</div>' +

                    '<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">' +
                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-card-hdr"><span>Live Fantasy-Chip Signal Flow &amp; Bus Telemetry</span></div>' +
                            '<canvas id="rep-flow-cv" class="pos-hw-cv" height="126"></canvas>' +
                            '<div style="display:flex;flex-wrap:wrap;gap:6px;font-size:9.5px;color:#93aec2;" class="pos-mono-tab">' +
                                '<span>Voices: <b>' + song.voices.length + '</b></span>' +
                                '<span>Insts: <b>' + song.instruments.length + '</b></span>' +
                                '<span>Phrases: <b>' + song.phrases.length + '</b></span>' +
                                '<span>Samples: <b>' + song.samples.length + '</b></span>' +
                                '<span>Buses: <b>8</b></span>' +
                                '<span>.PHTRK v2: <b style="color:#64e8a4;">' + jsonSizeKb + ' KB</b></span>' +
                            '</div>' +
                        '</div>' +
                        '<div class="pos-hw-card">' +
                            '<div class="pos-hw-card-hdr">' +
                                '<span>Portable Replayer SDK</span>' +
                                '<span style="display:flex;gap:3px;">' +
                                    '<button class="pos-btn-sm' + (st.codeLang === "js" ? ' is-active' : '') + '" data-rep-lang="js">JS</button>' +
                                    '<button class="pos-btn-sm' + (st.codeLang === "cpp" ? ' is-active' : '') + '" data-rep-lang="cpp">C++</button>' +
                                    '<button class="pos-btn-sm' + (st.codeLang === "lua" ? ' is-active' : '') + '" data-rep-lang="lua">Lua</button>' +
                                '</span>' +
                            '</div>' +
                            '<pre class="pos-code-pre">' + esc(codeSnippets[st.codeLang]) + '</pre>' +
                            '<div class="pos-hw-row" style="justify-content:space-between;">' +
                                '<button class="pos-btn-sm is-active" id="rep-exp-v2">💾 Export .PHTRK v2</button>' +
                                '<button class="pos-btn-sm" id="rep-copy-sdk">Copy Snippet</button>' +
                            '</div>' +
                        '</div>' +
                    '</div>' +
                '</div>';

            st.repGraphCv = host.querySelector("#rep-flow-cv");
            drawReplayerFlowFrame();

            host.querySelectorAll("[data-rep-snap]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var nmEl = b.querySelector("span");
                    var nm = nmEl ? nmEl.textContent.trim() : b.getAttribute("data-rep-snap");
                    E.applySnapshot(b.getAttribute("data-rep-snap"));
                    renderReplayer();
                    toast("Applied Mix Snapshot: " + nm);
                });
            });
            host.querySelector("#rep-cap-snap").addEventListener("click", function () {
                var bMap = {};
                (song.buses || []).forEach(function (b, i) { bMap[i] = { gain: b.gain }; });
                var mutes = [];
                (song.channelCfg || []).forEach(function (c, i) { if (c.mute) mutes.push(i); });
                song.replayer.snapshots.push({ id: "snap_" + Date.now(), name: "Mix " + (song.replayer.snapshots.length + 1), fadeMs: 300, buses: bMap, mutes: mutes });
                renderReplayer();
                toast("Captured current Bus/Track Mix as Snapshot!");
            });
            host.querySelectorAll("[data-rep-param]").forEach(function (sl) {
                sl.addEventListener("input", function () {
                    var pid = sl.getAttribute("data-rep-param");
                    var pm = params.find(function (x) { return x.id === pid; });
                    if (!pm) return;
                    var val = (pm.min || 0) + (Number(sl.value) / 100) * ((pm.max || 1) - (pm.min || 0));
                    E.setReplayerParam(pid, val);
                    var pv = host.querySelector('[data-rep-pv="' + pid + '"]');
                    if (pv) pv.textContent = val.toFixed(2);
                });
            });
            host.querySelectorAll("[data-rep-q]").forEach(function (b) {
                b.addEventListener("click", function () { st.cueQuant = b.getAttribute("data-rep-q"); renderReplayer(); });
            });
            host.querySelectorAll("[data-rep-cue]").forEach(function (b) {
                b.addEventListener("click", function () {
                    var ord = parseInt(b.getAttribute("data-rep-cue"), 10) || 0;
                    E.queueCue(ord, st.cueQuant);
                    renderReplayer();
                    toast("Queued Cue Order " + String(ord).padStart(2, "0") + " (" + st.cueQuant + ")");
                });
            });
            host.querySelector("#rep-add-cue").addEventListener("click", function () {
                var curOrd = E.getSnapshot().order | 0;
                song.cues.push({ order: curOrd, name: "Section " + (song.cues.length + 1), color: F.BUS_PALETTE[(song.cues.length + 1) % 8].color });
                renderReplayer();
            });
            host.querySelectorAll("[data-rep-lang]").forEach(function (b) {
                b.addEventListener("click", function () { st.codeLang = b.getAttribute("data-rep-lang"); renderReplayer(); });
            });
            host.querySelector("#rep-copy-sdk").addEventListener("click", function () {
                if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(codeSnippets[st.codeLang]).catch(function () {});
                toast("Copied " + st.codeLang.toUpperCase() + " Replayer snippet!");
            });
            host.querySelector("#rep-exp-v2").addEventListener("click", function () {
                var blob = new Blob([F.exportPhtrk(song)], { type: "application/json" });
                var url = URL.createObjectURL(blob);
                var a = document.createElement("a");
                a.href = url; a.download = (slug || "phasetrack") + ".phtrk";
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
                toast("Exported " + a.download + " (.PHTRK v2)!");
            });
        }

        function drawReplayerFlowFrame() {
            var cv = st.repGraphCv;
            if (!cv) return;
            var dpr = Math.min(2, window.devicePixelRatio || 1);
            var w = Math.max(220, cv.clientWidth || 300), h = 126;
            if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
            var ctx = cv.getContext("2d");
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = "#090d12"; ctx.fillRect(0, 0, w, h);

            var a = window.PhaseOSAudio;
            var meters = (a && a.getBusMeters) ? a.getBusMeters() : null;
            var status = (a && a.getStatus) ? a.getStatus() : { activeVoices: 0, cpuLoadPct: 0 };
            var song = getSong();

            // Left: Fantasy Chip Voices box -> Mid: Sub-Buses 1..5 -> Right: Master Bus 0
            ctx.strokeStyle = "#2b3b4c";
            ctx.fillStyle = "#121a23";
            ctx.fillRect(6, 18, 72, 86); ctx.strokeRect(6.5, 18.5, 71, 85);
            ctx.fillStyle = "#ffb443"; ctx.font = "700 9px monospace";
            ctx.fillText("FANTASY", 14, 34); ctx.fillText("CHIPS", 14, 46);
            ctx.fillStyle = "#e6f4fc"; ctx.font = "700 13px monospace";
            ctx.fillText((status.activeVoices | 0) + " V", 14, 68);
            ctx.fillStyle = "#64e8a4"; ctx.font = "700 9px monospace";
            ctx.fillText("CPU " + (status.cpuLoadPct | 0) + "%", 14, 88);

            var mx = w - 66, my = 38;
            for (var b = 1; b <= 5; b++) {
                var by = 8 + (b - 1) * 23;
                var pk = meters ? clamp(Math.max(meters[b * 4], meters[b * 4 + 1]), 0, 1) : 0;
                var bus = (song.buses && song.buses[b]) || F.BUS_PALETTE[b];
                // Routing wire from chips -> bus -> master
                ctx.strokeStyle = pk > 0.02 ? bus.color : "#212e3a";
                ctx.lineWidth = pk > 0.02 ? (1.2 + pk * 2.5) : 1;
                ctx.beginPath(); ctx.moveTo(78, 60); ctx.lineTo(106, by + 9); ctx.stroke();
                ctx.beginPath(); ctx.moveTo(106 + 78, by + 9); ctx.lineTo(mx, my + 24); ctx.stroke();

                ctx.fillStyle = "#131a22"; ctx.fillRect(106, by, 78, 18);
                ctx.fillStyle = bus.color; ctx.globalAlpha = 0.25 + pk * 0.7;
                ctx.fillRect(106, by, Math.round(78 * pk), 18);
                ctx.globalAlpha = 1;
                ctx.strokeStyle = bus.color; ctx.lineWidth = 1; ctx.strokeRect(106.5, by + 0.5, 77, 17);
                ctx.fillStyle = "#eef7ff"; ctx.font = "700 8.5px monospace";
                ctx.fillText("B" + b + " " + String(bus.name || "").slice(0, 8), 110, by + 12);
            }

            // Master node
            var mpk = meters ? clamp(Math.max(meters[0], meters[1]), 0, 1) : 0;
            ctx.fillStyle = "#121c26"; ctx.fillRect(mx, my, 58, 48);
            ctx.fillStyle = "#5cd6ff"; ctx.globalAlpha = 0.2 + mpk * 0.65;
            ctx.fillRect(mx, my + 48 * (1 - mpk), 58, 48 * mpk);
            ctx.globalAlpha = 1;
            ctx.strokeStyle = "#5cd6ff"; ctx.strokeRect(mx + 0.5, my + 0.5, 57, 47);
            ctx.fillStyle = "#ffffff"; ctx.font = "700 9.5px monospace";
            ctx.fillText("MASTER", mx + 8, my + 20);
            ctx.fillStyle = "#64e8a4"; ctx.fillText("B0 OUT", mx + 8, my + 35);
        }

        return {
            renderTab: function (tabId) {
                if (tabId === "instruments") renderInstruments();
                else if (tabId === "phrases") renderPhrases();
                else if (tabId === "samples") renderSamples();
                else if (tabId === "buses") renderBuses();
                else if (tabId === "replayer") renderReplayer();
            },
            onFrame: function (activeTab) {
                if (activeTab === "buses") drawBusVusFrame();
                else if (activeTab === "replayer") drawReplayerFlowFrame();
            },
            selectInstrument: function (idx) { st.instIdx = Math.max(0, idx | 0); st.zoneIdx = 0; },
            selectPhraseById: function (pid) {
                var song = getSong();
                var i = (song.phrases || []).findIndex(function (p) { return p.id === pid; });
                if (i >= 0) st.phrIdx = i;
            },
            importWavSample: importWavSample,
            destroy: function () { stopAudition(); }
        };
    }

    window.PhaseTrackerTabs = { create: createTabsController };
})();
