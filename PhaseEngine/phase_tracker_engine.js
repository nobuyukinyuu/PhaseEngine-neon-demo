/* ==========================================================================
   PhaseTrackerEngine — Shared Multi-Format Playback, Hybrid OpenMPT Worklet
   Driver, Sample-Accurate Tracker Lookahead Sequencer & FM Re-Synth Router
   Drives BOTH PhasePlayer and PhaseTracker cleanly (100% DOM-free UMD!)
   ========================================================================== */
(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory(require("./phase_formats.js"), require("./phase_replayer.js"));
    } else {
        root.PhaseTrackerEngine = factory(root.PhaseFormats, root.PhaseReplayer);
    }
})(typeof globalThis !== "undefined" ? globalThis : this, function (F, R) {
    "use strict";

    var listeners = {};
    function emit(ev, payload) {
        var list = listeners[ev];
        if (!list) return;
        for (var i = 0; i < list.length; i++) {
            try { list[i](payload); } catch (e) {}
        }
    }
    function on(ev, fn) {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
        return function () {
            var idx = listeners[ev].indexOf(fn);
            if (idx >= 0) listeners[ev].splice(idx, 1);
        };
    }

    // ==================== Shared State ====================
    var st = {
        mode: "tracker",      // "tracker" | "openmpt" | "midi" | "vgm"
        song: F.createEmptySong({ title: "01 · Neon FM Overdrive", channels: 8 }),
        playing: false,
        loop: true,
        playPatternOnly: false,
        order: 0,
        pattern: 0,
        row: 0,
        tick: 0,
        bpm: 136,
        speed: 6,
        sec: 0,
        duration: 0,
        fmProfile: "auto",
        tempoFactor: 1.0,
        pitchSemis: 0,
        stereoSep: 100,
        interpFilter: 8,
        amigaFilter: "auto",  // "auto" | "off" | "a500" | "a1200" | "unfiltered"
        abLoop: { enabled: false, aOrd: 0, aRow: 0, bOrd: 0, bRow: 63 },
        chVus: new Float32Array(32),
        chActiveNotes: new Int16Array(32),
        chMuted: new Uint8Array(32),
        chSoloed: new Uint8Array(32),
        // OpenMPT runtime
        mptReady: false,
        mptLoading: false,
        mptNode: null,
        mptAuxBus: null,
        mptMainMod: null,
        mptRawBytes: null,
        mptMeta: null,        // { title, typeLong, numCh, numOrd, numPat, numInst, numSmp, subsongs, message, instNames, smpNames, chNames, patternsCache }
        // Playlist
        playlist: [],
        playlistIdx: 0,
        // Live VGM state
        vgmActivePatches: {}, // ch -> latest ripped patch obj
        // Undo/Redo for PhaseTracker edits
        undoStack: [],
        redoStack: []
    };
    st.chActiveNotes.fill(-1);

    // ==================== Web Worker Lookahead Timer ====================
    var schedWorker = null;
    var schedTimerId = null;
    var nextStepTime = 0;
    var streamCursor = 0;
    var streamStartTime = 0;
    var activeRowNotes = new Int16Array(32);
    activeRowNotes.fill(-1);
    var activeChanPart = new Uint8Array(32);
    var activeChanVel = new Uint8Array(32);
    activeChanVel.fill(108);
    var activeChanVol = new Float32Array(32);
    activeChanVol.fill(0.85);
    var activeChanPan = new Float32Array(32);
    var activeChanFxSend = new Float32Array(32);
    activeChanFxSend.fill(-1);
    var activeChanCxx = new Uint8Array(32);
    var activeChanBend = new Float32Array(32);
    var activeChanArp = new Uint8Array(32);
    var activeChanVib = new Uint8Array(32);
    var activeChanPorta = new Int16Array(32);
    var activeChanVolSlide = new Int8Array(32);
    var activeChanTargetNote = new Int16Array(32);
    activeChanTargetNote.fill(-1);
    var activeChanTonePortaSpd = new Uint8Array(32);
    // ProTracker / FT2 per-channel effect parameter memories (so 400 / 300 / 100 / 200 / A00 work authentically!)
    var memVib = new Uint8Array(32);
    var memPortaUp = new Uint8Array(32);
    var memPortaDn = new Uint8Array(32);
    var memVolSlide = new Uint8Array(32);
    var activeChanSynthFx = [];
    for (var _sc = 0; _sc < 32; _sc++) activeChanSynthFx.push({});
    var trackerNeedsReconstruct = false;
    var streamNeedsReconstruct = false;
    var tickCountGlobal = 0;
    var loadSeq = 0;
    var lastHudSyncMs = 0;

    function syncNowPlayingHud(force) {
        if (typeof window === "undefined" || !window.PhaseOS || !window.PhaseOS.setNowPlaying) return;
        var nowMs = (typeof performance !== "undefined") ? performance.now() : Date.now();
        if (!force && nowMs - lastHudSyncMs < 180) return;
        lastHudSyncMs = nowMs;
        var fmt = (st.song && st.song.format) || "MOD";
        var title = (st.song && st.song.title) || "PhasePlayer";
        var ordStr = String(st.order | 0).padStart(2, "0") + ":" + String(st.row | 0).padStart(2, "0");
        window.PhaseOS.setNowPlaying({
            active: !!st.playing,
            title: title,
            format: fmt,
            sub: ordStr + " · " + Math.round(st.bpm || 128) + " BPM"
        });
    }

    function getAudio() {
        return (typeof window !== "undefined" && window.PhaseOSAudio) ? window.PhaseOSAudio : null;
    }

    function ensureTimerDriver(cb) {
        stopTimerDriver();
        if (typeof Worker !== "undefined" && typeof Blob !== "undefined") {
            try {
                var src = "let id=setInterval(()=>postMessage(1),25);onmessage=e=>{if(e.data==='stop'){clearInterval(id);close();}};";
                var url = URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
                schedWorker = new Worker(url);
                schedWorker._url = url;
                schedWorker.onmessage = cb;
                return;
            } catch (e) {}
        }
        schedTimerId = setInterval(cb, 25);
    }

    function stopTimerDriver() {
        if (schedWorker) {
            try { schedWorker.postMessage("stop"); schedWorker.terminate(); URL.revokeObjectURL(schedWorker._url); } catch (e) {}
            schedWorker = null;
        }
        if (schedTimerId) { clearInterval(schedTimerId); schedTimerId = null; }
    }

    // ==================== Portable FMOD-Style PhaseReplayer (.PHTRK v2) ====================
    var replayer = (R && R.create) ? R.create({
        setBus: function (busId, busObj, atTime) {
            var a = getAudio();
            if (a && a.dspSetBus) a.dspSetBus(busId, busObj, atTime);
        },
        busMix: function (busId, gain, pan, sendLevel, sendBus, targetBus, atTime) {
            var a = getAudio();
            if (a && a.dspBusMix) a.dspBusMix(busId, gain, pan, sendLevel, sendBus, targetBus, atTime);
        },
        busFlags: function (busId, mute, solo, bypassFx, atTime) {
            var a = getAudio();
            if (a && a.dspBusFlags) a.dspBusFlags(busId, mute, solo, bypassFx, atTime);
        },
        busFxParam: function (busId, slot, paramIdx, val, atTime) {
            var a = getAudio();
            if (a && a.dspBusFxParam) a.dspBusFxParam(busId, slot, paramIdx, val, atTime);
        },
        setPcmSample: function (slot, f32, sr) {
            var a = getAudio();
            if (a && a.dspSetPcmSample) a.dspSetPcmSample(slot, f32, sr);
        },
        loadPartBank: function (parts, label) {
            var a = getAudio();
            if (a && a.sendCommand) {
                a.sendCommand({
                    cmd: "load_part_bank",
                    parts: parts,
                    panic_first: false,
                    push_undo: false,
                    label: label || "PhaseReplayer Bank"
                }, "bank_load");
            }
        },
        scheduleBatch: function (cmds) {
            var a = getAudio();
            if (a && a.dspScheduleBatch) a.dspScheduleBatch(cmds);
        }
    }) : null;

    function useV2Replayer() {
        return !!(replayer && st.mode === "tracker" && st.song && !st.song.vgmStream && !st.song.midiStream);
    }

    // ==================== Lazy libopenmpt Loader (Worklet + Main-Thread Inspector) ====================
    var mptInitPromise = null;
    var mptJsCache = null;
    var mptWasmCache = null;

    function ensureOpenMpt() {
        if (st.mptReady && st.mptNode && st.mptMainMod) return Promise.resolve(true);
        if (mptInitPromise) return mptInitPromise;
        st.mptLoading = true;
        emit("status", "Loading libopenmpt 0.7.22 WASM (57+ ModPlug formats)...");

        var audio = getAudio();
        if (!audio || !audio.ensureAudioContext) {
            st.mptLoading = false;
            return Promise.reject(new Error("PhaseOSAudio unavailable"));
        }

        mptInitPromise = Promise.all([
            audio.ensureAudioContext(),
            mptJsCache ? Promise.resolve(mptJsCache) : fetch("libopenmpt_bridge.js").then(function (r) {
                if (!r.ok) throw new Error("libopenmpt_bridge.js HTTP " + r.status);
                return r.text();
            }),
            mptWasmCache ? Promise.resolve(mptWasmCache) : fetch("libopenmpt_bridge.wasm").then(function (r) {
                if (!r.ok) throw new Error("libopenmpt_bridge.wasm HTTP " + r.status);
                return r.arrayBuffer();
            })
        ]).then(function (res) {
            var graph = res[0];
            mptJsCache = res[1];
            mptWasmCache = res[2];
            var ctx = graph.ctx;
            if (!ctx || !ctx.audioWorklet) throw new Error("AudioWorklet unavailable");

            // 1. Instantiate main-thread inspector copy (instant pattern/meta/sample extraction!)
            var mainFactory = (new Function(mptJsCache + "\nreturn createOpenMptModule;"))();
            var mainProm = mainFactory({ wasmBinary: mptWasmCache.slice(0) });

            // 2. Register off-thread AudioWorkletProcessor & connect to PhaseOS shared stereo master bus!
            var wkProm = ctx.audioWorklet.addModule("openmpt_worklet.js").then(function () {
                var node = new AudioWorkletNode(ctx, "phase-openmpt-worklet", {
                    numberOfInputs: 0,
                    numberOfOutputs: 1,
                    outputChannelCount: [2]
                });
                node.onprocessorerror = function (errEv) {
                    console.error("[PhaseOpenMPT] AudioWorklet processor error:", errEv);
                    st.playing = false;
                    syncNowPlayingHud(true);
                    emit("status", "OpenMPT AudioWorklet error");
                };
                var bus = audio.createAuxBus("openmpt_player", 1.0);
                if (bus && bus.inputNode) node.connect(bus.inputNode);
                else if (graph.masterGain) node.connect(graph.masterGain);
                st.mptAuxBus = bus;
                st.mptNode = node;

                // Direct worklet-to-worklet MessageChannel for <2.7ms lockstep FM Re-Synth!
                if (typeof MessageChannel !== "undefined" && audio.attachWorkletPort) {
                    var mc = new MessageChannel();
                    audio.attachWorkletPort(mc.port1);
                    node.port.postMessage({ type: "attachDspPort", port: mc.port2 }, [mc.port2]);
                }

                return new Promise(function (resolve, reject) {
                    node.port.onmessage = function (ev) {
                        var msg = ev.data;
                        if (!msg) return;
                        if (msg.type === "ready") {
                            st.mptReady = true;
                            st.mptLoading = false;
                            resolve(node);
                        } else if (msg.type === "error") {
                            st.mptLoading = false;
                            reject(new Error(msg.error));
                        } else if (msg.type === "telem") {
                            if (st.mode !== "openmpt" || !st.playing) return;
                            st.order = msg.ord;
                            st.pattern = msg.pat;
                            st.row = msg.row;
                            st.bpm = msg.bpm;
                            st.speed = msg.speed;
                            st.sec = msg.sec;
                            if (msg.vus) {
                                var vArr = new Float32Array(msg.vus);
                                for (var i = 0; i < vArr.length && i < 32; i++) {
                                    st.chVus[i] = Math.max(vArr[i], st.chVus[i] * 0.72);
                                }
                            }
                            syncNowPlayingHud(false);
                            emit("telem", getSnapshot());
                        } else if (msg.type === "ended") {
                            if (st.mode !== "openmpt") return;
                            st.playing = false;
                            if (audio.setTransportActive) audio.setTransportActive("tracker", false);
                            syncNowPlayingHud(true);
                            emit("ended", getSnapshot());
                            if (st.playlist.length > 1) nextTrack(true);
                        }
                    };
                    var wasmCopy = mptWasmCache.slice(0);
                    node.port.postMessage({ type: "initMpt", jsCode: mptJsCache, wasmBytes: wasmCopy }, [wasmCopy]);
                });
            });

            return Promise.all([mainProm, wkProm]).then(function (r2) {
                st.mptMainMod = r2[0];
                emit("status", "libopenmpt 0.7.22 ready (57+ formats)");
                return true;
            });
        }).catch(function (err) {
            mptInitPromise = null;
            st.mptLoading = false;
            emit("status", "OpenMPT error: " + String(err));
            throw err;
        });
        return mptInitPromise;
    }

    function mptGetStr(M, fn, h, arg) {
        var ptr = (arg === undefined) ? fn(h) : fn(h, arg);
        return ptr ? M.UTF8ToString(ptr) : "";
    }

    function mptGetMetaKey(M, h, key) {
        var len = M.lengthBytesUTF8(key) + 1;
        var kp = M._mpt_alloc(len);
        M.stringToUTF8(key, kp, len);
        var res = M.UTF8ToString(M._mpt_get_metadata(h, kp));
        M._mpt_free(kp);
        return res;
    }

    function inspectOpenMptBytes(bytes, filename) {
        var M = st.mptMainMod;
        if (!M) return null;
        var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        var ptr = M._mpt_alloc(u8.byteLength);
        M.HEAPU8.set(u8, ptr);
        var h = M._mpt_open(ptr, u8.byteLength);
        M._mpt_free(ptr);
        if (!h) return null;

        var title = mptGetMetaKey(M, h, "title") || String(filename || "Module").replace(/\.\w+$/, "");
        var typeLong = mptGetMetaKey(M, h, "type_long") || mptGetMetaKey(M, h, "type") || "MOD";
        var typeShort = (mptGetMetaKey(M, h, "type") || "MOD").toUpperCase();
        var author = mptGetMetaKey(M, h, "artist") || mptGetMetaKey(M, h, "tracker") || "";
        var message = mptGetMetaKey(M, h, "message") || "";
        var numCh = Math.min(32, M._mpt_get_num_channels(h) | 0);
        var numOrd = M._mpt_get_num_orders(h) | 0;
        var numPat = M._mpt_get_num_patterns(h) | 0;
        var numInst = M._mpt_get_num_instruments(h) | 0;
        var numSmp = M._mpt_get_num_samples(h) | 0;
        var subsongs = M._mpt_get_num_subsongs(h) | 0;
        var duration = M._mpt_get_duration(h);

        var instNames = [];
        var count = numInst > 0 ? numInst : numSmp;
        for (var i = 0; i < count; i++) {
            var nm = numInst > 0 ? mptGetStr(M, M._mpt_get_instrument_name, h, i) : mptGetStr(M, M._mpt_get_sample_name, h, i);
            instNames.push((nm || "").trim() || ((numInst > 0 ? "Inst " : "Sample ") + String(i + 1).padStart(2, "0")));
        }
        var chNames = [];
        for (var c = 0; c < numCh; c++) {
            var cn = mptGetStr(M, M._mpt_get_channel_name, h, c);
            chNames.push((cn || "").trim() || ("CH" + String(c + 1).padStart(2, "0")));
        }

        // Extract orders & pattern cell grids (fast C call!) for Live Pattern Viewer, FM Auto-Classifier & "Open in PhaseTracker"!
        var orders = [];
        for (var oi = 0; oi < numOrd; oi++) orders.push(M._mpt_get_order_pattern(h, oi) | 0);
        var patterns = [];
        var cellPtr = M._mpt_alloc(24);
        var base = cellPtr >> 2;
        var chNotesAcc = [];
        for (var c2 = 0; c2 < numCh; c2++) chNotesAcc.push([]);
        var maxExtractPats = Math.min(numPat, 128);
        for (var p = 0; p < maxExtractPats; p++) {
            var rows = Math.min(256, M._mpt_get_pattern_num_rows(h, p) | 0);
            var patObj = F.createEmptyPattern(rows, numCh);
            for (var r = 0; r < rows; r++) {
                for (var ch = 0; ch < numCh; ch++) {
                    M._mpt_get_cell(h, p, r, ch, cellPtr);
                    var rawN = M.HEAP32[base];
                    var rawI = M.HEAP32[base + 1];
                    var rawVc = M.HEAP32[base + 2];
                    var rawFx = M.HEAP32[base + 3];
                    var rawVv = M.HEAP32[base + 4];
                    var rawFv = M.HEAP32[base + 5];
                    var cell = patObj.data[r][ch];
                    if (rawN >= 1 && rawN <= 120) {
                        cell.n = rawN - 1;
                        if (chNotesAcc[ch].length < 64) chNotesAcc[ch].push(cell.n);
                    } else if (rawN === 255 || rawN === 253) cell.n = -1;
                    else if (rawN === 254) cell.n = -2;
                    cell.i = rawI;
                    cell.v = (rawVc === 1) ? rawVv : -1;
                    // Map libopenmpt internal ModCommand::COMMAND enum -> ProTracker/XM hex FX codes
                    var mappedFx = 0, mappedFv = 0;
                    if (rawFx === 1 && rawFv > 0) { mappedFx = 0x00; mappedFv = rawFv; }      // CMD_ARPEGGIO (0xy)
                    else if (rawFx === 2) { mappedFx = 0x01; mappedFv = rawFv; }              // CMD_PORTAMENTOUP (1xx)
                    else if (rawFx === 3) { mappedFx = 0x02; mappedFv = rawFv; }              // CMD_PORTAMENTODOWN (2xx)
                    else if (rawFx === 4) { mappedFx = 0x03; mappedFv = rawFv; }              // CMD_TONEPORTAMENTO (3xx)
                    else if (rawFx === 5) { mappedFx = 0x04; mappedFv = rawFv; }              // CMD_VIBRATO (4xy)
                    else if (rawFx === 6) { mappedFx = 0x05; mappedFv = rawFv; }              // CMD_TONEPORTAVOL (5xy)
                    else if (rawFx === 7) { mappedFx = 0x06; mappedFv = rawFv; }              // CMD_VIBRATOVOL (6xy)
                    else if (rawFx === 8) { mappedFx = 0x07; mappedFv = rawFv; }              // CMD_TREMOLO (7xy)
                    else if (rawFx === 9) { mappedFx = 0x08; mappedFv = rawFv; }              // CMD_PANNING8 (8xx)
                    else if (rawFx === 10) { mappedFx = 0x09; mappedFv = rawFv; }             // CMD_OFFSET (9xx)
                    else if (rawFx === 11) { mappedFx = 0x0A; mappedFv = rawFv; }             // CMD_VOLUMESLIDE (Axy)
                    else if (rawFx === 12) { mappedFx = 0x0B; mappedFv = rawFv; }             // CMD_POSITIONJUMP (Bxx)
                    else if (rawFx === 13) { mappedFx = 0x0C; mappedFv = rawFv; }             // CMD_VOLUME (Cxx)
                    else if (rawFx === 14) { mappedFx = 0x0D; mappedFv = rawFv; }             // CMD_PATTERNBREAK (Dxx)
                    else if (rawFx === 16 || rawFx === 17) { mappedFx = 0x0F; mappedFv = rawFv; } // CMD_SPEED / CMD_TEMPO (Fxx)
                    else if (rawFx === 19) { mappedFx = 0x0E; mappedFv = rawFv; }             // CMD_MODCMDEX (Exy)
                    cell.fx = mappedFx;
                    cell.fv = mappedFv;
                }
            }
            patterns.push(patObj);
        }
        M._mpt_free(cellPtr);
        M._mpt_close(h);

        var chMedianNotes = chNotesAcc.map(function (arr) {
            if (!arr.length) return 60;
            arr.sort(function (a, b) { return a - b; });
            return arr[arr.length >> 1];
        });

        return {
            title: title,
            typeLong: typeLong,
            typeShort: typeShort,
            author: author,
            message: message,
            numCh: numCh,
            numOrd: numOrd,
            numPat: numPat,
            numInst: numInst,
            numSmp: numSmp,
            subsongs: subsongs,
            duration: duration,
            instNames: instNames,
            chNames: chNames,
            orders: orders,
            patterns: patterns,
            chMedianNotes: chMedianNotes
        };
    }

    // ==================== Sync PhaseEngine 16-Part Bank ====================
    function syncPhaseEngineBank(song, profile) {
        var audio = getAudio();
        if (!audio || !audio.sendCommand || !song) return;
        var parts = [];
        var used = Math.min(16, Math.max(1, song.channels || 4));
        var isModConv = !!song.useChannelParts;
        for (var i = 0; i < used; i++) {
            var chCfg = song.channelCfg[i] || { part: i, pan: 0, vol: 0.75 };
            var inst = song.instruments[i] || {};
            var preset = inst.preset || F.classifyChannelPreset(i, inst.name || chCfg.name, 60, profile || st.fmProfile);
            var baseVol = chCfg.vol !== undefined ? chCfg.vol : 0.75;
            parts.push({
                part: i + 1,
                enabled: true,
                mute: false,
                midi_channel: i + 1,
                polyphony: isModConv ? 2 : 4,
                volume: isModConv ? Math.min(0.55, baseVol * 0.55) : Math.min(0.75, baseVol * 0.75),
                pan: chCfg.pan || 0,
                pb_range: 16,
                fx_send: 0.28,
                bus_id: 0,
                unison_voices: 1,
                unison_detune: 14,
                unison_spread: 0.75,
                play_mode: 0,
                glide_ms: 0,
                preset: preset
            });
        }
        audio.sendCommand({
            cmd: "load_part_bank",
            parts: parts,
            panic_first: false,
            push_undo: false,
            label: "Loaded " + used + "-part FM bank for " + (song.title || "Track")
        }, "bank_load");
    }

    // ==================== Loaders (Any of 60+ Formats!) ====================
    function loadSongObject(song, autoplay) {
        loadSeq++;
        stop();
        st.mode = song.vgmStream ? "vgm" : (song.midiStream ? "midi" : "tracker");
        if (st.mode === "tracker" && F && F.upgradePhtrkV1ToV2) {
            song = F.upgradePhtrkV1ToV2(song);
        }
        st.song = song;
        st.bpm = song.bpm || 128;
        st.speed = song.speed || 6;
        st.order = 0;
        st.pattern = (song.orders && song.orders.length) ? (typeof song.orders[0] === "object" ? song.orders[0].pat : song.orders[0]) : 0;
        st.row = 0;
        st.tick = 0;
        st.sec = 0;
        st.abLoop.enabled = false;
        st.duration = song.vgmStream ? song.vgmStream.duration : (song.midiStream ? song.midiStream.duration : estimateTrackerDuration(song));
        st.mptRawBytes = null;
        st.mptMeta = null;
        st.vgmActivePatches = {};
        st.undoStack = [];
        st.redoStack = [];
        for (var c = 0; c < 32; c++) {
            st.chMuted[c] = (song.channelCfg[c] && song.channelCfg[c].mute) ? 1 : 0;
            st.chSoloed[c] = (song.channelCfg[c] && song.channelCfg[c].solo) ? 1 : 0;
            st.chVus[c] = 0;
        }
        var audio0 = getAudio();
        if (useV2Replayer()) {
            replayer.loadModule(song);
            st._v2SyncedOnce = true;
            replayer.setTempoMul(st.tempoFactor);
            replayer.setPitchShift(st.pitchSemis);
        } else {
            st._v2SyncedOnce = false;
            if (audio0 && audio0.dspResetBuses) audio0.dspResetBuses();
            syncPhaseEngineBank(song, st.fmProfile);
        }
        if (song.vgmStream && song.vgmStream.rippedPatches && song.vgmStream.rippedPatches.length > 0) {
            // Auto-program the ripped YM2612/YM2151 patches directly into PhaseEngine Parts 1..N!
            var audio = getAudio();
            var seenCh = {};
            song.vgmStream.rippedPatches.forEach(function (rp) {
                if (!seenCh[rp.ch] && rp.ch >= 1 && rp.ch <= 16) {
                    seenCh[rp.ch] = true;
                    st.vgmActivePatches[rp.ch - 1] = rp;
                    if (audio && audio.sendCommand) {
                        audio.sendCommand({
                            cmd: "import_chip_patch",
                            chip: rp.chip,
                            part: rp.ch,
                            name: rp.name,
                            alg: rp.alg,
                            fb: rp.fb,
                            ams: rp.ams || 0,
                            ops: rp.ops,
                            select_part: (rp.ch === 1),
                            push_undo: false
                        });
                    }
                }
            });
        }
        emit("load", getSnapshot());
        syncNowPlayingHud(true);
        if (autoplay) play();
        return Promise.resolve(song);
    }

    function loadOpenMptBytes(bytes, filename, autoplay) {
        var mySeq = ++loadSeq;
        stop();
        var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        st.mptRawBytes = u8;
        return ensureOpenMpt().then(function () {
            if (mySeq !== loadSeq) return st.song; // Stale async load superseded by newer user track
            var meta = inspectOpenMptBytes(u8, filename);
            if (!meta) throw new Error("libopenmpt could not recognize " + (filename || "module"));
            st.mptMeta = meta;
            st.mode = "openmpt";
            // Build synchronized song shell so PhasePlayer Pattern View, FM Re-Synth Matrix, & "Open in PhaseTracker" work seamlessly!
            var song = F.createEmptySong({
                format: meta.typeShort,
                title: meta.title,
                author: meta.author,
                bpm: 125,
                speed: 6,
                channels: Math.max(1, meta.numCh),
                message: meta.message
            });
            song.orders = meta.orders.length ? meta.orders : [0];
            song.patterns = meta.patterns.length ? meta.patterns : [F.createEmptyPattern(64, Math.max(1, meta.numCh))];
            song.useChannelParts = true;
            for (var c = 0; c < meta.numCh; c++) {
                song.channelCfg[c].name = meta.chNames[c] || ("CH" + String(c + 1).padStart(2, "0"));
                song.channelCfg[c].mode = 0; // Authentic libopenmpt by default
                song.channelCfg[c].part = c % 16;
                var preset = F.classifyChannelPreset(c, meta.instNames[c] || meta.chNames[c], meta.chMedianNotes[c], st.fmProfile);
                if (song.instruments[c % 16]) {
                    song.instruments[c % 16].preset = preset;
                    song.instruments[c % 16].name = preset.replace(/\.phv$/, "");
                }
                if (song.voices && song.voices[c % 16]) {
                    song.voices[c % 16].preset = preset;
                    song.voices[c % 16].name = preset.replace(/\.phv$/, "");
                }
            }
            st.song = song;
            st._v2SyncedOnce = false;
            st.order = 0;
            st.pattern = song.orders[0] || 0;
            st.row = 0;
            st.sec = 0;
            st.abLoop.enabled = false;
            st.duration = meta.duration || 60;
            st.chVus.fill(0);
            st.chMuted.fill(0);
            st.chSoloed.fill(0);

            var audio = getAudio();
            if (audio && audio.dspResetBuses) audio.dspResetBuses();
            if (autoplay && audio && audio.resume) audio.resume();

            // Transfer module to off-thread libopenmpt AudioWorklet paused first,
            // push routing & render params, THEN start playback cleanly (zero stale-routing 1st block!).
            var copy = u8.slice(0);
            st.mptNode.port.postMessage({
                type: "load",
                bytes: copy.buffer,
                loop: st.loop,
                autoplay: false
            }, [copy.buffer]);

            pushMptRouting();
            applyMptRenderSettings();
            if (autoplay) {
                st.mptNode.port.postMessage({ type: "play" });
            }
            st.playing = !!autoplay;
            if (audio && audio.setTransportActive) audio.setTransportActive("tracker", st.playing);
            syncNowPlayingHud(true);
            emit("load", getSnapshot());
            emit("state", getSnapshot());
            return song;
        });
    }

    function loadFileBytes(filename, bytes, autoplay) {
        var ext = String(filename || "").split(".").pop().toLowerCase();
        var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        if (ext === "phtrk" || ext === "json") {
            var txt = (typeof TextDecoder !== "undefined") ? new TextDecoder().decode(u8) : String.fromCharCode.apply(null, u8);
            return loadSongObject(F.parsePhtrk(txt), autoplay);
        }
        if (ext === "mid" || ext === "midi" || ext === "smf") {
            return loadSongObject(F.parseMidi(u8, filename.replace(/\.\w+$/, "")), autoplay);
        }
        if (ext === "vgm" || ext === "vgz") {
            return F.parseVgm(u8, filename.replace(/\.\w+$/, "")).then(function (s) {
                return loadSongObject(s, autoplay);
            });
        }
        // Try libopenmpt for all 57+ tracker formats!
        return loadOpenMptBytes(u8, filename, autoplay);
    }

    // ==================== Sample-Accurate Tracker / MIDI / VGM Lookahead Scheduler ====================
    function estimateTrackerDuration(song) {
        var totalRows = 0;
        for (var i = 0; i < song.orders.length; i++) {
            var oe = song.orders[i];
            var p = song.patterns[(oe && typeof oe === "object") ? oe.pat : oe];
            totalRows += p ? p.rows : 64;
        }
        var tickSec = 2.5 / Math.max(40, (song.bpm || 128) * st.tempoFactor);
        return totalRows * (song.speed || 6) * tickSec;
    }

    function isChannelAudible(ch) {
        var anySolo = false;
        var nCh = st.song.channels || 8;
        for (var c = 0; c < nCh; c++) if (st.chSoloed[c]) { anySolo = true; break; }
        if (anySolo) return !!st.chSoloed[ch];
        return !st.chMuted[ch];
    }

    function resetTrackerRuntimeState() {
        activeRowNotes.fill(-1);
        activeChanVel.fill(108);
        activeChanVol.fill(0.85);
        activeChanPan.fill(0);
        activeChanFxSend.fill(-1);
        activeChanCxx.fill(0);
        activeChanBend.fill(0);
        activeChanArp.fill(0);
        activeChanVib.fill(0);
        activeChanPorta.fill(0);
        activeChanVolSlide.fill(0);
        activeChanTargetNote.fill(-1);
        activeChanTonePortaSpd.fill(0);
        memVib.fill(0);
        memPortaUp.fill(0);
        memPortaDn.fill(0);
        memVolSlide.fill(0);
        for (var c = 0; c < 32; c++) {
            activeChanPart[c] = (st.song && st.song.channelCfg[c] && st.song.channelCfg[c].part !== undefined)
                ? (st.song.channelCfg[c].part & 15) : (c & 15);
            activeChanVol[c] = (st.song && st.song.channelCfg[c] && st.song.channelCfg[c].vol !== undefined)
                ? st.song.channelCfg[c].vol : 0.85;
            activeChanPan[c] = (st.song && st.song.channelCfg[c] && st.song.channelCfg[c].pan) || 0;
            activeChanSynthFx[c] = {};
        }
    }

    // Rewind-to-State Engine: silently walks from Order 0 Row 0 to (targetOrd, targetRow)
    // reconstructing BPM, speed, sustaining notes, volumes, panning, bends, effect memories
    // (400/300/100/200/A00), and PhaseEngine Z5..ZD synth FX so pause/resume & seeks never forget state!
    function reconstructTrackerState(targetOrd, targetRow, emitToAudio, atTime) {
        var song = st.song;
        if (!song || !song.patterns || !song.orders || !song.orders.length) return;
        if (useV2Replayer()) {
            var simSec2 = replayer.reconstructState(targetOrd, targetRow, emitToAudio, atTime);
            var tel = replayer.getTelemetry();
            st.order = tel.order;
            st.pattern = tel.pattern;
            st.row = tel.row;
            st.tick = tel.tick;
            st.bpm = tel.bpm;
            st.speed = tel.speed;
            if (typeof simSec2 === "number" && isFinite(simSec2)) st.sec = simSec2;
            return;
        }
        resetTrackerRuntimeState();
        var nCh = Math.min(32, song.channels || 8);
        var maxOrd = Math.max(0, song.orders.length - 1);
        var tOrd = Math.max(0, Math.min(maxOrd, targetOrd | 0));
        var tPat = song.patterns[song.orders[tOrd]] || song.patterns[0];
        var tRow = Math.max(0, Math.min((tPat ? tPat.rows : 64) - 1, targetRow | 0));

        var simBpm = song.bpm || 128;
        var simSpd = song.speed || 6;
        var simSec = 0;
        var volDirty = new Uint8Array(32);
        var panDirty = new Uint8Array(32);
        var fxSendDirty = new Uint8Array(32);

        function simulateRow(patObj, rowIdx) {
            var rowData = (patObj && patObj.data && patObj.data[rowIdx]) || [];
            var jumpOrd = -1, brkRow = -1;
            var rowSpeed = simSpd;
            for (var c = 0; c < nCh; c++) {
                var cell = rowData[c];
                if (!cell) continue;
                var chCfg = song.channelCfg[c] || { part: c % 16, oct: 0, pan: 0, vol: 0.85 };
                var defaultPart = (chCfg.part !== undefined ? chCfg.part : (c % 16)) & 15;
                var part = (!song.useChannelParts && cell.i > 0) ? ((cell.i - 1) & 15) : defaultPart;
                var fx = cell.fx | 0, fv = cell.fv | 0;

                if (fx === 0x0F && fv > 0) {
                    if (fv < 0x20) { simSpd = fv; rowSpeed = fv; }
                    else simBpm = fv;
                }
                if (fx === 0x0B) jumpOrd = fv % song.orders.length;
                if (fx === 0x0D) brkRow = ((fv >> 4) * 10) + (fv & 0x0F);

                var delayTicks = (fx === 0x0E && (fv >> 4) === 0x0D) ? (fv & 0x0F) : 0;
                var skipDelayed = (delayTicks >= rowSpeed);

                if (cell.n !== null && cell.n >= 0 && !skipDelayed) {
                    var midi = Math.max(12, Math.min(115, cell.n + (chCfg.oct || 0) * 12 + st.pitchSemis));
                    var vel = (cell.v >= 0) ? Math.max(14, Math.min(127, Math.round((cell.v / 64) * 127))) : 108;
                    if (fx === 0x0C) vel = Math.max(0, Math.min(127, Math.round((Math.min(64, fv) / 64) * 127)));
                    if ((fx === 0x03 || fx === 0x05) && activeRowNotes[c] >= 0) {
                        activeChanTargetNote[c] = midi;
                        if (fx === 0x03 && fv > 0) activeChanTonePortaSpd[c] = fv;
                    } else {
                        if (activeChanCxx[c] && fx !== 0x0C) {
                            activeChanCxx[c] = 0;
                            activeChanVol[c] = chCfg.vol !== undefined ? chCfg.vol : 0.85;
                            volDirty[c] = 1;
                        }
                        activeRowNotes[c] = midi;
                        activeChanPart[c] = part;
                        activeChanVel[c] = vel;
                        activeChanTargetNote[c] = -1;
                        activeChanBend[c] = 0;
                    }
                } else if ((cell.n === -1 || cell.n === -2) && !skipDelayed) {
                    activeRowNotes[c] = -1;
                    activeChanTargetNote[c] = -1;
                } else if (cell.n === null && cell.i > 0 && fx !== 0x0C) {
                    // Ghost instrument volume reset (e.g. ProTracker --- 09 ---)
                    activeChanCxx[c] = 0;
                    activeChanVol[c] = chCfg.vol !== undefined ? chCfg.vol : 0.85;
                    volDirty[c] = 1;
                }

                var simFx = function (fCode, fVal) {
                    if (!fCode && !fVal) return;
                    var ticks = Math.max(1, rowSpeed - 1);
                    if (fCode === 0x01) {
                        var pu = fVal || memPortaUp[c];
                        if (fVal) memPortaUp[c] = fVal;
                        if (activeRowNotes[c] >= 0 && pu) activeChanBend[c] = Math.max(-1, Math.min(1, activeChanBend[c] + (pu * 0.004 * ticks) / 8.0));
                    } else if (fCode === 0x02) {
                        var pd = fVal || memPortaDn[c];
                        if (fVal) memPortaDn[c] = fVal;
                        if (activeRowNotes[c] >= 0 && pd) activeChanBend[c] = Math.max(-1, Math.min(1, activeChanBend[c] - (pd * 0.004 * ticks) / 8.0));
                    } else if (fCode === 0x03 || fCode === 0x05) {
                        if (fCode === 0x03 && fVal > 0) activeChanTonePortaSpd[c] = fVal;
                        if (activeRowNotes[c] >= 0 && activeChanTargetNote[c] >= 0 && activeChanTonePortaSpd[c] > 0) {
                            var tb = Math.max(-1, Math.min(1, (activeChanTargetNote[c] - activeRowNotes[c]) / 16.0));
                            var sb = (activeChanTonePortaSpd[c] / 16.0) * (1.0 / 16.0) * ticks;
                            if (activeChanBend[c] < tb) activeChanBend[c] = Math.min(tb, activeChanBend[c] + sb);
                            else if (activeChanBend[c] > tb) activeChanBend[c] = Math.max(tb, activeChanBend[c] - sb);
                        }
                        if (fCode === 0x05) {
                            var vs5 = fVal || memVolSlide[c];
                            if (fVal) memVolSlide[c] = fVal;
                            var u5 = (vs5 >> 4) & 0x0F, d5 = vs5 & 0x0F;
                            activeChanVol[c] = Math.max(0, Math.min(1, activeChanVol[c] + (u5 > 0 ? u5 : -d5) * (ticks / 64.0)));
                            activeChanCxx[c] = 1; volDirty[c] = 1;
                        }
                    } else if (fCode === 0x04 || fCode === 0x06) {
                        if (fCode === 0x04 && fVal > 0) {
                            var vh = (fVal & 0xF0) || (memVib[c] & 0xF0);
                            var vl = (fVal & 0x0F) || (memVib[c] & 0x0F);
                            memVib[c] = vh | vl;
                        }
                        if (fCode === 0x06) {
                            var vs6 = fVal || memVolSlide[c];
                            if (fVal) memVolSlide[c] = fVal;
                            var u6 = (vs6 >> 4) & 0x0F, d6 = vs6 & 0x0F;
                            activeChanVol[c] = Math.max(0, Math.min(1, activeChanVol[c] + (u6 > 0 ? u6 : -d6) * (ticks / 64.0)));
                            activeChanCxx[c] = 1; volDirty[c] = 1;
                        }
                    } else if (fCode === 0x08) {
                        activeChanPan[c] = (fVal / 127.5) - 1.0;
                        panDirty[c] = 1;
                    } else if (fCode === 0x0A) {
                        var vs = fVal || memVolSlide[c];
                        if (fVal) memVolSlide[c] = fVal;
                        var uA = (vs >> 4) & 0x0F, dA = vs & 0x0F;
                        activeChanVol[c] = Math.max(0, Math.min(1, activeChanVol[c] + (uA > 0 ? uA : -dA) * (ticks / 64.0)));
                        activeChanCxx[c] = 1; volDirty[c] = 1;
                    } else if (fCode === 0x0C) {
                        activeChanVol[c] = Math.min(64, fVal) / 64.0;
                        activeChanCxx[c] = 1; volDirty[c] = 1;
                    } else if (fCode === 0x0E) {
                        var sub = fVal >> 4, arg = fVal & 0x0F;
                        if (sub === 0x01 && activeRowNotes[c] >= 0) activeChanBend[c] = Math.min(1, activeChanBend[c] + (arg * 0.004) / 8.0);
                        else if (sub === 0x02 && activeRowNotes[c] >= 0) activeChanBend[c] = Math.max(-1, activeChanBend[c] - (arg * 0.004) / 8.0);
                        else if (sub === 0x0A) { activeChanVol[c] = Math.min(1, activeChanVol[c] + arg / 64.0); activeChanCxx[c] = 1; volDirty[c] = 1; }
                        else if (sub === 0x0B) { activeChanVol[c] = Math.max(0, activeChanVol[c] - arg / 64.0); activeChanCxx[c] = 1; volDirty[c] = 1; }
                        else if (sub === 0x0C) { activeRowNotes[c] = -1; activeChanTargetNote[c] = -1; }
                    } else if (fCode === 0x55) activeChanSynthFx[c][0] = (fVal / 255) * 10;
                    else if (fCode === 0x56) activeChanSynthFx[c][3] = fVal / 255;
                    else if (fCode === 0x57) activeChanSynthFx[c][1] = 60 * Math.pow(300, fVal / 255);
                    else if (fCode === 0x58) activeChanSynthFx[c][2] = 0.7 + (fVal / 255) * 9.0;
                    else if (fCode === 0x59) activeChanSynthFx[c][4] = fVal & 63;
                    else if (fCode === 0x5A) activeChanSynthFx[c][5] = Math.round((fVal / 255) * 65535);
                    else if (fCode === 0x5D) { activeChanFxSend[c] = fVal / 255; fxSendDirty[c] = 1; }
                };
                simFx(fx, fv);
                if (cell.fx2 || cell.fv2) simFx(cell.fx2, cell.fv2);
            }
            simSec += rowSpeed * (2.5 / Math.max(40, simBpm * st.tempoFactor));
            return { jumpOrd: jumpOrd, brkRow: brkRow };
        }

        // First try authentic playback-order walk (following Bxx/Dxx jumps with cycle guard)
        var curO = 0, curR = 0, steps = 0, reached = false;
        var visited = {};
        while (steps < 8192) {
            if (curO === tOrd && curR === tRow) { reached = true; break; }
            var key = (curO << 9) | curR;
            if (visited[key]) break;
            visited[key] = 1;
            var patO = song.patterns[song.orders[curO] || 0] || song.patterns[0];
            if (!patO) break;
            var res = simulateRow(patO, curR);
            steps++;
            if (res.jumpOrd >= 0 || res.brkRow >= 0) {
                curO = (res.jumpOrd >= 0) ? res.jumpOrd : (curO + 1);
                curR = Math.max(0, res.brkRow >= 0 ? res.brkRow : 0);
                if (curO >= song.orders.length) break;
            } else {
                curR++;
                if (curR >= (patO.rows || 64)) {
                    curR = 0;
                    curO++;
                    if (curO >= song.orders.length) break;
                }
            }
        }
        // Fallback linear walk if target (ord, row) lies past a Bxx loop jump
        if (!reached && (tOrd > 0 || tRow > 0)) {
            resetTrackerRuntimeState();
            simBpm = song.bpm || 128;
            simSpd = song.speed || 6;
            simSec = 0;
            volDirty.fill(0); panDirty.fill(0); fxSendDirty.fill(0);
            for (var oi = 0; oi <= tOrd; oi++) {
                var pLin = song.patterns[song.orders[oi] || 0] || song.patterns[0];
                if (!pLin) continue;
                var rEnd = (oi === tOrd) ? tRow : (pLin.rows || 64);
                for (var ri = 0; ri < rEnd; ri++) simulateRow(pLin, ri);
            }
        }

        st.bpm = simBpm;
        st.speed = simSpd;
        st.sec = simSec;

        if (!emitToAudio) return;
        var audio = getAudio();
        if (!audio || !audio.dspScheduleBatch) return;
        var tNow = (atTime !== undefined) ? atTime : ((audio.getAudioTime ? audio.getAudioTime().currentTime : 0) + 0.01);
        var cmds = [];
        var targetRowData = (tPat && tPat.data && tPat.data[tRow]) || [];

        for (var c2 = 0; c2 < nCh; c2++) {
            var p2 = activeChanPart[c2] & 15;
            if (volDirty[c2] || panDirty[c2] || fxSendDirty[c2]) {
                cmds.push({
                    type: "partMix",
                    part: p2,
                    vol: volDirty[c2] ? activeChanVol[c2] : -1,
                    pan: panDirty[c2] ? activeChanPan[c2] : -2,
                    fxSend: fxSendDirty[c2] ? activeChanFxSend[c2] : -1,
                    atTime: tNow,
                    tag: "trk"
                });
            }
            var sfx = activeChanSynthFx[c2];
            for (var pid in sfx) {
                if (Object.prototype.hasOwnProperty.call(sfx, pid)) {
                    cmds.push({ type: "opParamRt", part: p2, op: -1, paramId: Number(pid), val: sfx[pid], atTime: tNow, tag: "trk" });
                }
            }
            if (activeRowNotes[c2] >= 0 && isChannelAudible(c2) && activeChanVol[c2] > 0.005) {
                var tCell = targetRowData[c2];
                var immediateOverwrite = tCell && (tCell.n !== null) && (tCell.fx !== 0x03 && tCell.fx !== 0x05);
                if (!immediateOverwrite) {
                    cmds.push({ type: "noteOn", part: p2, note: activeRowNotes[c2], vel: Math.max(14, activeChanVel[c2]), ch: 0, atTime: tNow, tag: "trk" });
                    if (Math.abs(activeChanBend[c2]) > 0.0005) {
                        cmds.push({ type: "pitchBend", part: p2, bend: activeChanBend[c2], ch: 0, atTime: tNow, tag: "trk" });
                    }
                }
            }
        }
        if (cmds.length > 0) audio.dspScheduleBatch(cmds);
    }

    function reconstructStreamState(targetSec, atTime) {
        var stream = st.song && (st.song.vgmStream || st.song.midiStream);
        if (!stream || !stream.events) return;
        var audio = getAudio();
        var evs = stream.events;
        var held = {};       // "ch:note" -> { ch, part, note, vel }
        var lastPatch = {};  // ch -> patch
        var lastBend = {};   // ch -> val
        var lastCc = {};     // "ch:cc" -> { part, cc, val }

        for (var i = 0; i < evs.length; i++) {
            var ev = evs[i];
            if (ev.sec >= targetSec) break;
            var ch = ev.ch % 16;
            var part = ((st.song.channelCfg[ch] && st.song.channelCfg[ch].part) !== undefined)
                ? (st.song.channelCfg[ch].part & 15) : ch;
            if (ev.type === "on") {
                var midi = Math.max(12, Math.min(115, (ev.note | 0) + st.pitchSemis));
                held[ch + ":" + midi] = { ch: ch, part: part, note: midi, vel: ev.vel || 108 };
                if (ev.patch) lastPatch[ch] = ev.patch;
            } else if (ev.type === "off") {
                var midiOff = Math.max(12, Math.min(115, (ev.note | 0) + st.pitchSemis));
                delete held[ch + ":" + midiOff];
            } else if (ev.type === "bend") {
                lastBend[ch] = { part: part, val: (ev.val || 0) * (2.0 / 16.0) };
            } else if (ev.type === "cc") {
                lastCc[ch + ":" + ev.cc] = { part: part, cc: ev.cc, val: ev.val };
            }
        }

        if (!audio) return;
        for (var pch in lastPatch) {
            if (Object.prototype.hasOwnProperty.call(lastPatch, pch)) {
                var rp = lastPatch[pch];
                st.vgmActivePatches[Number(pch)] = rp;
                if (audio.sendCommand && rp.ch >= 1 && rp.ch <= 16) {
                    audio.sendCommand({
                        cmd: "import_chip_patch",
                        chip: rp.chip, part: rp.ch, name: rp.name,
                        alg: rp.alg, fb: rp.fb, ams: rp.ams || 0, ops: rp.ops,
                        select_part: false, push_undo: false
                    });
                }
            }
        }
        var tNow = (atTime !== undefined) ? atTime : ((audio.getAudioTime ? audio.getAudioTime().currentTime : 0) + 0.01);
        var cmds = [];
        for (var ck in lastCc) {
            if (Object.prototype.hasOwnProperty.call(lastCc, ck)) {
                var cEv = lastCc[ck];
                cmds.push({ type: "cc", part: cEv.part, cc: cEv.cc, val: cEv.val, ch: 0, atTime: tNow, tag: "trk" });
            }
        }
        for (var bk in lastBend) {
            if (Object.prototype.hasOwnProperty.call(lastBend, bk)) {
                var bEv = lastBend[bk];
                cmds.push({ type: "pitchBend", part: bEv.part, bend: bEv.val, ch: 0, atTime: tNow, tag: "trk" });
            }
        }
        for (var hk in held) {
            if (Object.prototype.hasOwnProperty.call(held, hk)) {
                var hEv = held[hk];
                if (isChannelAudible(hEv.ch)) {
                    cmds.push({ type: "noteOn", part: hEv.part, note: hEv.note, vel: hEv.vel, ch: 0, atTime: tNow, tag: "trk" });
                }
            }
        }
        if (cmds.length > 0 && audio.dspScheduleBatch) audio.dspScheduleBatch(cmds);
    }

    function scheduleTrackerTick(atTime) {
        var song = st.song;
        if (!song || !song.patterns || !song.orders.length) return;
        var patIdx = song.orders[st.order % song.orders.length] || 0;
        var pat = song.patterns[patIdx] || song.patterns[0];
        if (!pat) return;
        st.pattern = patIdx;
        var audio = getAudio();
        var cmds = [];
        var nCh = Math.min(32, song.channels || 8);

        if (st.tick === 0) {
            var rowData = pat.data[st.row] || [];
            var jumpOrder = -1, breakRow = -1;
            for (var c = 0; c < nCh; c++) {
                var cell = rowData[c];
                var chCfg = song.channelCfg[c] || { part: c % 16, oct: 0, pan: 0, vol: 0.85 };
                var defaultPart = (chCfg.part !== undefined ? chCfg.part : (c % 16)) & 15;
                var part = (!song.useChannelParts && cell && cell.i > 0) ? ((cell.i - 1) & 15) : defaultPart;
                var prevHadPitchMod = (activeChanArp[c] > 0 || activeChanVib[c] > 0);
                activeChanArp[c] = 0;
                activeChanVib[c] = 0;
                activeChanPorta[c] = 0;
                activeChanVolSlide[c] = 0;

                if (!cell) {
                    if (prevHadPitchMod && activeRowNotes[c] >= 0) {
                        cmds.push({ type: "pitchBend", part: activeChanPart[c], bend: activeChanBend[c], ch: 0, atTime: atTime, tag: "trk" });
                    }
                    continue;
                }
                var audible = isChannelAudible(c);
                var fx = cell.fx | 0, fv = cell.fv | 0;

                // Speed / Tempo Fxx
                if (fx === 0x0F && fv > 0) {
                    if (fv < 0x20) st.speed = fv;
                    else st.bpm = fv;
                }
                if (fx === 0x0B) jumpOrder = fv % song.orders.length;
                if (fx === 0x0D) breakRow = ((fv >> 4) * 10) + (fv & 0x0F);

                // Note trigger / Note Off (EDx note delay: ignore if delayTicks >= st.speed)
                var delayTicks = (fx === 0x0E && (fv >> 4) === 0x0D) ? (fv & 0x0F) : 0;
                var skipDelayedNote = (delayTicks >= st.speed);
                var tickSec = 2.5 / Math.max(40, st.bpm * st.tempoFactor);
                var evTime = atTime + delayTicks * tickSec;

                if (cell.n !== null && cell.n >= 0 && audible && !skipDelayedNote) {
                    var midi = Math.max(12, Math.min(115, cell.n + (chCfg.oct || 0) * 12 + st.pitchSemis));
                    var vel = (cell.v >= 0) ? Math.max(14, Math.min(127, Math.round((cell.v / 64) * 127))) : 108;
                    var volScale = song.useChannelParts ? 0.55 : 0.75;

                    if ((fx === 0x03 || fx === 0x05) && activeRowNotes[c] >= 0) {
                        // Tone Portamento 3xx / 5xy: smoothly glide current note toward target midi
                        activeChanTargetNote[c] = midi;
                        if (fx === 0x03 && fv > 0) activeChanTonePortaSpd[c] = fv;
                    } else {
                        if (activeRowNotes[c] >= 0) {
                            cmds.push({ type: "noteOff", part: activeChanPart[c], note: activeRowNotes[c], ch: 0, atTime: evTime, tag: "trk" });
                        }
                        if (fx === 0x0C && fv === 0) {
                            // C00 on note row: mute cleanly without firing a transient click
                            activeRowNotes[c] = -1;
                            activeChanTargetNote[c] = -1;
                            activeChanVol[c] = 0;
                            activeChanCxx[c] = 1;
                            cmds.push({ type: "partMix", part: part, vol: 0, pan: -2, fxSend: -1, atTime: evTime, tag: "trk" });
                        } else {
                            if (fx === 0x0C) {
                                activeChanVol[c] = (Math.min(64, fv) / 64.0) * volScale;
                                activeChanCxx[c] = 1;
                                cmds.push({ type: "partMix", part: part, vol: activeChanVol[c], pan: -2, fxSend: -1, atTime: evTime, tag: "trk" });
                            } else if (activeChanCxx[c]) {
                                activeChanCxx[c] = 0;
                                var baseVol = (chCfg.vol !== undefined ? chCfg.vol : 0.85) * volScale;
                                activeChanVol[c] = baseVol;
                                cmds.push({ type: "partMix", part: part, vol: baseVol, pan: -2, fxSend: -1, atTime: evTime, tag: "trk" });
                            }
                            cmds.push({ type: "noteOn", part: part, note: midi, vel: vel, ch: 0, atTime: evTime, tag: "trk" });
                            activeRowNotes[c] = midi;
                            activeChanPart[c] = part;
                            activeChanVel[c] = vel;
                            activeChanTargetNote[c] = -1;
                            activeChanBend[c] = 0;
                            cmds.push({ type: "pitchBend", part: part, bend: 0, ch: 0, atTime: evTime, tag: "trk" });
                            st.chVus[c] = Math.min(1.0, (vel / 127) * 0.95);
                        }
                    }
                } else if ((cell.n === -1 || cell.n === -2) && !skipDelayedNote) {
                    if (activeRowNotes[c] >= 0) {
                        cmds.push({ type: "noteOff", part: activeChanPart[c], note: activeRowNotes[c], ch: 0, atTime: evTime, tag: "trk" });
                        activeRowNotes[c] = -1;
                        activeChanTargetNote[c] = -1;
                    }
                } else if (cell.n === null && cell.i > 0 && fx !== 0x0C) {
                    // Ghost instrument volume reset (e.g. ProTracker --- 09 ---)
                    activeChanCxx[c] = 0;
                    var gScale = song.useChannelParts ? 0.55 : 0.75;
                    var gVol = (chCfg.vol !== undefined ? chCfg.vol : 0.85) * gScale;
                    activeChanVol[c] = gVol;
                    var gPart = (activeRowNotes[c] >= 0) ? activeChanPart[c] : part;
                    cmds.push({ type: "partMix", part: gPart, vol: gVol, pan: -2, fxSend: -1, atTime: atTime, tag: "trk" });
                } else if (prevHadPitchMod && activeRowNotes[c] >= 0) {
                    cmds.push({ type: "pitchBend", part: activeChanPart[c], bend: activeChanBend[c], ch: 0, atTime: atTime, tag: "trk" });
                }

                // Standard & PhaseEngine FX (fx & fx2) with authentic ProTracker/XM effect memory!
                var fxPart = (activeRowNotes[c] >= 0 && cell.n === null) ? activeChanPart[c] : part;
                var applyFx = function (fCode, fVal) {
                    if (!fCode && !fVal) return;
                    if (fCode === 0x00 && fVal > 0) activeChanArp[c] = fVal;
                    else if (fCode === 0x01) {
                        var pu = fVal || memPortaUp[c];
                        if (fVal) memPortaUp[c] = fVal;
                        activeChanPorta[c] = pu;
                    } else if (fCode === 0x02) {
                        var pd = fVal || memPortaDn[c];
                        if (fVal) memPortaDn[c] = fVal;
                        activeChanPorta[c] = -pd;
                    } else if (fCode === 0x03) {
                        if (fVal > 0) activeChanTonePortaSpd[c] = fVal;
                    } else if (fCode === 0x04) {
                        if (fVal > 0) {
                            var vh = (fVal & 0xF0) || (memVib[c] & 0xF0);
                            var vl = (fVal & 0x0F) || (memVib[c] & 0x0F);
                            memVib[c] = vh | vl;
                        }
                        activeChanVib[c] = memVib[c] || fVal;
                    } else if (fCode === 0x05) { // Tone Porta + Vol Slide
                        var vs5 = fVal || memVolSlide[c];
                        if (fVal) memVolSlide[c] = fVal;
                        activeChanVolSlide[c] = ((vs5 >> 4) > 0) ? (vs5 >> 4) : -(vs5 & 0x0F);
                    } else if (fCode === 0x06) { // Vibrato + Vol Slide
                        activeChanVib[c] = memVib[c] || 0x44;
                        var vs6 = fVal || memVolSlide[c];
                        if (fVal) memVolSlide[c] = fVal;
                        activeChanVolSlide[c] = ((vs6 >> 4) > 0) ? (vs6 >> 4) : -(vs6 & 0x0F);
                    } else if (fCode === 0x08) {
                        activeChanPan[c] = (fVal / 127.5) - 1.0;
                        cmds.push({ type: "partMix", part: fxPart, vol: -1, pan: activeChanPan[c], fxSend: -1, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x0A) { // Volume Slide Axy
                        var vs = fVal || memVolSlide[c];
                        if (fVal) memVolSlide[c] = fVal;
                        activeChanVolSlide[c] = ((vs >> 4) > 0) ? (vs >> 4) : -(vs & 0x0F);
                    } else if (fCode === 0x0C) {
                        if (cell.n !== null && cell.n >= 0 && fx === 0x0C && fCode === fx && fVal === fv && !skipDelayedNote) return;
                        var vSc = song.useChannelParts ? 0.55 : 0.75;
                        activeChanVol[c] = (Math.min(64, fVal) / 64.0) * vSc;
                        activeChanCxx[c] = 1;
                        cmds.push({ type: "partMix", part: fxPart, vol: activeChanVol[c], pan: -2, fxSend: -1, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x0E) {
                        var sub = fVal >> 4, arg = fVal & 0x0F;
                        var vScE = song.useChannelParts ? 0.55 : 0.75;
                        if (sub === 0x01 && activeRowNotes[c] >= 0) {
                            activeChanBend[c] = Math.min(1, activeChanBend[c] + (arg * 0.004) / 8.0);
                            cmds.push({ type: "pitchBend", part: fxPart, bend: activeChanBend[c], ch: 0, atTime: atTime, tag: "trk" });
                        } else if (sub === 0x02 && activeRowNotes[c] >= 0) {
                            activeChanBend[c] = Math.max(-1, activeChanBend[c] - (arg * 0.004) / 8.0);
                            cmds.push({ type: "pitchBend", part: fxPart, bend: activeChanBend[c], ch: 0, atTime: atTime, tag: "trk" });
                        } else if (sub === 0x0A) {
                            activeChanVol[c] = Math.min(vScE, activeChanVol[c] + (arg / 64.0) * vScE);
                            activeChanCxx[c] = 1;
                            cmds.push({ type: "partMix", part: fxPart, vol: activeChanVol[c], pan: -2, fxSend: -1, atTime: atTime, tag: "trk" });
                        } else if (sub === 0x0B) {
                            activeChanVol[c] = Math.max(0, activeChanVol[c] - (arg / 64.0) * vScE);
                            activeChanCxx[c] = 1;
                            cmds.push({ type: "partMix", part: fxPart, vol: activeChanVol[c], pan: -2, fxSend: -1, atTime: atTime, tag: "trk" });
                        } else if (sub === 0x0C) {
                            // ECx Note Cut
                            var cutT = atTime + arg * tickSec;
                            if (activeRowNotes[c] >= 0) {
                                cmds.push({ type: "noteOff", part: activeChanPart[c], note: activeRowNotes[c], ch: 0, atTime: cutT, tag: "trk" });
                                activeRowNotes[c] = -1;
                            }
                        }
                    }
                    // PhaseEngine-Exclusive Synth FX (0x51..0x5D = Z1..ZD)
                    else if (fCode === 0x55) { // Z5xx FM Feedback
                        var fbv = (fVal / 255) * 10;
                        activeChanSynthFx[c][0] = fbv;
                        cmds.push({ type: "opParamRt", part: fxPart, op: -1, paramId: 0, val: fbv, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x56) { // Z6xx Morph Balance 0..1
                        var mbv = fVal / 255;
                        activeChanSynthFx[c][3] = mbv;
                        cmds.push({ type: "opParamRt", part: fxPart, op: -1, paramId: 3, val: mbv, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x57) { // Z7xx Filter Cutoff (log 60..18000 Hz)
                        var hz = 60 * Math.pow(300, fVal / 255);
                        activeChanSynthFx[c][1] = hz;
                        cmds.push({ type: "opParamRt", part: fxPart, op: -1, paramId: 1, val: hz, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x58) { // Z8xx Filter Resonance
                        var qv = 0.7 + (fVal / 255) * 9.0;
                        activeChanSynthFx[c][2] = qv;
                        cmds.push({ type: "opParamRt", part: fxPart, op: -1, paramId: 2, val: qv, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x59) { // Z9xx Wavetable Bank
                        var wb = fVal & 63;
                        activeChanSynthFx[c][4] = wb;
                        cmds.push({ type: "opParamRt", part: fxPart, op: -1, paramId: 4, val: wb, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x5A) { // ZAxx Phase Distortion / Duty
                        var pdv = Math.round((fVal / 255) * 65535);
                        activeChanSynthFx[c][5] = pdv;
                        cmds.push({ type: "opParamRt", part: fxPart, op: -1, paramId: 5, val: pdv, atTime: atTime, tag: "trk" });
                    } else if (fCode === 0x5D) { // ZDxx Master FX Send
                        activeChanFxSend[c] = fVal / 255;
                        cmds.push({ type: "partMix", part: fxPart, vol: -1, pan: -2, fxSend: activeChanFxSend[c], atTime: atTime, tag: "trk" });
                    }
                };
                applyFx(fx, fv);
                if (cell.fx2 || cell.fv2) applyFx(cell.fx2, cell.fv2);
            }

            // Advance row/order pointers after scheduling tick 0
            st._pendingJump = jumpOrder;
            st._pendingBreak = breakRow;
        } else {
            // Sub-row ticks (1..speed-1): Arpeggio 0xy, Vibrato 4xy/6xy, Portamento 1xx/2xx/3xx/5xy, Volume Slide Axy/5xy/6xy
            var vScSub = song.useChannelParts ? 0.55 : 0.75;
            for (var c2 = 0; c2 < nCh; c2++) {
                if (activeRowNotes[c2] < 0) continue;
                var part2 = activeChanPart[c2] & 15;
                if (activeChanArp[c2] > 0) {
                    var step = st.tick % 3;
                    var semi = step === 0 ? 0 : (step === 1 ? (activeChanArp[c2] >> 4) : (activeChanArp[c2] & 15));
                    cmds.push({ type: "pitchBend", part: part2, bend: Math.max(-1, Math.min(1, semi / 16.0)), ch: 0, atTime: atTime, tag: "trk" });
                } else if (activeChanVib[c2] > 0) {
                    var spd = (activeChanVib[c2] >> 4) || 4;
                    var dep = (activeChanVib[c2] & 15) / 15.0;
                    var b = activeChanBend[c2] + Math.sin(tickCountGlobal * spd * 0.25) * dep * (0.65 / 16.0);
                    cmds.push({ type: "pitchBend", part: part2, bend: Math.max(-1, Math.min(1, b)), ch: 0, atTime: atTime, tag: "trk" });
                } else if (activeChanTargetNote[c2] >= 0 && activeChanTonePortaSpd[c2] > 0) {
                    var targetBend = Math.max(-1, Math.min(1, (activeChanTargetNote[c2] - activeRowNotes[c2]) / 16.0));
                    var stepB = (activeChanTonePortaSpd[c2] / 16.0) * (1.0 / 16.0);
                    if (activeChanBend[c2] < targetBend) activeChanBend[c2] = Math.min(targetBend, activeChanBend[c2] + stepB);
                    else if (activeChanBend[c2] > targetBend) activeChanBend[c2] = Math.max(targetBend, activeChanBend[c2] - stepB);
                    cmds.push({ type: "pitchBend", part: part2, bend: activeChanBend[c2], ch: 0, atTime: atTime, tag: "trk" });
                } else if (activeChanPorta[c2] !== 0) {
                    activeChanBend[c2] = Math.max(-1, Math.min(1, activeChanBend[c2] + (activeChanPorta[c2] * 0.004) / 8.0));
                    cmds.push({ type: "pitchBend", part: part2, bend: activeChanBend[c2], ch: 0, atTime: atTime, tag: "trk" });
                }
                if (activeChanVolSlide[c2] !== 0) {
                    activeChanVol[c2] = Math.max(0, Math.min(vScSub, activeChanVol[c2] + (activeChanVolSlide[c2] / 64.0) * vScSub));
                    activeChanCxx[c2] = 1;
                    cmds.push({ type: "partMix", part: part2, vol: activeChanVol[c2], pan: -2, fxSend: -1, atTime: atTime, tag: "trk" });
                }
            }
        }

        if (cmds.length > 0 && audio && audio.dspScheduleBatch) {
            audio.dspScheduleBatch(cmds);
        }

        // Advance tick -> row -> order
        tickCountGlobal++;
        st.tick++;
        if (st.tick >= st.speed) {
            st.tick = 0;
            if (st._pendingJump >= 0 || st._pendingBreak >= 0) {
                if (!st.playPatternOnly) {
                    st.order = (st._pendingJump >= 0) ? st._pendingJump : ((st.order + 1) % song.orders.length);
                }
                st.row = Math.max(0, st._pendingBreak >= 0 ? st._pendingBreak : 0);
                st._pendingJump = -1; st._pendingBreak = -1;
            } else {
                st.row++;
                if (st.abLoop.enabled && (st.order > st.abLoop.bOrd || (st.order === st.abLoop.bOrd && st.row > st.abLoop.bRow))) {
                    st.order = st.abLoop.aOrd;
                    st.row = st.abLoop.aRow;
                } else if (st.row >= pat.rows) {
                    st.row = 0;
                    if (!st.playPatternOnly) {
                        st.order++;
                        if (st.order >= song.orders.length) {
                            if (st.loop) st.order = 0;
                            else { stop(); emit("ended", getSnapshot()); return; }
                        }
                    }
                }
            }
        }
    }

    function scheduleStreamSlice(nowSec, horizonSec) {
        var stream = st.song.vgmStream || st.song.midiStream;
        if (!stream) return;
        var audio = getAudio();
        var evs = stream.events;
        var rate = st.tempoFactor || 1.0;
        var relHorizon = (horizonSec - streamStartTime) * rate;
        var cmds = [];

        while (streamCursor < evs.length && evs[streamCursor].sec <= relHorizon) {
            var ev = evs[streamCursor++];
            var evTime = streamStartTime + (ev.sec / rate);
            var ch = ev.ch % 16;
            var part = ((st.song.channelCfg[ch] && st.song.channelCfg[ch].part) !== undefined)
                ? (st.song.channelCfg[ch].part & 15) : ch;
            if (!isChannelAudible(ch)) continue;
            if (ev.type === "on") {
                var midi = Math.max(12, Math.min(115, (ev.note | 0) + st.pitchSemis));
                cmds.push({ type: "noteOn", part: part, note: midi, vel: ev.vel || 108, ch: 0, atTime: evTime, tag: "trk" });
                st.chVus[ch] = Math.min(1.0, ((ev.vel || 108) / 127) * 0.95);
                if (ev.patch) {
                    st.vgmActivePatches[ch] = ev.patch;
                }
            } else if (ev.type === "off") {
                var midiOff = Math.max(12, Math.min(115, (ev.note | 0) + st.pitchSemis));
                cmds.push({ type: "noteOff", part: part, note: midiOff, ch: 0, atTime: evTime, tag: "trk" });
            } else if (ev.type === "bend") {
                // MIDI/VGM bend events are normalized to ±2 semitones; scale to Part's pb_range=16
                cmds.push({ type: "pitchBend", part: part, bend: (ev.val || 0) * (2.0 / 16.0), ch: 0, atTime: evTime, tag: "trk" });
            } else if (ev.type === "cc") {
                cmds.push({ type: "cc", part: part, cc: ev.cc, val: ev.val, ch: 0, atTime: evTime, tag: "trk" });
            }
        }
        if (cmds.length > 0 && audio && audio.dspScheduleBatch) {
            audio.dspScheduleBatch(cmds);
        }
        st.sec = Math.max(0, (nowSec - streamStartTime) * rate);
        // Update row display synced to stream time
        var stepSec = 60.0 / (Math.max(40, st.bpm) * 4);
        var gRow = Math.floor(st.sec / stepSec);
        st.order = Math.min(Math.max(0, st.song.orders.length - 1), Math.floor(gRow / 64));
        st.pattern = st.song.orders[st.order] || 0;
        st.row = gRow % 64;

        if (st.sec >= stream.duration) {
            if (st.loop) {
                streamCursor = 0;
                streamStartTime = nowSec + 0.05;
                if (audio && audio.dspPanic) audio.dspPanic(-1);
            } else {
                stop();
                emit("ended", getSnapshot());
            }
        }
    }

    function lookaheadPump() {
        if (!st.playing) return;
        var audio = getAudio();
        var tInfo = audio && audio.getAudioTime ? audio.getAudioTime() : { currentTime: performance.now() / 1000 };
        var now = tInfo.currentTime;
        var horizon = now + 0.095; // 95ms lookahead -> zero jitter even under heavy UI/WebGL work!

        // Pull live per-part VUs from PhaseEngine AudioWorklet
        if (audio && audio.getPartVus) {
            var pVus = audio.getPartVus();
            var nCh = Math.min(16, st.song.channels || 8);
            for (var c = 0; c < nCh; c++) {
                var cfgC = st.song.channelCfg[c];
                var p = (cfgC && cfgC.part !== undefined ? cfgC.part : c) & 15;
                st.chVus[c] = Math.max(pVus[p] || 0, st.chVus[c] * 0.78);
            }
        }

        if (st.mode === "tracker") {
            if (nextStepTime < now - 0.15) nextStepTime = now + 0.01;
            var guard = 0;
            var isV2 = useV2Replayer();
            while (nextStepTime < horizon && guard < 32 && st.playing) {
                var tickSec;
                if (isV2) {
                    var stepRes = replayer.stepTick(nextStepTime, { loopPattern: st.playPatternOnly, loop: st.loop, abLoop: st.abLoop });
                    tickSec = stepRes.tickSec || (2.5 / Math.max(40, st.bpm * st.tempoFactor));
                    var tel = replayer.getTelemetry();
                    st.order = tel.order;
                    st.pattern = tel.pattern;
                    st.row = tel.row;
                    st.tick = tel.tick;
                    st.bpm = tel.bpm;
                    st.speed = tel.speed;
                    for (var vc = 0; vc < Math.min(32, st.song.channels || 8); vc++) {
                        st.chVus[vc] = Math.max(tel.chVus[vc] || 0, st.chVus[vc] * 0.85);
                        tel.chVus[vc] *= 0.82;
                    }
                    if (stepRes.ended) {
                        stop();
                        emit("ended", getSnapshot());
                        return;
                    }
                } else {
                    tickSec = 2.5 / Math.max(40, st.bpm * st.tempoFactor);
                    scheduleTrackerTick(nextStepTime);
                }
                if (!st.playing) break;
                nextStepTime += tickSec;
                st.sec += tickSec;
                guard++;
            }
        } else if (st.mode === "midi" || st.mode === "vgm") {
            scheduleStreamSlice(now, horizon);
        }
        syncNowPlayingHud(false);
        emit("telem", getSnapshot());
    }

    // ==================== Transport & Routing Controls ====================
    function play(patternOnly) {
        var audio = getAudio();
        if (audio && audio.resume) audio.resume();
        st.playPatternOnly = !!patternOnly;
        st.playing = true;
        if (audio && audio.setTransportActive) audio.setTransportActive("tracker", true);

        if (st.mode === "openmpt" && st.mptNode) {
            st.mptNode.port.postMessage({ type: "play" });
        } else {
            var tInfo = audio && audio.getAudioTime ? audio.getAudioTime() : { currentTime: performance.now() / 1000 };
            nextStepTime = tInfo.currentTime + 0.03;
            streamStartTime = tInfo.currentTime - (st.sec / (st.tempoFactor || 1));
            if (st.mode === "tracker") {
                if (useV2Replayer() && !st._v2SyncedOnce) {
                    st._v2SyncedOnce = true;
                    replayer.syncBanks();
                }
                if (trackerNeedsReconstruct || st.order > 0 || st.row > 0) {
                    trackerNeedsReconstruct = false;
                    reconstructTrackerState(st.order, st.row, true, nextStepTime - 0.005);
                }
            } else if (st.mode === "midi" || st.mode === "vgm") {
                if (streamNeedsReconstruct || st.sec > 0) {
                    streamNeedsReconstruct = false;
                    reconstructStreamState(st.sec, tInfo.currentTime + 0.01);
                }
            }
            ensureTimerDriver(lookaheadPump);
        }
        syncNowPlayingHud(true);
        emit("state", getSnapshot());
    }

    function pause() {
        st.playing = false;
        stopTimerDriver();
        var audio = getAudio();
        if (audio && audio.setTransportActive) audio.setTransportActive("tracker", false);
        if (audio && audio.dspClearScheduled) audio.dspClearScheduled("trk");
        if (st.mode === "openmpt" && st.mptNode) {
            st.mptNode.port.postMessage({ type: "pause" });
        } else if (audio && audio.dspPanic) {
            audio.dspPanic(-1);
        }
        if (st.mode === "tracker") trackerNeedsReconstruct = true;
        if (st.mode === "midi" || st.mode === "vgm") streamNeedsReconstruct = true;
        if (replayer) replayer.stopAllAdhoc();
        activeRowNotes.fill(-1);
        activeChanTargetNote.fill(-1);
        syncNowPlayingHud(true);
        emit("state", getSnapshot());
    }

    function stop() {
        st.playing = false;
        stopTimerDriver();
        if (replayer) { replayer.stopAllAdhoc(); replayer.resetState(); }
        var audio = getAudio();
        if (audio && audio.setTransportActive) audio.setTransportActive("tracker", false);
        if (audio && audio.dspClearScheduled) audio.dspClearScheduled("trk");
        if (audio && audio.dspPanic) audio.dspPanic(-1);
        if (st.mode === "openmpt" && st.mptNode) {
            st.mptNode.port.postMessage({ type: "stop" });
        }
        st.order = 0;
        var o0 = st.song && st.song.orders && st.song.orders[0];
        st.pattern = (o0 && typeof o0 === "object") ? (o0.pat | 0) : (o0 || 0);
        st.row = 0;
        st.tick = 0;
        st.sec = 0;
        if (st.song) {
            st.bpm = st.song.bpm || 128;
            st.speed = st.song.speed || 6;
        }
        streamCursor = 0;
        trackerNeedsReconstruct = false;
        streamNeedsReconstruct = false;
        resetTrackerRuntimeState();
        st.chVus.fill(0);
        syncNowPlayingHud(true);
        emit("state", getSnapshot());
    }

    function seekOrderRow(ord, row) {
        var maxOrd = Math.max(0, (st.song.orders.length || 1) - 1);
        st.order = Math.max(0, Math.min(maxOrd, ord | 0));
        var oe = st.song.orders[st.order];
        st.pattern = (oe && typeof oe === "object") ? (oe.pat | 0) : (oe || 0);
        var pat = st.song.patterns[st.pattern];
        st.row = Math.max(0, Math.min((pat ? pat.rows : 64) - 1, row | 0));
        st.tick = 0;
        if (st.mode === "openmpt" && st.mptNode) {
            st.mptNode.port.postMessage({ type: "seekOrderRow", ord: st.order, row: st.row });
        } else if (st.mode === "tracker") {
            var audio = getAudio();
            if (st.playing) {
                if (audio && audio.dspClearScheduled) audio.dspClearScheduled("trk");
                if (audio && audio.dspPanic) audio.dspPanic(-1);
                var tInfo = audio && audio.getAudioTime ? audio.getAudioTime() : { currentTime: performance.now() / 1000 };
                nextStepTime = tInfo.currentTime + 0.02;
                reconstructTrackerState(st.order, st.row, true, nextStepTime - 0.005);
                trackerNeedsReconstruct = false;
            } else {
                reconstructTrackerState(st.order, st.row, false);
                trackerNeedsReconstruct = true;
            }
        }
        emit("telem", getSnapshot());
    }

    function seekSeconds(sec) {
        var clamped = Math.max(0, Math.min(st.duration || 1, Number(sec) || 0));
        st.sec = clamped;
        if (st.mode === "openmpt" && st.mptNode) {
            st.mptNode.port.postMessage({ type: "seekSec", sec: clamped });
        } else if (st.mode === "midi" || st.mode === "vgm") {
            var stream = st.song.vgmStream || st.song.midiStream;
            if (stream) {
                streamCursor = 0;
                while (streamCursor < stream.events.length && stream.events[streamCursor].sec < clamped) streamCursor++;
                var audio = getAudio();
                var now = audio && audio.getAudioTime ? audio.getAudioTime().currentTime : 0;
                streamStartTime = now - clamped / (st.tempoFactor || 1);
                if (audio && audio.dspClearScheduled) audio.dspClearScheduled("trk");
                if (audio && audio.dspPanic) audio.dspPanic(-1);
                if (st.playing) {
                    reconstructStreamState(clamped, now + 0.01);
                    streamNeedsReconstruct = false;
                } else {
                    streamNeedsReconstruct = true;
                }
            }
        } else {
            var frac = st.duration > 0 ? (clamped / st.duration) : 0;
            var ord = Math.floor(frac * st.song.orders.length);
            seekOrderRow(ord, 0);
        }
        emit("telem", getSnapshot());
    }

    function pushMptRouting() {
        if (!st.mptNode || !st.song) return;
        var anySolo = false;
        for (var i = 0; i < st.song.channels; i++) if (st.chSoloed[i]) { anySolo = true; break; }
        var list = [];
        for (var c = 0; c < st.song.channels; c++) {
            var cfg = st.song.channelCfg[c] || { mode: 0, part: c % 16, oct: 0 };
            var muted = anySolo ? !st.chSoloed[c] : !!st.chMuted[c];
            list.push({ mode: muted ? 3 : cfg.mode, part: cfg.part & 15, oct: cfg.oct || 0 });
        }
        st.mptNode.port.postMessage({ type: "setAllRouting", list: list });
    }

    function setChannelRouting(ch, mode, part, oct) {
        if (!st.song || !st.song.channelCfg[ch]) return;
        var cfg = st.song.channelCfg[ch];
        if (mode !== undefined && mode !== null) cfg.mode = mode | 0;
        if (part !== undefined && part !== null) cfg.part = (part | 0) & 15;
        if (oct !== undefined && oct !== null) cfg.oct = Math.max(-2, Math.min(2, oct | 0));
        if (st.mode === "openmpt" && st.mptNode) {
            if (cfg.mode === 1 || cfg.mode === 2) {
                // Ensure the mapped PhaseEngine Part has a great FM voice loaded!
                syncPhaseEngineBank(st.song, st.fmProfile);
            }
            pushMptRouting();
        }
        emit("state", getSnapshot());
    }

    function applyFmResynthPreset(kind, profileName) {
        if (profileName) st.fmProfile = profileName;
        if (!st.song) return;
        var nCh = st.song.channels || 8;
        var anyFmActive = false;
        for (var c = 0; c < nCh; c++) {
            var cfg = st.song.channelCfg[c];
            if (!cfg) continue;
            if (kind === "orig") cfg.mode = 0;
            else if (kind === "full_fm") cfg.mode = 1;
            else if (kind === "hybrid") cfg.mode = (c % 2 === 0) ? 1 : 0;
            else if (kind === "layer") cfg.mode = 2;
            // kind === "preserve": keep each channel's existing routing mode untouched!
            if (cfg.mode === 1 || cfg.mode === 2) anyFmActive = true;
            var instName = (st.mptMeta && st.mptMeta.instNames[c]) || cfg.name;
            var medNote = (st.mptMeta && st.mptMeta.chMedianNotes[c]) || 60;
            var preset = F.classifyChannelPreset(c, instName, medNote, st.fmProfile);
            if (st.song.instruments[c % 16]) {
                st.song.instruments[c % 16].preset = preset;
                st.song.instruments[c % 16].name = preset.replace(/\.phv$/, "");
            }
            if (st.song.voices && st.song.voices[c % 16]) {
                st.song.voices[c % 16].preset = preset;
                st.song.voices[c % 16].name = preset.replace(/\.phv$/, "");
            }
        }
        if (kind !== "orig" && (anyFmActive || st.mode !== "openmpt")) syncPhaseEngineBank(st.song, st.fmProfile);
        if (st.mode === "openmpt") pushMptRouting();
        emit("state", getSnapshot());
    }

    function toggleChannelMute(ch) {
        st.chMuted[ch] = st.chMuted[ch] ? 0 : 1;
        if (st.song.channelCfg[ch]) st.song.channelCfg[ch].mute = !!st.chMuted[ch];
        if (st.mode === "openmpt") pushMptRouting();
        emit("state", getSnapshot());
    }

    function toggleChannelSolo(ch) {
        st.chSoloed[ch] = st.chSoloed[ch] ? 0 : 1;
        if (st.song.channelCfg[ch]) st.song.channelCfg[ch].solo = !!st.chSoloed[ch];
        if (st.mode === "openmpt") pushMptRouting();
        emit("state", getSnapshot());
    }

    function applyMptRenderSettings() {
        if (!st.mptNode) return;
        st.mptNode.port.postMessage({ type: "setTempoFactor", val: st.tempoFactor });
        st.mptNode.port.postMessage({ type: "setPitchFactor", val: Math.pow(2, st.pitchSemis / 12) });
        st.mptNode.port.postMessage({ type: "setRenderParam", param: 2, val: st.stereoSep }); // STEREOSEPARATION
        st.mptNode.port.postMessage({ type: "setRenderParam", param: 3, val: st.interpFilter }); // INTERPOLATIONFILTER
        if (st.amigaFilter === "auto") {
            st.mptNode.port.postMessage({ type: "setCtl", key: "render.resampler.emulate_amiga", val: "1" });
            st.mptNode.port.postMessage({ type: "setCtl", key: "render.resampler.emulate_amiga_type", val: "auto" });
        } else {
            st.mptNode.port.postMessage({ type: "setCtl", key: "render.resampler.emulate_amiga", val: st.amigaFilter === "off" ? "0" : "1" });
            if (st.amigaFilter !== "off") {
                st.mptNode.port.postMessage({ type: "setCtl", key: "render.resampler.emulate_amiga_type", val: st.amigaFilter });
            }
        }
        st.mptNode.port.postMessage({ type: "setLoop", loop: st.loop });
        st.mptNode.port.postMessage(Object.assign({ type: "setAbLoop" }, st.abLoop));
    }

    function setEngineOption(key, val) {
        if (key === "tempoFactor") {
            st.tempoFactor = Math.max(0.5, Math.min(2.0, Number(val) || 1));
            if (replayer) replayer.setTempoMul(st.tempoFactor);
        }
        else if (key === "bpm") {
            st.bpm = Math.max(40, Math.min(255, Number(val) || 128));
            if (st.song) {
                st.song.bpm = st.bpm;
                if (st.mode === "tracker") st.duration = estimateTrackerDuration(st.song);
            }
            if (replayer) replayer.getState().bpm = st.bpm;
        }
        else if (key === "speed") {
            st.speed = Math.max(1, Math.min(31, Number(val) || 6));
            if (st.song) {
                st.song.speed = st.speed;
                if (st.mode === "tracker") st.duration = estimateTrackerDuration(st.song);
            }
            if (replayer) replayer.getState().speed = st.speed;
        }
        else if (key === "pitchSemis") {
            st.pitchSemis = Math.max(-12, Math.min(12, val | 0));
            if (replayer) replayer.setPitchShift(st.pitchSemis);
        }
        else if (key === "stereoSep") st.stereoSep = Math.max(0, Math.min(200, val | 0));
        else if (key === "interpFilter") st.interpFilter = val | 0;
        else if (key === "amigaFilter") st.amigaFilter = String(val || "auto");
        else if (key === "loop") st.loop = !!val;
        else if (key === "abLoop") st.abLoop = Object.assign({}, st.abLoop, val);
        else if (key === "subsong" && st.mptNode) st.mptNode.port.postMessage({ type: "setSubsong", subsong: val | 0 });
        applyMptRenderSettings();
        emit("state", getSnapshot());
    }

    // ==================== Convert OpenMPT / VGM / MIDI -> Live Editable PhaseTracker ====================
    function convertCurrentToTracker() {
        if (st.mode === "tracker") return st.song;
        var wasPlaying = st.playing;
        var savedOrd = st.order | 0;
        var savedRow = st.row | 0;
        stop();
        st.mode = "tracker";
        if (st.song) {
            delete st.song.vgmStream;
            delete st.song.midiStream;
            if (F && F.upgradePhtrkV1ToV2) st.song = F.upgradePhtrkV1ToV2(st.song);
            for (var c = 0; c < st.song.channels; c++) {
                if (st.song.channelCfg[c]) {
                    st.song.channelCfg[c].mode = 1; // Route all channels to PhaseEngine Parts 1..16
                    st.song.channelCfg[c].part = c % 16;
                }
                var inst = st.song.instruments && st.song.instruments[c % 16];
                if (inst && st.song.voices && st.song.voices[c % 16] && inst.preset) {
                    st.song.voices[c % 16].preset = inst.preset;
                    st.song.voices[c % 16].name = inst.name || inst.preset.replace(/\.phv$/, "");
                }
            }
        }
        if (useV2Replayer()) {
            replayer.loadModule(st.song);
            st._v2SyncedOnce = true;
            replayer.setTempoMul(st.tempoFactor);
            replayer.setPitchShift(st.pitchSemis);
        } else {
            syncPhaseEngineBank(st.song, st.fmProfile);
        }
        // Preserve the user's exact (order, row) and reconstruct prior active effects!
        st.order = Math.max(0, Math.min(Math.max(0, st.song.orders.length - 1), savedOrd));
        var oe = st.song.orders[st.order];
        st.pattern = (oe && typeof oe === "object") ? (oe.pat | 0) : (oe || 0);
        var pat = st.song.patterns[st.pattern];
        st.row = Math.max(0, Math.min((pat ? pat.rows : 64) - 1, savedRow));
        reconstructTrackerState(st.order, st.row, false);
        trackerNeedsReconstruct = true;
        emit("load", getSnapshot());
        if (wasPlaying) play();
        return st.song;
    }

    // ==================== Universal Sample Capture (ALL 57+ OpenMPT Formats!) ====================
    function captureOpenMptInstrumentPCM(inst0, midiNote, maxFrames) {
        if (!st.mptMainMod || !st.mptRawBytes) return null;
        var M = st.mptMainMod;
        var u8 = st.mptRawBytes;
        var frames = maxFrames || 24000;
        var pIn = M._mpt_alloc(u8.byteLength);
        var pOut = M._mpt_alloc(frames * 4);
        M.HEAPU8.set(u8, pIn);
        var n = M._mpt_capture_instrument(pIn, u8.byteLength, inst0 | 0, midiNote || 60, 48000, pOut, frames);
        var out = new Float32Array(n);
        if (n > 0) out.set(M.HEAPF32.subarray(pOut >> 2, (pOut >> 2) + n));
        M._mpt_free(pIn);
        M._mpt_free(pOut);
        return out;
    }

    function auditionOpenMptInst(inst0, midiNote) {
        if (st.mptNode) {
            st.mptNode.port.postMessage({ type: "playNote", inst: inst0 | 0, note: midiNote || 60, vol: 0.92 });
        }
    }

    // ==================== Undo/Redo & Pattern Editing Helpers ====================
    function pushUndo() {
        if (!st.song) return;
        st.undoStack.push(JSON.stringify({ orders: st.song.orders, patterns: st.song.patterns }));
        if (st.undoStack.length > 64) st.undoStack.shift();
        st.redoStack.length = 0;
    }

    function undo() {
        if (!st.undoStack.length) return false;
        st.redoStack.push(JSON.stringify({ orders: st.song.orders, patterns: st.song.patterns }));
        var prev = JSON.parse(st.undoStack.pop());
        st.song.orders = prev.orders;
        st.song.patterns = prev.patterns;
        emit("edit", getSnapshot());
        return true;
    }

    function redo() {
        if (!st.redoStack.length) return false;
        st.undoStack.push(JSON.stringify({ orders: st.song.orders, patterns: st.song.patterns }));
        var nxt = JSON.parse(st.redoStack.pop());
        st.song.orders = nxt.orders;
        st.song.patterns = nxt.patterns;
        emit("edit", getSnapshot());
        return true;
    }

    // ==================== Playlist Management ====================
    function initDefaultPlaylist() {
        if (st.playlist.length > 0) return;
        st.playlist = F.getBuiltInDemos();
        st.playlistIdx = 0;
        // Preload demo #0 into tracker model silently (don't autoplay on boot)
        st.song = st.playlist[0].song;
        st.bpm = st.song.bpm;
        st.speed = st.song.speed;
        st.duration = estimateTrackerDuration(st.song);
        if (replayer && st.song) replayer.loadModule(st.song, { skipSync: true });
    }

    function loadPlaylistIndex(idx, autoplay) {
        if (!st.playlist.length) initDefaultPlaylist();
        var i = ((idx % st.playlist.length) + st.playlist.length) % st.playlist.length;
        st.playlistIdx = i;
        var item = st.playlist[i];
        if (item.kind === "phtrk" && item.song) return loadSongObject(item.song, autoplay);
        if (item.kind === "vgm" && item.bytes) return F.parseVgm(item.bytes, item.title).then(function (s) { return loadSongObject(s, autoplay); });
        if (item.kind === "openmpt" && item.bytes) return loadOpenMptBytes(item.bytes, item.filename || item.title, autoplay);
        if (item.kind === "file" && item.bytes) return loadFileBytes(item.filename, item.bytes, autoplay);
        return Promise.resolve(st.song);
    }

    function addPlaylistFile(filename, bytes, playNow) {
        if (!st.playlist.length) initDefaultPlaylist();
        var ext = String(filename || "").split(".").pop().toUpperCase();
        var item = {
            id: "usr_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
            title: String(filename || "Track").replace(/\.\w+$/, ""),
            format: ext || "MOD",
            desc: "Dropped " + ext,
            kind: "file",
            filename: filename,
            bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
        };
        st.playlist.push(item);
        var idx = st.playlist.length - 1;
        emit("playlist", st.playlist);
        if (playNow) return loadPlaylistIndex(idx, true);
        return Promise.resolve(item);
    }

    function nextTrack(autoplay) { return loadPlaylistIndex(st.playlistIdx + 1, autoplay !== false); }
    function prevTrack(autoplay) { return loadPlaylistIndex(st.playlistIdx - 1, autoplay !== false); }

    function getSnapshot() {
        return {
            mode: st.mode,
            song: st.song,
            playing: st.playing,
            loop: st.loop,
            order: st.order,
            pattern: st.pattern,
            row: st.row,
            tick: st.tick,
            bpm: st.bpm,
            speed: st.speed,
            sec: st.sec,
            duration: st.duration,
            fmProfile: st.fmProfile,
            tempoFactor: st.tempoFactor,
            pitchSemis: st.pitchSemis,
            stereoSep: st.stereoSep,
            interpFilter: st.interpFilter,
            amigaFilter: st.amigaFilter,
            abLoop: st.abLoop,
            chVus: st.chVus,
            chMuted: st.chMuted,
            chSoloed: st.chSoloed,
            mptMeta: st.mptMeta,
            mptLoading: st.mptLoading,
            playlist: st.playlist,
            playlistIdx: st.playlistIdx,
            vgmActivePatches: st.vgmActivePatches
        };
    }

    function syncBuses() {
        if (replayer && st.song) replayer.syncBusesToDsp();
    }
    function setBusConfig(busId, cfg) {
        if (st.song && st.song.buses && st.song.buses[busId]) {
            st.song.buses[busId] = cfg;
        }
        var a = getAudio();
        if (a && a.dspSetBus) a.dspSetBus(busId, cfg);
        emit("state", getSnapshot());
    }
    function setBusMix(busId, gain, pan, sendLevel, sendBus, targetBus) {
        if (st.song && st.song.buses && st.song.buses[busId]) {
            var b = st.song.buses[busId];
            if (gain !== undefined && gain !== null && gain >= 0) b.gain = gain;
            if (pan !== undefined && pan !== null && pan >= -1.5) b.pan = pan;
            if (sendLevel !== undefined && sendLevel !== null && sendLevel >= 0) b.sendLevel = sendLevel;
            if (sendBus !== undefined && sendBus !== null && sendBus >= 0) b.sendBus = sendBus;
            if (targetBus !== undefined && targetBus !== null && targetBus >= 0) b.targetBus = targetBus;
        }
        var a = getAudio();
        if (a && a.dspBusMix) a.dspBusMix(busId, gain, pan, sendLevel, sendBus, targetBus);
    }
    function setBusFlags(busId, mute, solo, bypassFx) {
        if (st.song && st.song.buses && st.song.buses[busId]) {
            var b = st.song.buses[busId];
            if (mute !== undefined && mute !== null) b.mute = !!mute;
            if (solo !== undefined && solo !== null) b.solo = !!solo;
            if (bypassFx !== undefined && bypassFx !== null) b.bypassFx = !!bypassFx;
        }
        var a = getAudio();
        if (a && a.dspBusFlags) a.dspBusFlags(busId, mute, solo, bypassFx);
        emit("state", getSnapshot());
    }
    function setBusFxSlot(busId, slotIdx, slotObj) {
        if (st.song && st.song.buses && st.song.buses[busId] && st.song.buses[busId].fx) {
            st.song.buses[busId].fx[slotIdx] = slotObj;
        }
        var a = getAudio();
        if (a && a.dspSetBusFxSlot) a.dspSetBusFxSlot(busId, slotIdx, slotObj);
        emit("state", getSnapshot());
    }
    function setBusFxParam(busId, slotIdx, paramIdx, val) {
        if (st.song && st.song.buses && st.song.buses[busId] && st.song.buses[busId].fx && st.song.buses[busId].fx[slotIdx]) {
            var sl = st.song.buses[busId].fx[slotIdx];
            if (paramIdx >= 0 && paramIdx < 4) sl.p[paramIdx] = val;
            else if (paramIdx === 4) sl.mix = val;
            else if (paramIdx === 5) sl.mode = val | 0;
            else if (paramIdx === 6) sl.enabled = val ? 1 : 0;
            else if (paramIdx === 7) sl.bypass = val ? 1 : 0;
            else if (paramIdx === 8) sl.type = val | 0;
        }
        var a = getAudio();
        if (a && a.dspBusFxParam) a.dspBusFxParam(busId, slotIdx, paramIdx, val);
    }
    function syncSamples() {
        if (replayer && st.song) replayer.syncSamplesToDsp();
    }
    function syncV2Banks() {
        if (replayer && st.song) replayer.syncBanks();
    }
    function setReplayerParam(paramId, value) {
        if (replayer) replayer.setParam(paramId, value);
        emit("state", getSnapshot());
    }
    function applySnapshot(snapId) {
        var ok = replayer ? replayer.applySnapshot(snapId) : false;
        if (ok && st.song && st.song.channelCfg) {
            for (var c = 0; c < st.song.channelCfg.length; c++) st.chMuted[c] = st.song.channelCfg[c].mute ? 1 : 0;
        }
        emit("state", getSnapshot());
        return ok;
    }
    function queueCue(orderOrName, quantize) {
        var res = replayer ? replayer.queueCue(orderOrName, quantize) : null;
        if (replayer) {
            var tel = replayer.getTelemetry();
            st.order = tel.order; st.pattern = tel.pattern; st.row = tel.row;
        }
        emit("state", getSnapshot());
        return res;
    }
    function auditionInstrument(instIdx, midi, vel, phraseId) {
        if (useV2Replayer() && !st._v2SyncedOnce) {
            st._v2SyncedOnce = true;
            replayer.syncBanks();
        }
        return replayer ? replayer.auditionInstrument(instIdx, midi, vel, phraseId) : null;
    }
    function getSignalFlowForCell(ch, row, patIdx) {
        return replayer ? replayer.getSignalFlowForCell(ch, row, patIdx) : null;
    }

    initDefaultPlaylist();

    return {
        on: on,
        getSnapshot: getSnapshot,
        getReplayer: function () { return replayer; },
        loadSongObject: loadSongObject,
        loadFileBytes: loadFileBytes,
        loadPlaylistIndex: loadPlaylistIndex,
        addPlaylistFile: addPlaylistFile,
        nextTrack: nextTrack,
        prevTrack: prevTrack,
        play: play,
        pause: pause,
        stop: stop,
        seekOrderRow: seekOrderRow,
        seekSeconds: seekSeconds,
        setChannelRouting: setChannelRouting,
        applyFmResynthPreset: applyFmResynthPreset,
        toggleChannelMute: toggleChannelMute,
        toggleChannelSolo: toggleChannelSolo,
        setEngineOption: setEngineOption,
        convertCurrentToTracker: convertCurrentToTracker,
        captureOpenMptInstrumentPCM: captureOpenMptInstrumentPCM,
        auditionOpenMptInst: auditionOpenMptInst,
        syncPhaseEngineBank: syncPhaseEngineBank,
        syncV2Banks: syncV2Banks,
        syncBuses: syncBuses,
        syncSamples: syncSamples,
        setBusConfig: setBusConfig,
        setBusMix: setBusMix,
        setBusFlags: setBusFlags,
        setBusFxSlot: setBusFxSlot,
        setBusFxParam: setBusFxParam,
        setReplayerParam: setReplayerParam,
        applySnapshot: applySnapshot,
        queueCue: queueCue,
        auditionInstrument: auditionInstrument,
        getSignalFlowForCell: getSignalFlowForCell,
        pushUndo: pushUndo,
        undo: undo,
        redo: redo
    };
});
