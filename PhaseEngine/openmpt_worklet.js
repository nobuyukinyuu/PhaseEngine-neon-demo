/* ==========================================================================
   PhaseOS OpenMPT AudioWorkletProcessor — Off-Thread 57-Format ModPlug Engine
   Runs real libopenmpt 0.7.22 WASM inside the OS real-time audio thread!
   Supports interactive per-channel muting, live row/order/BPM/VU telemetry,
   A-B section looping, Amiga resampler, and direct MessageChannel FM Re-Synth!
   ========================================================================== */
class PhaseOpenMptWorkletProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.M = null;
        this.handle = 0;
        this.playing = false;
        this.ready = false;
        this.outPtrL = 0;
        this.outPtrR = 0;
        this.cellPtr = 0;
        this.numCh = 0;
        this.lastOrd = -1;
        this.lastRow = -1;
        this.lastPat = -1;
        this.telemTick = 0;
        this.abLoop = { enabled: false, aOrd: 0, aRow: 0, bOrd: 0, bRow: 63 };
        // Per-channel FM Re-Synth routing: 0=ORIG, 1=FM (muted in MPT), 2=HYB (both play)
        this.chModes = new Uint8Array(64);
        this.chParts = new Uint8Array(64);
        this.chOct = new Int8Array(64);
        this.chActiveNotes = new Int16Array(64);
        this.chActiveNotes.fill(-1);
        this.chVol = new Float32Array(64);
        this.chVol.fill(0.85);
        this.chPan = new Float32Array(64);
        this.chMemVolSlide = new Uint8Array(64);
        this.dspPort = null; // Direct worklet-to-worklet MessagePort -> phase-dsp-worklet!
        this.auditionFrames = 0;
        this.auditionSavedSec = -1;
        this.needsFmReconstruct = false;

        this.port.onmessage = (ev) => {
            try { this.onMsg(ev.data); }
            catch (err) { this.port.postMessage({ type: "error", error: String(err && err.stack || err) }); }
        };
    }

    setCtlStr(key, val) {
        if (!this.handle || !this.M) return;
        const M = this.M;
        const kLen = M.lengthBytesUTF8(key) + 1;
        const vLen = M.lengthBytesUTF8(val) + 1;
        const kp = M._mpt_alloc(kLen), vp = M._mpt_alloc(vLen);
        M.stringToUTF8(key, kp, kLen);
        M.stringToUTF8(val, vp, vLen);
        M._mpt_ctl_set(this.handle, kp, vp);
        M._mpt_free(kp);
        M._mpt_free(vp);
    }

    hasFmChannels() {
        for (let c = 0; c < this.numCh; c++) {
            if (this.chModes[c] === 1 || this.chModes[c] === 2) return true;
        }
        return false;
    }

    reconstructFmState(targetOrd, targetRow) {
        if (!this.dspPort || !this.handle || !this.M || !this.hasFmChannels()) return;
        const M = this.M;
        const numOrd = M._mpt_get_num_orders(this.handle) | 0;
        if (numOrd <= 0) return;
        const ordLim = Math.max(0, Math.min(numOrd - 1, targetOrd | 0));
        const base = this.cellPtr >> 2;

        const notes = new Int16Array(64); notes.fill(-1);
        const vels = new Uint8Array(64); vels.fill(108);
        const vols = new Float32Array(64); vols.fill(0.85);
        const pans = new Float32Array(64); pans.fill(0);
        const volDirty = new Uint8Array(64);
        const panDirty = new Uint8Array(64);
        const memSlide = new Uint8Array(64);

        let walkedRows = 0;
        for (let oi = 0; oi <= ordLim && walkedRows < 8192; oi++) {
            const pat = M._mpt_get_order_pattern(this.handle, oi) | 0;
            if (pat < 0) continue;
            const nRows = M._mpt_get_pattern_num_rows(this.handle, pat) | 0;
            const rowEnd = (oi === ordLim) ? Math.min(nRows, Math.max(0, targetRow | 0)) : nRows;
            for (let r = 0; r < rowEnd; r++) {
                walkedRows++;
                for (let c = 0; c < this.numCh; c++) {
                    const mode = this.chModes[c];
                    if (mode !== 1 && mode !== 2) continue;
                    M._mpt_get_cell(this.handle, pat, r, c, this.cellPtr);
                    const note = M.HEAP32[base];
                    const inst = M.HEAP32[base + 1];
                    const volCmd = M.HEAP32[base + 2];
                    const fx = M.HEAP32[base + 3];
                    const volVal = M.HEAP32[base + 4];
                    const fxVal = M.HEAP32[base + 5];

                    if (note >= 1 && note <= 120) {
                        notes[c] = Math.max(12, Math.min(115, (note - 1) + this.chOct[c] * 12));
                        let v = 108;
                        if (volCmd === 1) v = Math.max(16, Math.min(127, Math.round((volVal / 64) * 127)));
                        if (fx === 13) v = Math.max(0, Math.min(127, Math.round((Math.min(64, fxVal) / 64) * 127)));
                        vels[c] = v;
                        if (fx !== 13 && volCmd !== 1) { vols[c] = 0.85; volDirty[c] = 1; }
                    } else if (note === 254 || note === 255 || note === 253) {
                        notes[c] = -1;
                    } else if (inst > 0 && fx !== 13) {
                        vols[c] = 0.85;
                        volDirty[c] = 1;
                    }
                    if (volCmd === 1) {
                        vols[c] = Math.max(0, Math.min(1, volVal / 64));
                        volDirty[c] = 1;
                    }
                    if (fx === 13) { // CMD_VOLUME
                        vols[c] = Math.max(0, Math.min(1, Math.min(64, fxVal) / 64));
                        volDirty[c] = 1;
                    } else if (fx === 11 || fx === 6 || fx === 7) { // CMD_VOLUMESLIDE / TONEPORTAVOL / VIBRATOVOL
                        const sv = fxVal || memSlide[c];
                        if (fxVal) memSlide[c] = fxVal;
                        const up = (sv >> 4) & 0x0F, dn = sv & 0x0F;
                        const delta = up > 0 ? (up * 4 / 64) : -(dn * 4 / 64);
                        vols[c] = Math.max(0, Math.min(1, vols[c] + delta));
                        volDirty[c] = 1;
                    } else if (fx === 9) { // CMD_PANNING8
                        pans[c] = (fxVal / 127.5) - 1.0;
                        panDirty[c] = 1;
                    } else if (fx === 19 && (fxVal >> 4) === 0x0C) { // ECx Note Cut
                        notes[c] = -1;
                    }
                }
            }
        }

        // Check if exact target row immediately overwrites or cuts a channel's note
        const targetPat = M._mpt_get_order_pattern(this.handle, ordLim) | 0;
        const cmds = [];
        for (let c = 0; c < this.numCh; c++) {
            const mode = this.chModes[c];
            if (mode !== 1 && mode !== 2) continue;
            const part = this.chParts[c];
            this.chVol[c] = vols[c];
            this.chPan[c] = pans[c];
            this.chMemVolSlide[c] = memSlide[c];
            if (volDirty[c] || panDirty[c]) {
                cmds.push({
                    type: "partMix",
                    part: part,
                    vol: volDirty[c] ? vols[c] : -1,
                    pan: panDirty[c] ? pans[c] : -2,
                    fxSend: -1
                });
            }
            if (notes[c] >= 0 && vols[c] > 0.01) {
                let overwritten = false;
                if (targetPat >= 0) {
                    M._mpt_get_cell(this.handle, targetPat, targetRow | 0, c, this.cellPtr);
                    const tn = M.HEAP32[base];
                    if ((tn >= 1 && tn <= 120) || tn === 253 || tn === 254 || tn === 255) overwritten = true;
                }
                if (!overwritten) {
                    cmds.push({ type: "noteOn", part: part, note: notes[c], vel: Math.max(16, vels[c]), ch: 0 });
                    this.chActiveNotes[c] = notes[c];
                }
            }
        }
        if (cmds.length > 0) {
            this.dspPort.postMessage({ type: "batch", cmds: cmds });
        }
    }

    endPausedAudition(restorePos) {
        if (this.auditionSavedSec >= 0 && this.handle && this.M) {
            if (restorePos !== false) {
                this.M._mpt_set_position_seconds(this.handle, this.auditionSavedSec);
            }
            this.M._mpt_stop_note(this.handle, -1);
            this.auditionSavedSec = -1;
            this.applyAllMutes();
        }
        this.auditionFrames = 0;
    }

    onMsg(m) {
        if (!m) return;
        if (m.type === "initMpt" && m.jsCode && m.wasmBytes) {
            try {
                // Polyfill TextDecoder & crypto.getRandomValues for Emscripten inside AudioWorkletGlobalScope
                // Keep performance.now() LOCAL so we never overwrite PhaseDspWorkletProcessor's real-time profiler!
                if (typeof globalThis.TextDecoder === "undefined") {
                    globalThis.TextDecoder = class {
                        decode(u8) {
                            let s = "";
                            for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
                            return s;
                        }
                    };
                }
                if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.getRandomValues) {
                    globalThis.crypto = {
                        getRandomValues: (arr) => {
                            for (let i = 0; i < arr.length; i++) arr[i] = (Math.random() * 256) | 0;
                            return arr;
                        }
                    };
                }
                const localPerf = (typeof globalThis.performance !== "undefined" && globalThis.performance.now)
                    ? globalThis.performance
                    : { now: () => currentTime * 1000 };
                const fn = new Function("performance", m.jsCode + "\nreturn createOpenMptModule;");
                const factory = fn(localPerf);
                factory({ wasmBinary: m.wasmBytes }).then((mod) => {
                    this.M = mod;
                    this.outPtrL = mod._mpt_alloc(256 * 4);
                    this.outPtrR = mod._mpt_alloc(256 * 4);
                    this.cellPtr = mod._mpt_alloc(24);
                    this.ready = true;
                    this.port.postMessage({ type: "ready" });
                }).catch((err) => {
                    this.port.postMessage({ type: "error", error: String(err) });
                });
            } catch (err) {
                this.port.postMessage({ type: "error", error: String(err) });
            }
            return;
        }
        if (m.type === "attachDspPort" && m.port) {
            this.dspPort = m.port;
            return;
        }
        if (!this.ready || !this.M) return;
        const M = this.M;

        switch (m.type) {
            case "load": {
                this.releaseAllFmNotes();
                this.auditionFrames = 0;
                this.auditionSavedSec = -1;
                this.needsFmReconstruct = false;
                this.chModes.fill(0);
                this.abLoop.enabled = false;
                this.chVol.fill(0.85);
                this.chPan.fill(0);
                this.chMemVolSlide.fill(0);
                if (this.handle) { M._mpt_close(this.handle); this.handle = 0; }
                const u8 = new Uint8Array(m.bytes);
                const ptr = M._mpt_alloc(u8.byteLength);
                M.HEAPU8.set(u8, ptr);
                this.handle = M._mpt_open(ptr, u8.byteLength);
                M._mpt_free(ptr);
                this.lastOrd = -1;
                this.lastRow = -1;
                this.lastPat = -1;
                if (this.handle) {
                    this.numCh = Math.min(64, M._mpt_get_num_channels(this.handle) | 0);
                    M._mpt_set_repeat(this.handle, m.loop !== false ? -1 : 0);
                    // Sync sample positions & active channel states accurately across seeks!
                    this.setCtlStr("seek.sync_samples", "1");
                    this.playing = !!m.autoplay;
                    this.applyAllMutes();
                    this.port.postMessage({
                        type: "loaded",
                        ok: true,
                        numCh: this.numCh,
                        duration: M._mpt_get_duration(this.handle),
                        orders: M._mpt_get_num_orders(this.handle),
                        patterns: M._mpt_get_num_patterns(this.handle)
                    });
                } else {
                    this.playing = false;
                    this.port.postMessage({ type: "loaded", ok: false });
                }
                break;
            }
            case "play":
                this.endPausedAudition(true);
                this.playing = true;
                if (this.needsFmReconstruct && this.handle) {
                    this.needsFmReconstruct = false;
                    const ord = M._mpt_get_current_order(this.handle) | 0;
                    const row = M._mpt_get_current_row(this.handle) | 0;
                    this.reconstructFmState(ord, row);
                }
                break;
            case "pause":
                this.playing = false;
                this.releaseAllFmNotes();
                this.needsFmReconstruct = true;
                break;
            case "stop":
                this.endPausedAudition(false);
                this.playing = false;
                this.needsFmReconstruct = false;
                this.releaseAllFmNotes();
                this.chVol.fill(0.85);
                this.chPan.fill(0);
                this.chMemVolSlide.fill(0);
                if (this.handle) {
                    M._mpt_set_position_order_row(this.handle, 0, 0);
                    this.lastOrd = -1;
                    this.lastRow = -1;
                }
                break;
            case "seekSec":
                if (this.handle) {
                    this.releaseAllFmNotes();
                    M._mpt_set_position_seconds(this.handle, Number(m.sec) || 0);
                    this.lastOrd = -1;
                    this.lastRow = -1;
                    if (this.playing) {
                        this.reconstructFmState(M._mpt_get_current_order(this.handle) | 0, M._mpt_get_current_row(this.handle) | 0);
                    } else {
                        this.needsFmReconstruct = true;
                    }
                }
                break;
            case "seekOrderRow":
                if (this.handle) {
                    this.releaseAllFmNotes();
                    M._mpt_set_position_order_row(this.handle, m.ord | 0, m.row | 0);
                    this.lastOrd = -1;
                    this.lastRow = -1;
                    if (this.playing) {
                        this.reconstructFmState(m.ord | 0, m.row | 0);
                    } else {
                        this.needsFmReconstruct = true;
                    }
                }
                break;
            case "setLoop":
                if (this.handle) M._mpt_set_repeat(this.handle, m.loop ? -1 : 0);
                break;
            case "setAbLoop":
                this.abLoop = {
                    enabled: !!m.enabled,
                    aOrd: m.aOrd | 0, aRow: m.aRow | 0,
                    bOrd: m.bOrd | 0, bRow: m.bRow | 0
                };
                break;
            case "setSubsong":
                if (this.handle) {
                    this.releaseAllFmNotes();
                    M._mpt_select_subsong(this.handle, m.subsong | 0);
                    this.lastOrd = -1; this.lastRow = -1;
                }
                break;
            case "setTempoFactor":
                if (this.handle) M._mpt_set_tempo_factor(this.handle, Math.max(0.25, Math.min(2.5, Number(m.val) || 1)));
                break;
            case "setPitchFactor":
                if (this.handle) M._mpt_set_pitch_factor(this.handle, Math.max(0.5, Math.min(2.0, Number(m.val) || 1)));
                break;
            case "setRenderParam":
                if (this.handle) M._mpt_set_render_param(this.handle, m.param | 0, m.val | 0);
                break;
            case "setCtl":
                this.setCtlStr(m.key, m.val);
                break;
            case "setChannelMute":
                if (this.handle) M._mpt_set_channel_mute(this.handle, m.ch | 0, m.mute ? 1 : 0);
                break;
            case "setChannelRouting": {
                const ch = m.ch | 0;
                if (ch >= 0 && ch < 64) {
                    const prevMode = this.chModes[ch];
                    const prevPart = this.chParts[ch];
                    const newMode = m.mode | 0;
                    const newPart = (m.part | 0) & 15;
                    if (this.chActiveNotes[ch] >= 0 && (prevPart !== newPart || newMode === 0 || newMode === 3)) {
                        this.sendFmCmd({ type: "noteOff", part: prevPart, note: this.chActiveNotes[ch], ch: 0 });
                        this.chActiveNotes[ch] = -1;
                    }
                    this.chModes[ch] = newMode;
                    this.chParts[ch] = newPart;
                    this.chOct[ch] = m.oct | 0;
                    if (this.handle) {
                        M._mpt_set_channel_mute(this.handle, ch, (newMode === 1 || newMode === 3) ? 1 : 0);
                    }
                }
                break;
            }
            case "setAllRouting": {
                if (Array.isArray(m.list)) {
                    for (let i = 0; i < m.list.length && i < 64; i++) {
                        const r = m.list[i];
                        const newMode = r.mode | 0;
                        const newPart = (r.part | 0) & 15;
                        if (this.chActiveNotes[i] >= 0 && (this.chParts[i] !== newPart || newMode === 0 || newMode === 3)) {
                            this.sendFmCmd({ type: "noteOff", part: this.chParts[i], note: this.chActiveNotes[i], ch: 0 });
                            this.chActiveNotes[i] = -1;
                        }
                        this.chModes[i] = newMode;
                        this.chParts[i] = newPart;
                        this.chOct[i] = r.oct | 0;
                    }
                    this.applyAllMutes();
                }
                break;
            }
            case "playNote":
                if (this.handle) {
                    if (!this.playing) {
                        if (this.auditionSavedSec < 0) {
                            this.auditionSavedSec = M._mpt_get_position_seconds(this.handle);
                        }
                        for (let c = 0; c < this.numCh; c++) {
                            M._mpt_set_channel_mute(this.handle, c, 1);
                        }
                        this.auditionFrames = Math.round(sampleRate * 1.2);
                    }
                    M._mpt_play_note(this.handle, m.inst | 0, m.note | 0, Number(m.vol) || 0.9);
                }
                break;
            case "stopNote":
                if (this.handle) M._mpt_stop_note(this.handle, -1);
                if (!this.playing) this.endPausedAudition(true);
                break;
        }
    }

    applyAllMutes() {
        if (!this.handle || !this.M) return;
        for (let c = 0; c < this.numCh; c++) {
            const mute = (this.chModes[c] === 1 || this.chModes[c] === 3) ? 1 : 0;
            this.M._mpt_set_channel_mute(this.handle, c, mute);
        }
    }

    sendFmCmd(cmd) {
        if (this.dspPort) {
            this.dspPort.postMessage(cmd);
        }
    }

    releaseAllFmNotes() {
        const cmds = [];
        for (let c = 0; c < 64; c++) {
            if (this.chActiveNotes[c] >= 0) {
                cmds.push({ type: "noteOff", part: this.chParts[c], note: this.chActiveNotes[c], ch: 0 });
                this.chActiveNotes[c] = -1;
            }
        }
        if (cmds.length > 0 && this.dspPort) {
            this.dspPort.postMessage({ type: "batch", cmds: cmds });
        }
    }

    triggerFmRow(pat, row) {
        if (!this.dspPort || !this.handle || !this.M) return;
        const M = this.M;
        const cmds = [];
        const base = this.cellPtr >> 2;
        for (let c = 0; c < this.numCh; c++) {
            const mode = this.chModes[c];
            if (mode !== 1 && mode !== 2) continue; // Only FM or HYB channels
            M._mpt_get_cell(this.handle, pat, row, c, this.cellPtr);
            const note = M.HEAP32[base];
            const inst = M.HEAP32[base + 1];
            const volCmd = M.HEAP32[base + 2];
            const fx = M.HEAP32[base + 3]; // OpenMPT ModCommand::COMMAND enum (13=CMD_VOLUME, 11=CMD_VOLUMESLIDE, 9=CMD_PANNING8)
            const volVal = M.HEAP32[base + 4];
            const fxVal = M.HEAP32[base + 5];
            const part = this.chParts[c];

            if (note >= 1 && note <= 120) {
                if (this.chActiveNotes[c] >= 0) {
                    cmds.push({ type: "noteOff", part: part, note: this.chActiveNotes[c], ch: 0 });
                }
                let midi = Math.max(12, Math.min(115, (note - 1) + this.chOct[c] * 12));
                let vel = 108;
                if (volCmd === 1) vel = Math.max(16, Math.min(127, Math.round((volVal / 64) * 127)));
                if (fx === 13) vel = Math.max(0, Math.min(127, Math.round((Math.min(64, fxVal) / 64) * 127)));
                if (fx !== 13 && volCmd !== 1 && this.chVol[c] < 0.84) {
                    this.chVol[c] = 0.85;
                    cmds.push({ type: "partMix", part: part, vol: 0.85, pan: -2, fxSend: -1 });
                }
                cmds.push({ type: "noteOn", part: part, note: midi, vel: vel, ch: 0 });
                this.chActiveNotes[c] = midi;
            } else if (note === 254 || note === 255 || note === 253) {
                if (this.chActiveNotes[c] >= 0) {
                    cmds.push({ type: "noteOff", part: part, note: this.chActiveNotes[c], ch: 0 });
                    this.chActiveNotes[c] = -1;
                }
            } else if (inst > 0 && fx !== 13) {
                // Ghost instrument volume reset (e.g. ProTracker --- 09 ---)
                this.chVol[c] = 0.85;
                cmds.push({ type: "partMix", part: part, vol: 0.85, pan: -2, fxSend: -1 });
            }
            if (fx === 13) { // CMD_VOLUME
                this.chVol[c] = Math.max(0, Math.min(1, Math.min(64, fxVal) / 64));
                cmds.push({ type: "partMix", part: part, vol: this.chVol[c], pan: -2, fxSend: -1 });
            } else if (fx === 11 || fx === 6 || fx === 7) { // CMD_VOLUMESLIDE
                const sv = fxVal || this.chMemVolSlide[c];
                if (fxVal) this.chMemVolSlide[c] = fxVal;
                const up = (sv >> 4) & 0x0F, dn = sv & 0x0F;
                this.chVol[c] = Math.max(0, Math.min(1, this.chVol[c] + (up > 0 ? (up * 3 / 64) : -(dn * 3 / 64))));
                cmds.push({ type: "partMix", part: part, vol: this.chVol[c], pan: -2, fxSend: -1 });
            } else if (fx === 9) { // CMD_PANNING8
                this.chPan[c] = (fxVal / 127.5) - 1.0;
                cmds.push({ type: "partMix", part: part, vol: -1, pan: this.chPan[c], fxSend: -1 });
            }
        }
        if (cmds.length > 0) {
            this.dspPort.postMessage({ type: "batch", cmds: cmds });
        }
    }

    process(inputs, outputs) {
        const out = outputs[0];
        if (!out || out.length === 0) return true;
        const outL = out[0];
        const outR = out.length > 1 ? out[1] : null;
        const n = outL.length;

        const audActive = (this.auditionFrames || 0) > 0;
        if (!this.ready || !this.M || !this.handle || (!this.playing && !audActive)) {
            outL.fill(0);
            if (outR) outR.fill(0);
            return true;
        }

        const M = this.M;
        const frames = M._mpt_render_lr(this.handle, sampleRate | 0, n, this.outPtrL, this.outPtrR) | 0;
        const f32 = M.HEAPF32;
        const baseL = this.outPtrL >> 2;
        const baseR = this.outPtrR >> 2;
        for (let i = 0; i < frames; i++) {
            outL[i] = f32[baseL + i];
            if (outR) outR[i] = f32[baseR + i];
        }
        if (frames < n) {
            for (let i = frames; i < n; i++) { outL[i] = 0; if (outR) outR[i] = 0; }
            if (frames === 0 && this.playing) {
                this.playing = false;
                this.releaseAllFmNotes();
                this.port.postMessage({ type: "ended" });
            }
        }

        if (!this.playing) {
            this.auditionFrames = Math.max(0, (this.auditionFrames || 0) - n);
            if (this.auditionFrames === 0) {
                this.endPausedAudition(true);
            }
            return true;
        }

        const ord = M._mpt_get_current_order(this.handle) | 0;
        const pat = M._mpt_get_current_pattern(this.handle) | 0;
        const row = M._mpt_get_current_row(this.handle) | 0;

        if (this.abLoop.enabled) {
            if (ord > this.abLoop.bOrd || (ord === this.abLoop.bOrd && row >= this.abLoop.bRow)) {
                this.releaseAllFmNotes();
                M._mpt_set_position_order_row(this.handle, this.abLoop.aOrd, this.abLoop.aRow);
                this.reconstructFmState(this.abLoop.aOrd, this.abLoop.aRow);
                this.lastRow = -1;
            }
        }

        if (ord !== this.lastOrd || row !== this.lastRow || pat !== this.lastPat) {
            this.lastOrd = ord;
            this.lastPat = pat;
            this.lastRow = row;
            this.triggerFmRow(pat, row);
        }

        this.telemTick++;
        if (this.telemTick >= 8) {
            this.telemTick = 0;
            const vus = new Float32Array(Math.max(1, this.numCh));
            for (let c = 0; c < this.numCh; c++) {
                vus[c] = M._mpt_get_channel_vu(this.handle, c);
            }
            this.port.postMessage({
                type: "telem",
                ord: ord,
                pat: pat,
                row: row,
                bpm: Math.round(M._mpt_get_current_bpm(this.handle)),
                speed: M._mpt_get_current_speed(this.handle) | 0,
                sec: M._mpt_get_position_seconds(this.handle),
                playingCh: M._mpt_get_playing_channels(this.handle) | 0,
                vus: vus.buffer
            }, [vus.buffer]);
        }
        return true;
    }
}

registerProcessor("phase-openmpt-worklet", PhaseOpenMptWorkletProcessor);
