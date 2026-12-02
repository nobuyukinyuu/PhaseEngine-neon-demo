/* ==========================================================================
   PhaseReplayer — Portable FMOD-Style Fantasy-Chip Module Replayer (.PHTRK v2)
   100% DOM-free UMD runtime! Runs identically in browser, AudioWorklet bridge,
   Node.js unit tests, or embedded inside games.

   Execution Pipeline:
     Pattern Cell (Note, Inst, Vol, BusOvr, PhraseOvr, ParamOvr, Dynamic FX[0..3])
       -> Instrument Container (Voice Map Split + Unison + PlayMode + Default Phrases + Bus)
       -> 16-Part PhaseEngineDSP Chip Pool (sample-accurate bus_id & voice routing)
       -> Active Phrase Runtime (MML Macros + Melodic Sub-Phrases with | loop & / release)
       -> Real 8-Bus C++ DSP Mixer & 4-Slot Per-Bus FX Stack
       -> FMOD-Style RTPC Parameters, Mix Snapshots & Quantized Section Cues
   ========================================================================== */
(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory(require("./phase_formats.js"));
    } else {
        root.PhaseReplayer = factory(root.PhaseFormats);
    }
})(typeof globalThis !== "undefined" ? globalThis : this, function (F) {
    "use strict";

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

    function createPhaseReplayer(backend) {
        var api = backend || {};
        var song = null;
        var voiceMapById = {};
        var voicePartIdx = {};    // voiceId -> fallback 0..15 DSP part
        var instZonePart = {};    // "instId:zoneIdx" -> 0..15 dedicated DSP part
        var partAllocations = []; // [{ part, voice, inst, zone }]
        var baselineBuses = null; // deep clone of initial song.buses for clean snapshot restore
        var auditionRR = {};      // instId -> persistent round-robin counter for preview
        var phraseById = {};
        var phraseByIdx = {};

        var st = {
            order: 0,
            pattern: 0,
            row: 0,
            tick: 0,
            sec: 0,
            bpm: 128,
            speed: 6,
            lpb: 4,
            grooveIdx: 0,
            patJump: -1,
            patBreak: -1,
            patLoopRow: 0,
            patLoopCnt: 0,
            pitchShiftSemis: 0,
            tempoMul: 1.0,
            globalGain: 1.0,
            activeSnapshotId: null,
            pendingCue: null, // { order, name, quantize, rowsLeft }
            chState: [],
            chVus: new Float32Array(32),
            lastActivePhrases: [],
            adhocTimers: [],
            snapFadeTimer: null
        };

        function makeChanState(c) {
            return {
                ch: c,
                note: -1,
                layers: [],      // [{ part, midi, busId, gain, pan, transpose }]
                instIdx: 1,
                busId: 0,
                vol: 1.0,
                volScale: 1.0,
                pan: 0.0,
                vibPhase: 0,
                vibSpeed: 0,
                vibDepth: 0,
                portaSemi: 0,
                portaTarget: -1,
                portaSpeed: 0,
                arpX: 0,
                arpY: 0,
                mem1: 0,
                mem2: 0,
                memA: 0,
                rrCounter: 0,
                releasing: false,
                hadPitchMod: false,
                macroCursors: {}, // target -> { phrase, idx, clockAcc, released, lastVal, done }
                melCursor: null,  // { phrase, step, clockAcc, released, activeNotes }
                activeFx: [],
                noteOv: null,
                delayCell: null,
                delayTick: -1,
                cutTick: -1
            };
        }

        function ensureChanStates(n) {
            st.chState = [];
            for (var c = 0; c < n; c++) st.chState.push(makeChanState(c));
            st.chVus = new Float32Array(Math.max(32, n));
        }

        function indexModule() {
            voiceMapById = {};
            voicePartIdx = {};
            instZonePart = {};
            partAllocations = [];
            phraseById = {};
            phraseByIdx = {};
            if (!song) return;
            var voices = song.voices || [];
            for (var i = 0; i < voices.length; i++) {
                var v = voices[i];
                voiceMapById[v.id] = v;
                voicePartIdx[v.id] = i % 16;
            }
            var phrases = song.phrases || [];
            for (var j = 0; j < phrases.length; j++) {
                var ph = phrases[j];
                phraseById[ph.id] = ph;
                phraseByIdx[ph.idx || (j + 1)] = ph;
            }
            // Allocate independent DSP Parts per (Instrument, VoiceMap Zone) up to 16 parts
            // so two instruments reusing the same Voice patch NEVER collide on bus/pitch/unison!
            var insts = song.instruments || [];
            var nextPart = 0;
            for (var ii = 0; ii < insts.length; ii++) {
                var ins = insts[ii];
                if (!ins) continue;
                var vmap = (ins.voiceMap && ins.voiceMap.length) ? ins.voiceMap : [{ voiceId: (voices[0] && voices[0].id) || "v_01" }];
                for (var zi = 0; zi < vmap.length; zi++) {
                    var z = vmap[zi];
                    var vObj = (z && z.voiceId && voiceMapById[z.voiceId]) ? voiceMapById[z.voiceId] : (voices[0] || null);
                    var key = (ins.id || ("inst_" + (ii + 1))) + ":" + zi;
                    var pIdx;
                    if (nextPart < 16) {
                        pIdx = nextPart++;
                        partAllocations.push({ part: pIdx, voice: vObj, inst: ins, zone: z });
                    } else {
                        pIdx = (vObj && voicePartIdx[vObj.id] !== undefined) ? voicePartIdx[vObj.id] : (ii % 16);
                    }
                    instZonePart[key] = pIdx;
                }
            }
            // If no instruments exist, fall back to 1:1 voices
            if (!partAllocations.length) {
                for (var vi = 0; vi < Math.min(16, voices.length); vi++) {
                    partAllocations.push({ part: vi, voice: voices[vi], inst: null, zone: null });
                }
            }
        }

        function getInstrument(instIdx) {
            if (!song || !song.instruments || !song.instruments.length) return null;
            var idx = Math.max(0, Math.min(song.instruments.length - 1, (instIdx | 0) - 1));
            return song.instruments[idx];
        }

        function getVoiceForId(voiceId) {
            if (voiceId && voiceMapById[voiceId]) return voiceMapById[voiceId];
            return (song && song.voices && song.voices[0]) || null;
        }

        function resolveVoiceLayers(inst, midi, vel, cs) {
            if (!inst) return [{ part: cs ? (cs.ch % 16) : 0, midi: midi, transpose: 0, detuneCents: 0, gain: 1.0, pan: 0.0, voiceId: null }];
            var vmap = (inst.voiceMap && inst.voiceMap.length) ? inst.voiceMap : [{ voiceId: "v_01", keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 127, transpose: 0, detuneCents: 0, gain: 1.0, pan: 0.0, weight: 1 }];
            var mode = inst.splitMode || "single";
            var matched = []; // entries: { z, zi }
            if (mode === "single") {
                matched = [{ z: vmap[0], zi: 0 }];
            } else if (mode === "keyzone") {
                for (var i = 0; i < vmap.length; i++) {
                    var z = vmap[i];
                    if (midi >= (z.keyLow | 0) && midi <= (z.keyHigh === undefined ? 127 : z.keyHigh)) matched.push({ z: z, zi: i });
                }
                if (!matched.length) matched = [{ z: vmap[0], zi: 0 }];
            } else if (mode === "velocity") {
                for (var i2 = 0; i2 < vmap.length; i2++) {
                    var z2 = vmap[i2];
                    if (midi >= (z2.keyLow | 0) && midi <= (z2.keyHigh === undefined ? 127 : z2.keyHigh) &&
                        vel >= (z2.velLow | 0) && vel <= (z2.velHigh === undefined ? 127 : z2.velHigh)) {
                        matched.push({ z: z2, zi: i2 });
                    }
                }
                if (!matched.length) matched = [{ z: vmap[0], zi: 0 }];
            } else if (mode === "layer") {
                for (var i3 = 0; i3 < vmap.length; i3++) {
                    var z3 = vmap[i3];
                    if (midi >= (z3.keyLow | 0) && midi <= (z3.keyHigh === undefined ? 127 : z3.keyHigh)) matched.push({ z: z3, zi: i3 });
                }
                if (!matched.length) matched = [{ z: vmap[0], zi: 0 }];
            } else if (mode === "round_robin") {
                var rr = cs ? (cs.rrCounter++ % vmap.length) : 0;
                matched = [{ z: vmap[rr], zi: rr }];
            } else if (mode === "random") {
                var totW = 0;
                for (var w = 0; w < vmap.length; w++) totW += Math.max(0.01, Number(vmap[w].weight) || 1);
                var pick = Math.random() * totW;
                var acc = 0;
                for (var w2 = 0; w2 < vmap.length; w2++) {
                    acc += Math.max(0.01, Number(vmap[w2].weight) || 1);
                    if (pick <= acc) { matched = [{ z: vmap[w2], zi: w2 }]; break; }
                }
                if (!matched.length) matched = [{ z: vmap[0], zi: 0 }];
            } else {
                matched = [{ z: vmap[0], zi: 0 }];
            }

            var instKeyPrefix = (inst.id || ("inst_" + (inst.idx || 1))) + ":";
            return matched.map(function (m) {
                var z = m.z;
                var zk = instKeyPrefix + m.zi;
                var part = (instZonePart[zk] !== undefined)
                    ? instZonePart[zk]
                    : ((z.voiceId && voicePartIdx[z.voiceId] !== undefined)
                        ? voicePartIdx[z.voiceId]
                        : (inst.pinnedPart >= 0 ? inst.pinnedPart : (cs ? (cs.ch % 16) : 0)));
                if (song && song.useChannelParts && cs) part = cs.ch % 16;
                return {
                    voiceId: z.voiceId,
                    part: part & 15,
                    midi: clamp(midi + (z.transpose | 0), 12, 115),
                    transpose: z.transpose | 0,
                    detuneCents: Number(z.detuneCents) || 0,
                    gain: z.gain === undefined ? 1.0 : Number(z.gain),
                    pan: Number(z.pan) || 0.0
                };
            });
        }

        function resolveEffectiveBus(cell, chCfg, inst) {
            if (cell && cell.b !== null && cell.b !== undefined) return clamp(cell.b | 0, 0, 7);
            if (chCfg && chCfg.busOverride !== null && chCfg.busOverride !== undefined) return clamp(chCfg.busOverride | 0, 0, 7);
            if (inst && inst.defaultBus !== undefined) return clamp(inst.defaultBus | 0, 0, 7);
            return 0;
        }

        function lookupPhrase(ref) {
            if (!ref) return null;
            if (typeof ref === "string") return phraseById[ref] || null;
            if (typeof ref === "number" && ref > 0) return phraseByIdx[ref | 0] || null;
            return null;
        }

        function syncBusesToDsp(atTime) {
            if (!song || !Array.isArray(song.buses)) return;
            if (typeof api.setBus === "function") {
                for (var b = 0; b < Math.min(8, song.buses.length); b++) {
                    api.setBus(b, song.buses[b], atTime);
                }
            }
        }

        function syncSamplesToDsp() {
            if (!song || !Array.isArray(song.samples) || typeof api.setPcmSample !== "function") return;
            for (var i = 0; i < song.samples.length; i++) {
                var sm = song.samples[i];
                if (!sm) continue;
                var f32 = sm.pcmFloat;
                if (!f32 && sm.recipe && F && F.synthesizeSampleRecipe) {
                    f32 = F.synthesizeSampleRecipe(sm.recipe, sm.sampleRate || 48000);
                    sm.pcmFloat = f32;
                }
                if (f32 && f32.length > 0) {
                    api.setPcmSample(clamp(sm.slot !== undefined ? sm.slot : i, 0, 63), f32, sm.sampleRate || 48000);
                }
            }
        }

        function syncBanks() {
            if (!song) return;
            indexModule();
            syncBusesToDsp();
            syncSamplesToDsp();
            if (typeof api.loadPartBank !== "function") return;

            var parts = [];
            var voices = song.voices || [];
            if (song.useChannelParts) {
                var nCh = Math.min(16, song.channels || 8);
                for (var c = 0; c < nCh; c++) {
                    var cfg = song.channelCfg[c] || {};
                    var inst = getInstrument(cfg.defaultInst || (c + 1));
                    var v = inst && inst.voiceMap && inst.voiceMap[0] ? getVoiceForId(inst.voiceMap[0].voiceId) : voices[c % Math.max(1, voices.length)];
                    var busId = resolveEffectiveBus(null, cfg, inst);
                    parts.push({
                        part: c + 1,
                        enabled: true,
                        mute: !!cfg.mute,
                        midi_channel: c + 1,
                        polyphony: 4,
                        volume: clamp((cfg.vol !== undefined ? cfg.vol : 1.0) * 0.55, 0.1, 1.0),
                        pan: clamp(cfg.pan || 0, -1, 1),
                        pb_range: 16,
                        fx_send: 0.35,
                        bus_id: busId,
                        unison_voices: 1,
                        unison_detune: 14,
                        unison_spread: 0.75,
                        play_mode: 0,
                        glide_ms: 0,
                        preset: (v && v.preset) || (inst && inst.preset) || "SlapBass.phv",
                        voice_phv: (v && v.phv) || undefined,
                        name: (v && v.name) || cfg.name || ("Part " + (c + 1))
                    });
                }
            } else {
                // Program each allocated (Instrument, VoiceMap Zone) onto its own dedicated DSP Part!
                for (var ai = 0; ai < partAllocations.length; ai++) {
                    var alloc = partAllocations[ai];
                    var v2 = alloc.voice || voices[0] || {};
                    var pi = alloc.inst || getInstrument(ai + 1);
                    var uni = (pi && pi.unison) || { voices: 1, detuneCents: 14, spread: 0.75 };
                    var pm = (pi && pi.playMode === "mono_retrig") ? 1 : ((pi && pi.playMode === "mono_legato") ? 2 : 0);
                    parts.push({
                        part: alloc.part + 1,
                        enabled: true,
                        mute: false,
                        midi_channel: alloc.part + 1,
                        polyphony: (pi && pi.polyphony) || 6,
                        volume: clamp((v2.baseGain || 1.0) * (pi ? pi.defaultGain : 0.85) * 0.75, 0.1, 1.2),
                        pan: clamp((v2.basePan || 0) + (pi ? pi.defaultPan : 0), -1, 1),
                        pb_range: (pi && pi.pbRange) || 16,
                        fx_send: 0.25,
                        bus_id: pi ? clamp(pi.defaultBus | 0, 0, 7) : 0,
                        unison_voices: clamp(uni.voices | 0, 1, 6),
                        unison_detune: clamp(Number(uni.detuneCents) || 14, 0, 60),
                        unison_spread: clamp(Number(uni.spread) || 0.75, 0, 1),
                        play_mode: pm,
                        glide_ms: clamp(Number(pi && pi.glideMs) || 0, 0, 2000),
                        preset: v2.preset || (pi && pi.preset) || "SlapBass.phv",
                        voice_phv: v2.phv || undefined,
                        name: (pi ? (pi.name + " · ") : "") + (v2.name || ("Voice " + (alloc.part + 1)))
                    });
                }
            }
            api.loadPartBank(parts, "PhaseReplayer: " + (song.title || "Module"));
        }

        function loadModule(rawSong, opts) {
            opts = opts || {};
            song = F ? F.upgradePhtrkV1ToV2(rawSong) : rawSong;
            baselineBuses = Array.isArray(song.buses) ? JSON.parse(JSON.stringify(song.buses)) : null;
            auditionRR = {};
            indexModule();
            st.bpm = clamp(song.bpm || 128, 32, 255);
            st.speed = clamp(song.speed || 6, 1, 31);
            st.lpb = clamp(song.lpb || 4, 1, 16);
            st.order = 0;
            st.pattern = (song.orders && song.orders.length) ? (typeof song.orders[0] === "object" ? song.orders[0].pat : song.orders[0]) : 0;
            st.row = 0;
            st.tick = 0;
            st.sec = 0;
            st.grooveIdx = 0;
            st.patJump = -1;
            st.patBreak = -1;
            st.pendingCue = null;
            st.activeSnapshotId = (song.replayer && song.replayer.snapshots && song.replayer.snapshots[0]) ? song.replayer.snapshots[0].id : null;
            ensureChanStates(song.channels || 8);
            if (!opts.skipSync) syncBanks();
            return song;
        }

        function resetState() {
            if (!song) return;
            st.bpm = clamp(song.bpm || 128, 32, 255);
            st.speed = clamp(song.speed || 6, 1, 31);
            st.tick = 0;
            st.sec = 0;
            st.grooveIdx = 0;
            st.patJump = -1;
            st.patBreak = -1;
            st.patLoopRow = 0;
            st.patLoopCnt = 0;
            ensureChanStates(song.channels || 8);
        }

        function getOrderPat(ordIdx) {
            if (!song || !song.orders || !song.orders.length) return 0;
            var e = song.orders[clamp(ordIdx, 0, song.orders.length - 1)];
            return (e && typeof e === "object") ? (e.pat | 0) : (e | 0);
        }

        function getOrderTranspose(ordIdx) {
            if (!song || !song.orders || !song.orders.length) return 0;
            var e = song.orders[clamp(ordIdx, 0, song.orders.length - 1)];
            return (e && typeof e === "object" && e.transpose) ? (e.transpose | 0) : 0;
        }

        function flushMelodicActiveNotes(cs, cmds, atTime) {
            if (!cs.melCursor || !cs.melCursor.activeNotes || !cs.melCursor.activeNotes.length) return;
            for (var i = 0; i < cs.melCursor.activeNotes.length; i++) {
                var a = cs.melCursor.activeNotes[i];
                cmds.push({ type: "noteOff", part: a.part, note: a.midi, ch: a.part + 1, atTime: atTime, tag: "trk" });
            }
            cs.melCursor.activeNotes = [];
        }

        function releaseChannelLayers(cs, cmds, atTime) {
            flushMelodicActiveNotes(cs, cmds, atTime);
            if (!cs.layers || !cs.layers.length) {
                cs.note = -1;
                cs.releasing = false;
                return;
            }
            for (var i = 0; i < cs.layers.length; i++) {
                var l = cs.layers[i];
                if (l.midi >= 0 && !l.noteOffSent) {
                    cmds.push({ type: "noteOff", part: l.part, note: l.midi, ch: l.part + 1, atTime: atTime, tag: "trk" });
                    l.noteOffSent = true;
                }
            }
            cs.layers = [];
            cs.note = -1;
            cs.releasing = false;
            cs.melCursor = null;
        }

        function hasActiveReleaseMacros(cs) {
            var keys = Object.keys(cs.macroCursors);
            for (var i = 0; i < keys.length; i++) {
                var cur = cs.macroCursors[keys[i]];
                if (cur && cur.phrase && cur.phrase.releaseStart >= 0 && !cur.done) return true;
            }
            if (cs.melCursor && cs.melCursor.phrase && cs.melCursor.phrase.releaseStart >= 0) return true;
            return false;
        }

        function releaseChannelMacros(cs) {
            var keys = Object.keys(cs.macroCursors);
            for (var i = 0; i < keys.length; i++) {
                var cur = cs.macroCursors[keys[i]];
                if (!cur) continue;
                cur.released = true;
                if (cur.phrase && cur.phrase.releaseStart >= 0) {
                    cur.idx = cur.phrase.releaseStart;
                    cur.clockAcc = 0;
                    cur.done = false;
                } else {
                    cur.done = true;
                }
            }
            if (cs.melCursor) {
                cs.melCursor.released = true;
                if (cs.melCursor.phrase && cs.melCursor.phrase.releaseStart >= 0) {
                    cs.melCursor.step = cs.melCursor.phrase.releaseStart;
                    cs.melCursor.clockAcc = 0;
                }
            }
        }

        function spawnPhrasesForNote(cs, inst, cell, cmds, atTime) {
            if (cmds) flushMelodicActiveNotes(cs, cmds, atTime);
            cs.macroCursors = {};
            cs.melCursor = null;
            var map = Object.assign({}, (inst && inst.defaultPhrases) || {});
            // Apply per-note phrase override cell.p
            if (cell && cell.p !== null && cell.p !== undefined) {
                if (cell.p === 0 || cell.p === "none") {
                    map = {};
                } else if (typeof cell.p === "string" || typeof cell.p === "number") {
                    var ph = lookupPhrase(cell.p);
                    if (ph) {
                        if (ph.kind === "melodic") map.note = ph.id;
                        else map[ph.target || "arp"] = ph.id;
                    }
                } else if (typeof cell.p === "object") {
                    var ks = Object.keys(cell.p);
                    for (var k = 0; k < ks.length; k++) {
                        map[ks[k]] = cell.p[ks[k]] === 0 ? null : cell.p[ks[k]];
                    }
                }
            }
            var targets = Object.keys(map);
            for (var i = 0; i < targets.length; i++) {
                var t = targets[i];
                var ph2 = lookupPhrase(map[t]);
                if (!ph2) continue;
                if (t === "note" || ph2.kind === "melodic") {
                    cs.melCursor = {
                        phrase: ph2,
                        step: 0,
                        clockAcc: 0,
                        released: false,
                        activeNotes: []
                    };
                } else if (ph2.steps && ph2.steps.length > 0) {
                    cs.macroCursors[t] = {
                        phrase: ph2,
                        idx: 0,
                        clockAcc: 0,
                        released: false,
                        done: false,
                        lastVal: ph2.steps[0].v
                    };
                }
            }
        }

        function applyOpParam(cmds, part, target, val, atTime) {
            // op: -1 targets all FM operators with normalized 0..10 scale (matches phase_dsp.cpp & phase_tracker_engine.js!)
            if (target === "fb") cmds.push({ type: "opParamRt", part: part, op: -1, paramId: 0, val: (clamp(val, 0, 255) / 255) * 10.0, atTime: atTime, tag: "trk" });
            else if (target === "cutoff") {
                var hz = 60 * Math.pow(250, clamp(val, 0, 255) / 255);
                cmds.push({ type: "opParamRt", part: part, op: -1, paramId: 1, val: hz, atTime: atTime, tag: "trk" });
            }
            else if (target === "res") cmds.push({ type: "opParamRt", part: part, op: -1, paramId: 2, val: 0.7 + (clamp(val, 0, 255) / 255) * 9.0, atTime: atTime, tag: "trk" });
            else if (target === "morph") cmds.push({ type: "opParamRt", part: part, op: -1, paramId: 3, val: clamp(val, 0, 255) / 255, atTime: atTime, tag: "trk" });
            else if (target === "wave") cmds.push({ type: "opParamRt", part: part, op: -1, paramId: 4, val: clamp(val | 0, 0, 63), atTime: atTime, tag: "trk" });
            else if (target === "duty") cmds.push({ type: "opParamRt", part: part, op: -1, paramId: 5, val: (clamp(val, 0, 255) / 255) * 65535, atTime: atTime, tag: "trk" });
        }

        function collectCellFx(cell, fxCols) {
            var out = [];
            var n = Math.max(1, Math.min(4, fxCols || 1));
            for (var k = 0; k < n; k++) {
                var f = F ? F.getCellFx(cell, k) : (k === 0 ? { c: cell.fx | 0, v: cell.fv | 0 } : (k === 1 ? { c: cell.fx2 | 0, v: cell.fv2 | 0 } : { c: 0, v: 0 }));
                if (f.c || f.v) out.push(f);
            }
            return out;
        }

        function triggerNoteOnChannel(cs, cell, chCfg, inst, emit, cmds, atTime, preFxList) {
            var headroom = song.useChannelParts ? 0.55 : 0.78;
            var ordTr = getOrderTranspose(st.order);
            var rawMidi = clamp(cell.n + (chCfg.oct || 0) * 12 + ordTr + st.pitchShiftSemis, 12, 115);
            var vel = cell.v >= 0 ? clamp(Math.round((cell.v / 64) * 127), 8, 127) : 108;
            var busId = resolveEffectiveBus(cell, chCfg, inst);
            cs.busId = busId;
            cs.noteOv = cell.ov || null;
            cs.releasing = false;

            // Release previous note(s) & any active melodic phrase notes
            if (emit) releaseChannelLayers(cs, cmds, atTime);
            cs.note = rawMidi;
            cs.portaSemi = 0;
            cs.vibPhase = 0;
            cs.hadPitchMod = false;
            cs.volScale = (cell.v >= 0) ? clamp(cell.v / 64, 0, 1) : 1.0;

            spawnPhrasesForNote(cs, inst, cell, emit ? cmds : null, atTime);
            // Apply inline Pxx (0x60) phrase override BEFORE deciding whether melodic phrase takes over noteOn!
            if (preFxList) {
                for (var pf = 0; pf < preFxList.length; pf++) {
                    if (preFxList[pf].c === 0x60) {
                        var pfv = preFxList[pf].v;
                        if (pfv === 0) {
                            if (emit) flushMelodicActiveNotes(cs, cmds, atTime);
                            cs.macroCursors = {};
                            cs.melCursor = null;
                        } else {
                            var sp0 = lookupPhrase(pfv);
                            if (sp0) {
                                if (sp0.kind === "melodic") {
                                    if (emit) flushMelodicActiveNotes(cs, cmds, atTime);
                                    cs.melCursor = { phrase: sp0, step: 0, clockAcc: 0, released: false, activeNotes: [] };
                                } else if (sp0.steps && sp0.steps.length) {
                                    cs.macroCursors[sp0.target || "arp"] = { phrase: sp0, idx: 0, clockAcc: 0, released: false, done: false, lastVal: sp0.steps[0].v };
                                }
                            }
                        }
                    }
                }
            }

            // Resolve Voice Map layers (Split/Velocity/Layer/RoundRobin/Random!)
            var layers = resolveVoiceLayers(inst, rawMidi, vel, cs);
            cs.layers = [];

            var gainMul = (chCfg.vol !== undefined ? chCfg.vol : 1.0) * (inst ? inst.defaultGain : 0.9) * cs.volScale * headroom * st.globalGain;
            var basePan = clamp((chCfg.pan || 0) + (inst ? inst.defaultPan : 0), -1, 1);
            var pbRange = (inst && inst.pbRange) || 16;

            for (var li = 0; li < layers.length; li++) {
                var L = layers[li];
                L.busId = busId;
                L.noteOffSent = false;
                cs.layers.push(L);
                if (emit) {
                    cmds.push({ type: "partBus", part: L.part, busId: busId, atTime: atTime, tag: "trk" });
                    cmds.push({ type: "partMix", part: L.part, vol: clamp(gainMul * L.gain, 0, 1.5), pan: clamp(basePan + L.pan, -1, 1), fxSend: 0.25, atTime: atTime, tag: "trk" });
                    if (L.detuneCents !== 0) {
                        cmds.push({ type: "pitchBend", part: L.part, bend: clamp((L.detuneCents / 100) / pbRange, -1, 1), ch: L.part + 1, atTime: atTime, tag: "trk" });
                    } else {
                        cmds.push({ type: "pitchBend", part: L.part, bend: 0, ch: L.part + 1, atTime: atTime, tag: "trk" });
                    }
                    // Apply per-note parameter overrides (cell.ov)
                    if (cell.ov && typeof cell.ov === "object") {
                        var ovKeys = Object.keys(cell.ov);
                        for (var ok = 0; ok < ovKeys.length; ok++) {
                            applyOpParam(cmds, L.part, ovKeys[ok], cell.ov[ovKeys[ok]], atTime);
                        }
                    }
                    // If NO melodic note phrase is taking over note triggering, fire noteOn immediately!
                    if (!cs.melCursor) {
                        cmds.push({ type: "noteOn", part: L.part, note: L.midi, vel: vel, ch: L.part + 1, atTime: atTime, tag: "trk" });
                    } else {
                        L.noteOffSent = true; // Melodic cursor manages its own noteOn/noteOff pairs
                    }
                }
            }
            if (emit) st.chVus[cs.ch] = Math.max(st.chVus[cs.ch], 0.35 + (vel / 127) * 0.65);
        }

        function evalChannelRowTick0(cs, cell, chCfg, emit, cmds, atTime) {
            if (!cell) return;
            var fxList = collectCellFx(cell, chCfg.fxCols || 1);
            cs.activeFx = fxList;
            cs.arpX = 0; cs.arpY = 0;
            cs.cutTick = -1;
            cs.delayTick = -1; cs.delayCell = null;

            // Check Note Delay EDx (delay note trigger, but STILL process sibling row FX like Fxx/Bxx/Dxx/Xxx!)
            var noteDelayed = false;
            for (var f0 = 0; f0 < fxList.length; f0++) {
                var fx0 = fxList[f0];
                if (fx0.c === 0x0E && ((fx0.v >> 4) & 0xF) === 0xD && (fx0.v & 0xF) > 0 && cell.n !== null && cell.n >= 0) {
                    cs.delayTick = fx0.v & 0xF;
                    cs.delayCell = cell;
                    noteDelayed = true;
                    break;
                }
            }

            if (cell.i > 0) cs.instIdx = cell.i;
            var inst = getInstrument(cs.instIdx || chCfg.defaultInst || (cs.ch + 1));

            // Check if Tone Portamento 3xx/5xy is active on this row
            var hasTonePorta = false;
            for (var tp = 0; tp < fxList.length; tp++) {
                if (fxList[tp].c === 0x03 || fxList[tp].c === 0x05) { hasTonePorta = true; break; }
            }

            var triggeredNote = false;
            if (!noteDelayed) {
                if (cell.n === -1) {
                    // === Note Off: execute / release macros if bound!
                    releaseChannelMacros(cs);
                    if (hasActiveReleaseMacros(cs) && cs.layers.length) {
                        cs.releasing = true;
                        var hasVolOrMelRel = !!(
                            (cs.macroCursors.vol && cs.macroCursors.vol.phrase && cs.macroCursors.vol.phrase.releaseStart >= 0) ||
                            (cs.melCursor && cs.melCursor.phrase && cs.melCursor.phrase.releaseStart >= 0)
                        );
                        if (emit && !hasVolOrMelRel) {
                            // Let synth envelope enter release while keeping cs.layers alive for pitch/arp/filter release macros
                            for (var lr = 0; lr < cs.layers.length; lr++) {
                                if (cs.layers[lr].midi >= 0 && !cs.layers[lr].noteOffSent) {
                                    cmds.push({ type: "noteOff", part: cs.layers[lr].part, note: cs.layers[lr].midi, ch: cs.layers[lr].part + 1, atTime: atTime, tag: "trk" });
                                    cs.layers[lr].noteOffSent = true;
                                }
                            }
                        }
                    } else if (emit) {
                        releaseChannelLayers(cs, cmds, atTime);
                    }
                } else if (cell.n === -2) {
                    // ^^^ Hard Note Cut
                    releaseChannelMacros(cs);
                    if (emit) {
                        for (var li = 0; li < cs.layers.length; li++) {
                            cmds.push({ type: "partMix", part: cs.layers[li].part, vol: 0.0, pan: -2.0, fxSend: -1.0, atTime: atTime, tag: "trk" });
                        }
                        releaseChannelLayers(cs, cmds, atTime);
                    }
                } else if (cell.n === -3) {
                    // ~~~ Release macro only
                    releaseChannelMacros(cs);
                } else if (cell.n !== null && cell.n >= 0) {
                    if (hasTonePorta && cs.note >= 0) {
                        cs.portaTarget = clamp(cell.n + (chCfg.oct || 0) * 12 + getOrderTranspose(st.order) + st.pitchShiftSemis, 12, 115);
                    } else {
                        triggerNoteOnChannel(cs, cell, chCfg, inst, emit, cmds, atTime, fxList);
                        triggeredNote = true;
                    }
                } else if (cell.v >= 0) {
                    cs.volScale = clamp(cell.v / 64, 0, 1);
                    if (emit) {
                        var headroom = song.useChannelParts ? 0.55 : 0.78;
                        var gm = (chCfg.vol !== undefined ? chCfg.vol : 1.0) * (inst ? inst.defaultGain : 0.9) * cs.volScale * headroom * st.globalGain;
                        for (var li2 = 0; li2 < cs.layers.length; li2++) {
                            cmds.push({ type: "partMix", part: cs.layers[li2].part, vol: clamp(gm * cs.layers[li2].gain, 0, 1.5), pan: -2.0, fxSend: -1.0, atTime: atTime, tag: "trk" });
                        }
                    }
                }
            }

            // Apply Tick-0 effects from ALL dynamic FX columns!
            var fineVolChanged = false;
            for (var k = 0; k < fxList.length; k++) {
                var fx = fxList[k].c, fv = fxList[k].v;
                if (fx === 0x00 && fv > 0) { cs.arpX = (fv >> 4) & 0xF; cs.arpY = fv & 0xF; }
                else if (fx === 0x01 && fv > 0) cs.mem1 = fv;
                else if (fx === 0x02 && fv > 0) cs.mem2 = fv;
                else if (fx === 0x03 && fv > 0) cs.portaSpeed = fv;
                else if (fx === 0x04) {
                    if ((fv >> 4) & 0xF) cs.vibSpeed = (fv >> 4) & 0xF;
                    if (fv & 0xF) cs.vibDepth = fv & 0xF;
                }
                else if ((fx === 0x05 || fx === 0x06) && fv > 0) cs.memA = fv;
                else if (fx === 0x08) {
                    cs.pan = clamp((fv / 127.5) - 1.0, -1, 1);
                    if (emit) {
                        for (var lp = 0; lp < cs.layers.length; lp++) {
                            cmds.push({ type: "partMix", part: cs.layers[lp].part, vol: -1, pan: cs.pan, fxSend: -1, atTime: atTime, tag: "trk" });
                        }
                    }
                }
                else if (fx === 0x0A && fv > 0) cs.memA = fv;
                else if (fx === 0x0B) st.patJump = fv;
                else if (fx === 0x0C) {
                    cs.volScale = clamp(fv / 64, 0, 1);
                    fineVolChanged = true;
                }
                else if (fx === 0x0D) st.patBreak = ((fv >> 4) & 0xF) * 10 + (fv & 0xF);
                else if (fx === 0x0E) {
                    var sub = (fv >> 4) & 0xF, sv = fv & 0xF;
                    if (sub === 0x1) cs.portaSemi += sv * 0.08;
                    else if (sub === 0x2) cs.portaSemi -= sv * 0.08;
                    else if (sub === 0x6) {
                        if (sv === 0) st.patLoopRow = st.row;
                        else {
                            if (st.patLoopCnt === 0) { st.patLoopCnt = sv; st.patBreak = st.patLoopRow; st.patJump = st.order; }
                            else if (--st.patLoopCnt > 0) { st.patBreak = st.patLoopRow; st.patJump = st.order; }
                        }
                    }
                    else if (sub === 0xA) { cs.volScale = clamp(cs.volScale + sv / 64, 0, 1); fineVolChanged = true; }
                    else if (sub === 0xB) { cs.volScale = clamp(cs.volScale - sv / 64, 0, 1); fineVolChanged = true; }
                    else if (sub === 0xC) cs.cutTick = sv;
                }
                else if (fx === 0x0F && fv > 0) {
                    if (fv < 32) st.speed = clamp(fv, 1, 31);
                    else st.bpm = clamp(fv, 32, 255);
                }
                // PhaseEngine Synth FX (Z5..ZD)
                else if (fx === 0x55 && emit) cs.layers.forEach(function (l) { applyOpParam(cmds, l.part, "fb", fv, atTime); });
                else if (fx === 0x56 && emit) cs.layers.forEach(function (l) { applyOpParam(cmds, l.part, "morph", fv, atTime); });
                else if (fx === 0x57 && emit) cs.layers.forEach(function (l) { applyOpParam(cmds, l.part, "cutoff", fv, atTime); });
                else if (fx === 0x58 && emit) cs.layers.forEach(function (l) { applyOpParam(cmds, l.part, "res", fv, atTime); });
                else if (fx === 0x59 && emit) cs.layers.forEach(function (l) { applyOpParam(cmds, l.part, "wave", fv, atTime); });
                else if (fx === 0x5A && emit) cs.layers.forEach(function (l) { applyOpParam(cmds, l.part, "duty", fv, atTime); });
                else if (fx === 0x5D && emit) {
                    cs.layers.forEach(function (l) {
                        cmds.push({ type: "partMix", part: l.part, vol: -1, pan: -2, fxSend: fv / 255, atTime: atTime, tag: "trk" });
                    });
                }
                // New v2 Module FX: Pxx (0x60) Phrase Swap (skip if already applied during triggerNoteOnChannel)
                else if (fx === 0x60 && !triggeredNote) {
                    if (fv === 0) {
                        if (emit) flushMelodicActiveNotes(cs, cmds, atTime);
                        cs.macroCursors = {};
                        cs.melCursor = null;
                    } else {
                        var sp = lookupPhrase(fv);
                        if (sp) {
                            if (sp.kind === "melodic") {
                                if (emit) flushMelodicActiveNotes(cs, cmds, atTime);
                                cs.melCursor = { phrase: sp, step: 0, clockAcc: 0, released: false, activeNotes: [] };
                            } else if (sp.steps && sp.steps.length) {
                                cs.macroCursors[sp.target || "arp"] = { phrase: sp, idx: 0, clockAcc: 0, released: false, done: false, lastVal: sp.steps[0].v };
                            }
                        }
                    }
                }
                else if (fx === 0x63 && emit) {
                    var nb = clamp(fv & 7, 0, 7);
                    cs.busId = nb;
                    cs.layers.forEach(function (l) {
                        l.busId = nb;
                        cmds.push({ type: "partBus", part: l.part, busId: nb, atTime: atTime, tag: "trk" });
                    });
                }
                else if (fx === 0x64 && emit) {
                    var dstB = clamp((fv >> 4) & 7, 1, 7);
                    var lvl = (fv & 0xF) / 15;
                    if (typeof api.busMix === "function") api.busMix(cs.busId, -1, -2, lvl, dstB, -1, atTime);
                }
            }
            if (fineVolChanged && emit && cs.layers.length) {
                var hr2 = song.useChannelParts ? 0.55 : 0.78;
                var g2 = (chCfg.vol !== undefined ? chCfg.vol : 1.0) * (inst ? inst.defaultGain : 0.9) * cs.volScale * hr2 * st.globalGain;
                for (var lc = 0; lc < cs.layers.length; lc++) {
                    cmds.push({ type: "partMix", part: cs.layers[lc].part, vol: clamp(g2 * cs.layers[lc].gain, 0, 1.5), pan: -2.0, fxSend: -1.0, atTime: atTime, tag: "trk" });
                }
            }
        }

        function evalChannelPhrasesAndSubTicks(cs, chCfg, tick, emit, cmds, atTime) {
            // Note Delay EDx
            if (cs.delayTick === tick && cs.delayCell) {
                var dc = cs.delayCell;
                cs.delayTick = -1; cs.delayCell = null;
                var instD = getInstrument(dc.i || cs.instIdx || chCfg.defaultInst || (cs.ch + 1));
                triggerNoteOnChannel(cs, dc, chCfg, instD, emit, cmds, atTime, cs.activeFx);
            }
            // Note Cut ECx
            if (cs.cutTick === tick && emit) {
                cs.cutTick = -1;
                releaseChannelLayers(cs, cmds, atTime);
                return;
            }
            if (!cs.layers.length) return;
            var inst = getInstrument(cs.instIdx || chCfg.defaultInst || (cs.ch + 1));

            // 1. Melodic Note Phrase Cursor (fires sub-notes relative to trigger note + layer transpose!)
            if (cs.melCursor && cs.melCursor.phrase) {
                var mc = cs.melCursor;
                var mp = mc.phrase;
                var cdiv = Math.max(1, mp.clockDiv || 1);
                if (mc.clockAcc === 0) {
                    var stepNow = mc.step;
                    var endLim = (!mc.released && mp.releaseStart >= 0) ? mp.releaseStart : (mp.lengthSteps || 1);
                    // Turn off any melodic notes ending at or before this step
                    if (emit && mc.activeNotes.length) {
                        var keep = [];
                        for (var an = 0; an < mc.activeNotes.length; an++) {
                            var aev = mc.activeNotes[an];
                            if (stepNow >= aev.endStep) {
                                cmds.push({ type: "noteOff", part: aev.part, note: aev.midi, ch: aev.part + 1, atTime: atTime, tag: "trk" });
                            } else {
                                keep.push(aev);
                            }
                        }
                        mc.activeNotes = keep;
                    }
                    // Handle loop wrap or completion BEFORE firing events for this step (zero 0ms truncation!)
                    if (stepNow >= endLim) {
                        if (!mc.released && mp.loopStart >= 0 && mp.loopStart < endLim) {
                            // Flush any remaining notes whose endStep extended past endLim before wrapping
                            if (emit && mc.activeNotes.length) {
                                for (var al = 0; al < mc.activeNotes.length; al++) {
                                    cmds.push({ type: "noteOff", part: mc.activeNotes[al].part, note: mc.activeNotes[al].midi, ch: mc.activeNotes[al].part + 1, atTime: atTime, tag: "trk" });
                                }
                                mc.activeNotes = [];
                            }
                            stepNow = mp.loopStart;
                            mc.step = mp.loopStart;
                        } else if ((mc.released || mp.releaseStart < 0) && mc.activeNotes.length === 0) {
                            cs.melCursor = null;
                        }
                    }
                    // Fire melodic events starting at stepNow (strictly within active endLim!)
                    if (cs.melCursor && stepNow < endLim) {
                        var evs = mp.events || [];
                        for (var ei = 0; ei < evs.length; ei++) {
                            var ev = evs[ei];
                            if (ev.step === stepNow && emit) {
                                var subVel = clamp(Math.round(((ev.vel || 56) / 64) * 127), 12, 127);
                                var gatedDur = Math.max(1, Math.round(Math.max(1, ev.dur | 0) * (ev.gate !== undefined ? clamp(ev.gate, 0.125, 1.0) : 1.0)));
                                for (var li = 0; li < cs.layers.length; li++) {
                                    var pl = cs.layers[li];
                                    var baseN = mp.transposeRelative ? pl.midi : (60 + (pl.transpose | 0));
                                    var subMidi = clamp(baseN + (ev.note | 0), 12, 115);
                                    cmds.push({ type: "noteOn", part: pl.part, note: subMidi, vel: subVel, ch: pl.part + 1, atTime: atTime, tag: "trk" });
                                    mc.activeNotes.push({ part: pl.part, midi: subMidi, endStep: stepNow + gatedDur });
                                    if (ev.params) {
                                        var pks = Object.keys(ev.params);
                                        for (var pk = 0; pk < pks.length; pk++) applyOpParam(cmds, pl.part, pks[pk], ev.params[pks[pk]], atTime);
                                    }
                                }
                                st.chVus[cs.ch] = Math.max(st.chVus[cs.ch], 0.55);
                            }
                        }
                    }
                    if (cs.melCursor) mc.step++;
                }
                if (cs.melCursor) mc.clockAcc = (mc.clockAcc + 1) % cdiv;
            }

            // 2. Macro Phrase Cursors (Volume, Arp, Pitch, Pan, FB, Cutoff, Res, Morph, Wave, Duty)
            var macroVol = 1.0, macroArp = 0, macroPitchCents = 0, macroPan = null;
            var mKeys = Object.keys(cs.macroCursors);
            var anyReleaseMacroRunning = !!(cs.melCursor && cs.melCursor.released);
            for (var mk = 0; mk < mKeys.length; mk++) {
                var tgt = mKeys[mk];
                var cur = cs.macroCursors[tgt];
                if (!cur || !cur.phrase || !cur.phrase.steps || !cur.phrase.steps.length) continue;
                var ph = cur.phrase;
                var val = ph.steps[clamp(cur.idx, 0, ph.steps.length - 1)].v;
                cur.lastVal = val;
                if (tgt === "vol") macroVol = clamp(val / 64, 0, 1.25);
                else if (tgt === "arp") macroArp = (ph.mode === "fixed" && cs.note >= 0) ? (val - cs.note) : val;
                else if (tgt === "pitch") macroPitchCents = val;
                else if (tgt === "pan") macroPan = clamp(val / 64, -1, 1);
                else if (emit) {
                    for (var lmi = 0; lmi < cs.layers.length; lmi++) applyOpParam(cmds, cs.layers[lmi].part, tgt, val, atTime);
                }

                // Advance cursor respecting clockDiv, | loopStart, / releaseStart
                cur.clockAcc++;
                if (cur.clockAcc >= Math.max(1, ph.clockDiv || 1)) {
                    cur.clockAcc = 0;
                    cur.idx++;
                    var lim = (!cur.released && ph.releaseStart >= 0) ? ph.releaseStart : ph.steps.length;
                    if (cur.idx >= lim) {
                        if (!cur.released && ph.loopStart >= 0 && ph.loopStart < lim) cur.idx = ph.loopStart;
                        else {
                            cur.idx = Math.max(0, lim - 1);
                            if (cur.released) cur.done = true;
                        }
                    }
                }
                if (cur.released && !cur.done) anyReleaseMacroRunning = true;
            }

            // 3. Sub-row Tracker FX (ticks > 0: Porta, Vibrato, VolSlide, Arp)
            var fxArp = 0;
            var vibSemi = 0;
            if (tick > 0) {
                for (var fi = 0; fi < cs.activeFx.length; fi++) {
                    var fx = cs.activeFx[fi].c, fv = cs.activeFx[fi].v;
                    if (fx === 0x00 && fv > 0) {
                        var m = tick % 3;
                        fxArp = m === 1 ? cs.arpX : (m === 2 ? cs.arpY : 0);
                    } else if (fx === 0x01) {
                        cs.portaSemi = clamp(cs.portaSemi + (fv || cs.mem1) * 0.04, -16, 16);
                    } else if (fx === 0x02) {
                        cs.portaSemi = clamp(cs.portaSemi - (fv || cs.mem2) * 0.04, -16, 16);
                    } else if (fx === 0x03 || fx === 0x05) {
                        if (cs.portaTarget >= 0 && cs.note >= 0) {
                            var diff = cs.portaTarget - (cs.note + cs.portaSemi);
                            var stepP = (cs.portaSpeed || 4) * 0.06;
                            if (Math.abs(diff) <= stepP) cs.portaSemi = cs.portaTarget - cs.note;
                            else cs.portaSemi += Math.sign(diff) * stepP;
                        }
                        if (fx === 0x05) {
                            var a5 = fv || cs.memA;
                            var u5 = (a5 >> 4) & 0xF, d5 = a5 & 0xF;
                            cs.volScale = clamp(cs.volScale + (u5 > 0 ? u5 : -d5) / 64, 0, 1);
                        }
                    } else if (fx === 0x04 || fx === 0x06) {
                        cs.vibPhase += cs.vibSpeed * 0.16;
                        vibSemi = Math.sin(cs.vibPhase) * (cs.vibDepth * 0.075);
                        if (fx === 0x06) {
                            var a6 = fv || cs.memA;
                            var u6 = (a6 >> 4) & 0xF, d6 = a6 & 0xF;
                            cs.volScale = clamp(cs.volScale + (u6 > 0 ? u6 : -d6) / 64, 0, 1);
                        }
                    } else if (fx === 0x0A) {
                        var aa = fv || cs.memA;
                        var ua = (aa >> 4) & 0xF, da = aa & 0xF;
                        cs.volScale = clamp(cs.volScale + (ua > 0 ? ua : -da) / 64, 0, 1);
                    }
                }
            }

            // 4. Emit composite pitchBend & volume/pan if modulated (and reset pitchBend cleanly when vib/arp ends!)
            if (emit) {
                var totalSemi = cs.portaSemi + vibSemi + fxArp + macroArp + (macroPitchCents / 100);
                var isPitchMod = (Math.abs(totalSemi) > 0.001) || (mKeys.indexOf("arp") >= 0) || (mKeys.indexOf("pitch") >= 0);
                var emitPitch = isPitchMod || cs.hadPitchMod;
                cs.hadPitchMod = isPitchMod;
                var hasMixMod = (mKeys.indexOf("vol") >= 0) || (macroPan !== null) || (tick > 0 && cs.activeFx.some(function (f) { return f.c === 0x0A || f.c === 0x05 || f.c === 0x06; }));
                var headroom = song.useChannelParts ? 0.55 : 0.78;
                var pbRange = (inst && inst.pbRange) || 16;

                for (var li2 = 0; li2 < cs.layers.length; li2++) {
                    var L2 = cs.layers[li2];
                    if (emitPitch) {
                        var bend = clamp((totalSemi + L2.detuneCents / 100) / pbRange, -1, 1);
                        cmds.push({ type: "pitchBend", part: L2.part, bend: bend, ch: L2.part + 1, atTime: atTime, tag: "trk" });
                    }
                    if (hasMixMod) {
                        var gNow = (chCfg.vol !== undefined ? chCfg.vol : 1.0) * (inst ? inst.defaultGain : 0.9) * cs.volScale * macroVol * headroom * st.globalGain;
                        var pNow = macroPan !== null ? macroPan : clamp((chCfg.pan || 0) + (inst ? inst.defaultPan : 0) + L2.pan, -1, 1);
                        cmds.push({ type: "partMix", part: L2.part, vol: clamp(gNow * L2.gain, 0, 1.5), pan: pNow, fxSend: -1, atTime: atTime, tag: "trk" });
                    }
                }
            }

            // If we were running a / release tail and all release macros just finished, finalize noteOff & clear layers!
            if (cs.releasing && !anyReleaseMacroRunning) {
                if (emit) releaseChannelLayers(cs, cmds, atTime);
                else { cs.layers = []; cs.note = -1; cs.releasing = false; }
            }
        }

        function currentRowSpeed() {
            if (song && Array.isArray(song.groove) && song.groove.length > 0) {
                return clamp(song.groove[st.grooveIdx % song.groove.length] | 0, 1, 31);
            }
            return clamp(st.speed || 6, 1, 31);
        }

        function tickDurationSec() {
            var effBpm = clamp((st.bpm || 128) * st.tempoMul, 32, 320);
            return 2.5 / effBpm;
        }

        function flushAllChannelNotes(cmds, atTime) {
            for (var c = 0; c < st.chState.length; c++) {
                releaseChannelLayers(st.chState[c], cmds, atTime);
            }
        }

        function checkPendingCueOnRow(cmds, atTime) {
            if (!st.pendingCue || !song) return false;
            var q = st.pendingCue.quantize || "bar";
            var fire = false;
            if (q === "immediate") fire = true;
            else if (q === "beat" && (st.row % (st.lpb || 4)) === 0) fire = true;
            else if (q === "bar" && (st.row % ((st.lpb || 4) * 4)) === 0) fire = true;
            else if (q === "pattern" && st.row === 0) fire = true;
            if (fire) {
                if (cmds) flushAllChannelNotes(cmds, atTime);
                st.order = clamp(st.pendingCue.order | 0, 0, Math.max(0, song.orders.length - 1));
                st.pattern = getOrderPat(st.order);
                st.row = 0;
                st.tick = 0;
                st.pendingCue = null;
                return true;
            }
            return false;
        }

        function stepTick(atTime, opts) {
            if (!song || !song.patterns || !song.patterns.length) return { tickSec: 0.02, rowChanged: false, ended: false, cmds: [] };
            opts = opts || {};
            var emit = opts.emit !== false;
            var loopPat = !!opts.loopPattern;
            var loopSong = opts.loop !== false;
            var abLoop = opts.abLoop;
            var cmds = [];
            var rowChanged = false;
            var ended = false;

            var anySolo = false;
            for (var cs0 = 0; cs0 < song.channels; cs0++) {
                if (song.channelCfg[cs0] && song.channelCfg[cs0].solo) { anySolo = true; break; }
            }

            if (st.tick === 0) {
                rowChanged = true;
                checkPendingCueOnRow(emit ? cmds : null, atTime);
                var pat = song.patterns[st.pattern] || song.patterns[0];
                var rowData = pat && pat.data ? pat.data[st.row] : null;
                if (rowData) {
                    for (var c = 0; c < song.channels; c++) {
                        var chCfg = song.channelCfg[c] || { vol: 1, pan: 0, oct: 0, fxCols: 1 };
                        var muted = !!chCfg.mute || (anySolo && !chCfg.solo);
                        evalChannelRowTick0(st.chState[c], rowData[c], chCfg, emit && !muted, cmds, atTime);
                    }
                }
            }

            // Evaluate phrases & sub-row FX on EVERY tick respecting BOTH Mute and Solo!
            for (var c2 = 0; c2 < song.channels; c2++) {
                var chCfg2 = song.channelCfg[c2] || { vol: 1, pan: 0, oct: 0, fxCols: 1 };
                var muted2 = !!chCfg2.mute || (anySolo && !chCfg2.solo);
                evalChannelPhrasesAndSubTicks(st.chState[c2], chCfg2, st.tick, emit && !muted2, cmds, atTime);
            }

            if (emit && cmds.length && typeof api.scheduleBatch === "function") {
                api.scheduleBatch(cmds);
            }

            var tickSec = tickDurationSec();
            st.sec += tickSec;
            var rowSpd = currentRowSpeed();
            st.tick++;
            if (st.tick >= rowSpd) {
                st.tick = 0;
                st.grooveIdx++;
                var curPat = song.patterns[st.pattern] || song.patterns[0];
                var patRows = (curPat && curPat.rows) || 64;
                if (st.patJump >= 0 || st.patBreak >= 0) {
                    if (st.patJump >= 0) st.order = st.patJump % Math.max(1, song.orders.length);
                    else if (!loopPat) {
                        if (st.order + 1 >= song.orders.length && !loopSong) {
                            ended = true;
                        } else {
                            st.order = (st.order + 1) % Math.max(1, song.orders.length);
                        }
                    }
                    st.pattern = getOrderPat(st.order);
                    var nextP = song.patterns[st.pattern] || song.patterns[0];
                    st.row = clamp(st.patBreak >= 0 ? st.patBreak : 0, 0, ((nextP && nextP.rows) || 64) - 1);
                    st.patJump = -1; st.patBreak = -1;
                } else {
                    st.row++;
                    var abHandled = false;
                    if (abLoop && abLoop.enabled && abLoop.bOrd !== undefined && abLoop.bRow !== undefined) {
                        var aOrd0 = clamp(abLoop.aOrd | 0, 0, Math.max(0, song.orders.length - 1));
                        var bOrd0 = clamp(abLoop.bOrd | 0, 0, Math.max(0, song.orders.length - 1));
                        var bRow0 = Math.max(0, abLoop.bRow | 0);
                        if (st.order > bOrd0 || (st.order === bOrd0 && st.row > bRow0)) {
                            st.order = aOrd0;
                            st.pattern = getOrderPat(aOrd0);
                            var aPat0 = song.patterns[st.pattern] || song.patterns[0];
                            st.row = clamp(abLoop.aRow | 0, 0, ((aPat0 && aPat0.rows) || 64) - 1);
                            abHandled = true;
                        }
                    }
                    if (!abHandled && st.row >= patRows) {
                        st.row = 0;
                        if (!loopPat) {
                            if (st.order + 1 >= song.orders.length) {
                                if (loopSong) {
                                    st.order = 0;
                                    st.sec = 0;
                                    st.pattern = getOrderPat(st.order);
                                } else {
                                    ended = true;
                                }
                            } else {
                                st.order++;
                                st.pattern = getOrderPat(st.order);
                            }
                        }
                    }
                }
                // Legacy seconds-based A-B loop fallback
                if (!ended && abLoop && abLoop.enabled && abLoop.bOrd === undefined && abLoop.b > abLoop.a && st.sec >= abLoop.b) {
                    st.sec = abLoop.a;
                    var targetOrd = clamp(Math.floor((abLoop.a / Math.max(0.1, abLoop.b)) * st.order), 0, Math.max(0, song.orders.length - 1));
                    st.order = targetOrd;
                    st.pattern = getOrderPat(st.order);
                    st.row = 0;
                }
            }
            return { tickSec: tickSec, rowChanged: rowChanged, ended: ended, cmds: cmds };
        }

        // Rewind-to-State: cleanly reconstructs BPM, Speed, Effect Memories, Channel Vol/Pan, Bus, Z5..ZD, sustaining notes & sec up to (targetOrd, targetRow)!
        function reconstructState(targetOrd, targetRow, emit, atTime) {
            if (!song || !song.patterns || !song.patterns.length) return 0;
            resetState();
            var tOrd = clamp(targetOrd | 0, 0, Math.max(0, song.orders.length - 1));
            var tRow = Math.max(0, targetRow | 0);
            var simSec = 0;
            var chOpParams = [];
            var chFxSend = [];
            for (var ic = 0; ic < song.channels; ic++) {
                var cCfg0 = song.channelCfg[ic] || {};
                var inst0 = getInstrument(cCfg0.defaultInst || (ic + 1));
                st.chState[ic].instIdx = cCfg0.defaultInst || (ic + 1);
                st.chState[ic].busId = resolveEffectiveBus(null, cCfg0, inst0);
                st.chState[ic].pan = clamp((cCfg0.pan || 0) + (inst0 ? inst0.defaultPan : 0), -1, 1);
                chOpParams.push({});
                chFxSend.push(-1);
            }

            var ord = 0, row = 0, guard = 0;
            var visited = {};
            while (guard++ < 32768) {
                if (ord > tOrd || (ord === tOrd && row >= tRow)) break;
                var pIdx = getOrderPat(ord);
                var pat = song.patterns[pIdx];
                if (!pat || !pat.data) { ord++; row = 0; continue; }
                var vKey = ord + ":" + row;
                if (visited[vKey]) { ord++; row = 0; continue; }
                visited[vKey] = true;

                var rowData = pat.data[row];
                var nextJump = -1, nextBreak = -1;
                if (rowData) {
                    for (var c = 0; c < song.channels; c++) {
                        var cell = rowData[c];
                        if (!cell) continue;
                        var cs = st.chState[c];
                        var chCfg = song.channelCfg[c] || {};
                        if (cell.i > 0) cs.instIdx = cell.i;
                        var inst = getInstrument(cs.instIdx || chCfg.defaultInst || (c + 1));
                        if (cell.n === -1 || cell.n === -2) {
                            cs.note = -1;
                            cs.layers = [];
                        } else if (cell.n !== null && cell.n >= 0) {
                            var ordTr = getOrderTranspose(ord);
                            cs.note = clamp(cell.n + (chCfg.oct || 0) * 12 + ordTr + st.pitchShiftSemis, 12, 115);
                            cs.volScale = (cell.v >= 0) ? clamp(cell.v / 64, 0, 1) : 1.0;
                            cs.busId = resolveEffectiveBus(cell, chCfg, inst);
                            cs.layers = resolveVoiceLayers(inst, cs.note, Math.round(cs.volScale * 127), cs);
                        } else if (cell.v >= 0) {
                            cs.volScale = clamp(cell.v / 64, 0, 1);
                        }
                        if (cell.b !== null && cell.b !== undefined) cs.busId = clamp(cell.b | 0, 0, 7);
                        var fxs = collectCellFx(cell, chCfg.fxCols || 1);
                        for (var k = 0; k < fxs.length; k++) {
                            var fx = fxs[k].c, fv = fxs[k].v;
                            if (fx === 0x0F && fv > 0) { if (fv < 32) st.speed = clamp(fv, 1, 31); else st.bpm = clamp(fv, 32, 255); }
                            else if (fx === 0x08) cs.pan = clamp((fv / 127.5) - 1.0, -1, 1);
                            else if (fx === 0x0C) cs.volScale = clamp(fv / 64, 0, 1);
                            else if (fx === 0x01 && fv > 0) cs.mem1 = fv;
                            else if (fx === 0x02 && fv > 0) cs.mem2 = fv;
                            else if (fx === 0x03 && fv > 0) cs.portaSpeed = fv;
                            else if (fx === 0x04) { if ((fv >> 4) & 0xF) cs.vibSpeed = (fv >> 4) & 0xF; if (fv & 0xF) cs.vibDepth = fv & 0xF; }
                            else if ((fx === 0x05 || fx === 0x06 || fx === 0x0A) && fv > 0) cs.memA = fv;
                            else if (fx === 0x0B) nextJump = fv;
                            else if (fx === 0x0D) nextBreak = ((fv >> 4) & 0xF) * 10 + (fv & 0xF);
                            else if (fx === 0x55) chOpParams[c].fb = fv;
                            else if (fx === 0x56) chOpParams[c].morph = fv;
                            else if (fx === 0x57) chOpParams[c].cutoff = fv;
                            else if (fx === 0x58) chOpParams[c].res = fv;
                            else if (fx === 0x59) chOpParams[c].wave = fv;
                            else if (fx === 0x5A) chOpParams[c].duty = fv;
                            else if (fx === 0x5D) chFxSend[c] = clamp(fv / 255, 0, 1);
                            else if (fx === 0x63) cs.busId = clamp(fv & 7, 0, 7);
                        }
                    }
                }
                simSec += tickDurationSec() * currentRowSpeed();
                st.grooveIdx++;
                if (nextJump >= 0 || nextBreak >= 0) {
                    if (nextJump > ord && nextJump <= tOrd) {
                        ord = nextJump;
                        row = nextBreak >= 0 ? nextBreak : 0;
                        continue;
                    } else if (nextBreak >= 0 && ord < tOrd) {
                        ord++;
                        row = nextBreak;
                        continue;
                    }
                }
                row++;
                if (row >= (pat.rows || 64)) { ord++; row = 0; }
            }

            st.order = tOrd;
            st.pattern = getOrderPat(tOrd);
            var tp = song.patterns[st.pattern] || song.patterns[0];
            st.row = clamp(tRow, 0, ((tp && tp.rows) || 64) - 1);
            st.tick = 0;
            st.sec = simSec;

            if (emit && typeof api.scheduleBatch === "function") {
                var cmds = [];
                var headroom = song.useChannelParts ? 0.55 : 0.78;
                var targetRowData = (tp && tp.data && tp.data[st.row]) ? tp.data[st.row] : null;
                var anySoloR = false;
                for (var sr = 0; sr < song.channels; sr++) {
                    if (song.channelCfg[sr] && song.channelCfg[sr].solo) { anySoloR = true; break; }
                }
                for (var c2 = 0; c2 < song.channels; c2++) {
                    var cs2 = st.chState[c2];
                    var chCfg2 = song.channelCfg[c2] || { vol: 1, pan: 0 };
                    var inst2 = getInstrument(cs2.instIdx || chCfg2.defaultInst || (c2 + 1));
                    var effBus = resolveEffectiveBus(null, chCfg2, inst2);
                    if (cs2.busId !== undefined && cs2.busId !== null) effBus = cs2.busId;
                    var layers2 = (cs2.layers && cs2.layers.length) ? cs2.layers : resolveVoiceLayers(inst2, cs2.note >= 0 ? cs2.note : 60, 100, cs2);
                    var gBase = (chCfg2.vol !== undefined ? chCfg2.vol : 1.0) * (inst2 ? inst2.defaultGain : 0.9) * cs2.volScale * headroom * st.globalGain;
                    var mutedR = !!chCfg2.mute || (anySoloR && !chCfg2.solo);
                    var nextCell = targetRowData ? targetRowData[c2] : null;
                    var nextHasEvent = !!(nextCell && nextCell.n !== null && nextCell.n !== undefined);
                    for (var l2 = 0; l2 < layers2.length; l2++) {
                        var L = layers2[l2];
                        cmds.push({ type: "partBus", part: L.part, busId: effBus, atTime: atTime, tag: "trk" });
                        cmds.push({ type: "partMix", part: L.part, vol: clamp(gBase * L.gain, 0, 1.5), pan: clamp(cs2.pan + L.pan, -1, 1), fxSend: chFxSend[c2], atTime: atTime, tag: "trk" });
                        var opKeys = Object.keys(chOpParams[c2]);
                        for (var ok = 0; ok < opKeys.length; ok++) {
                            applyOpParam(cmds, L.part, opKeys[ok], chOpParams[c2][opKeys[ok]], atTime);
                        }
                        // Re-trigger sustaining note cleanly if targetRow doesn't immediately replace/cut it
                        if (!mutedR && cs2.note >= 0 && !nextHasEvent) {
                            cmds.push({ type: "noteOn", part: L.part, note: L.midi, vel: clamp(Math.round(cs2.volScale * 110), 16, 127), ch: L.part + 1, atTime: atTime, tag: "trk" });
                        }
                    }
                }
                if (cmds.length) api.scheduleBatch(cmds);
            }
            return simSec;
        }

        // ==================== FMOD-Style Interactive Game Audio API ====================
        function setParam(paramId, value) {
            if (!song || !song.replayer || !Array.isArray(song.replayer.params)) return;
            var p = null;
            for (var i = 0; i < song.replayer.params.length; i++) {
                if (song.replayer.params[i].id === paramId || song.replayer.params[i].name === paramId) {
                    p = song.replayer.params[i]; break;
                }
            }
            if (!p) return;
            var v = clamp(Number(value), p.min || 0, p.max !== undefined ? p.max : 1);
            p.value = v;
            var norm = (p.max > p.min) ? (v - p.min) / (p.max - p.min) : v;
            var targets = p.targets || [];
            for (var t = 0; t < targets.length; t++) {
                var tg = targets[t];
                var mapped = (tg.min || 0) + norm * ((tg.max !== undefined ? tg.max : 1) - (tg.min || 0));
                if (tg.kind === "bus_gain" && song.buses && song.buses[tg.bus]) {
                    song.buses[tg.bus].gain = mapped;
                    if (typeof api.busMix === "function") api.busMix(tg.bus, mapped, -2, -1, -1, -1);
                } else if (tg.kind === "bus_fx" && song.buses && song.buses[tg.bus] && song.buses[tg.bus].fx[tg.slot]) {
                    song.buses[tg.bus].fx[tg.slot].p[tg.pIdx || 0] = mapped;
                    if (typeof api.busFxParam === "function") api.busFxParam(tg.bus, tg.slot, tg.pIdx || 0, mapped);
                } else if (tg.kind === "tempo_mul") {
                    st.tempoMul = clamp(mapped, 0.5, 2.0);
                }
            }
        }

        function applySnapshot(snapshotId) {
            if (!song || !song.replayer || !Array.isArray(song.replayer.snapshots)) return false;
            var snap = null;
            for (var i = 0; i < song.replayer.snapshots.length; i++) {
                if (song.replayer.snapshots[i].id === snapshotId || song.replayer.snapshots[i].name === snapshotId) {
                    snap = song.replayer.snapshots[i]; break;
                }
            }
            if (!snap) return false;
            st.activeSnapshotId = snap.id;
            // Restore ALL buses cleanly from baseline first so prior snapshot mutes/FX never stick!
            if (baselineBuses && song.buses) {
                for (var b = 0; b < Math.min(8, song.buses.length, baselineBuses.length); b++) {
                    song.buses[b].gain = baselineBuses[b].gain;
                    song.buses[b].pan = baselineBuses[b].pan;
                    song.buses[b].sendLevel = baselineBuses[b].sendLevel;
                    if (baselineBuses[b].fx && baselineBuses[b].fx[0] && song.buses[b].fx) {
                        song.buses[b].fx[0] = JSON.parse(JSON.stringify(baselineBuses[b].fx[0]));
                    }
                }
            }
            // Apply snapshot overrides
            if (snap.buses && song.buses) {
                var bKeys = Object.keys(snap.buses);
                for (var k = 0; k < bKeys.length; k++) {
                    var bid = parseInt(bKeys[k], 10);
                    if (isNaN(bid) || !song.buses[bid]) continue;
                    var spec = snap.buses[bKeys[k]];
                    if (spec.gain !== undefined) song.buses[bid].gain = spec.gain;
                    if (spec.fx0 && song.buses[bid].fx) {
                        song.buses[bid].fx[0] = F ? F.createDefaultFxSlot(spec.fx0.type, spec.fx0) : Object.assign({}, spec.fx0);
                    }
                }
            }
            // Sync all 8 buses to C++ DSP cleanly
            syncBusesToDsp();
            var mutes = snap.mutes || [];
            if (song.channelCfg) {
                for (var c = 0; c < song.channelCfg.length; c++) {
                    song.channelCfg[c].mute = mutes.indexOf(c) >= 0;
                }
            }
            return true;
        }

        function queueCue(orderOrName, quantize) {
            if (!song) return null;
            var ord = -1;
            var name = "Order " + orderOrName;
            if (typeof orderOrName === "string") {
                if (Array.isArray(song.cues)) {
                    for (var i = 0; i < song.cues.length; i++) {
                        if (song.cues[i].name === orderOrName) { ord = song.cues[i].order; name = song.cues[i].name; break; }
                    }
                }
                if (ord < 0) return null; // Reject unknown cue name instead of silently jumping to 0
            } else {
                ord = clamp(orderOrName | 0, 0, Math.max(0, (song.orders && song.orders.length ? song.orders.length : 1) - 1));
                if (Array.isArray(song.cues)) {
                    for (var j = 0; j < song.cues.length; j++) {
                        if (song.cues[j].order === ord) { name = song.cues[j].name; break; }
                    }
                }
            }
            st.pendingCue = { order: ord, name: name, quantize: quantize || "bar" };
            if (quantize === "immediate") {
                var offCmds = [];
                flushAllChannelNotes(offCmds, 0);
                if (offCmds.length && typeof api.scheduleBatch === "function") api.scheduleBatch(offCmds);
                st.order = ord;
                st.pattern = getOrderPat(ord);
                st.row = 0;
                st.tick = 0;
                st.pendingCue = null;
            }
            return st.pendingCue;
        }

        // Ad-hoc Instrument & Phrase Audition (runs through real Voice Map Splits + Bus + Phrases!)
        function auditionInstrument(instIdx, midi, vel, phraseOverrideId) {
            if (!song) return null;
            var inst = getInstrument(instIdx);
            if (!inst) return null;
            var fakeCs = makeChanState(0);
            fakeCs.instIdx = inst.idx;
            var rrKey = inst.id || ("inst_" + inst.idx);
            fakeCs.rrCounter = auditionRR[rrKey] || 0;
            var fakeCell = { n: midi, i: inst.idx, v: Math.round(((vel || 110) / 127) * 64), b: null, p: phraseOverrideId || null, ov: null };
            var cmds = [];
            triggerNoteOnChannel(fakeCs, fakeCell, { oct: 0, vol: 1.0, pan: 0.0, fxCols: 1 }, inst, true, cmds, 0);
            auditionRR[rrKey] = fakeCs.rrCounter;
            if (cmds.length && typeof api.scheduleBatch === "function") api.scheduleBatch(cmds);

            var stopped = false;
            var timer = null;
            function doStop() {
                if (stopped) return;
                stopped = true;
                if (timer) { clearInterval(timer); timer = null; }
                var offCmds = [];
                releaseChannelLayers(fakeCs, offCmds, 0);
                if (offCmds.length && typeof api.scheduleBatch === "function") api.scheduleBatch(offCmds);
            }

            // Step any active phrases for audition over ~1.4 seconds if a phrase is bound
            var hasPhr = !!fakeCs.melCursor || Object.keys(fakeCs.macroCursors).length > 0;
            if (hasPhr) {
                var tIdx = 0;
                var ms = Math.max(16, Math.round(tickDurationSec() * 1000));
                timer = setInterval(function () {
                    var c2 = [];
                    evalChannelPhrasesAndSubTicks(fakeCs, { oct: 0, vol: 1.0, pan: 0.0, fxCols: 1 }, tIdx, true, c2, 0);
                    if (c2.length && typeof api.scheduleBatch === "function") api.scheduleBatch(c2);
                    tIdx++;
                    if (tIdx > 64) { doStop(); }
                }, ms);
                st.adhocTimers.push(timer);
            }
            return { stop: doStop };
        }

        function stopAllAdhoc() {
            while (st.adhocTimers.length) clearInterval(st.adhocTimers.pop());
        }

        function getSignalFlowForCell(ch, row, patIdx) {
            if (!song) return null;
            var chCfg = song.channelCfg[ch] || {};
            var pat = song.patterns[patIdx !== undefined ? patIdx : st.pattern];
            var cell = (pat && pat.data && pat.data[row]) ? pat.data[row][ch] : null;
            var instIdx = (cell && cell.i > 0) ? cell.i : ((st.chState[ch] && st.chState[ch].instIdx) || chCfg.defaultInst || (ch + 1));
            var inst = getInstrument(instIdx);
            var busId = resolveEffectiveBus(cell, chCfg, inst);
            var bus = (song.buses && song.buses[busId]) || { idx: 0, name: "MASTER", color: "#5cd6ff", fx: [] };
            var voices = [];
            if (inst && inst.voiceMap) {
                for (var i = 0; i < inst.voiceMap.length; i++) {
                    var v = getVoiceForId(inst.voiceMap[i].voiceId);
                    if (v) voices.push(v);
                }
            }
            var phrases = [];
            if (inst && inst.defaultPhrases) {
                Object.keys(inst.defaultPhrases).forEach(function (k) {
                    var ph = lookupPhrase(inst.defaultPhrases[k]);
                    if (ph) phrases.push({ slot: k, phrase: ph, override: false });
                });
            }
            var hasBusOvr = !!(cell && cell.b !== null && cell.b !== undefined);
            var hasPhrOvr = !!(cell && cell.p !== null && cell.p !== undefined);
            var hasParamOvr = !!(cell && cell.ov && Object.keys(cell.ov).length > 0);
            if (hasPhrOvr) {
                if (cell.p === 0 || cell.p === "none") {
                    phrases = [];
                } else if (typeof cell.p === "object") {
                    Object.keys(cell.p).forEach(function (pk) {
                        var oph2 = lookupPhrase(cell.p[pk]);
                        if (oph2) phrases.unshift({ slot: pk, phrase: oph2, override: true });
                    });
                } else {
                    var oph = lookupPhrase(cell.p);
                    if (oph) phrases.unshift({ slot: oph.target || "note", phrase: oph, override: true });
                }
            }
            return {
                ch: ch,
                chName: chCfg.name || ("CH" + String(ch + 1).padStart(2, "0")),
                inst: inst,
                voices: voices,
                phrases: phrases,
                bus: bus,
                hasBusOvr: hasBusOvr,
                hasPhrOvr: hasPhrOvr,
                hasParamOvr: hasParamOvr,
                cell: cell
            };
        }

        function getTelemetry() {
            var activeCh = 0;
            for (var c = 0; c < st.chState.length; c++) {
                if (st.chState[c].layers && st.chState[c].layers.length > 0) activeCh++;
            }
            return {
                order: st.order,
                pattern: st.pattern,
                row: st.row,
                tick: st.tick,
                bpm: st.bpm,
                speed: st.speed,
                lpb: st.lpb,
                activeChannels: activeCh,
                activeSnapshotId: st.activeSnapshotId,
                pendingCue: st.pendingCue,
                chVus: st.chVus
            };
        }

        return {
            loadModule: loadModule,
            syncBanks: syncBanks,
            syncBusesToDsp: syncBusesToDsp,
            syncSamplesToDsp: syncSamplesToDsp,
            resetState: resetState,
            stepTick: stepTick,
            reconstructState: reconstructState,
            tickDurationSec: tickDurationSec,
            setParam: setParam,
            applySnapshot: applySnapshot,
            queueCue: queueCue,
            auditionInstrument: auditionInstrument,
            stopAllAdhoc: stopAllAdhoc,
            getSignalFlowForCell: getSignalFlowForCell,
            getTelemetry: getTelemetry,
            resolveEffectiveBus: resolveEffectiveBus,
            getInstrument: getInstrument,
            getVoiceForId: getVoiceForId,
            lookupPhrase: lookupPhrase,
            getState: function () { return st; },
            getSong: function () { return song; },
            setPitchShift: function (semi) { st.pitchShiftSemis = clamp(semi | 0, -24, 24); },
            setTempoMul: function (m) { st.tempoMul = clamp(Number(m) || 1.0, 0.5, 2.0); },
            setGlobalGain: function (g) { st.globalGain = clamp(Number(g) || 1.0, 0, 1.5); },
            setPosition: function (ord, pat, row) {
                st.order = clamp(ord | 0, 0, Math.max(0, (song && song.orders ? song.orders.length : 1) - 1));
                st.pattern = pat !== undefined ? pat : getOrderPat(st.order);
                st.row = Math.max(0, row | 0);
                st.tick = 0;
            }
        };
    }

    return {
        create: createPhaseReplayer
    };
});
