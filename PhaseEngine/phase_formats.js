/* ==========================================================================
   PhaseFormats — Pure Multi-Format Parsers, Exporters, VGM Chip Ripper,
   FM Re-Synth Auto-Classifier & Built-In Showcase Demo Generators
   Supports: .PHTRK, .MID/.SMF (R/W), .VGM/.VGZ (YM2612/YM2151/YM2608/OPL2/PSG),
             .XM (FT2 v1.04 W), .MOD (ProTracker W), .WAV (16-bit Stereo W)
   100% DOM-free & Node.js unit-testable via UMD export!
   ========================================================================== */
(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.PhaseFormats = factory();
    }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    "use strict";

    var NOTE_NAMES = ["C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-"];

    var OPENMPT_EXTS = [
        "mod", "xm", "s3m", "it", "mptm", "mtm", "stm", "669", "ult", "okt",
        "med", "mmd0", "mmd1", "mmd2", "mmd3", "ptm", "far", "amf", "dmf",
        "plm", "dsm", "psm", "gdm", "mdl", "dbm", "digi", "imf", "j2b",
        "mt2", "dtm", "rtm", "sfx", "sfx2", "stp", "umx", "symmod", "stx",
        "wow", "mo3", "ams", "c67", "667", "xmf", "fmt", "gt2", "dsym", "ice"
    ];

    function isOpenMptExt(ext) {
        return OPENMPT_EXTS.indexOf(String(ext || "").toLowerCase().replace(/^\./, "")) >= 0;
    }

    function midiToTrackerNote(midi) {
        if (midi === -1) return "===";
        if (midi === -2) return "^^^";
        if (midi === -3) return "~~~";
        if (midi === null || midi === undefined || midi < 0) return "---";
        var n = Math.max(0, Math.min(119, midi | 0));
        return NOTE_NAMES[n % 12] + Math.max(0, Math.min(9, Math.floor(n / 12) - 1));
    }

    function parseTrackerNote(str) {
        if (!str || str === "---") return null;
        if (str === "===") return -1;
        if (str === "^^^") return -2;
        if (str === "~~~") return -3;
        var m = String(str).toUpperCase().match(/^([A-G])([#-])(\d)$/);
        if (!m) return null;
        var idx = NOTE_NAMES.indexOf(m[1] + m[2]);
        if (idx < 0) return null;
        return (parseInt(m[3], 10) + 1) * 12 + idx;
    }

    // ==================== Hardware Bus Palette & FX Definitions ====================
    var BUS_PALETTE = [
        { idx: 0, id: "bus_master", name: "MASTER",   color: "#5cd6ff" },
        { idx: 1, id: "bus_bass",   name: "BASS",     color: "#ffb443" },
        { idx: 2, id: "bus_lead",   name: "LEAD",     color: "#ff6b72" },
        { idx: 3, id: "bus_keys",   name: "KEYS/PAD", color: "#b892ff" },
        { idx: 4, id: "bus_drums",  name: "DRUMS",    color: "#64e8a4" },
        { idx: 5, id: "bus_space",  name: "FX SEND",  color: "#4de2d8" },
        { idx: 6, id: "bus_aux_a",  name: "AUX A",    color: "#f597d2" },
        { idx: 7, id: "bus_aux_b",  name: "AUX B",    color: "#d8e65c" }
    ];

    // Matches C++ BusFxType enum in phase_dsp.h 1:1
    var BUS_FX_DEFS = [
        { type: 0, key: "none",     label: "Empty",    modes: ["Off"], params: [] },
        { type: 1, key: "svf",      label: "SVF Filter", modes: ["LP", "HP", "BP", "Notch"],
          params: [
            { name: "Cutoff", min: 40, max: 16000, def: 1800, unit: "Hz", log: true },
            { name: "Reso Q", min: 0.5, max: 10.0, def: 1.2, unit: "" },
            { name: "Drive",  min: 0.0, max: 1.0,  def: 0.0, unit: "%" }
          ] },
        { type: 2, key: "bitcrush", label: "Bitcrush", modes: ["Linear", "YM-DAC"],
          params: [
            { name: "Bits",   min: 2, max: 16, def: 8, unit: "b" },
            { name: "Decim",  min: 1, max: 24, def: 3, unit: "x" }
          ] },
        { type: 3, key: "chorus",   label: "Chorus",   modes: ["Quad 2v", "Ensemble 4v"],
          params: [
            { name: "Rate",   min: 0.1, max: 5.0, def: 0.75, unit: "Hz" },
            { name: "Depth",  min: 0.0, max: 1.0, def: 0.55, unit: "%" },
            { name: "Fdbk",   min: 0.0, max: 0.6, def: 0.15, unit: "%" },
            { name: "Width",  min: 0.0, max: 1.0, def: 1.0,  unit: "%" }
          ] },
        { type: 4, key: "delay",    label: "Delay",    modes: ["Stereo", "Ping-Pong"],
          params: [
            { name: "Time",   min: 15, max: 1200, def: 240, unit: "ms" },
            { name: "Fdbk",   min: 0.0, max: 0.88, def: 0.42, unit: "%" },
            { name: "Damp",   min: 0.0, max: 0.9,  def: 0.35, unit: "%" },
            { name: "R-Ratio",min: 0.25, max: 1.0, def: 0.75, unit: "" }
          ] },
        { type: 5, key: "reverb",   label: "Reverb",   modes: ["Hall", "Bright Plate"],
          params: [
            { name: "Size",   min: 0.15, max: 0.94, def: 0.76, unit: "%" },
            { name: "Damp",   min: 0.0,  max: 1.0,  def: 0.35, unit: "%" },
            { name: "Width",  min: 0.0,  max: 1.4,  def: 1.0,  unit: "%" }
          ] },
        { type: 6, key: "drive",    label: "Drive",    modes: ["Warm Tanh", "Cubic Clip"],
          params: [
            { name: "Drive",  min: 0.0, max: 1.0, def: 0.35, unit: "%" },
            { name: "Asym",   min: 0.0, max: 1.0, def: 0.25, unit: "%" },
            { name: "Tone",   min: -1.0, max: 1.0, def: 0.0, unit: "" },
            { name: "Trim",   min: 0.25, max: 1.5, def: 0.95, unit: "x" }
          ] }
    ];

    function createDefaultFxSlot(type, overrides) {
        var t = Math.max(0, Math.min(BUS_FX_DEFS.length - 1, type | 0));
        var def = BUS_FX_DEFS[t];
        var p = [0, 0, 0, 0];
        for (var i = 0; i < def.params.length && i < 4; i++) p[i] = def.params[i].def;
        var slot = {
            type: t,
            enabled: t > 0 ? 1 : 0,
            bypass: 0,
            mode: 0,
            mix: t === 5 ? 0.45 : (t === 4 ? 0.38 : (t === 3 ? 0.45 : 1.0)),
            p: p
        };
        if (overrides) {
            if (overrides.enabled !== undefined) slot.enabled = overrides.enabled ? 1 : 0;
            if (overrides.bypass !== undefined) slot.bypass = overrides.bypass ? 1 : 0;
            if (overrides.mode !== undefined) slot.mode = overrides.mode | 0;
            if (overrides.mix !== undefined) slot.mix = Number(overrides.mix);
            if (Array.isArray(overrides.p)) {
                for (var k = 0; k < 4; k++) if (overrides.p[k] !== undefined) slot.p[k] = Number(overrides.p[k]);
            }
        }
        return slot;
    }

    function createDefaultBuses() {
        return BUS_PALETTE.map(function (bp) {
            return {
                idx: bp.idx,
                id: bp.id,
                name: bp.name,
                color: bp.color,
                gain: 1.0,
                pan: 0.0,
                sendLevel: 0.0,
                sendBus: bp.idx === 0 ? 0 : 5,
                targetBus: 0,
                mute: false,
                solo: false,
                bypassFx: false,
                sendPre: false,
                fx: [
                    createDefaultFxSlot(0),
                    createDefaultFxSlot(0),
                    createDefaultFxSlot(0),
                    createDefaultFxSlot(0)
                ]
            };
        });
    }

    // ==================== Bidirectional PhaseMML Engine ====================
    // Supports BambooTracker/FamiTracker/Furnace Macro MML AND PMD/Classic Melodic MML!
    var MACRO_TARGETS = {
        vol:    { label: "Volume",    min: 0,     max: 64,   def: 64,  bipolar: false },
        arp:    { label: "Arpeggio",  min: -24,   max: 36,   def: 0,   bipolar: true  },
        pitch:  { label: "Pitch(ct)", min: -1200, max: 1200, def: 0,   bipolar: true  },
        pan:    { label: "Pan",       min: -64,   max: 64,   def: 0,   bipolar: true  },
        fb:     { label: "FM Fdbk",   min: 0,     max: 255,  def: 64,  bipolar: false },
        cutoff: { label: "Cutoff",    min: 0,     max: 255,  def: 200, bipolar: false },
        res:    { label: "Reso Q",    min: 0,     max: 255,  def: 32,  bipolar: false },
        morph:  { label: "WT Morph",  min: 0,     max: 255,  def: 128, bipolar: false },
        wave:   { label: "WT Bank",   min: 0,     max: 63,   def: 0,   bipolar: false },
        duty:   { label: "Duty/PD",   min: 0,     max: 255,  def: 128, bipolar: false }
    };

    function expandMmlRepeats(str) {
        var s = String(str || "").replace(/;[^\n]*/g, ""); // strip ; comments
        for (var guard = 0; guard < 12; guard++) {
            var next = s.replace(/\[([^\[\]]+)\](\d+)/g, function (_, inner, cnt) {
                var n = Math.max(1, Math.min(32, parseInt(cnt, 10) || 1));
                var out = [];
                for (var i = 0; i < n; i++) out.push(inner);
                return " " + out.join(" ") + " ";
            });
            if (next === s) break;
            s = next;
        }
        return s;
    }

    function parseMacroMml(text, target, mode) {
        var info = MACRO_TARGETS[target] || MACRO_TARGETS.vol;
        var isFixedArp = (target === "arp" && mode === "fixed");
        var expanded = expandMmlRepeats(text);
        // Separate | and / tokens cleanly
        var tokens = expanded.replace(/([|\/])/g, " $1 ").trim().split(/\s+/).filter(Boolean);
        var steps = [];
        var loopStart = -1;
        var releaseStart = -1;
        for (var i = 0; i < tokens.length; i++) {
            var tok = tokens[i];
            if (tok === "|") { loopStart = steps.length; continue; }
            if (tok === "/") { releaseStart = steps.length; continue; }
            // Ramp: a..b:n[~exp|~log|~lin]
            var rm = tok.match(/^([+-]?\d+)\.\.([+-]?\d+):(\d+)(?:~(lin|exp|log))?$/i);
            if (rm) {
                var a = parseInt(rm[1], 10), b = parseInt(rm[2], 10);
                var count = Math.max(2, Math.min(64, parseInt(rm[3], 10) || 2));
                var curve = (rm[4] || "lin").toLowerCase();
                for (var k = 0; k < count; k++) {
                    var t = k / (count - 1);
                    if (curve === "exp") t = t * t;
                    else if (curve === "log") t = Math.sqrt(t);
                    var v = Math.round(a + (b - a) * t);
                    steps.push({ v: Math.max(isFixedArp ? 0 : info.min, Math.min(isFixedArp ? 119 : info.max, v)), dur: 1 });
                }
                continue;
            }
            // Value with optional :dur hold (or note literal for fixed arp)
            var vm = tok.match(/^([+-]?\d+|[A-Ga-g][#-]\d)(?::(\d+))?$/);
            if (!vm) {
                return { ok: false, error: "Invalid macro token '" + tok + "'", steps: steps, loopStart: loopStart, releaseStart: releaseStart };
            }
            var val = 0;
            var isNoteLit = /^[A-Ga-g]/.test(vm[1]);
            if (isNoteLit) {
                var mn = parseTrackerNote(vm[1]);
                val = mn !== null ? Math.max(0, Math.min(119, mn)) : info.def;
            } else {
                val = parseInt(vm[1], 10);
                val = Math.max(isFixedArp ? 0 : info.min, Math.min(isFixedArp ? 119 : info.max, val));
            }
            var dur = vm[2] ? Math.max(1, Math.min(128, parseInt(vm[2], 10) || 1)) : 1;
            for (var d = 0; d < dur; d++) steps.push({ v: val, dur: 1 });
        }
        if (steps.length > 128) steps.length = 128;
        if (loopStart >= steps.length) loopStart = -1;
        if (releaseStart >= steps.length) releaseStart = -1;
        return { ok: true, error: null, steps: steps, loopStart: loopStart, releaseStart: releaseStart };
    }

    function serializeMacroMml(phrase) {
        var steps = phrase.steps || [];
        var lp = typeof phrase.loopStart === "number" ? phrase.loopStart : -1;
        var rl = typeof phrase.releaseStart === "number" ? phrase.releaseStart : -1;
        var isFixedArp = (phrase.target === "arp" && phrase.mode === "fixed");
        var out = [];
        var i = 0;
        while (i < steps.length) {
            if (i === lp) out.push("|");
            if (i === rl) out.push("/");
            var v = steps[i].v | 0;
            var run = 1;
            while (run < 32 && i + run < steps.length && (steps[i + run].v | 0) === v && (i + run) !== lp && (i + run) !== rl) {
                run++;
            }
            var tok = isFixedArp ? midiToTrackerNote(v) : String(v);
            out.push(run > 2 ? (tok + ":" + run) : (run === 2 ? (tok + " " + tok) : tok));
            i += run;
        }
        return out.join(" ");
    }

    var MML_NOTE_SEMI = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

    function parseMelodicMml(text) {
        var s = expandMmlRepeats(text);
        var events = [];
        var oct = 4;
        var defLen = 1;
        var vel = 56;
        var gate = 7; // out of 8
        var step = 0;
        var loopStart = -1;
        var releaseStart = -1;
        var pendingParams = {};
        var pendingTie = false;
        var i = 0;
        var len = s.length;
        function readInt() {
            var m = s.slice(i).match(/^[+-]?\d+/);
            if (!m) return null;
            i += m[0].length;
            return parseInt(m[0], 10);
        }
        while (i < len) {
            var ch = s[i];
            if (/\s/.test(ch)) { i++; continue; }
            if (ch === "|") { loopStart = step; i++; continue; }
            if (ch === "/") { releaseStart = step; i++; continue; }
            if (ch === ">") { oct = Math.min(8, oct + 1); i++; continue; }
            if (ch === "<") { oct = Math.max(0, oct - 1); i++; continue; }
            if (ch === "&" || ch === "^") {
                i++;
                var ext = readInt();
                var dotted = false;
                if (s[i] === ".") { dotted = true; i++; }
                if (ext !== null || ch === "^") {
                    var addD = ext !== null ? Math.max(1, Math.min(128, ext)) : defLen;
                    if (dotted) addD = Math.round(addD * 1.5);
                    if (events.length > 0) {
                        events[events.length - 1].dur += addD;
                        events[events.length - 1].tie = true;
                        step += addD;
                    }
                } else {
                    // Standard MML tie: e.g. c4&c4 (merge next same-pitch note into previous event)
                    pendingTie = true;
                }
                continue;
            }
            var lc = ch.toLowerCase();
            if (lc === "o") { i++; var ov = readInt(); if (ov !== null) oct = Math.max(0, Math.min(8, ov)); continue; }
            if (lc === "l") { i++; var lv = readInt(); if (lv !== null) defLen = Math.max(1, Math.min(16, lv)); continue; }
            if (lc === "v") { i++; var vv = readInt(); if (vv !== null) vel = Math.max(0, Math.min(64, vv)); continue; }
            if (lc === "q") { i++; var qv = readInt(); if (qv !== null) gate = Math.max(1, Math.min(8, qv)); continue; }
            if (ch === "@") {
                i++;
                var pk = (s[i] || "").toLowerCase();
                if (pk) i++;
                var pv = readInt();
                if (pv !== null) {
                    if (pk === "p") pendingParams.pan = Math.max(-64, Math.min(64, pv));
                    else if (pk === "f") pendingParams.cutoff = Math.max(0, Math.min(255, pv));
                    else if (pk === "r") pendingParams.res = Math.max(0, Math.min(255, pv));
                    else if (pk === "m") pendingParams.morph = Math.max(0, Math.min(255, pv));
                    else if (pk === "w") pendingParams.wave = Math.max(0, Math.min(63, pv));
                    else if (pk === "b") pendingParams.fb = Math.max(0, Math.min(255, pv));
                }
                continue;
            }
            if (lc === "r") {
                pendingTie = false;
                i++;
                var rl = readInt();
                var d = rl !== null ? Math.max(1, Math.min(128, rl)) : defLen;
                if (s[i] === ".") { d = Math.round(d * 1.5); i++; }
                step += d;
                continue;
            }
            if (MML_NOTE_SEMI[lc] !== undefined) {
                i++;
                var semi = MML_NOTE_SEMI[lc];
                while (s[i] === "+" || s[i] === "#" || s[i] === "-") {
                    if (s[i] === "-") semi--; else semi++;
                    i++;
                }
                var nl = readInt();
                var nd = nl !== null ? Math.max(1, Math.min(128, nl)) : defLen;
                if (s[i] === ".") { nd = Math.round(nd * 1.5); i++; }
                var relNote = (oct - 4) * 12 + semi; // o4 c = 0 (MIDI 60 when fixed)
                if (pendingTie && events.length > 0 && events[events.length - 1].note === relNote) {
                    events[events.length - 1].dur += nd;
                    events[events.length - 1].tie = true;
                    pendingTie = false;
                    pendingParams = {};
                    step += nd;
                    continue;
                }
                pendingTie = false;
                events.push({
                    step: step,
                    note: relNote,
                    dur: nd,
                    vel: vel,
                    gate: gate / 8,
                    tie: false,
                    params: Object.keys(pendingParams).length ? Object.assign({}, pendingParams) : null
                });
                pendingParams = {};
                step += nd;
                continue;
            }
            return { ok: false, error: "Unexpected MML char '" + ch + "' at pos " + i, events: events, lengthSteps: Math.max(1, step), loopStart: loopStart, releaseStart: releaseStart };
        }
        return {
            ok: true,
            error: null,
            events: events,
            lengthSteps: Math.max(1, step),
            loopStart: loopStart >= step ? -1 : loopStart,
            releaseStart: releaseStart >= step ? -1 : releaseStart
        };
    }

    var MML_REV_NAMES = ["c", "c+", "d", "d+", "e", "f", "f+", "g", "g+", "a", "a+", "b"];

    function serializeMelodicMml(phrase) {
        var evs = (phrase.events || []).slice().sort(function (a, b) { return a.step - b.step; });
        var total = Math.max(1, phrase.lengthSteps || 8);
        var lp = typeof phrase.loopStart === "number" ? phrase.loopStart : -1;
        var rl = typeof phrase.releaseStart === "number" ? phrase.releaseStart : -1;
        var out = ["l1"];
        var curOct = 4;
        var curVel = 56;
        var curGate = 7;
        var curStep = 0;
        var lpDone = false, rlDone = false;
        function emitMarks(at) {
            if (!lpDone && lp >= 0 && at === lp) { out.push("|"); lpDone = true; }
            if (!rlDone && rl >= 0 && at === rl) { out.push("/"); rlDone = true; }
        }
        function emitRestSpan(toStep) {
            while (curStep < toStep) {
                emitMarks(curStep);
                var nextStop = toStep;
                if (!lpDone && lp > curStep && lp < nextStop) nextStop = lp;
                if (!rlDone && rl > curStep && rl < nextStop) nextStop = rl;
                var seg = Math.min(32, nextStop - curStep);
                out.push(seg === 1 ? "r" : ("r" + seg));
                curStep += seg;
            }
        }
        for (var i = 0; i < evs.length; i++) {
            var ev = evs[i];
            if (ev.step > curStep) emitRestSpan(ev.step);
            if (!lpDone && lp >= 0 && curStep >= lp) { out.push("|"); lpDone = true; }
            if (!rlDone && rl >= 0 && curStep >= rl) { out.push("/"); rlDone = true; }
            var midiLike = 60 + (ev.note | 0);
            var nOct = Math.max(0, Math.min(8, Math.floor(midiLike / 12) - 1));
            var pc = ((midiLike % 12) + 12) % 12;
            if (nOct !== curOct) { out.push("o" + nOct); curOct = nOct; }
            var v = ev.vel !== undefined ? (ev.vel | 0) : 56;
            if (v !== curVel) { out.push("v" + v); curVel = v; }
            var g = ev.gate !== undefined ? Math.max(1, Math.min(8, Math.round(ev.gate * 8))) : 7;
            if (g !== curGate) { out.push("q" + g); curGate = g; }
            if (ev.params) {
                if (ev.params.cutoff !== undefined) out.push("@f" + (ev.params.cutoff | 0));
                if (ev.params.res !== undefined) out.push("@r" + (ev.params.res | 0));
                if (ev.params.pan !== undefined) out.push("@p" + (ev.params.pan | 0));
                if (ev.params.morph !== undefined) out.push("@m" + (ev.params.morph | 0));
                if (ev.params.wave !== undefined) out.push("@w" + (ev.params.wave | 0));
                if (ev.params.fb !== undefined) out.push("@b" + (ev.params.fb | 0));
            }
            var d = Math.max(1, Math.min(128, ev.dur | 0));
            out.push(MML_REV_NAMES[pc] + (d > 1 ? String(d) : ""));
            curStep = ev.step + d;
        }
        if (total > curStep) emitRestSpan(total);
        return out.join(" ");
    }

    function createPhrase(opts) {
        opts = opts || {};
        var kind = opts.kind === "melodic" ? "melodic" : "macro";
        var target = kind === "melodic" ? "note" : (opts.target || "arp");
        var p = {
            id: opts.id || ("phr_" + Math.random().toString(36).slice(2, 7)),
            idx: opts.idx || 1,
            name: opts.name || (kind === "melodic" ? "Melodic Phrase" : "Macro Phrase"),
            kind: kind,
            target: target,
            mode: opts.mode || "relative",
            clockDiv: Math.max(1, Math.min(16, opts.clockDiv || 1)),
            transposeRelative: opts.transposeRelative !== false,
            mml: opts.mml || (kind === "melodic" ? "l1 o4 c e g > c" : "0 4 7 | 12 7 4"),
            steps: [],
            events: [],
            lengthSteps: 8,
            loopStart: -1,
            releaseStart: -1
        };
        if (kind === "melodic") {
            var mp = parseMelodicMml(p.mml);
            p.events = mp.events;
            p.lengthSteps = mp.lengthSteps;
            p.loopStart = mp.loopStart;
            p.releaseStart = mp.releaseStart;
        } else {
            var cp = parseMacroMml(p.mml, p.target, p.mode);
            p.steps = cp.steps;
            p.lengthSteps = cp.steps.length;
            p.loopStart = cp.loopStart;
            p.releaseStart = cp.releaseStart;
        }
        return p;
    }

    // ==================== Procedural Global Sample Bank Synthesizer ====================
    function synthesizeSampleRecipe(recipe, sr) {
        var rate = sr || 48000;
        var kind = (recipe && recipe.kind) || "fm_kick";
        var durSec = (recipe && recipe.durSec) || 0.28;
        var len = Math.max(256, Math.min(rate * 2, Math.round(rate * durSec)));
        var out = new Float32Array(len);
        var ph = 0, ph2 = 0, seed = 0x1234567;
        function rand() { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 0x80000000) - 1; }
        for (var i = 0; i < len; i++) {
            var t = i / rate;
            var s = 0;
            if (kind === "fm_kick") {
                var f = 46 + 240 * Math.exp(-t * 36);
                ph += (2 * Math.PI * f) / rate;
                ph2 += (2 * Math.PI * f * 2.5) / rate;
                var click = Math.exp(-t * 140) * Math.sin(ph2) * 0.7;
                s = Math.tanh((Math.sin(ph + click * 1.4) + click * 0.35) * 1.55) * Math.exp(-t * 11.5);
            } else if (kind === "fm_snare") {
                var f2 = 155 + 110 * Math.exp(-t * 48);
                ph += (2 * Math.PI * f2) / rate;
                var body = Math.sin(ph) * Math.exp(-t * 22) * 0.65;
                var nz = rand() * Math.exp(-t * 14) * 0.72;
                s = Math.tanh((body + nz) * 1.3);
            } else if (kind === "fm_hat") {
                ph += (2 * Math.PI * 3420) / rate;
                ph2 += (2 * Math.PI * 5187) / rate;
                var metal = (Math.sin(ph) * Math.sin(ph2) > 0 ? 0.5 : -0.5) + rand() * 0.65;
                s = metal * Math.exp(-t * 46) * 0.7;
            } else if (kind === "orch_hit") {
                var notes = [1, 1.25, 1.5, 2.0, 2.5];
                var acc = 0;
                for (var k = 0; k < notes.length; k++) {
                    acc += Math.sin(2 * Math.PI * 220 * notes[k] * t + 0.9 * Math.sin(2 * Math.PI * 440 * notes[k] * t));
                }
                s = Math.tanh((acc / notes.length) * 1.6) * Math.exp(-t * 7.5);
            } else {
                ph += (2 * Math.PI * 220) / rate;
                s = Math.sin(ph) * Math.exp(-t * 8);
            }
            out[i] = Math.max(-0.98, Math.min(0.98, s));
        }
        return out;
    }

    // ==================== Song Data Model Helpers (.PHTRK v2 + v1 Compat) ====================
    function createEmptyCell() {
        return { n: null, i: 0, v: -1, b: null, p: null, ov: null, fx: 0, fv: 0, fx2: 0, fv2: 0, fxList: null };
    }

    function getCellFx(cell, colIdx) {
        if (!cell) return { c: 0, v: 0 };
        if (Array.isArray(cell.fxList) && cell.fxList[colIdx]) {
            return { c: cell.fxList[colIdx].c | 0, v: cell.fxList[colIdx].v | 0 };
        }
        if (colIdx === 0) return { c: cell.fx | 0, v: cell.fv | 0 };
        if (colIdx === 1) return { c: cell.fx2 | 0, v: cell.fv2 | 0 };
        return { c: 0, v: 0 };
    }

    function setCellFx(cell, colIdx, c, v) {
        if (!cell) return;
        c = c | 0; v = v & 0xFF;
        if (colIdx === 0) { cell.fx = c; cell.fv = v; }
        else if (colIdx === 1) { cell.fx2 = c; cell.fv2 = v; }
        if (colIdx >= 2 || Array.isArray(cell.fxList)) {
            if (!Array.isArray(cell.fxList)) {
                cell.fxList = [
                    { c: cell.fx | 0, v: cell.fv | 0 },
                    { c: cell.fx2 | 0, v: cell.fv2 | 0 }
                ];
            }
            while (cell.fxList.length <= colIdx) cell.fxList.push({ c: 0, v: 0 });
            cell.fxList[colIdx] = { c: c, v: v };
        }
    }

    function createEmptyPattern(rows, channels, name) {
        var rCount = rows || 64;
        var cCount = channels || 8;
        var data = new Array(rCount);
        for (var r = 0; r < rCount; r++) {
            var row = new Array(cCount);
            for (var c = 0; c < cCount; c++) row[c] = createEmptyCell();
            data[r] = row;
        }
        return { name: name || "Pattern", rows: rCount, data: data };
    }

    var DEFAULT_VOICE_PRESETS = [
        "SlapBass.phv", "EpianoDX7.phv", "PhasedSaw.phv", "SynthBrass1op.phv",
        "CrystalShatter.phv", "MorphSyn.phv", "snare64.phv", "cowbell.phv",
        "KennyBass.phv", "SynClav.phv", "AMS_BlessedHarp.phv", "ResoBlast.phv",
        "BlowViolin.phv", "GrungeGuitar.phv", "rotr_sqr.phv", "GrandDad.phv"
    ];

    function createVoiceEntry(idx, preset, name) {
        var pr = preset || DEFAULT_VOICE_PRESETS[idx % DEFAULT_VOICE_PRESETS.length];
        return {
            id: "v_" + String(idx + 1).padStart(2, "0"),
            idx: idx,
            name: name || pr.replace(/\.phv$/i, ""),
            source: "preset",
            preset: pr,
            phv: null,
            wavetables: [],
            baseGain: 1.0,
            basePan: 0.0
        };
    }

    function createInstrumentEntry(idx, voiceId, preset, name, busIdx) {
        var pr = preset || DEFAULT_VOICE_PRESETS[(idx - 1) % DEFAULT_VOICE_PRESETS.length];
        var bIdx = Math.max(0, Math.min(7, busIdx | 0));
        return {
            id: "inst_" + String(idx).padStart(2, "0"),
            idx: idx,
            name: name || pr.replace(/\.phv$/i, ""),
            color: BUS_PALETTE[bIdx].color,
            // Legacy v1 compatibility fields
            preset: pr,
            part: (idx - 1) % 16,
            kind: "phaseengine",
            // Nobuyuki v2 Instrument Container fields
            splitMode: "single", // "single"|"keyzone"|"velocity"|"layer"|"round_robin"|"random"
            voiceMap: [
                {
                    voiceId: voiceId || ("v_" + String(idx).padStart(2, "0")),
                    sampleSlot: -1,
                    keyLow: 0, keyHigh: 127,
                    velLow: 0, velHigh: 127,
                    transpose: 0, detuneCents: 0,
                    gain: 1.0, pan: 0.0, weight: 1
                }
            ],
            playMode: "poly", // "poly"|"mono_retrig"|"mono_legato"
            polyphony: 6,
            glideMs: 0,
            pbRange: 16,
            unison: { voices: 1, detuneCents: 14, spread: 0.75 },
            defaultBus: bIdx,
            defaultGain: 0.90,
            defaultPan: 0.0,
            defaultPhrases: {
                note: null, vol: null, arp: null, pitch: null, pan: null,
                fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null
            },
            pinnedPart: (idx - 1) < 16 ? (idx - 1) : -1
        };
    }

    function createEmptySong(opts) {
        opts = opts || {};
        var ch = Math.max(1, Math.min(32, opts.channels || 8));
        var rows = Math.max(4, Math.min(256, opts.rows || 64));
        var chanCfg = [];
        for (var c = 0; c < ch; c++) {
            chanCfg.push({
                name: "CH" + String(c + 1).padStart(2, "0"),
                part: c % 16,
                mode: 1,
                oct: 0,
                mute: false,
                solo: false,
                vol: 1.0,
                pan: 0.0,
                fxCols: 1,
                defaultInst: (c % 16) + 1,
                busOverride: null
            });
        }
        var voices = [];
        var insts = [];
        for (var p = 0; p < 16; p++) {
            var v = createVoiceEntry(p, DEFAULT_VOICE_PRESETS[p]);
            voices.push(v);
            insts.push(createInstrumentEntry(p + 1, v.id, v.preset, v.name, 0));
        }
        return {
            PHASE_TRACKER: 2,
            format: opts.format || "PHTRK",
            title: opts.title || "Untitled PhaseTrack",
            author: opts.author || "PhaseOS",
            bpm: opts.bpm || 128,
            speed: opts.speed || 6,
            lpb: opts.lpb || 4,
            groove: opts.groove || [],
            channels: ch,
            channelCfg: chanCfg,
            orders: [0],
            cues: [{ order: 0, name: "Start", color: "#5cd6ff" }],
            patterns: [createEmptyPattern(rows, ch, "Pat 00")],
            voices: voices,
            instruments: insts,
            samples: [],
            phrases: [],
            buses: createDefaultBuses(),
            replayer: {
                snapshots: [
                    { id: "snap_default", name: "Default Mix", fadeMs: 300, buses: {} }
                ],
                params: [
                    { id: "intensity", name: "Intensity", value: 0.5, min: 0, max: 1, targets: [] }
                ]
            },
            message: opts.message || ""
        };
    }

    function upgradePhtrkV1ToV2(song) {
        if (!song || typeof song !== "object") return createEmptySong();
        if (!Array.isArray(song.buses) || song.buses.length < 8) {
            var defB = createDefaultBuses();
            if (Array.isArray(song.buses)) {
                for (var bi = 0; bi < Math.min(8, song.buses.length); bi++) {
                    defB[bi] = Object.assign(defB[bi], song.buses[bi]);
                    if (!Array.isArray(defB[bi].fx) || defB[bi].fx.length < 4) {
                        var fxs = defB[bi].fx || [];
                        defB[bi].fx = [0, 1, 2, 3].map(function (k) {
                            return fxs[k] ? createDefaultFxSlot(fxs[k].type, fxs[k]) : createDefaultFxSlot(0);
                        });
                    }
                }
            }
            song.buses = defB;
        }
        if (!Array.isArray(song.voices) || song.voices.length === 0) {
            song.voices = [];
            var srcInsts = Array.isArray(song.instruments) ? song.instruments : [];
            var nv = Math.max(16, srcInsts.length);
            for (var vi = 0; vi < nv; vi++) {
                var si = srcInsts[vi];
                var pr = (si && si.preset) || DEFAULT_VOICE_PRESETS[vi % DEFAULT_VOICE_PRESETS.length];
                song.voices.push(createVoiceEntry(vi, pr, (si && si.name) || pr.replace(/\.phv$/i, "")));
            }
        }
        if (!Array.isArray(song.instruments) || song.instruments.length === 0) {
            song.instruments = song.voices.map(function (v, idx) {
                return createInstrumentEntry(idx + 1, v.id, v.preset, v.name, 0);
            });
        } else {
            for (var ii = 0; ii < song.instruments.length; ii++) {
                var inst = song.instruments[ii];
                if (!inst.id) inst.id = "inst_" + String(ii + 1).padStart(2, "0");
                if (!inst.idx) inst.idx = ii + 1;
                if (!inst.splitMode) inst.splitMode = "single";
                if (!Array.isArray(inst.voiceMap) || inst.voiceMap.length === 0) {
                    var vid = (song.voices[ii] && song.voices[ii].id) || ("v_" + String((ii % song.voices.length) + 1).padStart(2, "0"));
                    inst.voiceMap = [{
                        voiceId: vid, sampleSlot: -1,
                        keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 127,
                        transpose: 0, detuneCents: 0, gain: 1.0, pan: 0.0, weight: 1
                    }];
                }
                if (!inst.unison) inst.unison = { voices: 1, detuneCents: 14, spread: 0.75 };
                if (!inst.playMode) inst.playMode = "poly";
                if (inst.polyphony === undefined) inst.polyphony = 6;
                if (inst.glideMs === undefined) inst.glideMs = 0;
                if (inst.pbRange === undefined) inst.pbRange = 16;
                if (inst.defaultBus === undefined) inst.defaultBus = 0;
                if (inst.defaultGain === undefined) inst.defaultGain = 0.90;
                if (inst.defaultPan === undefined) inst.defaultPan = 0.0;
                if (!inst.defaultPhrases) {
                    inst.defaultPhrases = { note: null, vol: null, arp: null, pitch: null, pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null };
                }
                if (inst.pinnedPart === undefined) inst.pinnedPart = (inst.part !== undefined ? inst.part : (ii < 16 ? ii : -1));
                if (!inst.color) inst.color = BUS_PALETTE[inst.defaultBus % 8].color;
            }
        }
        if (!Array.isArray(song.samples)) song.samples = [];
        if (!Array.isArray(song.phrases)) song.phrases = [];
        if (!Array.isArray(song.groove)) song.groove = [];
        if (!Array.isArray(song.cues) || song.cues.length === 0) {
            song.cues = [{ order: 0, name: "Start", color: "#5cd6ff" }];
        }
        if (!song.replayer) {
            song.replayer = {
                snapshots: [{ id: "snap_default", name: "Default Mix", fadeMs: 300, buses: {} }],
                params: [{ id: "intensity", name: "Intensity", value: 0.5, min: 0, max: 1, targets: [] }]
            };
        }
        if (Array.isArray(song.channelCfg)) {
            for (var ci = 0; ci < song.channelCfg.length; ci++) {
                var cc = song.channelCfg[ci];
                if (!cc.fxCols) cc.fxCols = 1;
                if (!cc.defaultInst) cc.defaultInst = (ci % song.instruments.length) + 1;
                if (cc.busOverride === undefined) cc.busOverride = null;
            }
        }
        // Normalize pattern cells so b/p/ov exist cleanly
        if (Array.isArray(song.patterns)) {
            for (var pi = 0; pi < song.patterns.length; pi++) {
                var pat = song.patterns[pi];
                if (!pat.name) pat.name = "Pat " + String(pi).padStart(2, "0");
                if (!Array.isArray(pat.data)) continue;
                for (var r = 0; r < pat.data.length; r++) {
                    var row = pat.data[r];
                    if (!Array.isArray(row)) continue;
                    for (var c = 0; c < row.length; c++) {
                        var cell = row[c];
                        if (!cell) { row[c] = createEmptyCell(); continue; }
                        if (cell.b === undefined) cell.b = null;
                        if (cell.p === undefined) cell.p = null;
                        if (cell.ov === undefined) cell.ov = null;
                        if (cell.fx2 && song.channelCfg[c] && song.channelCfg[c].fxCols < 2) {
                            song.channelCfg[c].fxCols = 2;
                        }
                        if (Array.isArray(cell.fxList) && song.channelCfg[c] && cell.fxList.length > song.channelCfg[c].fxCols) {
                            song.channelCfg[c].fxCols = Math.min(4, cell.fxList.length);
                        }
                    }
                }
            }
        }
        song.PHASE_TRACKER = 2;
        return song;
    }

    // ==================== FM Re-Synth Smart Classifier ====================
    var FM_PROFILES = {
        "auto": {
            label: "Auto-Smart",
            bass: ["SlapBass.phv", "KennyBass.phv"],
            lead: ["PhasedSaw.phv", "SynthBrass1op.phv", "SuperSync.phv"],
            keys: ["EpianoDX7.phv", "SynClav.phv", "Epiano4op.phv", "ResOrgan.phv"],
            pad:  ["MorphSyn.phv", "BlowViolin.phv", "AMS_BlessedHarp.phv"],
            pluck:["pluck.phv", "dulcimer.phv", "electric_sitar.phv", "CrystalShatter.phv"],
            guitar:["GrungeGuitar.phv", "ringMod_lead.phv"],
            perc: ["snare64.phv", "cowbell.phv", "rotr_sqr.phv"]
        },
        "dx7": {
            label: "DX7 80s",
            bass: ["KennyBass.phv", "SlapBass.phv"],
            lead: ["EpianoDX7.phv", "SynthBrass1op.phv"],
            keys: ["EpianoDX7.phv", "SynClav.phv"],
            pad:  ["AMS_BlessedHarp.phv", "BlowViolin.phv"],
            pluck:["dulcimer.phv", "pluck.phv"],
            guitar:["EpianoDX7.phv", "SynClav.phv"],
            perc: ["cowbell.phv", "snare64.phv"]
        },
        "ym2612": {
            label: "Mega Drive YM2612",
            bass: ["SlapBass.phv", "KennyBass.phv"],
            lead: ["GrungeGuitar.phv", "PhasedSaw.phv"],
            keys: ["Epiano4op.phv", "ResOrgan.phv"],
            pad:  ["SynthBrass1op.phv", "GrandDad.phv"],
            pluck:["SynClav.phv", "electric_sitar.phv"],
            guitar:["GrungeGuitar.phv", "ringMod_lead.phv"],
            perc: ["snare64.phv", "cowbell.phv"]
        },
        "morph": {
            label: "Morph & Wavetable",
            bass: ["ResoBlast.phv", "SlapBass.phv"],
            lead: ["CrystalShatter.phv", "SuperSync.phv"],
            keys: ["MorphSyn.phv", "EpianoDX7.phv"],
            pad:  ["MorphSyn.phv", "AMS_BlessedHarp.phv"],
            pluck:["CrystalShatter.phv", "dulcimer.phv"],
            guitar:["rotr_sqr.phv", "ResoBlast.phv"],
            perc: ["snare64.phv", "rotr_sqr.phv"]
        },
        "cz": {
            label: "CZ Phase Distort",
            bass: ["ResoBlast.phv", "KennyBass.phv"],
            lead: ["SuperSync.phv", "PhasedSaw.phv"],
            keys: ["SynClav.phv", "Epiano4op.phv"],
            pad:  ["MorphSyn.phv", "BlowViolin.phv"],
            pluck:["pluck.phv", "CrystalShatter.phv"],
            guitar:["ringMod_lead.phv", "GrungeGuitar.phv"],
            perc: ["cowbell.phv", "snare64.phv"]
        }
    };

    function classifyChannelPreset(chIndex, instName, medianNote, profileName) {
        var prof = FM_PROFILES[profileName] || FM_PROFILES.auto;
        var low = String(instName || "").toLowerCase();
        if (/snare|sd\b|clap|rim/.test(low)) return "snare64.phv";
        if (/cowbell|hihat|hat|hh\b|cym|crash/.test(low)) return "cowbell.phv";
        var bucket = null;
        if (/kick|bd\b|bassdrum|tom|perc|drum/.test(low)) bucket = prof.perc;
        else if (/bass|sub|slap|303|acid/.test(low)) bucket = prof.bass;
        else if (/guitar|gtr|dist|metal|rock|sitar/.test(low)) bucket = prof.guitar;
        else if (/piano|ep|rhode|clav|organ|key/.test(low)) bucket = prof.keys;
        else if (/pad|str|choir|violin|atm|warm|slow|harp/.test(low)) bucket = prof.pad;
        else if (/pluck|bell|chime|mallet|dulc|marimba|koto/.test(low)) bucket = prof.pluck;
        else if (/lead|saw|sqr|brass|synth|arp|solo/.test(low)) bucket = prof.lead;
        else {
            // Musical register fallback for unnamed MOD/S3M channels
            if (medianNote > 0 && medianNote < 49) bucket = prof.bass;
            else if (medianNote >= 72) bucket = prof.lead;
            else {
                var roleOrder = [prof.bass, prof.lead, prof.keys, prof.pad, prof.pluck, prof.perc, prof.guitar, prof.lead];
                bucket = roleOrder[chIndex % roleOrder.length];
            }
        }
        return bucket[chIndex % bucket.length];
    }

    // ==================== General MIDI -> PhaseEngine Preset Map ====================
    function gmProgramToPreset(prog, isDrumCh) {
        if (isDrumCh) return "snare64.phv";
        var p = (prog | 0) & 127;
        if (p <= 7) return (p === 4 || p === 5) ? "EpianoDX7.phv" : (p === 7 ? "SynClav.phv" : "Epiano4op.phv");
        if (p <= 15) return "dulcimer.phv";
        if (p <= 23) return "ResOrgan.phv";
        if (p <= 31) return (p >= 29) ? "GrungeGuitar.phv" : "pluck.phv";
        if (p <= 39) return (p === 36 || p === 37) ? "SlapBass.phv" : "KennyBass.phv";
        if (p <= 55) return (p === 46) ? "AMS_BlessedHarp.phv" : "BlowViolin.phv";
        if (p <= 71) return "SynthBrass1op.phv";
        if (p <= 79) return "BlowViolin.phv";
        if (p <= 87) return (p % 2 === 0) ? "PhasedSaw.phv" : "SuperSync.phv";
        if (p <= 95) return "MorphSyn.phv";
        if (p <= 103) return "CrystalShatter.phv";
        if (p <= 111) return "electric_sitar.phv";
        return "cowbell.phv";
    }

    // ==================== 1. Standard MIDI File (.MID/.SMF) Parser ====================
    function parseMidi(bytes, fallbackTitle) {
        var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        if (u8.length < 14 || u8[0] !== 0x4D || u8[1] !== 0x54 || u8[2] !== 0x68 || u8[3] !== 0x64) {
            throw new Error("Invalid MIDI header (expected MThd)");
        }
        var u16 = function (o) { return (u8[o] << 8) | u8[o + 1]; };
        var u32 = function (o) { return ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0; };
        var hdrLen = u32(4);
        var numTracks = u16(10);
        var division = u16(12);
        var tpq = (division & 0x8000) ? 480 : Math.max(1, division);

        var pos = 8 + hdrLen;
        var rawEvents = [];
        var tempos = [{ tick: 0, uspq: 500000 }]; // 120 BPM default
        var trackNames = {};
        var chPrograms = {};
        var usedChannels = {};

        for (var tr = 0; tr < numTracks && pos + 8 <= u8.length; tr++) {
            if (u8[pos] !== 0x4D || u8[pos + 1] !== 0x54 || u8[pos + 2] !== 0x72 || u8[pos + 3] !== 0x6B) break;
            var tLen = u32(pos + 4);
            var tEnd = Math.min(u8.length, pos + 8 + tLen);
            var p = pos + 8;
            var tick = 0;
            var runSt = 0;
            while (p < tEnd) {
                // VLQ delta time
                var delta = 0;
                for (var k = 0; k < 4 && p < tEnd; k++) {
                    var b = u8[p++];
                    delta = (delta << 7) | (b & 0x7F);
                    if ((b & 0x80) === 0) break;
                }
                tick += delta;
                if (p >= tEnd) break;
                var st = u8[p];
                if (st & 0x80) {
                    p++;
                    if (st < 0xF0) runSt = st;
                } else {
                    st = runSt;
                }
                if (st === 0xFF) {
                    if (p >= tEnd) break;
                    var mType = u8[p++];
                    var mLen = 0;
                    for (var k2 = 0; k2 < 4 && p < tEnd; k2++) {
                        var b2 = u8[p++];
                        mLen = (mLen << 7) | (b2 & 0x7F);
                        if ((b2 & 0x80) === 0) break;
                    }
                    if (mType === 0x51 && mLen === 3 && p + 3 <= tEnd) {
                        var uspq = (u8[p] << 16) | (u8[p + 1] << 8) | u8[p + 2];
                        if (uspq > 0) tempos.push({ tick: tick, uspq: uspq });
                    } else if (mType === 0x03 && mLen > 0 && p + mLen <= tEnd) {
                        var tn = "";
                        for (var si = 0; si < mLen; si++) tn += String.fromCharCode(u8[p + si]);
                        trackNames[tr] = tn.trim();
                    }
                    p += mLen;
                } else if (st === 0xF0 || st === 0xF7) {
                    var sLen = 0;
                    for (var k3 = 0; k3 < 4 && p < tEnd; k3++) {
                        var b3 = u8[p++];
                        sLen = (sLen << 7) | (b3 & 0x7F);
                        if ((b3 & 0x80) === 0) break;
                    }
                    p += sLen;
                } else {
                    var cmd = st & 0xF0;
                    var ch = st & 0x0F;
                    if (cmd === 0xC0 || cmd === 0xD0) {
                        var d1 = u8[p++] || 0;
                        if (cmd === 0xC0) {
                            if (chPrograms[ch] === undefined) chPrograms[ch] = d1;
                            rawEvents.push({ tick: tick, type: "prog", ch: ch, val: d1 });
                        }
                    } else {
                        var d1b = u8[p++] || 0;
                        var d2b = u8[p++] || 0;
                        if (cmd === 0x90 && d2b > 0) {
                            usedChannels[ch] = true;
                            rawEvents.push({ tick: tick, type: "on", ch: ch, note: d1b, vel: d2b });
                        } else if (cmd === 0x80 || (cmd === 0x90 && d2b === 0)) {
                            rawEvents.push({ tick: tick, type: "off", ch: ch, note: d1b, vel: 0 });
                        } else if (cmd === 0xE0) {
                            var bend = (((d2b << 7) | d1b) - 8192) / 8192.0;
                            rawEvents.push({ tick: tick, type: "bend", ch: ch, val: bend });
                        } else if (cmd === 0xB0) {
                            rawEvents.push({ tick: tick, type: "cc", ch: ch, cc: d1b, val: d2b });
                        }
                    }
                }
            }
            pos += 8 + tLen;
        }

        // Sort events & compute wall-clock seconds using tempo map
        tempos.sort(function (a, b) { return a.tick - b.tick; });
        rawEvents.sort(function (a, b) { return a.tick - b.tick; });

        var bpm0 = Math.round(60000000 / (tempos[0] ? tempos[0].uspq : 500000));
        bpm0 = Math.max(40, Math.min(260, bpm0));

        // Convert tick -> seconds
        var curTick = 0, curSec = 0, tIdx = 0, curUspq = tempos[0].uspq;
        var timedEvents = [];
        for (var i = 0; i < rawEvents.length; i++) {
            var ev = rawEvents[i];
            while (tIdx + 1 < tempos.length && tempos[tIdx + 1].tick <= ev.tick) {
                var nt = tempos[tIdx + 1];
                curSec += ((nt.tick - curTick) / tpq) * (curUspq / 1000000);
                curTick = nt.tick;
                curUspq = nt.uspq;
                tIdx++;
            }
            var evSec = curSec + ((ev.tick - curTick) / tpq) * (curUspq / 1000000);
            timedEvents.push({
                sec: evSec,
                tick: ev.tick,
                type: ev.type,
                ch: ev.ch,
                note: ev.note,
                vel: ev.vel,
                cc: ev.cc,
                val: ev.val
            });
        }
        var duration = timedEvents.length > 0 ? (timedEvents[timedEvents.length - 1].sec + 1.0) : 4.0;

        // Quantize MIDI into an editable PhaseTracker song (1/16th note per row, 64 rows/pattern)
        var activeChList = Object.keys(usedChannels).map(Number).sort(function (a, b) { return a - b; });
        if (activeChList.length === 0) activeChList = [0];
        var chMap = {};
        for (var ci = 0; ci < activeChList.length; ci++) chMap[activeChList[ci]] = ci;

        var nCh = Math.min(16, Math.max(4, activeChList.length));
        var rowsPerBeat = 4;
        var maxTick = rawEvents.length > 0 ? rawEvents[rawEvents.length - 1].tick : tpq * 16;
        var totalRows = Math.min(64 * 32, Math.max(64, Math.ceil((maxTick / tpq) * rowsPerBeat) + 4));
        var numPats = Math.max(1, Math.ceil(totalRows / 64));

        var song = createEmptySong({
            format: "MID",
            title: trackNames[0] || trackNames[1] || fallbackTitle || "MIDI Track",
            bpm: bpm0,
            speed: 6,
            lpb: 4,
            channels: nCh
        });
        song.patterns = [];
        song.orders = [];
        for (var pIdx = 0; pIdx < numPats; pIdx++) {
            song.patterns.push(createEmptyPattern(64, nCh));
            song.orders.push(pIdx);
        }
        // Assign GM-mapped PhaseEngine presets to parts
        for (var c2 = 0; c2 < activeChList.length && c2 < 16; c2++) {
            var midiCh = activeChList[c2];
            var preset = gmProgramToPreset(chPrograms[midiCh] || 0, midiCh === 9);
            song.channelCfg[c2].name = (midiCh === 9 ? "DRUM" : ("M" + String(midiCh + 1).padStart(2, "0")));
            song.channelCfg[c2].part = c2;
            song.instruments[c2].preset = preset;
            song.instruments[c2].name = preset.replace(/\.phv$/, "");
        }
        for (var e = 0; e < rawEvents.length; e++) {
            var re = rawEvents[e];
            var tCh = chMap[re.ch];
            if (tCh === undefined || tCh >= nCh) continue;
            var gRow = Math.round((re.tick / tpq) * rowsPerBeat);
            var patI = Math.floor(gRow / 64);
            var rowI = gRow % 64;
            if (patI < 0 || patI >= numPats) continue;
            var cell = song.patterns[patI].data[rowI][tCh];
            if (re.type === "on") {
                cell.n = re.note;
                cell.i = tCh + 1;
                cell.v = Math.round((re.vel / 127) * 64);
            } else if (re.type === "off" && cell.n === null) {
                cell.n = -1;
            }
        }
        song.midiStream = { events: timedEvents, duration: duration, chPrograms: chPrograms, activeChannels: activeChList };
        return song;
    }

    // ==================== 2. VGM / VGZ Chip Parser + Live FM Patch Ripper ====================
    function gunzipIfNeeded(bytes) {
        var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        if (u8.length >= 2 && u8[0] === 0x1F && u8[1] === 0x8B) {
            if (typeof DecompressionStream !== "undefined") {
                var ds = new DecompressionStream("gzip");
                var writer = ds.writable.getWriter();
                writer.write(u8);
                writer.close();
                return new Response(ds.readable).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
            }
            if (typeof require === "function") {
                try {
                    var zlib = require("zlib");
                    return Promise.resolve(new Uint8Array(zlib.gunzipSync(u8)));
                } catch (e) {}
            }
            return Promise.reject(new Error("VGZ gzip decompression unavailable"));
        }
        return Promise.resolve(u8);
    }

    function makeYmShadowCh(chip, chIdx) {
        var ops = [];
        for (var i = 0; i < 4; i++) {
            ops.push({ ar: 31, dr: 0, sr: 0, rr: 7, sl: 0, tl: 32, ks: 0, mul: 1, dt1: 0, dt2: 0, ams_en: 0 });
        }
        return {
            chip: chip,
            ch: chIdx,
            alg: 0,
            fb: 0,
            ams: 0,
            pms: 0,
            fnum: 0,
            block: 4,
            kc: 0x4A,
            kf: 0,
            keyOn: false,
            lastMidi: 60,
            ops: ops
        };
    }

    function ym2612FreqToMidi(fnum, block, clockHz) {
        if (fnum <= 0) return 60;
        var clk = clockHz || 7670454;
        var hz = (fnum * clk) / (144.0 * Math.pow(2, 20 - block));
        if (hz < 16 || hz > 12000) return 60;
        return Math.max(12, Math.min(115, Math.round(69 + 12 * Math.log2(hz / 440.0))));
    }

    function ym2151KcToMidi(kc, kf) {
        // OPM KC: high 3 bits = octave (0..7), low 4 bits = note code (skipping 3,7,11,15)
        var oct = (kc >> 4) & 7;
        var nc = kc & 15;
        var semiMap = [0, 1, 2, 2, 3, 4, 5, 5, 6, 7, 8, 8, 9, 10, 11, 11];
        var semi = semiMap[nc] || 0;
        // OPM C#4 = oct 4, nc 0 -> MIDI 61
        return Math.max(12, Math.min(115, (oct + 1) * 12 + semi + 1 + Math.round(((kf >> 2) & 63) / 64)));
    }

    function parseVgmSync(u8, fallbackTitle) {
        if (u8.length < 64 || u8[0] !== 0x56 || u8[1] !== 0x67 || u8[2] !== 0x6D || u8[3] !== 0x20) {
            throw new Error("Invalid VGM header (expected 'Vgm ')");
        }
        var u32 = function (o) { return ((u8[o]) | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0; };
        var version = u32(0x08);
        var snClock = u32(0x0C);
        var ym2413Clock = u32(0x10);
        var gd3Off = u32(0x14);
        var totalSamples = u32(0x18);
        var ym2612Clock = u32(0x2C);
        var ym2151Clock = u32(0x30);
        var dataOff = (version >= 0x150 && u32(0x34) > 0) ? (0x34 + u32(0x34)) : 0x40;
        var ym2608Clock = (version >= 0x151 && dataOff >= 0x4C) ? u32(0x48) : 0;
        var ym3812Clock = (version >= 0x151 && dataOff >= 0x54) ? u32(0x50) : 0;

        // Parse GD3 tags (UTF-16LE null-terminated strings)
        var gd3 = { title: fallbackTitle || "VGM Chip Track", game: "", system: "", author: "" };
        if (gd3Off > 0 && 0x14 + gd3Off + 12 < u8.length) {
            var gp = 0x14 + gd3Off;
            if (u8[gp] === 0x47 && u8[gp + 1] === 0x64 && u8[gp + 2] === 0x33 && u8[gp + 3] === 0x20) {
                var gLen = u32(gp + 8);
                var sp = gp + 12;
                var gEnd = Math.min(u8.length, sp + gLen);
                var strs = [];
                var cur = "";
                while (sp + 1 < gEnd && strs.length < 10) {
                    var ch16 = u8[sp] | (u8[sp + 1] << 8);
                    sp += 2;
                    if (ch16 === 0) { strs.push(cur); cur = ""; }
                    else cur += String.fromCharCode(ch16);
                }
                if (strs[0]) gd3.title = strs[0];
                if (strs[2]) gd3.game = strs[2];
                if (strs[4]) gd3.system = strs[4];
                if (strs[6]) gd3.author = strs[6];
            }
        }

        var chips = [];
        if (ym2612Clock > 0) chips.push("YM2612");
        if (ym2151Clock > 0) chips.push("YM2151");
        if (ym2608Clock > 0) chips.push("YM2608");
        if (ym3812Clock > 0) chips.push("YM3812");
        if (snClock > 0) chips.push("SN76489");
        if (ym2413Clock > 0) chips.push("YM2413");
        var primaryChip = chips[0] || "YM2612";

        // Shadow register banks for live FM note + patch ripping
        var fmCh = [];
        var numFmCh = (primaryChip === "YM2151") ? 8 : 6;
        for (var i = 0; i < numFmCh; i++) fmCh.push(makeYmShadowCh(primaryChip, i));
        var opOrderOpn = [0, 2, 1, 3]; // Hardware slot offset 0,4,8,12 -> M1,C1,M2,C2 -> PE Op 0,2,1,3
        var fnumHi = new Uint8Array(8);
        var snTone = [0, 0, 0, 0];
        var snVol = [15, 15, 15, 15];
        var snLastMidi = [60, 60, 60, 60];
        var snLatch = 0;

        var events = [];
        var rippedPatches = [];
        var patchHashes = {};

        function snapshotPatch(chObj) {
            var sig = chObj.chip + ":" + chObj.alg + ":" + chObj.fb + ":" + chObj.ops.map(function (o) {
                return [o.ar, o.dr, o.sr, o.rr, o.sl, o.tl, o.mul, o.dt1].join(",");
            }).join("|");
            if (!patchHashes[sig]) {
                patchHashes[sig] = true;
                rippedPatches.push({
                    id: rippedPatches.length + 1,
                    chip: chObj.chip,
                    ch: chObj.ch + 1,
                    name: chObj.chip + "_Ch" + (chObj.ch + 1) + "_P" + (rippedPatches.length + 1),
                    alg: chObj.alg,
                    fb: chObj.fb,
                    ams: chObj.ams,
                    pms: chObj.pms,
                    ops: chObj.ops.map(function (o) { return Object.assign({}, o); })
                });
            }
            return sig;
        }

        function writeOpnReg(port, reg, val, curSec) {
            var chBase = port * 3;
            if (reg === 0x28 && port === 0) {
                var rawCh = val & 7;
                var chIdx = (rawCh >= 4) ? (rawCh - 1) : rawCh;
                if (chIdx >= 0 && chIdx < fmCh.length) {
                    var cObj = fmCh[chIdx];
                    var slotsOn = (val >> 4) & 0x0F;
                    if (slotsOn > 0 && !cObj.keyOn) {
                        cObj.keyOn = true;
                        var midi = ym2612FreqToMidi(cObj.fnum, cObj.block, ym2612Clock || ym2608Clock);
                        cObj.lastMidi = midi;
                        var sig = snapshotPatch(cObj);
                        events.push({
                            sec: curSec, type: "on", ch: chIdx, note: midi, vel: 112,
                            patch: {
                                chip: cObj.chip, ch: chIdx + 1, alg: cObj.alg, fb: cObj.fb,
                                ops: cObj.ops.map(function (o) { return Object.assign({}, o); }),
                                sig: sig
                            }
                        });
                    } else if (slotsOn === 0 && cObj.keyOn) {
                        cObj.keyOn = false;
                        events.push({ sec: curSec, type: "off", ch: chIdx, note: cObj.lastMidi });
                    }
                }
                return;
            }
            var sub = reg & 3;
            if (sub === 3) return;
            var ci = chBase + sub;
            if (ci >= fmCh.length) return;
            var ch = fmCh[ci];
            if (reg >= 0x30 && reg < 0xA0) {
                var opSlot = opOrderOpn[(reg >> 2) & 3];
                var op = ch.ops[opSlot];
                var grp = reg & 0xF0;
                if (grp === 0x30) { op.mul = val & 0x0F; op.dt1 = (val >> 4) & 0x07; }
                else if (grp === 0x40) { op.tl = val & 0x7F; }
                else if (grp === 0x50) { op.ar = val & 0x1F; op.ks = (val >> 6) & 3; }
                else if (grp === 0x60) { op.dr = val & 0x1F; op.ams_en = (val >> 7) & 1; }
                else if (grp === 0x70) { op.sr = val & 0x1F; }
                else if (grp === 0x80) { op.rr = val & 0x0F; op.sl = (val >> 4) & 0x0F; }
            } else if (reg >= 0xA4 && reg <= 0xA6) {
                fnumHi[ci] = val;
            } else if (reg >= 0xA0 && reg <= 0xA2) {
                ch.fnum = val | ((fnumHi[ci] & 7) << 8);
                ch.block = (fnumHi[ci] >> 3) & 7;
                if (ch.keyOn) {
                    var newMidi = ym2612FreqToMidi(ch.fnum, ch.block, ym2612Clock || ym2608Clock);
                    if (Math.abs(newMidi - ch.lastMidi) >= 1) {
                        events.push({ sec: curSec, type: "bend", ch: ci, val: Math.max(-1, Math.min(1, (newMidi - ch.lastMidi) / 2)) });
                    }
                }
            } else if (reg >= 0xB0 && reg <= 0xB2) {
                ch.alg = val & 7;
                ch.fb = (val >> 3) & 7;
            } else if (reg >= 0xB4 && reg <= 0xB6) {
                ch.pms = val & 7;
                ch.ams = (val >> 4) & 3;
            }
        }

        function writeOpmReg(reg, val, curSec) {
            if (reg === 0x08) {
                var ci = val & 7;
                var slots = (val >> 3) & 0x0F;
                var ch = fmCh[ci];
                if (!ch) return;
                if (slots > 0 && !ch.keyOn) {
                    ch.keyOn = true;
                    var midi = ym2151KcToMidi(ch.kc, ch.kf);
                    ch.lastMidi = midi;
                    var sig = snapshotPatch(ch);
                    events.push({
                        sec: curSec, type: "on", ch: ci, note: midi, vel: 112,
                        patch: {
                            chip: "YM2151", ch: ci + 1, alg: ch.alg, fb: ch.fb,
                            ops: ch.ops.map(function (o) { return Object.assign({}, o); }),
                            sig: sig
                        }
                    });
                } else if (slots === 0 && ch.keyOn) {
                    ch.keyOn = false;
                    events.push({ sec: curSec, type: "off", ch: ci, note: ch.lastMidi });
                }
                return;
            }
            var c = reg & 7;
            var ch2 = fmCh[c];
            if (!ch2) return;
            if (reg >= 0x20 && reg <= 0x27) { ch2.alg = val & 7; ch2.fb = (val >> 3) & 7; }
            else if (reg >= 0x28 && reg <= 0x2F) { ch2.kc = val & 0x7F; }
            else if (reg >= 0x30 && reg <= 0x37) { ch2.kf = val; }
            else if (reg >= 0x40 && reg <= 0xFF) {
                var opSlot = opOrderOpn[(reg >> 3) & 3];
                var op = ch2.ops[opSlot];
                var baseG = reg & 0xE0;
                if (baseG === 0x40) { op.mul = val & 0x0F; op.dt1 = (val >> 4) & 7; }
                else if (baseG === 0x60) { op.tl = val & 0x7F; }
                else if (baseG === 0x80) { op.ar = val & 0x1F; op.ks = (val >> 6) & 3; }
                else if (baseG === 0xA0) { op.dr = val & 0x1F; op.ams_en = (val >> 7) & 1; }
                else if (baseG === 0xC0) { op.sr = val & 0x1F; op.dt2 = (val >> 6) & 3; }
                else if (baseG === 0xE0) { op.rr = val & 0x0F; op.sl = (val >> 4) & 0x0F; }
            }
        }

        var pos = dataOff;
        var sampleCursor = 0;
        var maxEvents = 40000;
        while (pos < u8.length && events.length < maxEvents) {
            var cmd = u8[pos++];
            var curSec = sampleCursor / 44100.0;
            if (cmd === 0x66) break; // End of sound data
            else if (cmd === 0x61) { sampleCursor += (u8[pos] | (u8[pos + 1] << 8)); pos += 2; }
            else if (cmd === 0x62) { sampleCursor += 735; }
            else if (cmd === 0x63) { sampleCursor += 882; }
            else if (cmd >= 0x70 && cmd <= 0x7F) { sampleCursor += (cmd & 0x0F) + 1; }
            else if (cmd >= 0x80 && cmd <= 0x8F) { sampleCursor += (cmd & 0x0F); }
            else if (cmd === 0x52 || cmd === 0x56) { writeOpnReg(0, u8[pos], u8[pos + 1], curSec); pos += 2; }
            else if (cmd === 0x53 || cmd === 0x57) { writeOpnReg(1, u8[pos], u8[pos + 1], curSec); pos += 2; }
            else if (cmd === 0x54) { writeOpmReg(u8[pos], u8[pos + 1], curSec); pos += 2; }
            else if (cmd === 0x50) {
                var b = u8[pos++];
                if (b & 0x80) {
                    snLatch = (b >> 4) & 7;
                    var sc = (snLatch >> 1) & 3;
                    if (snLatch & 1) {
                        var prevV = snVol[sc];
                        snVol[sc] = b & 0x0F;
                        if (snVol[sc] < 15 && prevV === 15 && snTone[sc] > 0 && sc < 3) {
                            var hz = (snClock || 3579545) / (32.0 * snTone[sc]);
                            var sm = Math.max(24, Math.min(108, Math.round(69 + 12 * Math.log2(hz / 440))));
                            snLastMidi[sc] = sm;
                            events.push({ sec: curSec, type: "on", ch: numFmCh + sc, note: sm, vel: Math.round((15 - snVol[sc]) * 8) });
                        } else if (snVol[sc] === 15 && prevV < 15 && sc < 3) {
                            events.push({ sec: curSec, type: "off", ch: numFmCh + sc, note: snLastMidi[sc] });
                        }
                    } else {
                        snTone[sc] = (snTone[sc] & 0x3F0) | (b & 0x0F);
                    }
                } else {
                    var sc2 = (snLatch >> 1) & 3;
                    if ((snLatch & 1) === 0) snTone[sc2] = (snTone[sc2] & 0x0F) | ((b & 0x3F) << 4);
                }
            }
            else if (cmd === 0x67) { // Data block
                pos += 2; // 0x66 + type
                var bLen = u32(pos); pos += 4 + bLen;
            }
            else if (cmd === 0x68) { pos += 11; }
            else if (cmd === 0x4F || cmd === 0x30) { pos += 1; }
            else if ((cmd >= 0x31 && cmd <= 0x3F) || cmd === 0x4E) { pos += 1; }
            else if (cmd >= 0x51 && cmd <= 0x5F) { pos += 2; }
            else if (cmd >= 0xA0 && cmd <= 0xBF) { pos += 2; }
            else if (cmd >= 0xC0 && cmd <= 0xDF) { pos += 3; }
            else if (cmd >= 0xE0 && cmd <= 0xFF) { pos += 4; }
        }

        var durSec = Math.max(totalSamples / 44100.0, events.length > 0 ? events[events.length - 1].sec + 1.0 : 4.0);
        var nCh = Math.min(12, numFmCh + (snClock > 0 ? 3 : 0));
        var song = createEmptySong({
            format: "VGM",
            title: gd3.title,
            author: gd3.author || gd3.game || primaryChip,
            bpm: 132,
            speed: 6,
            channels: nCh,
            message: [gd3.game, gd3.system, chips.join(" + ")].filter(Boolean).join(" · ")
        });
        for (var c3 = 0; c3 < nCh; c3++) {
            song.channelCfg[c3].name = (c3 < numFmCh) ? (primaryChip.slice(0, 2) + (c3 + 1)) : ("PSG" + (c3 - numFmCh + 1));
            song.channelCfg[c3].part = c3;
        }
        // Quantize VGM note events into editable PhaseTracker patterns (at 132 BPM, 1/16th = 0.1136s)
        var stepSec = 60.0 / (song.bpm * 4);
        var totalRows = Math.min(64 * 24, Math.max(64, Math.ceil(durSec / stepSec)));
        var numPats = Math.max(1, Math.ceil(totalRows / 64));
        song.patterns = [];
        song.orders = [];
        for (var p2 = 0; p2 < numPats; p2++) {
            song.patterns.push(createEmptyPattern(64, nCh));
            song.orders.push(p2);
        }
        for (var ei = 0; ei < events.length; ei++) {
            var ve = events[ei];
            if (ve.ch < 0 || ve.ch >= nCh) continue;
            var gr = Math.round(ve.sec / stepSec);
            var pi = Math.floor(gr / 64), ri = gr % 64;
            if (pi < 0 || pi >= numPats) continue;
            var cell = song.patterns[pi].data[ri][ve.ch];
            if (ve.type === "on") { cell.n = ve.note; cell.i = ve.ch + 1; cell.v = Math.round((ve.vel / 127) * 64); }
            else if (ve.type === "off" && cell.n === null) { cell.n = -1; }
        }
        song.vgmStream = {
            chips: chips,
            primaryChip: primaryChip,
            gd3: gd3,
            events: events,
            duration: durSec,
            rippedPatches: rippedPatches
        };
        return song;
    }

    function parseVgm(bytes, fallbackTitle) {
        return gunzipIfNeeded(bytes).then(function (u8) {
            return parseVgmSync(u8, fallbackTitle);
        });
    }

    // ==================== 3. Binary Exporters (.PHTRK, .MOD, .XM, .MID, .WAV) ====================
    function exportPhtrk(song) {
        var s = upgradePhtrkV1ToV2(song);
        // Strip transient Float32Array buffers from samples (keep pcm16_b64 or recipe)
        var cleanSamples = (s.samples || []).map(function (sm) {
            var copy = Object.assign({}, sm);
            delete copy.pcmFloat;
            return copy;
        });
        return JSON.stringify({
            PHASE_TRACKER: 2,
            format: "PHTRK",
            title: s.title,
            author: s.author,
            bpm: s.bpm,
            speed: s.speed,
            lpb: s.lpb || 4,
            groove: s.groove || [],
            channels: s.channels,
            channelCfg: s.channelCfg,
            orders: s.orders,
            cues: s.cues || [],
            patterns: s.patterns,
            voices: s.voices,
            instruments: s.instruments,
            samples: cleanSamples,
            phrases: s.phrases,
            buses: s.buses,
            replayer: s.replayer,
            message: s.message || ""
        }, null, 2);
    }

    function parsePhtrk(text) {
        var obj = typeof text === "string" ? JSON.parse(text) : text;
        if (!obj || !obj.patterns || !obj.orders) throw new Error("Invalid .phtrk song");
        var song = createEmptySong({
            format: "PHTRK",
            title: obj.title || "PhaseTrack",
            author: obj.author || "PhaseOS",
            bpm: obj.bpm || 128,
            speed: obj.speed || 6,
            lpb: obj.lpb || 4,
            groove: Array.isArray(obj.groove) ? obj.groove.slice() : [],
            channels: obj.channels || 8,
            message: obj.message || ""
        });
        song.orders = obj.orders.slice();
        song.patterns = obj.patterns;
        if (Array.isArray(obj.channelCfg)) song.channelCfg = obj.channelCfg;
        if (Array.isArray(obj.voices)) song.voices = obj.voices;
        if (Array.isArray(obj.instruments)) song.instruments = obj.instruments;
        if (Array.isArray(obj.samples)) song.samples = obj.samples;
        if (Array.isArray(obj.phrases)) song.phrases = obj.phrases;
        if (Array.isArray(obj.buses)) song.buses = obj.buses;
        if (Array.isArray(obj.cues)) song.cues = obj.cues;
        if (obj.replayer && typeof obj.replayer === "object") song.replayer = obj.replayer;
        // Re-parse phrase MML into steps/events if needed
        for (var i = 0; i < song.phrases.length; i++) {
            var ph = song.phrases[i];
            if (ph && ph.mml) {
                if (ph.kind === "melodic" && (!ph.events || !ph.events.length)) {
                    var mp = parseMelodicMml(ph.mml);
                    ph.events = mp.events; ph.lengthSteps = mp.lengthSteps; ph.loopStart = mp.loopStart; ph.releaseStart = mp.releaseStart;
                } else if (ph.kind !== "melodic" && (!ph.steps || !ph.steps.length)) {
                    var cp = parseMacroMml(ph.mml, ph.target, ph.mode);
                    ph.steps = cp.steps; ph.lengthSteps = cp.steps.length; ph.loopStart = cp.loopStart; ph.releaseStart = cp.releaseStart;
                }
            }
        }
        return upgradePhtrkV1ToV2(song);
    }

    // Amiga ProTracker period table (C-1..B-3, 36 semitones)
    var AMIGA_PERIODS = [
        856,808,762,720,678,640,604,570,538,508,480,453,
        428,404,381,360,339,320,302,285,269,254,240,226,
        214,202,190,180,170,160,151,143,135,127,120,113
    ];

    function generateSynthSample8(kind, len) {
        var out = new Int8Array(len);
        for (var i = 0; i < len; i++) {
            var ph = (i / len) * Math.PI * 2;
            var s = 0;
            if (kind === "bass") s = Math.sin(ph + 1.8 * Math.sin(ph * 2)) * 0.85;
            else if (kind === "saw") s = ((i / len) * 2 - 1) * 0.72;
            else if (kind === "sqr") s = (i < len * 0.35 ? 0.7 : -0.7);
            else if (kind === "ep") s = (Math.sin(ph) * 0.7 + Math.sin(ph * 3) * 0.25 + Math.sin(ph * 7) * 0.12);
            else if (kind === "perc") s = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.28));
            else s = Math.sin(ph) * 0.8;
            out[i] = Math.max(-127, Math.min(127, Math.round(s * 118)));
        }
        return out;
    }

    function asciiClean(s) {
        return String(s || "").replace(/[·•–—]/g, "-").replace(/[^\x20-\x7E]/g, " ");
    }

    function exportMod(song) {
        var nCh = song.channels <= 4 ? 4 : (song.channels <= 6 ? 6 : 8);
        var tag = nCh === 4 ? "M.K." : (nCh === 6 ? "6CHN" : "8CHN");
        var numPats = Math.max(1, song.patterns.length);
        // Generate 8 clean melodic/percussive 8-bit samples so exported .MOD sounds crisp in OpenMPT/ProTracker!
        var smpDefs = [
            { name: "FM Bass",    kind: "bass", len: 64,   loop: true },
            { name: "FM Lead",    kind: "saw",  len: 64,   loop: true },
            { name: "FM E.Piano", kind: "ep",   len: 64,   loop: true },
            { name: "FM Pulse",   kind: "sqr",  len: 64,   loop: true },
            { name: "FM Bell",    kind: "ep",   len: 64,   loop: true },
            { name: "FM Pad",     kind: "sine", len: 64,   loop: true },
            { name: "FM Snare",   kind: "perc", len: 2048, loop: false },
            { name: "FM Hat",     kind: "perc", len: 768,  loop: false }
        ];
        var smpData = smpDefs.map(function (d) { return generateSynthSample8(d.kind, d.len); });
        var totalSmpBytes = smpData.reduce(function (a, b) { return a + b.length; }, 0);
        var patBytes = numPats * 64 * nCh * 4;
        var out = new Uint8Array(1084 + patBytes + totalSmpBytes);
        var putStr = function (off, s, maxL) {
            var str = asciiClean(s);
            for (var i = 0; i < Math.min(str.length, maxL); i++) out[off + i] = str.charCodeAt(i) & 0x7F;
        };
        putStr(0, song.title || "PhaseTracker MOD", 20);
        for (var s = 0; s < smpDefs.length; s++) {
            var so = 20 + s * 30;
            var d = smpDefs[s];
            var instName = (song.instruments[s] && song.instruments[s].name) || d.name;
            putStr(so, instName, 22);
            var words = d.len >> 1;
            out[so + 22] = (words >> 8) & 0xFF; out[so + 23] = words & 0xFF;
            out[so + 24] = 0; out[so + 25] = 64;
            if (d.loop) {
                out[so + 26] = 0; out[so + 27] = 0;
                out[so + 28] = (words >> 8) & 0xFF; out[so + 29] = words & 0xFF;
            } else {
                out[so + 28] = 0; out[so + 29] = 1;
            }
        }
        out[950] = Math.min(128, song.orders.length);
        out[951] = 127;
        for (var oi = 0; oi < Math.min(128, song.orders.length); oi++) {
            var oe = song.orders[oi];
            out[952 + oi] = ((oe && typeof oe === "object") ? oe.pat : oe) & 0x7F;
        }
        putStr(1080, tag, 4);

        var pos = 1084;
        for (var p = 0; p < numPats; p++) {
            var pat = song.patterns[p];
            for (var r = 0; r < 64; r++) {
                var row = (pat && pat.data[r]) || [];
                for (var c = 0; c < nCh; c++) {
                    var cell = row[c] || createEmptyCell();
                    var period = 0;
                    if (cell.n !== null && cell.n >= 0) {
                        var idx = Math.max(0, Math.min(35, cell.n - 36));
                        period = AMIGA_PERIODS[idx];
                    }
                    var inst = (cell.n !== null && cell.n >= 0) ? Math.max(1, Math.min(8, ((cell.i || (c + 1)) - 1) % 8 + 1)) : 0;
                    var rawFx = cell.fx | 0;
                    var isStdModFx = (rawFx >= 0 && rawFx <= 0x0F);
                    var fx = isStdModFx ? rawFx : 0;
                    var fv = isStdModFx ? (cell.fv & 0xFF) : 0;
                    if (r === 0 && p === 0 && c === 0 && fx === 0 && fv === 0) {
                        fx = 0x0F; fv = Math.max(32, Math.min(255, song.bpm || 125));
                    }
                    if (cell.n === -1 && fx === 0 && fv === 0) { fx = 0x0C; fv = 0; }
                    else if (cell.v >= 0 && fx === 0 && fv === 0) { fx = 0x0C; fv = Math.min(64, cell.v); }
                    out[pos++] = (inst & 0xF0) | ((period >> 8) & 0x0F);
                    out[pos++] = period & 0xFF;
                    out[pos++] = ((inst & 0x0F) << 4) | (fx & 0x0F);
                    out[pos++] = fv;
                }
            }
        }
        for (var si = 0; si < smpData.length; si++) {
            for (var k = 0; k < smpData[si].length; k++) out[pos++] = smpData[si][k] & 0xFF;
        }
        return out;
    }

    function exportXm(song) {
        var nCh = Math.max(2, Math.min(32, (song.channels + 1) & ~1));
        var nPats = Math.max(1, song.patterns.length);
        var nInst = 8;
        var chunks = [];
        function pushU8(arr) { chunks.push(arr instanceof Uint8Array ? arr : new Uint8Array(arr)); }
        function u16le(v) { return [v & 0xFF, (v >> 8) & 0xFF]; }
        function u32le(v) { return [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >>> 24) & 0xFF]; }
        function strPad(s, len) {
            var a = new Uint8Array(len);
            var str = asciiClean(s);
            for (var i = 0; i < Math.min(str.length, len); i++) a[i] = str.charCodeAt(i) & 0x7F;
            return a;
        }
        // XM Header (336 bytes)
        var hdr = new Uint8Array(336);
        hdr.set(strPad("Extended Module: ", 17), 0);
        hdr.set(strPad(song.title || "PhaseTracker XM", 20), 17);
        hdr[37] = 0x1A;
        hdr.set(strPad("PhaseTracker 2.0", 20), 38);
        hdr[58] = 0x04; hdr[59] = 0x01; // Version 0104
        hdr.set(u32le(276), 60); // Header size
        hdr.set(u16le(Math.min(256, song.orders.length)), 64);
        hdr.set(u16le(0), 66); // Restart pos
        hdr.set(u16le(nCh), 68);
        hdr.set(u16le(nPats), 70);
        hdr.set(u16le(nInst), 72);
        hdr.set(u16le(1), 74); // Linear freq table
        hdr.set(u16le(song.speed || 6), 76);
        hdr.set(u16le(song.bpm || 128), 78);
        for (var oi = 0; oi < Math.min(256, song.orders.length); oi++) {
            var oe2 = song.orders[oi];
            hdr[80 + oi] = ((oe2 && typeof oe2 === "object") ? oe2.pat : oe2) & 0xFF;
        }
        pushU8(hdr);

        // Patterns
        for (var p = 0; p < nPats; p++) {
            var pat = song.patterns[p];
            var rows = pat ? pat.rows : 64;
            var packed = [];
            for (var r = 0; r < rows; r++) {
                var row = (pat && pat.data[r]) || [];
                for (var c = 0; c < nCh; c++) {
                    var cell = row[c] || createEmptyCell();
                    var nByte = 0;
                    if (cell.n === -1 || cell.n === -2) nByte = 97; // XM Key-off
                    else if (cell.n !== null && cell.n >= 0) nByte = Math.max(1, Math.min(96, cell.n - 11));
                    var iByte = (nByte > 0 && nByte < 97) ? Math.max(1, Math.min(nInst, ((cell.i || (c + 1)) - 1) % nInst + 1)) : 0;
                    var vByte = (cell.v >= 0) ? (0x10 + Math.min(64, cell.v)) : 0;
                    var rawFx = cell.fx | 0;
                    var isArp = (rawFx === 0 && (cell.fv & 0xFF) > 0);
                    var hasFx = isArp || (rawFx > 0 && rawFx < 36);
                    var fxByte = hasFx ? rawFx : 0;
                    var fvByte = hasFx ? (cell.fv & 0xFF) : 0;
                    var mask = 0x80;
                    if (nByte) mask |= 1;
                    if (iByte) mask |= 2;
                    if (vByte) mask |= 4;
                    if (hasFx && fxByte) mask |= 8;
                    if (fvByte) mask |= 16;
                    if (mask === 0x80) packed.push(0x80);
                    else {
                        packed.push(mask);
                        if (nByte) packed.push(nByte);
                        if (iByte) packed.push(iByte);
                        if (vByte) packed.push(vByte);
                        if (mask & 8) packed.push(fxByte);
                        if (fvByte) packed.push(fvByte);
                    }
                }
            }
            var ph = new Uint8Array(9);
            ph.set(u32le(9), 0);
            ph[4] = 0;
            ph.set(u16le(rows), 5);
            ph.set(u16le(packed.length), 7);
            pushU8(ph);
            pushU8(packed);
        }

        // Instruments (8 synthesized single-cycle / drum PCM instruments)
        var kinds = ["bass", "ep", "saw", "sqr", "ep", "sine", "perc", "perc"];
        for (var ii = 0; ii < nInst; ii++) {
            var isPerc = ii >= 6;
            var sLen = isPerc ? 2048 : 128;
            var smp = generateSynthSample8(kinds[ii], sLen);
            // Instrument header (263 bytes)
            var ih = new Uint8Array(263);
            ih.set(u32le(263), 0);
            ih.set(strPad((song.instruments[ii] && song.instruments[ii].name) || ("FM Inst " + (ii + 1)), 22), 4);
            ih[26] = 0;
            ih.set(u16le(1), 27); // 1 sample
            ih.set(u32le(40), 29); // Sample header size
            // Volume envelope: 3 points (0,64) -> (18,48) -> (48,0), sustain at 1
            ih[129] = 0; ih[130] = 0; ih[131] = 64; ih[132] = 0;
            ih[133] = 18; ih[134] = 0; ih[135] = isPerc ? 12 : 48; ih[136] = 0;
            ih[137] = 48; ih[138] = 0; ih[139] = 0; ih[140] = 0;
            ih[225] = 3; // num vol points
            ih[227] = 1; // sustain point
            ih[233] = isPerc ? 1 : 3; // Vol env on (+ sustain for melodic)
            ih.set(u16le(512), 239); // Fadeout
            pushU8(ih);

            // Sample header (40 bytes)
            var sh = new Uint8Array(40);
            sh.set(u32le(sLen), 0);
            sh.set(u32le(0), 4);
            sh.set(u32le(isPerc ? 0 : sLen), 8);
            sh[12] = 64; // vol
            sh[13] = 0;  // finetune
            sh[14] = isPerc ? 0 : 1; // forward loop for melodic
            sh[15] = 128; // pan center
            sh[16] = isPerc ? 0 : 24; // relative note so 128-sample cycle tunes cleanly at C-4!
            sh.set(strPad("PhaseOS_" + kinds[ii], 22), 18);
            pushU8(sh);

            // XM stores 8-bit delta-encoded samples
            var delta = new Uint8Array(sLen);
            var prev = 0;
            for (var k = 0; k < sLen; k++) {
                delta[k] = (smp[k] - prev) & 0xFF;
                prev = smp[k];
            }
            pushU8(delta);
        }

        var total = chunks.reduce(function (a, c) { return a + c.length; }, 0);
        var out = new Uint8Array(total);
        var off = 0;
        for (var ci = 0; ci < chunks.length; ci++) { out.set(chunks[ci], off); off += chunks[ci].length; }
        return out;
    }

    function exportMidi(song) {
        var tpq = 480;
        var rowTicks = tpq / (song.lpb || 4);
        var chunks = [];
        function u16be(v) { return [(v >> 8) & 0xFF, v & 0xFF]; }
        function u32be(v) { return [(v >>> 24) & 0xFF, (v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF]; }
        function vlq(v) {
            var bytes = [v & 0x7F];
            v >>>= 7;
            while (v > 0) { bytes.unshift((v & 0x7F) | 0x80); v >>>= 7; }
            return bytes;
        }
        var nCh = Math.min(16, song.channels || 8);
        // Header MThd (Format 1, nCh + 1 tracks)
        var mthd = [0x4D, 0x54, 0x68, 0x64].concat(u32be(6), u16be(1), u16be(nCh + 1), u16be(tpq));
        chunks.push(new Uint8Array(mthd));

        // Tempo track
        var uspq = Math.round(60000000 / Math.max(40, song.bpm || 128));
        var tData = [0, 0xFF, 0x51, 3, (uspq >> 16) & 0xFF, (uspq >> 8) & 0xFF, uspq & 0xFF, 0, 0xFF, 0x2F, 0];
        chunks.push(new Uint8Array([0x4D, 0x54, 0x72, 0x6B].concat(u32be(tData.length), tData)));

        for (var c = 0; c < nCh; c++) {
            var evs = [];
            var absRow = 0;
            var curNote = -1;
            for (var oi = 0; oi < song.orders.length; oi++) {
                var oe3 = song.orders[oi];
                var pat = song.patterns[(oe3 && typeof oe3 === "object") ? oe3.pat : oe3];
                if (!pat) continue;
                for (var r = 0; r < pat.rows; r++) {
                    var cell = pat.data[r][c];
                    var t = absRow * rowTicks;
                    if (cell) {
                        if (cell.n !== null && cell.n >= 0) {
                            if (curNote >= 0) evs.push({ t: t, bytes: [0x80 | c, curNote, 0] });
                            var vel = cell.v >= 0 ? Math.max(16, Math.min(127, Math.round((cell.v / 64) * 127))) : 104;
                            evs.push({ t: t, bytes: [0x90 | c, cell.n & 127, vel] });
                            curNote = cell.n & 127;
                        } else if ((cell.n === -1 || cell.n === -2) && curNote >= 0) {
                            evs.push({ t: t, bytes: [0x80 | c, curNote, 0] });
                            curNote = -1;
                        }
                    }
                    absRow++;
                }
            }
            if (curNote >= 0) evs.push({ t: absRow * rowTicks, bytes: [0x80 | c, curNote, 0] });
            var trk = [];
            var lastT = 0;
            for (var i = 0; i < evs.length; i++) {
                trk = trk.concat(vlq(Math.max(0, evs[i].t - lastT)), evs[i].bytes);
                lastT = evs[i].t;
            }
            trk.push(0, 0xFF, 0x2F, 0);
            chunks.push(new Uint8Array([0x4D, 0x54, 0x72, 0x6B].concat(u32be(trk.length), trk)));
        }
        var tot = chunks.reduce(function (a, b) { return a + b.length; }, 0);
        var out = new Uint8Array(tot);
        var off = 0;
        for (var j = 0; j < chunks.length; j++) { out.set(chunks[j], off); off += chunks[j].length; }
        return out;
    }

    function encodeWav16Stereo(int16Interleaved, sr) {
        var sampleRate = sr || 48000;
        var dataBytes = int16Interleaved.length * 2;
        var buf = new ArrayBuffer(44 + dataBytes);
        var dv = new DataView(buf);
        var wStr = function (o, s) { for (var i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
        wStr(0, "RIFF"); dv.setUint32(4, 36 + dataBytes, true); wStr(8, "WAVE");
        wStr(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
        dv.setUint16(22, 2, true); dv.setUint32(24, sampleRate, true);
        dv.setUint32(28, sampleRate * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
        wStr(36, "data"); dv.setUint32(40, dataBytes, true);
        var u16 = new Int16Array(buf, 44);
        u16.set(int16Interleaved);
        return new Uint8Array(buf);
    }

    // ==================== 4. Built-In .PHTRK v2 Showcase Demo Modules ====================
    function putNote(pat, r, ch, noteStr, inst, vol, fx, fv, fx2, fv2, extra) {
        if (r < 0 || r >= pat.rows || ch >= pat.data[r].length) return;
        var cell = pat.data[r][ch];
        cell.n = parseTrackerNote(noteStr);
        if (inst) cell.i = inst;
        if (vol !== undefined && vol !== null) cell.v = vol;
        if (fx || fv) { setCellFx(cell, 0, fx || 0, fv || 0); }
        if (fx2 || fv2) { setCellFx(cell, 1, fx2 || 0, fv2 || 0); }
        if (extra) {
            if (extra.b !== undefined) cell.b = extra.b;
            if (extra.p !== undefined) cell.p = extra.p;
            if (extra.ov !== undefined) cell.ov = extra.ov;
        }
    }

    function buildDemoNeonFm() {
        var s = createEmptySong({
            format: "PHTRK",
            title: "01 · Neon Split Overdrive (v2)",
            author: "PhaseOS · YM2612 + DX7 + Multi-Bus",
            bpm: 136, speed: 6, lpb: 4, channels: 8,
            message: "PhaseTracker 2.0 Flagship: Keyzone Bass Split, 4v Stereo Unison Brass Layer, MML Arp & Feedback Phrases, Per-Note Bus/Phrase Overrides, 4-Bus DSP FX Stack & FMOD Snapshots!"
        });
        var presets = ["SlapBass.phv", "EpianoDX7.phv", "PhasedSaw.phv", "SynthBrass1op.phv", "CrystalShatter.phv", "MorphSyn.phv", "snare64.phv", "cowbell.phv", "KennyBass.phv"];
        s.voices = presets.map(function (pr, idx) { return createVoiceEntry(idx, pr); });

        // Entity 3: Global Shared Sample Bank (procedural punchy FM percussion!)
        s.samples = [
            { id: "smp_kick",  slot: 0, name: "909 FM Punch", sampleRate: 48000, rootNote: 48, fineTuneCents: 0, loopMode: 0, loopStart: 0, loopEnd: 0, recipe: { kind: "fm_kick", durSec: 0.26 } },
            { id: "smp_snare", slot: 1, name: "CPS1 FM Snare", sampleRate: 48000, rootNote: 60, fineTuneCents: 0, loopMode: 0, loopStart: 0, loopEnd: 0, recipe: { kind: "fm_snare", durSec: 0.24 } },
            { id: "smp_hat",   slot: 2, name: "Metal FM Hat",  sampleRate: 48000, rootNote: 66, fineTuneCents: 0, loopMode: 0, loopStart: 0, loopEnd: 0, recipe: { kind: "fm_hat", durSec: 0.11 } }
        ];

        // Entity 4: Reusable Phrase Bank (MML Macros + Melodic Phrases — NOT baked into voices!)
        s.phrases = [
            createPhrase({ id: "phr_arp_min7", idx: 1, name: "Min7 Shimmer", kind: "macro", target: "arp", clockDiv: 2, mml: "0 3 7 | 12 7 3 / 15 19" }),
            createPhrase({ id: "phr_arp_maj9", idx: 2, name: "Maj9 Swell",   kind: "macro", target: "arp", clockDiv: 2, mml: "0 4 7 11 | 14 11 7 4 / 19" }),
            createPhrase({ id: "phr_slap_fb",  idx: 3, name: "Slap Bite FB", kind: "macro", target: "fb",  clockDiv: 1, mml: "110 88 64 48 | 36" }),
            createPhrase({ id: "phr_pad_mrph", idx: 4, name: "PPG Morph",    kind: "macro", target: "morph", clockDiv: 2, mml: "20..235:16 | 235..60:16 60..235:16" }),
            createPhrase({ id: "phr_lead_run", idx: 5, name: "Arcade Fill",  kind: "melodic", clockDiv: 2, mml: "l1 o4 c d e g | a g e d" })
        ];

        // Entity 5: Real C++ Multi-Bus Audio Mixer & FX Stack
        s.buses[1].name = "BASS";     s.buses[1].gain = 0.95; s.buses[1].sendLevel = 0.08; s.buses[1].sendBus = 5;
        s.buses[1].fx[0] = createDefaultFxSlot(6, { mix: 0.45, p: [0.30, 0.20, -0.15, 0.95] }); // Warm Drive
        s.buses[2].name = "LEAD";     s.buses[2].gain = 0.92; s.buses[2].sendLevel = 0.35; s.buses[2].sendBus = 5;
        s.buses[2].fx[0] = createDefaultFxSlot(3, { mix: 0.42, p: [0.85, 0.55, 0.12, 1.0] });   // Stereo Chorus
        s.buses[3].name = "KEYS/PAD"; s.buses[3].gain = 0.88; s.buses[3].sendLevel = 0.42; s.buses[3].sendBus = 5;
        s.buses[3].fx[0] = createDefaultFxSlot(1, { mode: 0, mix: 0.85, p: [3400, 1.4, 0.1] }); // Warm SVF LP
        s.buses[4].name = "DRUMS";    s.buses[4].gain = 0.96; s.buses[4].sendLevel = 0.14; s.buses[4].sendBus = 5;
        s.buses[4].fx[0] = createDefaultFxSlot(6, { mix: 0.50, p: [0.40, 0.15, 0.20, 0.95] });  // Drum Punch Drive
        s.buses[5].name = "SPACE FX"; s.buses[5].gain = 0.82; s.buses[5].sendLevel = 0.0;
        s.buses[5].fx[0] = createDefaultFxSlot(4, { mode: 1, mix: 0.52, p: [220, 0.42, 0.35, 0.75] }); // Ping-Pong Delay
        s.buses[5].fx[1] = createDefaultFxSlot(5, { mode: 0, mix: 0.55, p: [0.78, 0.32, 1.15] });      // Stereo Freeverb

        // Entity 2: Instruments (Voice Maps, Splits, Unison, Default Phrases, Default Buses)
        s.instruments = [
            Object.assign(createInstrumentEntry(1, "v_01", "SlapBass.phv", "SplitBass (Sub+Slap)", 1), {
                splitMode: "keyzone",
                voiceMap: [
                    { voiceId: "v_09", sampleSlot: -1, keyLow: 0, keyHigh: 45, velLow: 0, velHigh: 127, transpose: 0, detuneCents: 0, gain: 1.0, pan: 0, weight: 1 },
                    { voiceId: "v_01", sampleSlot: -1, keyLow: 46, keyHigh: 127, velLow: 0, velHigh: 127, transpose: 0, detuneCents: 0, gain: 1.0, pan: 0, weight: 1 }
                ],
                defaultPhrases: { note: null, vol: null, arp: null, pitch: null, pan: null, fb: "phr_slap_fb", cutoff: null, res: null, morph: null, wave: null, duty: null }
            }),
            createInstrumentEntry(2, "v_02", "EpianoDX7.phv", "DX7 E.Piano", 3),
            Object.assign(createInstrumentEntry(3, "v_03", "PhasedSaw.phv", "SuperSaw Lead (3v)", 2), {
                unison: { voices: 3, detuneCents: 16, spread: 0.85 },
                playMode: "mono_legato", glideMs: 32
            }),
            Object.assign(createInstrumentEntry(4, "v_04", "SynthBrass1op.phv", "Unison Brass Stack", 3), {
                splitMode: "layer",
                voiceMap: [
                    { voiceId: "v_04", sampleSlot: -1, keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 127, transpose: 0, detuneCents: -6, gain: 0.85, pan: -0.25, weight: 1 },
                    { voiceId: "v_03", sampleSlot: -1, keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 127, transpose: 0, detuneCents: 7, gain: 0.55, pan: 0.25, weight: 1 }
                ],
                unison: { voices: 2, detuneCents: 14, spread: 0.8 }
            }),
            Object.assign(createInstrumentEntry(5, "v_05", "CrystalShatter.phv", "Crystal Arp", 3), {
                defaultPhrases: { note: null, vol: null, arp: "phr_arp_min7", pitch: null, pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null }
            }),
            Object.assign(createInstrumentEntry(6, "v_06", "MorphSyn.phv", "Morph Horizon Pad", 3), {
                defaultPhrases: { note: null, vol: null, arp: null, pitch: null, pan: null, fb: null, cutoff: null, res: null, morph: "phr_pad_mrph", wave: null, duty: null }
            }),
            createInstrumentEntry(7, "v_07", "snare64.phv", "FM Snare 64", 4),
            createInstrumentEntry(8, "v_08", "cowbell.phv", "FM Cowbell", 4)
        ];

        var names = ["BASS", "EPNO", "LEAD", "BRAS", "ARP ", "PAD ", "SNAR", "COWB"];
        var pans = [0, -0.30, 0.15, 0.35, -0.45, 0.45, 0, -0.20];
        var fxCols = [2, 1, 2, 1, 2, 1, 1, 1];
        for (var c = 0; c < 8; c++) {
            s.channelCfg[c].name = names[c];
            s.channelCfg[c].pan = pans[c];
            s.channelCfg[c].fxCols = fxCols[c];
            s.channelCfg[c].defaultInst = c + 1;
        }

        var p0 = createEmptyPattern(64, 8, "Main Groove A");
        var p1 = createEmptyPattern(64, 8, "Chorus Lift B");
        var bassA = ["E-2","E-2","G-2","E-2","B-2","E-2","D-3","B-2","C-2","C-2","E-2","C-2","G-2","C-2","B-2","G-2"];
        var bassB = ["A-2","A-2","C-3","A-2","E-3","A-2","G-3","E-3","B-2","B-2","D-3","B-2","F#3","B-2","A-2","F#2"];
        var leadA = [[0,"E-5"],[6,"G-5"],[10,"F#5"],[12,"D-5"],[16,"E-5"],[24,"B-4"],[28,"D-5"],[32,"C-5"],[38,"E-5"],[42,"D-5"],[44,"B-4"],[48,"G-4"],[54,"A-4"],[58,"B-4"]];
        var leadB = [[0,"A-5"],[4,"G-5"],[8,"E-5"],[12,"C-5"],[16,"E-5"],[22,"G-5"],[26,"A-5"],[32,"B-5"],[38,"A-5"],[42,"F#5"],[44,"D-5"],[48,"F#5"],[54,"G-5"],[58,"F#5"]];
        var chordsA = [[0,"E-4","G-4","B-4"],[16,"D-4","F#4","A-4"],[32,"C-4","E-4","G-4"],[48,"G-4","B-4","D-5"]];
        var chordsB = [[0,"A-4","C-5","E-5"],[16,"C-4","E-4","G-4"],[32,"B-4","D-5","F#5"],[48,"B-4","D#5","F#5"]];
        for (var r = 0; r < 64; r++) {
            if (r % 4 === 0) {
                putNote(p0, r, 0, bassA[(r >> 2) % 16], 1, 62, 0x55, (r % 16 === 0) ? 0x60 : 0x35);
                putNote(p1, r, 0, bassB[(r >> 2) % 16], 1, 64, 0x55, (r % 16 === 0) ? 0x70 : 0x40);
            } else if (r % 4 === 2) {
                putNote(p0, r, 0, bassA[(r >> 2) % 16], 1, 44);
                putNote(p1, r, 0, bassB[(r >> 2) % 16], 1, 48);
            }
            if (r % 8 === 0) {
                var an0 = r < 32 ? "E-4" : "C-4";
                var an1 = r < 32 ? "A-4" : "B-4";
                // Per-Note Phrase Swap & Per-Note Bus Override on bar 3/4!
                putNote(p0, r, 4, an0, 5, 44, 0, 0, 0, 0, r >= 32 ? { p: "phr_arp_maj9" } : null);
                putNote(p1, r, 4, an1, 5, 46, 0, 0, 0, 0, r >= 48 ? { p: "phr_arp_maj9", b: 5 } : null);
            }
            if (r % 8 === 4) {
                // Dub snare splash routed directly to SPACE FX Bus 5 on row 60!
                putNote(p0, r, 6, "C-4", 7, 56, 0, 0, 0, 0, r === 60 ? { b: 5 } : null);
                putNote(p1, r, 6, "C-4", 7, 60, 0, 0, 0, 0, r === 60 ? { b: 5 } : null);
            }
            if (r % 4 === 2 || (r % 16 === 15)) {
                putNote(p0, r, 7, "G-5", 8, 36);
                putNote(p1, r, 7, "A-5", 8, 42);
            }
        }
        leadA.forEach(function (it, idx) {
            putNote(p0, it[0], 2, it[1], 3, 58, 0x04, 0x43, 0, 0, idx === leadA.length - 1 ? { p: "phr_lead_run" } : null);
        });
        leadB.forEach(function (it) { putNote(p1, it[0], 2, it[1], 3, 62, 0x04, 0x54); });
        chordsA.forEach(function (c) {
            putNote(p0, c[0], 1, c[1], 2, 50);
            putNote(p0, c[0], 3, c[2], 4, 44);
            putNote(p0, c[0], 5, c[3], 6, 42, 0x56, Math.round((c[0] / 64) * 255));
        });
        chordsB.forEach(function (c) {
            putNote(p1, c[0], 1, c[1], 2, 54);
            putNote(p1, c[0], 3, c[2], 4, 48);
            putNote(p1, c[0], 5, c[3], 6, 46, 0x56, Math.round((c[0] / 64) * 255));
        });
        s.patterns = [p0, p1];
        s.orders = [0, 0, 1, 0];
        s.cues = [
            { order: 0, name: "Intro Groove", color: "#5cd6ff" },
            { order: 2, name: "Chorus Lift",  color: "#ff6b72" },
            { order: 3, name: "Outro Return", color: "#64e8a4" }
        ];
        s.replayer = {
            snapshots: [
                { id: "snap_explore", name: "Explore (Full)", fadeMs: 320, buses: { 1: { gain: 0.95 }, 2: { gain: 0.92 }, 3: { gain: 0.88 }, 4: { gain: 0.96 }, 5: { gain: 0.82 } }, mutes: [] },
                { id: "snap_stealth", name: "Stealth (No Drums)", fadeMs: 400, buses: { 1: { gain: 0.85 }, 2: { gain: 0.55 }, 3: { gain: 0.95 }, 4: { gain: 0.0 }, 5: { gain: 1.05 } }, mutes: [6, 7] },
                { id: "snap_combat",  name: "Combat Drive", fadeMs: 220, buses: { 1: { gain: 1.10 }, 2: { gain: 1.08 }, 3: { gain: 0.92 }, 4: { gain: 1.15 }, 5: { gain: 0.95 } }, mutes: [] },
                { id: "snap_under",   name: "Underwater LP", fadeMs: 450, buses: { 0: { fx0: { type: 1, enabled: 1, mode: 0, mix: 1.0, p: [480, 1.8, 0.0] } }, 5: { gain: 1.1 } }, mutes: [] }
            ],
            params: [
                { id: "intensity", name: "Combat Intensity", value: 0.72, min: 0, max: 1, targets: [{ kind: "bus_gain", bus: 4, min: 0.15, max: 1.15 }, { kind: "bus_fx", bus: 3, slot: 0, pIdx: 0, min: 900, max: 7200 }] },
                { id: "space",     name: "Space Reverb Wet", value: 0.55, min: 0, max: 1, targets: [{ kind: "bus_gain", bus: 5, min: 0.0, max: 1.35 }] },
                { id: "drive",     name: "Analog Grit",      value: 0.35, min: 0, max: 1, targets: [{ kind: "bus_fx", bus: 1, slot: 0, pIdx: 0, min: 0.0, max: 0.9 }] }
            ]
        };
        return upgradePhtrkV1ToV2(s);
    }

    function buildDemoMorphHorizon() {
        var s = createEmptySong({
            format: "PHTRK",
            title: "02 · Morph Horizon (v2)",
            author: "PhaseOS · PPG + Roland LA + Melodic Phrases",
            bpm: 118, speed: 6, lpb: 4, channels: 6,
            message: "Reusable Melodic Harp Phrases, Wavetable Morph & Cutoff MML Macros, Velocity Split Plucks, and Multi-Bus Ping-Pong Delay + Space Reverb!"
        });
        var presets = ["MorphSyn.phv", "AMS_BlessedHarp.phv", "CrystalShatter.phv", "ResoBlast.phv", "BlowViolin.phv", "dulcimer.phv"];
        s.voices = presets.map(function (pr, idx) { return createVoiceEntry(idx, pr); });
        s.phrases = [
            createPhrase({ id: "phr_harp_dm",  idx: 1, name: "Harp Dm9 Run",  kind: "melodic", clockDiv: 3, mml: "l1 o4 d a > e f < a > e c < g" }),
            createPhrase({ id: "phr_harp_bb",  idx: 2, name: "Harp BbMaj7",   kind: "melodic", clockDiv: 3, mml: "l1 o3 a+ > f > c d < f > c < a f" }),
            createPhrase({ id: "phr_morph_sw", idx: 3, name: "Morph Sweep",   kind: "macro", target: "morph",  clockDiv: 2, mml: "0..255:24 | 255..48:20 48..255:20" }),
            createPhrase({ id: "phr_cut_brth", idx: 4, name: "Filter Breath", kind: "macro", target: "cutoff", clockDiv: 2, mml: "45..215:24 | 215..90:16 90..215:16" })
        ];
        s.buses[3].name = "PADS";   s.buses[3].sendLevel = 0.45; s.buses[3].sendBus = 5;
        s.buses[3].fx[0] = createDefaultFxSlot(3, { mode: 1, mix: 0.48, p: [0.45, 0.65, 0.2, 1.0] });
        s.buses[2].name = "PLUCKS"; s.buses[2].sendLevel = 0.50; s.buses[2].sendBus = 5;
        s.buses[5].name = "SPACE";  s.buses[5].gain = 0.88;
        s.buses[5].fx[0] = createDefaultFxSlot(4, { mode: 1, mix: 0.55, p: [380, 0.48, 0.40, 0.75] });
        s.buses[5].fx[1] = createDefaultFxSlot(5, { mode: 1, mix: 0.62, p: [0.84, 0.25, 1.25] });

        s.instruments = [
            Object.assign(createInstrumentEntry(1, "v_01", "MorphSyn.phv", "Evolve MorphPad", 3), {
                unison: { voices: 2, detuneCents: 12, spread: 0.9 },
                defaultPhrases: { note: null, vol: null, arp: null, pitch: null, pan: null, fb: null, cutoff: "phr_cut_brth", res: null, morph: "phr_morph_sw", wave: null, duty: null }
            }),
            Object.assign(createInstrumentEntry(2, "v_02", "AMS_BlessedHarp.phv", "Phrase Harp", 2), {
                defaultPhrases: { note: "phr_harp_dm", vol: null, arp: null, pitch: null, pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null }
            }),
            Object.assign(createInstrumentEntry(3, "v_06", "dulcimer.phv", "VelSplit Pluck", 2), {
                splitMode: "velocity",
                voiceMap: [
                    { voiceId: "v_06", sampleSlot: -1, keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 85, transpose: 0, detuneCents: 0, gain: 0.9, pan: -0.25, weight: 1 },
                    { voiceId: "v_03", sampleSlot: -1, keyLow: 0, keyHigh: 127, velLow: 86, velHigh: 127, transpose: 12, detuneCents: 0, gain: 1.0, pan: 0.25, weight: 1 }
                ]
            }),
            createInstrumentEntry(4, "v_04", "ResoBlast.phv", "Reso Sub Bass", 1),
            createInstrumentEntry(5, "v_05", "BlowViolin.phv", "Air Violin", 3),
            createInstrumentEntry(6, "v_06", "dulcimer.phv", "Echo Dulcimer", 2)
        ];
        var names = ["MRPH", "HARP", "PLCK", "RESO", "VLN ", "DULC"];
        for (var c = 0; c < 6; c++) {
            s.channelCfg[c].name = names[c];
            s.channelCfg[c].pan = (c - 2.5) * 0.26;
            s.channelCfg[c].fxCols = (c === 0 || c === 3) ? 2 : 1;
            s.channelCfg[c].defaultInst = c + 1;
        }
        var p0 = createEmptyPattern(64, 6, "Horizon A");
        var harpNotes = ["D-4","A-4","E-5","F-5","A-4","E-5","C-5","G-4","A#3","F-4","C-5","D-5","C-4","G-4","D-5","E-5"];
        for (var r = 0; r < 64; r++) {
            if (r % 16 === 0) {
                var root = ["D-3","F-3","A#2","C-3"][r >> 4];
                var fifth = ["A-4","C-5","F-4","G-4"][r >> 4];
                putNote(p0, r, 0, root, 1, 54, 0x56, (r * 4) & 255);
                putNote(p0, r, 1, "C-4", 2, 48, 0, 0, 0, 0, r >= 32 ? { p: "phr_harp_bb" } : null);
                putNote(p0, r, 4, fifth, 5, 42);
            }
            if (r % 4 === 0) {
                putNote(p0, r, 3, ["D-2","D-2","F-2","C-2"][(r >> 4) % 4], 4, 46, 0x57, 0x30 + ((r * 3) & 0xBF));
            }
            if (r % 8 === 2) putNote(p0, r, 2, harpNotes[((r >> 2) + 4) % 16], 3, (r % 16 === 2) ? 34 : 58);
            if (r % 8 === 6) putNote(p0, r, 5, harpNotes[((r >> 2) + 8) % 16], 6, 44, 0, 0, 0, 0, r === 54 ? { b: 5 } : null);
        }
        s.patterns = [p0];
        s.orders = [0, 0];
        return upgradePhtrkV1ToV2(s);
    }

    function buildDemoArcadeBoss() {
        var s = createEmptySong({
            format: "PHTRK",
            title: "03 · YM2151 Arcade Boss EX (v2)",
            author: "PhaseOS · CPS-1 / X68000 OPM Metal",
            bpm: 152, speed: 6, lpb: 4, channels: 6,
            message: "Round-Robin Double-Tracked FM Guitars, Mono Legato Shred Lead with Delayed Vibrato Macro, Per-Note Trill Phrase & Driven Metal Bus!"
        });
        var presets = ["KennyBass.phv", "GrungeGuitar.phv", "ringMod_lead.phv", "ResOrgan.phv", "snare64.phv", "cowbell.phv", "SuperSync.phv"];
        s.voices = presets.map(function (pr, idx) { return createVoiceEntry(idx, pr); });
        s.phrases = [
            createPhrase({ id: "phr_vib_dly",  idx: 1, name: "Delayed Vib",  kind: "macro", target: "pitch", clockDiv: 1, mml: "0:6 | 0 12 22 12 0 -12 -22 -12" }),
            createPhrase({ id: "phr_boss_tri", idx: 2, name: "Boss Trill",   kind: "melodic", clockDiv: 1, mml: "l1 o4 c d+ c d+ f g" }),
            createPhrase({ id: "phr_org_arp",  idx: 3, name: "Power 5th",    kind: "macro", target: "arp", clockDiv: 2, mml: "0 7 | 12 7" })
        ];
        s.buses[1].name = "METAL";  s.buses[1].fx[0] = createDefaultFxSlot(6, { mix: 0.65, p: [0.55, 0.3, 0.25, 0.92] });
        s.buses[2].name = "SHRED";  s.buses[2].sendLevel = 0.35; s.buses[2].sendBus = 5;
        s.buses[5].name = "FX RET"; s.buses[5].fx[0] = createDefaultFxSlot(4, { mode: 1, mix: 0.48, p: [195, 0.38, 0.30, 0.75] });

        s.instruments = [
            createInstrumentEntry(1, "v_01", "KennyBass.phv", "OPM Slap Bass", 1),
            Object.assign(createInstrumentEntry(2, "v_02", "GrungeGuitar.phv", "RR Double Guitar", 1), {
                splitMode: "round_robin",
                voiceMap: [
                    { voiceId: "v_02", sampleSlot: -1, keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 127, transpose: 0, detuneCents: -5, gain: 0.95, pan: -0.35, weight: 1 },
                    { voiceId: "v_03", sampleSlot: -1, keyLow: 0, keyHigh: 127, velLow: 0, velHigh: 127, transpose: 0, detuneCents: 6, gain: 0.82, pan: 0.35, weight: 1 }
                ]
            }),
            Object.assign(createInstrumentEntry(3, "v_07", "SuperSync.phv", "Shred Sync Lead", 2), {
                playMode: "mono_legato", glideMs: 38,
                unison: { voices: 2, detuneCents: 14, spread: 0.7 },
                defaultPhrases: { note: null, vol: null, arp: null, pitch: "phr_vib_dly", pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null }
            }),
            Object.assign(createInstrumentEntry(4, "v_04", "ResOrgan.phv", "Power Organ", 3), {
                defaultPhrases: { note: null, vol: null, arp: "phr_org_arp", pitch: null, pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null }
            }),
            createInstrumentEntry(5, "v_05", "snare64.phv", "Arcade Snare", 4),
            createInstrumentEntry(6, "v_06", "cowbell.phv", "Arcade Bell", 4)
        ];
        var names = ["KBAS", "GTR ", "SHRD", "ORGN", "SNAR", "COWB"];
        for (var c = 0; c < 6; c++) {
            s.channelCfg[c].name = names[c];
            s.channelCfg[c].fxCols = (c === 2) ? 2 : 1;
            s.channelCfg[c].defaultInst = c + 1;
        }
        var p0 = createEmptyPattern(64, 6, "Boss Phase 1");
        var riff = ["D-2","D-2","F-2","D-2","G-2","D-2","G#2","G-2","D-2","D-2","C-2","D-2","A-2","G-2","F-2","E-2"];
        var shred = ["D-5","E-5","F-5","A-5","G-5","F-5","E-5","D-5","C-5","D-5","E-5","G-5","A-5","A#5","A-5","G-5"];
        for (var r = 0; r < 64; r++) {
            if (r % 2 === 0) putNote(p0, r, 0, riff[(r >> 2) % 16], 1, (r % 4 === 0) ? 62 : 46);
            if (r % 4 === 0) putNote(p0, r, 1, riff[(r >> 2) % 16].replace("2", "3"), 2, 56);
            if (r % 4 === 0) putNote(p0, r, 2, shred[(r >> 2) % 16], 3, 54, 0, 0, 0, 0, r === 56 ? { p: "phr_boss_tri" } : null);
            if (r % 16 === 0) putNote(p0, r, 3, (r < 32) ? "D-4" : "A#3", 4, 48);
            if (r % 8 === 4 || r === 60 || r === 62) putNote(p0, r, 4, "C-4", 5, 62);
            if (r % 2 === 0) putNote(p0, r, 5, (r % 4 === 0) ? "C-6" : "G-5", 6, (r % 4 === 0) ? 38 : 24);
        }
        s.patterns = [p0];
        s.orders = [0, 0];
        return upgradePhtrkV1ToV2(s);
    }

    function buildDemoChipGroovebox() {
        var s = createEmptySong({
            format: "PHTRK",
            title: "04 · Fantasy Chip Groovebox (v2)",
            author: "PhaseOS · BambooTracker / Furnace Tribute",
            bpm: 142, speed: 6, lpb: 4, groove: [7, 5], channels: 5,
            message: "Pure MML Macro Mastery: NES/Furnace Duty & Volume Macros, Pitch-Drop Keyzone Drums, Groove [7,5] Swing & Bitcrushed Echo Bus!"
        });
        var presets = ["rotr_sqr.phv", "SlapBass.phv", "CrystalShatter.phv", "snare64.phv", "cowbell.phv"];
        s.voices = presets.map(function (pr, idx) { return createVoiceEntry(idx, pr); });
        s.phrases = [
            createPhrase({ id: "phr_duty_cyc", idx: 1, name: "Pulse Duty",   kind: "macro", target: "duty",  clockDiv: 1, mml: "160 128 96 | 64 96 128" }),
            createPhrase({ id: "phr_vol_plk",  idx: 2, name: "Chip Pluck",   kind: "macro", target: "vol",   clockDiv: 1, mml: "64 56 48 40 32 | 24 / 16 8 0" }),
            createPhrase({ id: "phr_arp_oct",  idx: 3, name: "Octave Spark", kind: "macro", target: "arp",   clockDiv: 1, mml: "0 12 | 0 12 24" }),
            createPhrase({ id: "phr_kick_drp", idx: 4, name: "Kick Pitch",   kind: "macro", target: "pitch", clockDiv: 1, mml: "1100 600 220 0 -200 -400" })
        ];
        s.buses[2].name = "CHIP LD"; s.buses[2].sendLevel = 0.42; s.buses[2].sendBus = 5;
        s.buses[5].name = "LOFI FX";
        s.buses[5].fx[0] = createDefaultFxSlot(2, { mode: 1, mix: 0.75, p: [7, 4] });          // 7-bit 4x YM-DAC Bitcrush
        s.buses[5].fx[1] = createDefaultFxSlot(4, { mode: 0, mix: 0.50, p: [165, 0.36, 0.4, 0.5] });

        s.instruments = [
            Object.assign(createInstrumentEntry(1, "v_01", "rotr_sqr.phv", "Duty Pulse Lead", 2), {
                defaultPhrases: { note: null, vol: "phr_vol_plk", arp: null, pitch: null, pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: "phr_duty_cyc" }
            }),
            createInstrumentEntry(2, "v_02", "SlapBass.phv", "Chip Funk Bass", 1),
            Object.assign(createInstrumentEntry(3, "v_03", "CrystalShatter.phv", "Chip Oct Arp", 3), {
                defaultPhrases: { note: null, vol: "phr_vol_plk", arp: "phr_arp_oct", pitch: null, pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null }
            }),
            Object.assign(createInstrumentEntry(4, "v_01", "rotr_sqr.phv", "PitchDrop Kick", 4), {
                defaultPhrases: { note: null, vol: "phr_vol_plk", arp: null, pitch: "phr_kick_drp", pan: null, fb: null, cutoff: null, res: null, morph: null, wave: null, duty: null }
            }),
            createInstrumentEntry(5, "v_04", "snare64.phv", "Noise Snare", 4)
        ];
        var names = ["PULS", "BASS", "ARP ", "KICK", "SNAR"];
        for (var c = 0; c < 5; c++) {
            s.channelCfg[c].name = names[c];
            s.channelCfg[c].defaultInst = c + 1;
            s.channelCfg[c].fxCols = c === 0 ? 2 : 1;
        }
        var p0 = createEmptyPattern(64, 5, "Groovebox A");
        var mel = ["C-5","D#5","G-5","A#5","G-5","F-5","D#5","D-5","C-5","G-4","A#4","C-5","D#5","F-5","G-5","A#5"];
        var bas = ["C-2","C-2","D#2","C-2","G-2","C-2","A#2","G-2","G#1","G#1","C-2","G#1","A#1","A#1","D-2","A#1"];
        for (var r = 0; r < 64; r++) {
            if (r % 4 === 0) putNote(p0, r, 0, mel[(r >> 2) % 16], 1, 56);
            if (r % 4 === 0 || r % 8 === 6) putNote(p0, r, 1, bas[(r >> 2) % 16], 2, 60);
            if (r % 8 === 0) putNote(p0, r, 2, r < 32 ? "C-4" : "G#3", 3, 44);
            if (r % 8 === 0 || r % 16 === 10) putNote(p0, r, 3, "C-3", 4, 62);
            if (r % 8 === 4) putNote(p0, r, 4, "C-4", 5, 58, 0, 0, 0, 0, r === 60 ? { b: 5 } : null);
        }
        s.patterns = [p0];
        s.orders = [0, 0];
        return upgradePhtrkV1ToV2(s);
    }

    // Build a genuine binary YM2612 Genesis .VGM file (complete with GD3 + real YM2612 FM register writes!)
    function buildDemoGenesisVgmBytes() {
        var cmds = [];
        function ym(port, reg, val) { cmds.push(port === 0 ? 0x52 : 0x53, reg & 0xFF, val & 0xFF); }
        function wait(samples) {
            while (samples > 0) {
                var chunk = Math.min(65535, samples);
                cmds.push(0x61, chunk & 0xFF, (chunk >> 8) & 0xFF);
                samples -= chunk;
            }
        }
        // Program YM2612 Ch1: Punchy Sega Genesis FM Slap Bass (Alg 4, FB 6)
        ym(0, 0xB0, (6 << 3) | 4); ym(0, 0xB4, 0xC0);
        ym(0, 0x30, (3 << 4) | 1); ym(0, 0x40, 22); ym(0, 0x50, 31); ym(0, 0x60, 14); ym(0, 0x70, 4); ym(0, 0x80, (3 << 4) | 7);
        ym(0, 0x34, 2); ym(0, 0x44, 28); ym(0, 0x54, 31); ym(0, 0x64, 16); ym(0, 0x74, 3); ym(0, 0x84, (4 << 4) | 7);
        ym(0, 0x38, (1 << 4) | 1); ym(0, 0x48, 4); ym(0, 0x58, 31); ym(0, 0x68, 10); ym(0, 0x78, 2); ym(0, 0x88, (2 << 4) | 8);
        ym(0, 0x3C, (5 << 4) | 1); ym(0, 0x4C, 6); ym(0, 0x5C, 31); ym(0, 0x6C, 12); ym(0, 0x7C, 2); ym(0, 0x8C, (2 << 4) | 8);

        // Program YM2612 Ch2: Bright Genesis Brass Lead (Alg 2, FB 5)
        ym(0, 0xB1, (5 << 3) | 2); ym(0, 0xB5, 0xC0);
        ym(0, 0x31, 1); ym(0, 0x41, 24); ym(0, 0x51, 28); ym(0, 0x61, 8); ym(0, 0x71, 2); ym(0, 0x81, (2 << 4) | 6);
        ym(0, 0x35, 2); ym(0, 0x45, 30); ym(0, 0x55, 29); ym(0, 0x65, 10); ym(0, 0x75, 2); ym(0, 0x85, (3 << 4) | 6);
        ym(0, 0x39, 3); ym(0, 0x49, 26); ym(0, 0x59, 30); ym(0, 0x69, 12); ym(0, 0x79, 3); ym(0, 0x89, (3 << 4) | 6);
        ym(0, 0x3D, 1); ym(0, 0x4D, 5);  ym(0, 0x5D, 26); ym(0, 0x6D, 6);  ym(0, 0x7D, 1); ym(0, 0x8D, (1 << 4) | 7);

        // Program YM2612 Ch3: Bell Arp (Alg 5, FB 2)
        ym(0, 0xB2, (2 << 3) | 5); ym(0, 0xB6, 0xC0);
        ym(0, 0x32, 7); ym(0, 0x42, 26); ym(0, 0x52, 31); ym(0, 0x62, 12); ym(0, 0x72, 4); ym(0, 0x82, (4 << 4) | 6);
        ym(0, 0x36, 1); ym(0, 0x46, 10); ym(0, 0x56, 31); ym(0, 0x66, 9);  ym(0, 0x76, 3); ym(0, 0x86, (3 << 4) | 6);
        ym(0, 0x3A, 2); ym(0, 0x4A, 14); ym(0, 0x5A, 31); ym(0, 0x6A, 11); ym(0, 0x7A, 3); ym(0, 0x8A, (3 << 4) | 6);
        ym(0, 0x3E, 4); ym(0, 0x4E, 18); ym(0, 0x5E, 31); ym(0, 0x6E, 14); ym(0, 0x7E, 4); ym(0, 0x8E, (4 << 4) | 6);

        var fnums = [644, 681, 722, 765, 810, 858, 910, 964, 1021, 1081, 1146, 1214];
        function playYmNote(ch, midi) {
            var block = Math.max(0, Math.min(7, Math.floor(midi / 12) - 1));
            var fn = fnums[((midi % 12) + 12) % 12];
            ym(0, 0xA4 + ch, (block << 3) | ((fn >> 8) & 7));
            ym(0, 0xA0 + ch, fn & 0xFF);
            ym(0, 0x28, 0xF0 | ch);
        }
        function stopYmNote(ch) { ym(0, 0x28, ch); }

        var bassSeq = [40, 40, 43, 40, 47, 45, 43, 42, 36, 36, 40, 36, 43, 42, 40, 38];
        var leadSeq = [64, 0, 67, 69, 71, 0, 69, 67, 64, 62, 60, 0, 62, 64, 67, 0];
        var arpSeq  = [64, 67, 71, 76, 64, 67, 71, 76, 60, 64, 67, 72, 62, 66, 69, 74];
        var totalSamples = 0;
        var step = 5512;
        for (var rep = 0; rep < 2; rep++) {
            for (var s = 0; s < 16; s++) {
                playYmNote(0, bassSeq[s]);
                if (leadSeq[s] > 0) playYmNote(1, leadSeq[s]);
                playYmNote(2, arpSeq[s]);
                wait(Math.round(step * 0.72)); totalSamples += Math.round(step * 0.72);
                stopYmNote(0); stopYmNote(2);
                if (leadSeq[s] > 0) stopYmNote(1);
                wait(Math.round(step * 0.28)); totalSamples += Math.round(step * 0.28);
            }
        }
        cmds.push(0x66);

        function utf16(str) {
            var a = [];
            for (var i = 0; i < str.length; i++) { var cc = str.charCodeAt(i); a.push(cc & 0xFF, (cc >> 8) & 0xFF); }
            a.push(0, 0);
            return a;
        }
        var gd3Body = [].concat(
            utf16("05 · Green Hill FM Tribute"), utf16(""),
            utf16("PhaseOS Genesis Showcase"), utf16(""),
            utf16("Sega Mega Drive / YM2612"), utf16(""),
            utf16("PhaseOS Synthesizer"), utf16(""), utf16("2026"), utf16("PhaseOS"), utf16("")
        );
        var gd3Chunk = [0x47, 0x64, 0x33, 0x20, 0x00, 0x01, 0x00, 0x00,
            gd3Body.length & 0xFF, (gd3Body.length >> 8) & 0xFF, (gd3Body.length >> 16) & 0xFF, (gd3Body.length >>> 24) & 0xFF
        ].concat(gd3Body);

        var dataStart = 0x40;
        var gd3Pos = dataStart + cmds.length;
        var totalLen = gd3Pos + gd3Chunk.length;
        var out = new Uint8Array(totalLen);
        var dv = new DataView(out.buffer);
        out[0] = 0x56; out[1] = 0x67; out[2] = 0x6D; out[3] = 0x20;
        dv.setUint32(0x04, totalLen - 4, true);
        dv.setUint32(0x08, 0x00000150, true);
        dv.setUint32(0x14, gd3Pos - 0x14, true);
        dv.setUint32(0x18, totalSamples, true);
        dv.setUint32(0x2C, 7670454, true);
        dv.setUint32(0x34, dataStart - 0x34, true);
        out.set(cmds, dataStart);
        out.set(gd3Chunk, gd3Pos);
        return out;
    }

    function getBuiltInDemos() {
        var neon = buildDemoNeonFm();
        var morph = buildDemoMorphHorizon();
        var boss = buildDemoArcadeBoss();
        var chip = buildDemoChipGroovebox();
        var vgmBytes = buildDemoGenesisVgmBytes();
        var modBytes = exportMod(Object.assign({}, neon, { title: "06 - Amiga 8CH Crack" }));
        var xmBytes = exportXm(Object.assign({}, boss, { title: "07 - FastTracker II" }));
        return [
            { id: "demo_neon",  title: neon.title,  format: "PHTRK", desc: "Splits · Unison · MML Phrases · 5-Bus FX", kind: "phtrk", song: neon },
            { id: "demo_morph", title: morph.title, format: "PHTRK", desc: "Melodic Harp Phrases · VelSplit · Morph", kind: "phtrk", song: morph },
            { id: "demo_boss",  title: boss.title,  format: "PHTRK", desc: "Round-Robin Guitars · Delayed Vib · Legato", kind: "phtrk", song: boss },
            { id: "demo_chip",  title: chip.title,  format: "PHTRK", desc: "Furnace Duty/Vol Macros · Bitcrush Bus", kind: "phtrk", song: chip },
            { id: "demo_vgm",   title: "05 · Genesis YM2612 Ripper Demo", format: "VGM", desc: "Live YM2612 Registers (Rip to FM!)", kind: "vgm", bytes: vgmBytes },
            { id: "demo_mod",   title: "06 · Amiga 8CH Cracker", format: "MOD", desc: "Real ProTracker 8CHN .MOD via libopenmpt", kind: "openmpt", filename: "Amiga_Cracker.mod", bytes: modBytes },
            { id: "demo_xm",    title: "07 · FastTracker II Demo", format: "XM", desc: "Real FT2 .XM via libopenmpt", kind: "openmpt", filename: "FT2_Arcade.xm", bytes: xmBytes }
        ];
    }

    return {
        OPENMPT_EXTS: OPENMPT_EXTS,
        FM_PROFILES: FM_PROFILES,
        BUS_PALETTE: BUS_PALETTE,
        BUS_FX_DEFS: BUS_FX_DEFS,
        MACRO_TARGETS: MACRO_TARGETS,
        DEFAULT_VOICE_PRESETS: DEFAULT_VOICE_PRESETS,
        isOpenMptExt: isOpenMptExt,
        midiToTrackerNote: midiToTrackerNote,
        parseTrackerNote: parseTrackerNote,
        createDefaultFxSlot: createDefaultFxSlot,
        createDefaultBuses: createDefaultBuses,
        createVoiceEntry: createVoiceEntry,
        createInstrumentEntry: createInstrumentEntry,
        createPhrase: createPhrase,
        parseMacroMml: parseMacroMml,
        serializeMacroMml: serializeMacroMml,
        parseMelodicMml: parseMelodicMml,
        serializeMelodicMml: serializeMelodicMml,
        synthesizeSampleRecipe: synthesizeSampleRecipe,
        createEmptyCell: createEmptyCell,
        getCellFx: getCellFx,
        setCellFx: setCellFx,
        createEmptyPattern: createEmptyPattern,
        createEmptySong: createEmptySong,
        upgradePhtrkV1ToV2: upgradePhtrkV1ToV2,
        classifyChannelPreset: classifyChannelPreset,
        gmProgramToPreset: gmProgramToPreset,
        parseMidi: parseMidi,
        parseVgm: parseVgm,
        parseVgmSync: parseVgmSync,
        exportPhtrk: exportPhtrk,
        parsePhtrk: parsePhtrk,
        exportMod: exportMod,
        exportXm: exportXm,
        exportMidi: exportMidi,
        encodeWav16Stereo: encodeWav16Stereo,
        getBuiltInDemos: getBuiltInDemos
    };
});
