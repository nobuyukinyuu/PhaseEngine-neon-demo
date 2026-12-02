/* ==========================================================================
   PhaseOS 2.0 Flagship Apps — Sequencing & Playback Suite
   1. PhasePlayer  — Compact/Expanded Hi-Fi ModPlug/VGM/MIDI Deck + FM Re-Synth
                     Matrix + Live VGM Chip Ripper + Universal Sample Inspector
   2. PhaseTracker — 60fps HiDPI Canvas 16-Part Multitimbral Pattern Studio
   ========================================================================== */
(function () {
    "use strict";

    function esc(s) {
        return String(s || "").replace(/[&<>"]/g, function (c) {
            return c === "&" ? "&amp;" : (c === "<" ? "&lt;" : (c === ">" ? "&gt;" : "&quot;"));
        });
    }

    function fmtTime(sec) {
        var s = Math.max(0, Math.floor(sec || 0));
        return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
    }

    function hex2(v) { return ((v | 0) & 0xFF).toString(16).toUpperCase().padStart(2, "0"); }

    function fmtFx(fx, fv) {
        if (!fx && !fv) return "---";
        if (fx === 0x60) return "P" + hex2(fv);
        if (fx === 0x63) return "X" + hex2(fv);
        if (fx === 0x64) return "S" + hex2(fv);
        if (fx >= 0x51 && fx <= 0x5D) {
            var zCode = (fx - 0x50).toString(16).toUpperCase();
            return "Z" + zCode + hex2(fv).slice(0, 1) + hex2(fv).slice(1);
        }
        var c = (fx >= 0 && fx < 36) ? fx.toString(36).toUpperCase() : "0";
        return c + hex2(fv);
    }

    function downloadBytes(filename, data) {
        var blob = new Blob([data], { type: "application/octet-stream" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); URL.revokeObjectURL(url); }, 4000);
    }

    function f32ToInt16Base64(f32) {
        var len = Math.min(f32.length, 48000 * 6);
        var bytes = new Uint8Array(len * 2);
        for (var i = 0; i < len; i++) {
            var v = Math.max(-32768, Math.min(32767, Math.round(f32[i] * 32767)));
            bytes[i * 2] = v & 0xFF;
            bytes[i * 2 + 1] = (v >> 8) & 0xFF;
        }
        var bin = "";
        for (var j = 0; j < bytes.length; j += 8192) {
            bin += String.fromCharCode.apply(null, bytes.subarray(j, Math.min(bytes.length, j + 8192)));
        }
        return btoa(bin);
    }

    // ==================== 1. PHASEPLAYER APP ====================
    function buildPhasePlayer(body) {
        var E = window.PhaseTrackerEngine;
        var F = window.PhaseFormats;
        var expanded = true;
        var activeTab = "resynth"; // "resynth" | "pattern" | "samples" | "playlist"
        var specBuf = new Uint8Array(256);

        body.innerHTML =
            '<div class="pos-pl-shell">' +
              '<div class="pos-pl-lcd">' +
                '<div class="pos-pl-lcd-top">' +
                  '<span id="pl-fmt-badge" class="pos-fmt-badge">PHTRK</span>' +
                  '<div class="pos-pl-marquee"><span id="pl-title">01 · Neon FM Overdrive</span></div>' +
                  '<span id="pl-time" class="pos-mono-tab">00:00 / 00:00</span>' +
                '</div>' +
                '<div class="pos-pl-lcd-mid pos-mono-tab">' +
                  '<span id="pl-meta">BPM 136 · SPD 06 · ORD 00/04 · ROW 00 · 8 CH</span>' +
                  '<span id="pl-status" style="color:var(--mint);">READY</span>' +
                '</div>' +
                '<canvas id="pl-lcd-cv" width="440" height="44"></canvas>' +
              '</div>' +
              '<div class="pos-pl-scrub-wrap">' +
                '<input id="pl-scrub" type="range" min="0" max="1000" value="0">' +
              '</div>' +
              '<div class="pos-pl-transport">' +
                '<div class="pos-row" style="gap:4px;">' +
                  '<button class="pos-btn" id="pl-prev" title="Previous Track">⏮</button>' +
                  '<button class="pos-btn is-primary" id="pl-play" title="Play / Pause">▶ Play</button>' +
                  '<button class="pos-btn" id="pl-stop" title="Stop">■</button>' +
                  '<button class="pos-btn" id="pl-next" title="Next Track">⏭</button>' +
                  '<button class="pos-btn is-on" id="pl-loop" title="Loop Track">🔁</button>' +
                  '<button class="pos-btn" id="pl-ab" title="A-B Section Loop">A-B</button>' +
                '</div>' +
                '<div class="pos-row" style="gap:4px;">' +
                  '<button class="pos-btn" id="pl-open" title="Open 60+ Tracker / VGM / MIDI Formats">📂 Open</button>' +
                  '<button class="pos-btn is-amber" id="pl-to-trk" title="Edit this song in PhaseTracker">✎ Tracker</button>' +
                  '<button class="pos-btn" id="pl-expand" title="Toggle Workstation Rack">▾</button>' +
                '</div>' +
              '</div>' +
              '<div id="pl-rack" class="pos-pl-rack">' +
                '<div class="pos-pl-tabs">' +
                  '<button class="pos-tab-btn is-active" data-pl-tab="resynth">FM Re-Synth</button>' +
                  '<button class="pos-tab-btn" data-pl-tab="pattern">Pattern / VGM <span id="pl-vgm-beacon" class="pos-rip-beacon" style="display:none"></span></button>' +
                  '<button class="pos-tab-btn" data-pl-tab="samples">Samples / Rip</button>' +
                  '<button class="pos-tab-btn" data-pl-tab="playlist">Playlist &amp; DSP</button>' +
                '</div>' +
                '<div id="pl-pane" class="pos-pl-pane"></div>' +
              '</div>' +
              '<input id="pl-file-inp" type="file" style="display:none" multiple accept=".mod,.xm,.s3m,.it,.mptm,.mtm,.stm,.669,.ult,.okt,.med,.mmd0,.mmd1,.mmd2,.mmd3,.ptm,.far,.amf,.dmf,.plm,.dsm,.psm,.gdm,.mdl,.dbm,.digi,.imf,.j2b,.mt2,.dtm,.rtm,.sfx,.stp,.umx,.mo3,.vgm,.vgz,.mid,.midi,.smf,.phtrk">' +
            '</div>';

        var fmtBadge = body.querySelector("#pl-fmt-badge");
        var titleEl = body.querySelector("#pl-title");
        var timeEl = body.querySelector("#pl-time");
        var metaEl = body.querySelector("#pl-meta");
        var statusEl = body.querySelector("#pl-status");
        var lcdCv = body.querySelector("#pl-lcd-cv");
        var lcdCtx = lcdCv.getContext("2d");
        var scrub = body.querySelector("#pl-scrub");
        var playBtn = body.querySelector("#pl-play");
        var loopBtn = body.querySelector("#pl-loop");
        var abBtn = body.querySelector("#pl-ab");
        var vgmBeacon = body.querySelector("#pl-vgm-beacon");
        var rackEl = body.querySelector("#pl-rack");
        var paneEl = body.querySelector("#pl-pane");
        var fileInp = body.querySelector("#pl-file-inp");
        var draggingScrub = false;

        // Click on right half of LCD canvas to mute/unmute individual channels!
        lcdCv.addEventListener("pointerdown", function (ev) {
            var rect = lcdCv.getBoundingClientRect();
            var rx = (ev.clientX - rect.left) / rect.width;
            if (rx >= 0.56) {
                var snap = E.getSnapshot();
                var nCh = Math.max(1, Math.min(16, snap.song.channels || 8));
                var ch = Math.floor(((rx - 0.56) / 0.44) * nCh);
                if (ch >= 0 && ch < nCh) E.toggleChannelMute(ch);
            }
        });

        body.querySelector("#pl-play").onclick = function () {
            var s = E.getSnapshot();
            if (s.playing) E.pause(); else E.play(false);
        };
        body.querySelector("#pl-stop").onclick = function () { E.stop(); };
        body.querySelector("#pl-prev").onclick = function () { E.prevTrack(true); };
        body.querySelector("#pl-next").onclick = function () { E.nextTrack(true); };
        loopBtn.onclick = function () {
            var s = E.getSnapshot();
            E.setEngineOption("loop", !s.loop);
        };
        var abStage = 0;
        abBtn.onclick = function () {
            var s = E.getSnapshot();
            if (abStage === 0) {
                E.setEngineOption("abLoop", { enabled: false, aOrd: s.order, aRow: s.row });
                abStage = 1;
            } else if (abStage === 1) {
                var aO = s.abLoop.aOrd | 0, aR = s.abLoop.aRow | 0;
                var bO = s.order | 0, bR = s.row | 0;
                if (bO < aO || (bO === aO && bR < aR)) {
                    var tO = aO, tR = aR; aO = bO; aR = bR; bO = tO; bR = tR;
                }
                if (bO === aO) bR = Math.max(bR, Math.min(63, aR + 4));
                E.setEngineOption("abLoop", { enabled: true, aOrd: aO, aRow: aR, bOrd: bO, bRow: bR });
                abStage = 2;
            } else {
                E.setEngineOption("abLoop", { enabled: false });
                abStage = 0;
            }
            syncHeader();
        };
        body.querySelector("#pl-open").onclick = function () { fileInp.click(); };
        fileInp.onchange = function () {
            var files = Array.from(fileInp.files || []);
            fileInp.value = "";
            files.forEach(function (file, idx) {
                file.arrayBuffer().then(function (ab) {
                    E.addPlaylistFile(file.name, new Uint8Array(ab), idx === 0);
                });
            });
        };
        body.querySelector("#pl-to-trk").onclick = function () {
            if (window.PhaseOS && window.PhaseOS.openApp) window.PhaseOS.openApp("tracker");
            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Opened in PhaseTracker — press Edit or ▶ Pat for FM Tracker mode!");
        };
        body.querySelector("#pl-expand").onclick = function (ev) {
            expanded = !expanded;
            rackEl.style.display = expanded ? "flex" : "none";
            ev.currentTarget.textContent = expanded ? "▾" : "▸";
            if (window.PhaseOS && window.PhaseOS.resizeWindow) {
                window.PhaseOS.resizeWindow("player", expanded ? 500 : 480, expanded ? 530 : 210);
            }
        };

        var finishScrub = function () {
            if (!draggingScrub) return;
            draggingScrub = false;
            var s = E.getSnapshot();
            E.seekSeconds((Number(scrub.value) / 1000) * (s.duration || 1));
        };
        scrub.addEventListener("pointerdown", function () { draggingScrub = true; });
        scrub.addEventListener("change", finishScrub);
        window.addEventListener("pointerup", finishScrub);
        window.addEventListener("pointercancel", finishScrub);

        body.querySelectorAll("[data-pl-tab]").forEach(function (btn) {
            btn.onclick = function () {
                activeTab = btn.getAttribute("data-pl-tab");
                body.querySelectorAll("[data-pl-tab]").forEach(function (b) {
                    b.classList.toggle("is-active", b.getAttribute("data-pl-tab") === activeTab);
                });
                renderPane();
            };
        });

        function algTopologyTag(alg) {
            if (alg <= 3) return "STACK";
            if (alg === 4) return "2-CAR";
            if (alg <= 6) return "3-CAR";
            return "4-CAR";
        }

        function renderPane() {
            var s = E.getSnapshot();
            var song = s.song;
            if (activeTab === "resynth") {
                var profOpts = Object.keys(F.FM_PROFILES).map(function (k) {
                    return '<option value="' + k + '"' + (s.fmProfile === k ? " selected" : "") + '>' + esc(F.FM_PROFILES[k].label) + '</option>';
                }).join("");
                var rows = "";
                var nCh = Math.min(16, song.channels || 8);
                var cntOrig = 0, cntFm = 0;
                for (var c = 0; c < nCh; c++) {
                    var cfg = song.channelCfg[c] || { name: "CH" + (c + 1), mode: 1, part: c, oct: 0 };
                    if (cfg.mode === 0) cntOrig++;
                    else if (cfg.mode === 1) cntFm++;
                    var inst = song.instruments[cfg.part] || { name: "Part " + (cfg.part + 1) };
                    var mOrig = cfg.mode === 0 ? " is-on" : "";
                    var mFm = cfg.mode === 1 ? " is-amber" : "";
                    var mHyb = cfg.mode === 2 ? " is-mint" : "";
                    var partOpts = "";
                    for (var p = 0; p < 16; p++) partOpts += '<option value="' + p + '"' + (cfg.part === p ? " selected" : "") + '>P' + (p + 1) + '</option>';
                    rows +=
                        '<div class="pos-rs-row">' +
                          '<span class="pos-rs-ch">' + esc(cfg.name || ("CH" + (c + 1))) + '</span>' +
                          '<button class="pos-mini-btn' + (s.chMuted[c] ? " is-red" : "") + '" data-rs-mute="' + c + '">M</button>' +
                          '<div class="pos-seg">' +
                            '<button class="pos-seg-btn' + mOrig + '" data-rs-mode="' + c + ':0">ORIG</button>' +
                            '<button class="pos-seg-btn' + mFm + '" data-rs-mode="' + c + ':1">FM</button>' +
                            '<button class="pos-seg-btn' + mHyb + '" data-rs-mode="' + c + ':2">HYB</button>' +
                          '</div>' +
                          '<select class="pos-mini-sel" data-rs-part="' + c + '">' + partOpts + '</select>' +
                          '<span class="pos-rs-vname" title="Click to focus in PhaseEngine" data-rs-focus="' + (cfg.part + 1) + '">' + esc(inst.name) + '</span>' +
                        '</div>';
                }
                var isAllOrig = (cntOrig === nCh);
                var isAllFm = (cntFm === nCh);
                var isHyb = (!isAllOrig && !isAllFm);
                paneEl.innerHTML =
                    '<div class="pos-pl-bar">' +
                      '<button class="pos-mini-btn' + (isAllOrig ? " is-on" : "") + '" id="rs-all-orig">Authentic</button>' +
                      '<button class="pos-mini-btn' + (isHyb ? " is-mint" : "") + '" id="rs-all-hyb">Hybrid</button>' +
                      '<button class="pos-mini-btn' + (isAllFm ? " is-amber" : "") + '" id="rs-all-fm">Full FM</button>' +
                      '<select class="pos-mini-sel" id="rs-prof" style="margin-left:auto;">' + profOpts + '</select>' +
                    '</div>' +
                    '<div class="pos-rs-list">' + rows + '</div>';

                paneEl.querySelector("#rs-all-orig").onclick = function () { E.applyFmResynthPreset("orig"); renderPane(); };
                paneEl.querySelector("#rs-all-hyb").onclick = function () { E.applyFmResynthPreset("hybrid"); renderPane(); };
                paneEl.querySelector("#rs-all-fm").onclick = function () { E.applyFmResynthPreset("full_fm"); renderPane(); };
                paneEl.querySelector("#rs-prof").onchange = function (ev) { E.applyFmResynthPreset("preserve", ev.target.value); renderPane(); };
                paneEl.querySelectorAll("[data-rs-mute]").forEach(function (b) {
                    b.onclick = function () { E.toggleChannelMute(Number(b.getAttribute("data-rs-mute"))); renderPane(); };
                });
                paneEl.querySelectorAll("[data-rs-mode]").forEach(function (b) {
                    b.onclick = function () {
                        var parts = b.getAttribute("data-rs-mode").split(":");
                        E.setChannelRouting(Number(parts[0]), Number(parts[1]));
                        renderPane();
                    };
                });
                paneEl.querySelectorAll("[data-rs-part]").forEach(function (sel) {
                    sel.onchange = function () { E.setChannelRouting(Number(sel.getAttribute("data-rs-part")), null, Number(sel.value)); renderPane(); };
                });
                paneEl.querySelectorAll("[data-rs-focus]").forEach(function (el) {
                    el.onclick = function () {
                        var p1 = Number(el.getAttribute("data-rs-focus"));
                        if (window.PhaseOSAudio) window.PhaseOSAudio.sendCommand({ cmd: "select_part", part: p1 });
                        if (window.PhaseOS) window.PhaseOS.openApp("phaseengine");
                    };
                });
            } else if (activeTab === "pattern") {
                var vgmHtml = "";
                if (song.vgmStream && song.vgmStream.rippedPatches && song.vgmStream.rippedPatches.length > 0) {
                    vgmHtml = '<div class="pos-vgm-rip-box"><div class="pos-subhdr"><span>LIVE VGM CHIP REGISTER RIPPER (' + esc(song.vgmStream.chips.join(" + ")) + ')</span><span class="pos-mono-tab" style="color:var(--coral);">' + song.vgmStream.rippedPatches.length + ' PATCHES</span></div>';
                    song.vgmStream.rippedPatches.slice(0, 12).forEach(function (rp, idx) {
                        var muls = rp.ops.map(function (o) { return o.mul || 0.5; }).join("/");
                        vgmHtml +=
                            '<div class="pos-vgm-row">' +
                              '<span class="pos-fmt-badge is-coral">' + esc(rp.chip) + ' CH' + rp.ch + '</span>' +
                              '<span class="pos-tag">' + algTopologyTag(rp.alg) + '</span>' +
                              '<span class="pos-mono-tab">ALG ' + rp.alg + ' · FB ' + rp.fb + ' · MUL ' + muls + '</span>' +
                              '<button class="pos-mini-btn is-amber" style="margin-left:auto;" data-vgm-rip="' + idx + '">→ Rip to PhaseEngine</button>' +
                            '</div>';
                    });
                    vgmHtml += '</div>';
                }
                paneEl.innerHTML = vgmHtml + '<pre id="pl-pat-pre" class="pos-pat-pre"></pre>';
                paneEl.querySelectorAll("[data-vgm-rip]").forEach(function (b) {
                    b.onclick = function () {
                        var rp = song.vgmStream.rippedPatches[Number(b.getAttribute("data-vgm-rip"))];
                        if (rp && window.PhaseOSAudio) {
                            window.PhaseOSAudio.sendCommand({
                                cmd: "import_chip_patch",
                                chip: rp.chip, part: 1, name: rp.name,
                                alg: rp.alg, fb: rp.fb, ams: rp.ams || 0, ops: rp.ops,
                                select_part: true, audition: true, audition_note: 52, push_undo: true
                            });
                            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Ripped " + rp.name + " into PhaseEngine Part 1!");
                        }
                    };
                });
                updateLivePatternPre();
            } else if (activeTab === "samples") {
                var listHtml = "";
                if (s.mode === "openmpt" && s.mptMeta && s.mptMeta.instNames.length > 0) {
                    s.mptMeta.instNames.slice(0, 32).forEach(function (nm, idx) {
                        listHtml +=
                            '<div class="pos-smp-row">' +
                              '<span class="pos-mono-tab" style="color:var(--amber);">' + String(idx + 1).padStart(2, "0") + '</span>' +
                              '<span class="pos-smp-name">' + esc(nm) + '</span>' +
                              '<button class="pos-mini-btn" data-smp-aud="' + idx + '" title="Audition Instrument">▶</button>' +
                              '<button class="pos-mini-btn" data-smp-pcm="' + idx + '" title="Rip to PhaseEngine PCM Slot">→ PCM</button>' +
                              '<button class="pos-mini-btn is-mint" data-smp-wf="' + idx + '" title="Slice to WaveForge Morph Table">→ WaveForge</button>' +
                            '</div>';
                    });
                } else {
                    song.instruments.slice(0, 16).forEach(function (inst, idx) {
                        listHtml +=
                            '<div class="pos-smp-row">' +
                              '<span class="pos-mono-tab" style="color:var(--amber);">P' + String(idx + 1).padStart(2, "0") + '</span>' +
                              '<span class="pos-smp-name">' + esc(inst.name) + '</span>' +
                              '<button class="pos-mini-btn" data-pe-aud="' + idx + '">▶</button>' +
                              '<button class="pos-mini-btn is-amber" data-pe-edit="' + (idx + 1) + '">Edit in Synth</button>' +
                            '</div>';
                    });
                }
                paneEl.innerHTML = '<div class="pos-smp-list">' + listHtml + '</div>';
                paneEl.querySelectorAll("[data-smp-aud]").forEach(function (b) {
                    b.onclick = function () { E.auditionOpenMptInst(Number(b.getAttribute("data-smp-aud")), 60); };
                });
                paneEl.querySelectorAll("[data-smp-pcm]").forEach(function (b) {
                    b.onclick = function () {
                        var idx = Number(b.getAttribute("data-smp-pcm"));
                        var f32 = E.captureOpenMptInstrumentPCM(idx, 60, 24000);
                        if (f32 && f32.length > 0 && window.PhaseOSAudio) {
                            var nm = (s.mptMeta && s.mptMeta.instNames[idx]) || ("ModSmp_" + (idx + 1));
                            window.PhaseOSAudio.sendCommand({
                                cmd: "import_pcm_sample", slot: (idx % 16) + 1, name: nm, sr: 48000,
                                data_b64: f32ToInt16Base64(f32), push_undo: true
                            });
                            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Ripped '" + nm + "' → PhaseEngine PCM Slot " + ((idx % 16) + 1));
                        }
                    };
                });
                paneEl.querySelectorAll("[data-smp-wf]").forEach(function (b) {
                    b.onclick = function () {
                        var idx = Number(b.getAttribute("data-smp-wf"));
                        var f32 = E.captureOpenMptInstrumentPCM(idx, 60, 16384);
                        if (f32 && f32.length > 128) {
                            if (window.PhaseOS) window.PhaseOS.openApp("waveforge");
                            if (window.PhaseWaveForge && window.PhaseWaveForge.sliceFloat32) {
                                window.PhaseWaveForge.sliceFloat32(f32, (s.mptMeta && s.mptMeta.instNames[idx]) || "ModSample");
                            }
                        }
                    };
                });
                paneEl.querySelectorAll("[data-pe-aud]").forEach(function (b) {
                    b.onclick = function () {
                        var p = Number(b.getAttribute("data-pe-aud"));
                        if (window.PhaseOSAudio) {
                            window.PhaseOSAudio.dspNoteOn(p, 60, 112, 0);
                            setTimeout(function () { window.PhaseOSAudio.dspNoteOff(p, 60, 0); }, 420);
                        }
                    };
                });
                paneEl.querySelectorAll("[data-pe-edit]").forEach(function (b) {
                    b.onclick = function () {
                        var p1 = Number(b.getAttribute("data-pe-edit"));
                        if (window.PhaseOSAudio) window.PhaseOSAudio.sendCommand({ cmd: "select_part", part: p1 });
                        if (window.PhaseOS) window.PhaseOS.openApp("phaseengine");
                    };
                });
            } else if (activeTab === "playlist") {
                var items = s.playlist.map(function (it, idx) {
                    var act = idx === s.playlistIdx ? " is-active" : "";
                    return '<div class="pos-pl-item' + act + '" data-pl-idx="' + idx + '">' +
                             '<span class="pos-fmt-badge">' + esc(it.format) + '</span>' +
                             '<span class="pos-pl-it-title">' + esc(it.title) + '</span>' +
                             '<span class="pos-pl-it-desc">' + esc(it.desc || "") + '</span>' +
                           '</div>';
                }).join("");
                paneEl.innerHTML =
                    '<div class="pos-pl-list">' + items + '</div>' +
                    '<div class="pos-pl-dsp-grid">' +
                      '<label>Tempo <span id="pl-t-lbl">' + Math.round(s.tempoFactor * 100) + '%</span><input id="pl-tempo" type="range" min="50" max="180" value="' + Math.round(s.tempoFactor * 100) + '"></label>' +
                      '<label>Pitch <span id="pl-p-lbl">' + (s.pitchSemis >= 0 ? "+" : "") + s.pitchSemis + 'st</span><input id="pl-pitch" type="range" min="-12" max="12" value="' + s.pitchSemis + '"></label>' +
                      '<label>Stereo Sep <span id="pl-s-lbl">' + s.stereoSep + '%</span><input id="pl-sep" type="range" min="0" max="200" value="' + s.stereoSep + '"></label>' +
                      '<label>Amiga Filter <select id="pl-amiga" class="pos-mini-sel">' +
                        '<option value="auto"' + (s.amigaFilter === "auto" ? " selected" : "") + '>Auto (Format Default)</option>' +
                        '<option value="off"' + (s.amigaFilter === "off" ? " selected" : "") + '>Off (Clean)</option>' +
                        '<option value="a500"' + (s.amigaFilter === "a500" ? " selected" : "") + '>Amiga A500 LED</option>' +
                        '<option value="a1200"' + (s.amigaFilter === "a1200" ? " selected" : "") + '>Amiga A1200</option>' +
                        '<option value="unfiltered"' + (s.amigaFilter === "unfiltered" ? " selected" : "") + '>Paula Unfiltered</option>' +
                      '</select></label>' +
                    '</div>';
                paneEl.querySelectorAll("[data-pl-idx]").forEach(function (row) {
                    row.onclick = function () { E.loadPlaylistIndex(Number(row.getAttribute("data-pl-idx")), true); };
                });
                paneEl.querySelector("#pl-tempo").oninput = function (ev) {
                    var v = Number(ev.target.value) / 100;
                    paneEl.querySelector("#pl-t-lbl").textContent = ev.target.value + "%";
                    E.setEngineOption("tempoFactor", v);
                };
                paneEl.querySelector("#pl-pitch").oninput = function (ev) {
                    var v = Number(ev.target.value);
                    paneEl.querySelector("#pl-p-lbl").textContent = (v >= 0 ? "+" : "") + v + "st";
                    E.setEngineOption("pitchSemis", v);
                };
                paneEl.querySelector("#pl-sep").oninput = function (ev) {
                    paneEl.querySelector("#pl-s-lbl").textContent = ev.target.value + "%";
                    E.setEngineOption("stereoSep", Number(ev.target.value));
                };
                paneEl.querySelector("#pl-amiga").onchange = function (ev) {
                    E.setEngineOption("amigaFilter", ev.target.value);
                };
            }
        }

        function updateLivePatternPre() {
            var pre = paneEl.querySelector("#pl-pat-pre");
            if (!pre) return;
            var s = E.getSnapshot();
            var pat = s.song.patterns[s.pattern] || s.song.patterns[0];
            if (!pat) return;
            var nCh = Math.min(8, s.song.channels || 4);
            var lines = [];
            var startR = Math.max(0, s.row - 5);
            var endR = Math.min(pat.rows - 1, startR + 11);
            for (var r = startR; r <= endR; r++) {
                var row = pat.data[r] || [];
                var cells = [];
                for (var c = 0; c < nCh; c++) {
                    var cl = row[c] || {};
                    var nStr = F.midiToTrackerNote(cl.n);
                    var iStr = cl.i ? String(cl.i).padStart(2, "0") : "..";
                    cells.push(nStr + " " + iStr);
                }
                var mark = (r === s.row) ? ">" : " ";
                lines.push(mark + hex2(r) + " | " + cells.join(" | "));
            }
            pre.textContent = lines.join("\n");
        }

        function syncHeader() {
            var s = E.getSnapshot();
            fmtBadge.textContent = s.song.format || "PHTRK";
            titleEl.textContent = s.song.title || "Untitled";
            timeEl.textContent = fmtTime(s.sec) + " / " + fmtTime(s.duration);
            metaEl.textContent = "BPM " + Math.round(s.bpm) + " · SPD " + String(s.speed).padStart(2, "0") +
                " · ORD " + hex2(s.order) + "/" + hex2(s.song.orders.length) +
                " · ROW " + hex2(s.row) + " · " + s.song.channels + " CH";
            statusEl.textContent = s.mptLoading ? "LOADING WASM..." : (s.playing ? (s.mode === "openmpt" ? "OPENMPT LIVE" : "PHASEENGINE LIVE") : "STOPPED");
            playBtn.textContent = s.playing ? "⏸ Pause" : "▶ Play";
            playBtn.classList.toggle("is-on", s.playing);
            loopBtn.classList.toggle("is-on", !!s.loop);
            if (s.abLoop && s.abLoop.enabled) {
                abStage = 2; abBtn.textContent = "A-B ✓"; abBtn.classList.add("is-on"); abBtn.classList.remove("is-amber");
            } else if (abStage === 1) {
                abBtn.textContent = "A→?"; abBtn.classList.add("is-amber"); abBtn.classList.remove("is-on");
            } else {
                abStage = 0; abBtn.textContent = "A-B"; abBtn.classList.remove("is-amber", "is-on");
            }
            var ripCnt = (s.song && s.song.vgmStream && s.song.vgmStream.rippedPatches) ? s.song.vgmStream.rippedPatches.length : 0;
            if (vgmBeacon) {
                if (ripCnt > 0) { vgmBeacon.style.display = "inline-block"; vgmBeacon.textContent = "RIP " + ripCnt; }
                else { vgmBeacon.style.display = "none"; }
            }
            if (!draggingScrub && s.duration > 0) {
                scrub.value = String(Math.round(Math.min(1, s.sec / s.duration) * 1000));
            }
        }

        var unsubLoad = E.on("load", function () { abStage = 0; syncHeader(); renderPane(); });
        var unsubState = E.on("state", function () { syncHeader(); });
        var unsubStat = E.on("status", function (txt) { statusEl.textContent = txt; });
        var unsubPl = E.on("playlist", function () { if (activeTab === "playlist") renderPane(); });

        syncHeader();
        renderPane();

        return {
            onFrame: function () {
                syncHeader();
                if (activeTab === "pattern") updateLivePatternPre();
                // Draw LCD mini-spectrum (left 55%) + clickable per-channel level bars (right 43%)
                var W = lcdCv.width, H = lcdCv.height;
                lcdCtx.fillStyle = "#0a1016";
                lcdCtx.fillRect(0, 0, W, H);
                var splitX = Math.floor(W * 0.55);
                var audio = window.PhaseOSAudio;
                if (audio && audio.getAnalysers) {
                    var an = audio.getAnalysers().mono;
                    if (an) {
                        an.getByteFrequencyData(specBuf);
                        var bars = 28;
                        var bw = (splitX - 10) / bars;
                        for (var i = 0; i < bars; i++) {
                            var v = specBuf[Math.floor(i * 2.2)] / 255;
                            var bh = Math.max(2, v * (H - 8));
                            lcdCtx.fillStyle = v > 0.78 ? "#ffb443" : "#5cd6ff";
                            lcdCtx.fillRect(4 + i * bw, H - 4 - bh, Math.max(2, bw - 2), bh);
                        }
                    }
                }
                lcdCtx.fillStyle = "#263442";
                lcdCtx.fillRect(splitX, 4, 1, H - 8);
                lcdCtx.fillStyle = "rgba(143,167,188,0.62)";
                lcdCtx.font = "7px monospace";
                lcdCtx.fillText("CH VU (CLICK=MUTE)", splitX + 6, 8);
                var s = E.getSnapshot();
                var nCh = Math.max(1, Math.min(16, s.song.channels || 8));
                var cw = (W - splitX - 10) / nCh;
                for (var c = 0; c < nCh; c++) {
                    var vu = Math.min(1, s.chVus[c] || 0);
                    var chH = Math.max(2, vu * (H - 18));
                    var muted = !!s.chMuted[c];
                    var isFm = s.song.channelCfg[c] && s.song.channelCfg[c].mode === 1;
                    lcdCtx.fillStyle = muted ? "#403038" : (isFm ? "#ffb443" : "#64e8a4");
                    lcdCtx.fillRect(splitX + 6 + c * cw, H - 10 - chH, Math.max(3, cw - 2), chH);
                    lcdCtx.fillStyle = muted ? "#ff6b72" : "#6d8296";
                    lcdCtx.font = "8px monospace";
                    lcdCtx.fillText(String(c + 1), splitX + 6 + c * cw, H - 2);
                }
            },
            onClose: function () {
                window.removeEventListener("pointerup", finishScrub);
                window.removeEventListener("pointercancel", finishScrub);
                unsubLoad(); unsubState(); unsubStat(); unsubPl();
            }
        };
    }

    // ==================== 2. PHASETRACKER APP (60fps Canvas ModPlug Studio) ====================
    var QWERTY_PIANO = {
        KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5, KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10, KeyM: 11,
        Comma: 12, KeyL: 13, Period: 14, Semicolon: 15, Slash: 16,
        KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17, Digit5: 18, KeyT: 19, Digit6: 20, KeyY: 21, Digit7: 22, KeyU: 23,
        KeyI: 24, Digit9: 25, KeyO: 26, Digit0: 27, KeyP: 28
    };

    function buildPhaseTracker(body) {
        var E = window.PhaseTrackerEngine;
        var F = window.PhaseFormats;

        var activeTab = "patterns"; // "patterns"|"instruments"|"phrases"|"samples"|"buses"|"replayer"
        var curRow = 0, curCh = 0, curCol = 0; // 0=Note, 1=InstHi, 2=InstLo, 3=VolHi, 4=VolLo, 5+k*3=FxCmd, 6+k*3=FxHi, 7+k*3=FxLo
        var editMode = true;
        var followPlay = true;
        var pendingZFx = false;
        var octave = 4;
        var editStep = 1;
        var curInst = 1;
        var scrollY = 0, scrollX = 0;
        var selStart = null, selEnd = null;
        var clipboard = null;
        var ROW_H = 18;
        var ROW_NUM_W = 42;
        var BASE_CH_W = 86; // Note + Inst + Vol + Bus/Ovr pip
        var FX_COL_W = 36;
        var chWidth = [];
        var chOffsetX = [];
        var totalGridW = 800;
        var vuFillEls = [];
        var notePopOpen = false;

        body.innerHTML =
            '<div class="pos-tr-shell" tabindex="0">' +
              // ZONE 1: Compact Transport & Module Header
              '<div class="pos-tr-toolbar">' +
                '<div class="pos-row" style="gap:3px;">' +
                  '<button class="pos-btn is-primary" id="tr-play" title="Play Song (F5)">▶ Song</button>' +
                  '<button class="pos-btn" id="tr-play-pat" title="Play Pattern (F6)">▶ Pat</button>' +
                  '<button class="pos-btn" id="tr-stop" title="Stop (F8)">■</button>' +
                  '<button class="pos-btn is-coral" id="tr-edit" title="Toggle Edit Mode (Ctrl+E)">● Edit</button>' +
                  '<button class="pos-btn is-on" id="tr-follow" title="Follow Playhead">⇅</button>' +
                '</div>' +
                '<div class="pos-row pos-tr-nums" style="gap:5px;">' +
                  '<label>BPM<input id="tr-bpm" type="number" min="40" max="255" value="136"></label>' +
                  '<label>SPD<input id="tr-spd" type="number" min="1" max="31" value="6"></label>' +
                  '<label>OCT<input id="tr-oct" type="number" min="1" max="7" value="4"></label>' +
                  '<label>STEP<input id="tr-step" type="number" min="0" max="16" value="1"></label>' +
                '</div>' +
                '<div class="pos-row" style="gap:3px;margin-left:auto;">' +
                  '<button class="pos-mini-btn" id="tr-open" title="Open .PHTRK / .MOD / .XM / .S3M / .IT / .VGM / .MID">📂</button>' +
                  '<input id="tr-file-inp" type="file" style="display:none" accept=".phtrk,.mod,.xm,.s3m,.it,.mptm,.vgm,.vgz,.mid,.midi,.smf">' +
                  '<select id="tr-demo" class="pos-mini-sel" style="max-width:128px;" title="Load Demo Song"></select>' +
                  '<button class="pos-mini-btn" id="tr-undo" title="Undo (Ctrl+Z)">↶</button>' +
                  '<button class="pos-mini-btn" id="tr-redo" title="Redo (Ctrl+Y)">↷</button>' +
                  '<button class="pos-mini-btn" id="tr-interp" title="Interpolate Selection (Ctrl+I)">Interp</button>' +
                  '<button class="pos-mini-btn" id="tr-trup" title="Transpose +1 (Alt+Q)">+1</button>' +
                  '<button class="pos-mini-btn" id="tr-trdn" title="Transpose -1 (Alt+A)">-1</button>' +
                  '<select id="tr-export" class="pos-mini-sel" style="max-width:92px;" title="Export Track">' +
                    '<option value="">Export ▾</option>' +
                    '<option value="phtrk">Save .PHTRK v2</option>' +
                    '<option value="xm">Export .XM</option>' +
                    '<option value="mod">Export .MOD</option>' +
                    '<option value="mid">Export .MID</option>' +
                  '</select>' +
                '</div>' +
              '</div>' +

              // ZONE 2: Architecture Tab Strip (Nobuyuki 7-Entity Mental Model!)
              '<div class="pos-tr-arch-tabs">' +
                '<div class="pos-tr-tab-group">' +
                  '<button class="pos-tr-tab-btn is-active" data-tr-tab="patterns"><span class="k">1</span>Patterns</button>' +
                  '<button class="pos-tr-tab-btn" data-tr-tab="instruments"><span class="k">2</span>Instruments</button>' +
                  '<button class="pos-tr-tab-btn" data-tr-tab="phrases"><span class="k">3</span>Phrases</button>' +
                  '<button class="pos-tr-tab-btn" data-tr-tab="samples"><span class="k">4</span>Samples</button>' +
                  '<button class="pos-tr-tab-btn" data-tr-tab="buses"><span class="k">5</span>Audio Buses</button>' +
                  '<button class="pos-tr-tab-btn" data-tr-tab="replayer"><span class="k">6</span>Replayer</button>' +
                '</div>' +
                '<button class="pos-tr-voice-jump" id="tr-jump-voices" title="Open Voice Editor in PhaseEngine (Shift+Click for Side-by-Side Split!)">⚡ Voices: PhaseEngine ↗</button>' +
              '</div>' +

              // ZONE 3: Live Signal-Flow Breadcrumb Bar
              '<div class="pos-tr-flowbar" id="tr-flowbar"></div>' +

              // ZONE 4: Active View Workspace
              '<div class="pos-tr-view-host">' +
                '<div class="pos-tr-pane is-active" id="tr-pane-patterns">' +
                  '<div class="pos-tr-subbar">' +
                    '<div class="pos-tr-orders" id="tr-orders"></div>' +
                    '<div class="pos-row" style="gap:4px;flex:0 0 auto;">' +
                      '<button class="pos-mini-btn" id="tr-ord-add" title="Add Pattern to Order">+Ord</button>' +
                      '<button class="pos-mini-btn" id="tr-ord-del" title="Remove Current Order">-Ord</button>' +
                      '<button class="pos-mini-btn" id="tr-pat-clone" title="Clone Current Pattern">Clone</button>' +
                      '<select id="tr-inst-sel" class="pos-mini-sel" style="max-width:142px;" title="Active Instrument"></select>' +
                      '<button class="pos-mini-btn is-amber" id="tr-note-insp-btn" title="Per-Note Bus, Phrase & Param Override Inspector (Enter)">♦ Note Insp</button>' +
                    '</div>' +
                  '</div>' +
                  '<div class="pos-tr-chstrip-wrap"><div class="pos-tr-chstrip" id="tr-chstrip"></div></div>' +
                  '<div class="pos-tr-grid-wrap" id="tr-grid-wrap">' +
                    '<canvas id="tr-grid-cv"></canvas>' +
                    '<div class="pos-tr-sb-v" id="tr-sb-v"><div class="pos-tr-sb-thumb" id="tr-sb-v-thumb"></div></div>' +
                    '<div class="pos-tr-sb-h" id="tr-sb-h"><div class="pos-tr-sb-thumb" id="tr-sb-h-thumb"></div></div>' +
                    '<div class="pos-tr-note-pop" id="tr-note-pop"></div>' +
                  '</div>' +
                '</div>' +
                '<div class="pos-tr-pane" id="tr-pane-instruments"></div>' +
                '<div class="pos-tr-pane" id="tr-pane-phrases"></div>' +
                '<div class="pos-tr-pane" id="tr-pane-samples"></div>' +
                '<div class="pos-tr-pane" id="tr-pane-buses"></div>' +
                '<div class="pos-tr-pane" id="tr-pane-replayer"></div>' +
              '</div>' +

              // ZONE 5: Context Status & Keyhint Footer
              '<div class="pos-tr-footer pos-mono-tab">' +
                '<span id="tr-cursor-info">ORD 00 · PAT 00 · ROW 00 · CH01 · Note</span>' +
                '<span>Alt+1..6 Tabs · Enter: Note Override · Z+5..D: SynthFX · Space: Play</span>' +
              '</div>' +
            '</div>';

        var shell = body.querySelector(".pos-tr-shell");
        var toolbarEl = body.querySelector(".pos-tr-toolbar");
        var flowBar = body.querySelector("#tr-flowbar");
        var notePop = body.querySelector("#tr-note-pop");
        var bpmInp = body.querySelector("#tr-bpm");
        var spdInp = body.querySelector("#tr-spd");
        var octInp = body.querySelector("#tr-oct");
        var stepInp = body.querySelector("#tr-step");
        var demoSel = body.querySelector("#tr-demo");
        var fileInp = body.querySelector("#tr-file-inp");
        var ordersEl = body.querySelector("#tr-orders");
        var instSel = body.querySelector("#tr-inst-sel");
        var chStrip = body.querySelector("#tr-chstrip");
        var gridWrap = body.querySelector("#tr-grid-wrap");
        var cv = body.querySelector("#tr-grid-cv");
        var ctx = cv.getContext("2d");
        var sbV = body.querySelector("#tr-sb-v");
        var sbVThumb = body.querySelector("#tr-sb-v-thumb");
        var sbH = body.querySelector("#tr-sb-h");
        var sbHThumb = body.querySelector("#tr-sb-h-thumb");
        var cursorInfo = body.querySelector("#tr-cursor-info");
        var editBtn = body.querySelector("#tr-edit");
        var followBtn = body.querySelector("#tr-follow");
        var playBtn = body.querySelector("#tr-play");
        var lastActiveOrd = -1;
        var cursorMovedWhilePaused = false;

        var panesMap = {
            patterns:    body.querySelector("#tr-pane-patterns"),
            instruments: body.querySelector("#tr-pane-instruments"),
            phrases:     body.querySelector("#tr-pane-phrases"),
            samples:     body.querySelector("#tr-pane-samples"),
            buses:       body.querySelector("#tr-pane-buses"),
            replayer:    body.querySelector("#tr-pane-replayer")
        };

        var tabsCtrl = window.PhaseTrackerTabs ? window.PhaseTrackerTabs.create({
            panes: panesMap,
            toast: function (m, k) { if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast(m, k); },
            onJumpTab: function (t) { switchTab(t); },
            onJumpVoice: function (partZeroIdx) {
                if (window.PhaseOSAudio) window.PhaseOSAudio.sendCommand({ cmd: "select_part", part: (partZeroIdx | 0) + 1 });
                if (window.PhaseOS) window.PhaseOS.openApp("phaseengine");
            },
            onModuleChanged: function () {
                renderOrdersAndInsts();
                updateSignalFlowBar();
                if (activeTab === "patterns") drawGrid();
            }
        }) : null;

        function switchTab(tabId) {
            if (!panesMap[tabId]) return;
            activeTab = tabId;
            notePopOpen = false;
            notePop.classList.remove("is-open");
            body.querySelectorAll("[data-tr-tab]").forEach(function (b) {
                b.classList.toggle("is-active", b.getAttribute("data-tr-tab") === tabId);
            });
            Object.keys(panesMap).forEach(function (k) {
                panesMap[k].classList.toggle("is-active", k === tabId);
            });
            if (tabId === "patterns") {
                computeChannelLayout();
                renderOrdersAndInsts();
                drawGrid();
                shell.focus();
            } else if (tabsCtrl) {
                tabsCtrl.renderTab(tabId);
            }
            updateSignalFlowBar();
        }

        body.querySelectorAll("[data-tr-tab]").forEach(function (b) {
            b.addEventListener("click", function () { switchTab(b.getAttribute("data-tr-tab")); });
        });
        body.querySelector("#tr-jump-voices").addEventListener("click", function (ev) {
            if (window.PhaseOSAudio) window.PhaseOSAudio.sendCommand({ cmd: "select_part", part: curInst });
            if (ev.shiftKey && window.PhaseOS && window.PhaseOS.applyWorkspace) {
                window.PhaseOS.applyWorkspace("tracker_synth");
            } else if (window.PhaseOS) {
                window.PhaseOS.openApp("phaseengine");
            }
        });

        function enableDragScrollX(el) {
            if (!el) return;
            var drag = null;
            var onMove = function (ev) {
                if (!drag || ev.pointerId !== drag.id) return;
                var dx = ev.clientX - drag.startX;
                if (!drag.moved && Math.abs(dx) > 4) { drag.moved = true; el.classList.add("is-dragging"); }
                if (drag.moved) { ev.preventDefault(); el.scrollLeft = Math.max(0, drag.startLeft - dx); }
            };
            var onEnd = function (ev) {
                if (!drag || (ev && ev.pointerId !== drag.id)) return;
                var wasMoved = drag.moved; drag = null;
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onEnd);
                window.removeEventListener("pointercancel", onEnd);
                el.classList.remove("is-dragging");
                if (wasMoved) el._suppressClickUntil = performance.now() + 120;
            };
            el.addEventListener("pointerdown", function (ev) {
                if (ev.button !== 0) return;
                if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "SELECT")) return;
                if (el.scrollWidth <= el.clientWidth + 1) return;
                drag = { id: ev.pointerId, startX: ev.clientX, startLeft: el.scrollLeft, moved: false };
                window.addEventListener("pointermove", onMove, { passive: false });
                window.addEventListener("pointerup", onEnd);
                window.addEventListener("pointercancel", onEnd);
            });
            el.addEventListener("wheel", function (ev) {
                if (el.scrollWidth <= el.clientWidth + 1) return;
                var delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
                if (delta !== 0) { ev.preventDefault(); el.scrollLeft += delta; }
            }, { passive: false });
        }
        enableDragScrollX(ordersEl);
        enableDragScrollX(toolbarEl);

        function currentPat() {
            var s = E.getSnapshot();
            return s.song.patterns[s.pattern] || s.song.patterns[0];
        }

        function computeChannelLayout() {
            var s = E.getSnapshot();
            var song = s.song;
            var nCh = (song && song.channels) || 8;
            chWidth = new Array(nCh);
            chOffsetX = new Array(nCh);
            var xAcc = 0;
            for (var c = 0; c < nCh; c++) {
                var fxCols = Math.max(1, Math.min(4, (song.channelCfg[c] && song.channelCfg[c].fxCols) || 1));
                var cw = BASE_CH_W + fxCols * FX_COL_W;
                chOffsetX[c] = xAcc;
                chWidth[c] = cw;
                xAcc += cw;
            }
            totalGridW = Math.max(200, xAcc);
        }

        function updateSignalFlowBar() {
            var s = E.getSnapshot();
            var flow = E.getSignalFlowForCell ? E.getSignalFlowForCell(curCh, curRow, s.pattern) : null;
            if (!flow) { flowBar.innerHTML = ""; return; }
            var instName = flow.inst ? ("I" + String(flow.inst.idx).padStart(2, "0") + ": " + flow.inst.name) : "I01";
            var vStr = flow.voices.length
                ? flow.voices.slice(0, 2).map(function (v) { return "V" + String((v.idx | 0) + 1).padStart(2, "0") + ":" + v.name; }).join(" + ")
                : "V01";
            if (flow.inst && flow.inst.unison && flow.inst.unison.voices > 1) vStr += " (" + flow.inst.unison.voices + "v)";
            var phrHtml = "";
            if (flow.phrases.length) {
                var pf = flow.phrases[0];
                phrHtml = '<span class="pos-flow-arr">▸</span>' +
                    '<span class="pos-flow-pill is-phr' + (flow.hasPhrOvr ? ' is-ovr' : '') + '" data-flow-phr="' + esc(pf.phrase.id) + '" title="Click to edit Phrase">' +
                    '♦ ' + esc(pf.phrase.name) + (flow.hasPhrOvr ? ' [OVR]' : '') + '</span>';
            } else if (flow.hasPhrOvr) {
                phrHtml = '<span class="pos-flow-arr">▸</span><span class="pos-flow-pill is-phr is-ovr">♦ Phrase Muted [OVR]</span>';
            }
            var busCol = flow.bus.color || "#5cd6ff";
            var busFxTags = (flow.bus.fx || []).filter(function (x) { return x && x.enabled && !x.bypass && x.type > 0; })
                .map(function (x) { return (F.BUS_FX_DEFS[x.type] && F.BUS_FX_DEFS[x.type].label.slice(0, 4).toUpperCase()) || ""; })
                .filter(Boolean).join("·");

            flowBar.innerHTML =
                '<span class="pos-flow-pill" style="color:#8cb0c8;">' + esc(flow.chName) + '</span>' +
                '<span class="pos-flow-arr">▸</span>' +
                '<span class="pos-flow-pill is-inst" data-flow-inst="' + (flow.inst ? flow.inst.idx - 1 : 0) + '" title="Click to edit Instrument">' + esc(instName) + '</span>' +
                '<span class="pos-flow-arr">▸</span>' +
                '<span class="pos-flow-pill is-voice" data-flow-voice="' + (flow.voices[0] ? (flow.voices[0].idx | 0) : 0) + '" title="Click to edit Voice in PhaseEngine">' + esc(vStr) + '</span>' +
                phrHtml +
                '<span class="pos-flow-arr">▸</span>' +
                '<span class="pos-flow-pill' + (flow.hasBusOvr ? ' is-ovr' : '') + '" style="border-color:' + busCol + ';" data-flow-bus="' + flow.bus.idx + '" title="Click to open Audio Bus Mixer">' +
                    '<span class="pos-flow-dot" style="background:' + busCol + ';"></span>B' + flow.bus.idx + ': ' + esc(flow.bus.name) +
                    (busFxTags ? (' (' + esc(busFxTags) + ')') : '') +
                    (flow.hasBusOvr ? ' [OVR]' : '') +
                '</span>' +
                (flow.bus.idx !== 0 ? '<span class="pos-flow-arr">▸</span><span class="pos-flow-pill" data-flow-bus="0" style="color:#5cd6ff;">MASTER</span>' : '') +
                (flow.hasParamOvr ? '<span class="pos-flow-pill is-ovr" id="tr-flow-ovr" style="margin-left:auto;color:#ffb443;">⚙ Param OVR</span>' : '');

            var fi = flowBar.querySelector("[data-flow-inst]");
            if (fi) fi.onclick = function () { if (tabsCtrl) tabsCtrl.selectInstrument(Number(fi.getAttribute("data-flow-inst"))); switchTab("instruments"); };
            var fv = flowBar.querySelector("[data-flow-voice]");
            if (fv) fv.onclick = function () {
                if (window.PhaseOSAudio) window.PhaseOSAudio.sendCommand({ cmd: "select_part", part: Number(fv.getAttribute("data-flow-voice")) + 1 });
                if (window.PhaseOS) window.PhaseOS.openApp("phaseengine");
            };
            var fp = flowBar.querySelector("[data-flow-phr]");
            if (fp) fp.onclick = function () { if (tabsCtrl) tabsCtrl.selectPhraseById(fp.getAttribute("data-flow-phr")); switchTab("phrases"); };
            flowBar.querySelectorAll("[data-flow-bus]").forEach(function (fb) {
                fb.onclick = function () { switchTab("buses"); };
            });
            var fo = flowBar.querySelector("#tr-flow-ovr");
            if (fo) fo.onclick = function () { toggleNoteInspector(true); };
        }

        // ==================== Per-Note Bus / Phrase / Param Inspector Popover ====================
        function renderNoteInspector() {
            var s = E.getSnapshot();
            var song = s.song;
            var pat = currentPat();
            if (!pat || !pat.data[curRow]) return;
            var cell = pat.data[curRow][curCh];
            if (!cell) return;
            var flow = E.getSignalFlowForCell ? E.getSignalFlowForCell(curCh, curRow, s.pattern) : null;
            var defBusName = (flow && flow.inst) ? ("B" + (flow.inst.defaultBus | 0) + ": " + ((song.buses[flow.inst.defaultBus | 0] && song.buses[flow.inst.defaultBus | 0].name) || "MASTER")) : "B0: MASTER";

            var busOpts = '<option value="">Inherit (' + esc(defBusName) + ')</option>' + (song.buses || F.BUS_PALETTE).map(function (b, idx) {
                return '<option value="' + idx + '"' + (cell.b === idx ? ' selected' : '') + '>B' + idx + ': ' + esc(b.name) + '</option>';
            }).join("");

            var phrOpts = '<option value="">Inherit Instrument Default</option>' +
                '<option value="0"' + (cell.p === 0 ? ' selected' : '') + '>✕ Suppress Phrase (Dry Note)</option>' +
                (song.phrases || []).map(function (p) {
                    return '<option value="' + esc(p.id) + '"' + (cell.p === p.id ? ' selected' : '') + '>' + (p.kind === "melodic" ? "P" : "M") + ' · ' + esc(p.name) + ' (' + esc(p.target) + ')</option>';
                }).join("");

            var ov = cell.ov || {};
            notePop.innerHTML =
                '<div class="pos-tr-pop-hdr">' +
                    '<span style="color:#ffb443;font-weight:700;">ROW ' + hex2(curRow) + ' · CH' + String(curCh + 1).padStart(2, "0") + ' · ' + F.midiToTrackerNote(cell.n) + '</span>' +
                    '<span style="display:flex;gap:3px;">' +
                        '<button class="pos-btn-sm" id="np-clr" title="Clear Per-Note Overrides">Clear</button>' +
                        '<button class="pos-btn-sm is-danger" id="np-close">×</button>' +
                    '</span>' +
                '</div>' +
                '<div class="pos-tr-pop-row"><span style="color:#5cd6ff;width:72px;">Audio Bus</span><select class="pos-hw-inp" id="np-bus">' + busOpts + '</select></div>' +
                '<div class="pos-tr-pop-row"><span style="color:#b892ff;width:72px;">Phrase</span><select class="pos-hw-inp" id="np-phr">' + phrOpts + '</select></div>' +
                '<div style="border-top:1px solid #26313d;padding-top:4px;font-size:9.5px;color:#8aa4b8;">Per-Note Synth Parameter Overrides (leave empty = inherit)</div>' +
                '<div class="pos-tr-pop-row"><span style="width:72px;">FM Fdbk</span><input class="pos-hw-inp pos-mono-tab" id="np-fb" type="number" min="0" max="255" placeholder="0..255" value="' + (ov.fb !== undefined ? ov.fb : "") + '"></div>' +
                '<div class="pos-tr-pop-row"><span style="width:72px;">Cutoff</span><input class="pos-hw-inp pos-mono-tab" id="np-cut" type="number" min="0" max="255" placeholder="0..255" value="' + (ov.cutoff !== undefined ? ov.cutoff : "") + '"></div>' +
                '<div class="pos-tr-pop-row"><span style="width:72px;">WT Morph</span><input class="pos-hw-inp pos-mono-tab" id="np-mrph" type="number" min="0" max="255" placeholder="0..255" value="' + (ov.morph !== undefined ? ov.morph : "") + '"></div>' +
                '<div class="pos-tr-pop-row"><span style="width:72px;">Duty/PD</span><input class="pos-hw-inp pos-mono-tab" id="np-duty" type="number" min="0" max="255" placeholder="0..255" value="' + (ov.duty !== undefined ? ov.duty : "") + '"></div>';

            notePop.querySelector("#np-close").onclick = function () { toggleNoteInspector(false); };
            notePop.querySelector("#np-clr").onclick = function () {
                E.pushUndo();
                cell.b = null; cell.p = null; cell.ov = null;
                renderNoteInspector(); updateSignalFlowBar(); drawGrid();
            };
            notePop.querySelector("#np-bus").onchange = function (ev) {
                E.pushUndo();
                cell.b = ev.target.value === "" ? null : parseInt(ev.target.value, 10);
                updateSignalFlowBar(); drawGrid();
            };
            notePop.querySelector("#np-phr").onchange = function (ev) {
                E.pushUndo();
                cell.p = ev.target.value === "" ? null : (ev.target.value === "0" ? 0 : ev.target.value);
                updateSignalFlowBar(); drawGrid();
            };
            var bindOv = function (selId, key) {
                var inp = notePop.querySelector(selId);
                if (!inp) return;
                inp.onchange = function () {
                    E.pushUndo();
                    if (inp.value === "") {
                        if (cell.ov) { delete cell.ov[key]; if (!Object.keys(cell.ov).length) cell.ov = null; }
                    } else {
                        if (!cell.ov) cell.ov = {};
                        cell.ov[key] = Math.max(0, Math.min(255, parseInt(inp.value, 10) || 0));
                    }
                    updateSignalFlowBar(); drawGrid();
                };
            };
            bindOv("#np-fb", "fb");
            bindOv("#np-cut", "cutoff");
            bindOv("#np-mrph", "morph");
            bindOv("#np-duty", "duty");
        }

        function toggleNoteInspector(force) {
            notePopOpen = (force !== undefined) ? !!force : !notePopOpen;
            notePop.classList.toggle("is-open", notePopOpen);
            if (notePopOpen) renderNoteInspector();
            else shell.focus();
        }
        body.querySelector("#tr-note-insp-btn").onclick = function () { toggleNoteInspector(); };

        function scrollActiveOrderIntoView(ordIdx) {
            var pill = ordersEl.querySelector('[data-ord-jump="' + ordIdx + '"]');
            if (!pill) return;
            var left = pill.offsetLeft, right = left + pill.offsetWidth;
            var viewL = ordersEl.scrollLeft, viewR = viewL + ordersEl.clientWidth;
            if (left < viewL + 8) ordersEl.scrollLeft = Math.max(0, left - 8);
            else if (right > viewR - 8) ordersEl.scrollLeft = right - ordersEl.clientWidth + 8;
        }

        function populateDemos() {
            var s = E.getSnapshot();
            demoSel.innerHTML = '<option value="">Demos ▾</option>' +
                s.playlist.map(function (it, i) {
                    return '<option value="' + i + '">' + esc(it.title) + ' [' + esc(it.format) + ']</option>';
                }).join("");
        }

        function clampCursorAndScroll() {
            computeChannelLayout();
            var s = E.getSnapshot();
            var pat = currentPat();
            var maxCh = Math.max(1, (s.song && s.song.channels) || 8);
            var maxRows = Math.max(1, (pat && pat.rows) || 64);
            curCh = Math.max(0, Math.min(maxCh - 1, curCh));
            curRow = Math.max(0, Math.min(maxRows - 1, curRow));
            var fxCols = Math.max(1, Math.min(4, (s.song.channelCfg[curCh] && s.song.channelCfg[curCh].fxCols) || 1));
            var maxCol = 4 + fxCols * 3;
            curCol = Math.max(0, Math.min(maxCol, curCol));
            pendingZFx = false;
            var h = gridWrap.clientHeight || 320;
            var w = gridWrap.clientWidth || 720;
            var maxY = Math.max(0, maxRows * ROW_H - h + 32);
            var maxX = Math.max(0, totalGridW - (w - ROW_NUM_W) + 16);
            scrollY = Math.max(0, Math.min(maxY, scrollY));
            scrollX = Math.max(0, Math.min(maxX, scrollX));
            chStrip.style.transform = "translate3d(" + (-scrollX) + "px, 0, 0)";
        }

        function updateScrollbars() {
            var pat = currentPat();
            var h = Math.max(1, gridWrap.clientHeight - 10);
            var w = Math.max(1, gridWrap.clientWidth - ROW_NUM_W - 10);
            var totalH = Math.max(h, ((pat && pat.rows) || 64) * ROW_H + 16);
            var totalW = Math.max(w, totalGridW + 8);
            var maxY = Math.max(0, totalH - h);
            var maxX = Math.max(0, totalW - w);
            if (maxY > 4) {
                sbV.style.display = "block";
                var vh = Math.max(22, (h / totalH) * h);
                var vt = (scrollY / maxY) * (h - vh);
                sbVThumb.style.height = Math.round(vh) + "px";
                sbVThumb.style.transform = "translateY(" + Math.round(vt) + "px)";
            } else sbV.style.display = "none";
            if (maxX > 4) {
                sbH.style.display = "block";
                var trackW = Math.max(1, sbH.clientWidth || w);
                var hw = Math.max(26, (w / totalW) * trackW);
                var hl = (scrollX / maxX) * (trackW - hw);
                sbHThumb.style.width = Math.round(hw) + "px";
                sbHThumb.style.transform = "translateX(" + Math.round(hl) + "px)";
            } else sbH.style.display = "none";
        }

        var dragSb = null;
        sbV.addEventListener("pointerdown", function (ev) { ev.stopPropagation(); dragSb = { axis: "v", startY: ev.clientY, startScroll: scrollY }; sbV.setPointerCapture(ev.pointerId); });
        sbV.addEventListener("pointermove", function (ev) {
            if (!dragSb || dragSb.axis !== "v") return;
            var pat = currentPat(), h = Math.max(1, gridWrap.clientHeight - 10), totalH = ((pat && pat.rows) || 64) * ROW_H + 16;
            scrollY = Math.max(0, Math.min(Math.max(1, totalH - h), dragSb.startScroll + (ev.clientY - dragSb.startY) * (totalH / h)));
            drawGrid();
        });
        sbV.addEventListener("pointerup", function () { dragSb = null; });
        sbH.addEventListener("pointerdown", function (ev) { ev.stopPropagation(); dragSb = { axis: "h", startX: ev.clientX, startScroll: scrollX }; sbH.setPointerCapture(ev.pointerId); });
        sbH.addEventListener("pointermove", function (ev) {
            if (!dragSb || dragSb.axis !== "h") return;
            var w = Math.max(1, gridWrap.clientWidth - ROW_NUM_W - 10), totalW = totalGridW + 8;
            scrollX = Math.max(0, Math.min(Math.max(1, totalW - w), dragSb.startScroll + (ev.clientX - dragSb.startX) * (totalW / w)));
            chStrip.style.transform = "translate3d(" + (-scrollX) + "px, 0, 0)";
            drawGrid();
        });
        sbH.addEventListener("pointerup", function () { dragSb = null; });

        function renderOrdersAndInsts() {
            computeChannelLayout();
            var s = E.getSnapshot();
            var song = s.song;
            bpmInp.value = String(Math.round(s.bpm));
            spdInp.value = String(s.speed);
            ordersEl.innerHTML = song.orders.map(function (ordEntry, oi) {
                var patIdx = (ordEntry && typeof ordEntry === "object") ? ordEntry.pat : ordEntry;
                var cls = "pos-ord-pill" + (oi === s.order ? " is-active" : "");
                return '<button class="' + cls + '" data-ord-jump="' + oi + '">' + hex2(oi) + ':P' + hex2(patIdx) + '</button>';
            }).join("");
            ordersEl.querySelectorAll("[data-ord-jump]").forEach(function (b) {
                b.onclick = function () {
                    if (ordersEl._suppressClickUntil && performance.now() < ordersEl._suppressClickUntil) return;
                    cursorMovedWhilePaused = false;
                    curRow = 0;
                    E.seekOrderRow(Number(b.getAttribute("data-ord-jump")), 0);
                    renderOrdersAndInsts();
                };
            });
            lastActiveOrd = s.order;
            scrollActiveOrderIntoView(s.order);

            instSel.innerHTML = (song.instruments || []).slice(0, 32).map(function (inst, idx) {
                return '<option value="' + (idx + 1) + '"' + (curInst === idx + 1 ? " selected" : "") + '>I' + String(idx + 1).padStart(2, "0") + ': ' + esc(inst.name) + '</option>';
            }).join("");

            // Upgraded Channel Header Strip: Bus color rail, B# Bus override cycle, M/S, & Dynamic FX Column Stepper (-/+)!
            var chHtml = '<div class="pos-tr-ch-corner">ROW</div>';
            for (var c = 0; c < song.channels; c++) {
                var cfg = song.channelCfg[c] || { name: "CH" + (c + 1), part: c % 16, fxCols: 1, defaultInst: c + 1 };
                var fxCols = Math.max(1, Math.min(4, cfg.fxCols || 1));
                var defInst = song.instruments[(cfg.defaultInst || (c + 1)) - 1];
                var effBus = (cfg.busOverride !== null && cfg.busOverride !== undefined) ? cfg.busOverride : (defInst ? (defInst.defaultBus | 0) : 0);
                var busObj = (song.buses && song.buses[effBus]) || F.BUS_PALETTE[effBus] || F.BUS_PALETTE[0];
                chHtml +=
                    '<div class="pos-tr-ch-hdr" style="width:' + chWidth[c] + 'px;position:relative;padding-top:5px;">' +
                      '<div class="pos-tr-ch-busbar" style="background:' + busObj.color + ';"></div>' +
                      '<div class="pos-tr-ch-top">' +
                        '<span class="pos-tr-ch-lbl">' + esc(cfg.name || ("CH" + (c + 1))) + '</span>' +
                        '<button class="pos-tr-bus-chip" style="border-color:' + busObj.color + ';color:' + busObj.color + ';" data-tr-bus="' + c + '" title="Bus ' + effBus + ' (' + esc(busObj.name) + ') — click to cycle track bus">B' + effBus + '</button>' +
                        '<button class="pos-micro-btn' + (s.chMuted[c] ? " is-red" : "") + '" data-tr-m="' + c + '">M</button>' +
                        '<button class="pos-micro-btn' + (s.chSoloed[c] ? " is-amber" : "") + '" data-tr-s="' + c + '">S</button>' +
                      '</div>' +
                      '<div class="pos-tr-ch-r2">' +
                        '<span class="pos-tr-fx-step" title="Dynamic FX Columns (1..4)">' +
                          '<button data-tr-fxdec="' + c + '">-</button>FX' + fxCols + '<button data-tr-fxinc="' + c + '">+</button>' +
                        '</span>' +
                        '<div class="pos-tr-vu-bar" style="flex:1;"><div class="pos-tr-vu-fill" data-tr-vu="' + c + '"></div></div>' +
                      '</div>' +
                    '</div>';
            }
            chStrip.innerHTML = chHtml;
            vuFillEls = [];
            chStrip.querySelectorAll("[data-tr-vu]").forEach(function (bar) {
                vuFillEls[Number(bar.getAttribute("data-tr-vu"))] = bar;
            });
            chStrip.querySelectorAll("[data-tr-m]").forEach(function (b) {
                b.onclick = function () { E.toggleChannelMute(Number(b.getAttribute("data-tr-m"))); renderOrdersAndInsts(); };
            });
            chStrip.querySelectorAll("[data-tr-s]").forEach(function (b) {
                b.onclick = function () { E.toggleChannelSolo(Number(b.getAttribute("data-tr-s"))); renderOrdersAndInsts(); };
            });
            chStrip.querySelectorAll("[data-tr-bus]").forEach(function (b) {
                b.onclick = function () {
                    var ci = Number(b.getAttribute("data-tr-bus"));
                    var cfg2 = song.channelCfg[ci];
                    if (!cfg2) return;
                    if (cfg2.busOverride === null || cfg2.busOverride === undefined) cfg2.busOverride = 0;
                    else if (cfg2.busOverride >= 7) cfg2.busOverride = null;
                    else cfg2.busOverride++;
                    renderOrdersAndInsts(); updateSignalFlowBar(); drawGrid();
                };
            });
            chStrip.querySelectorAll("[data-tr-fxinc]").forEach(function (b) {
                b.onclick = function () {
                    var ci = Number(b.getAttribute("data-tr-fxinc"));
                    if (song.channelCfg[ci]) {
                        song.channelCfg[ci].fxCols = Math.min(4, (song.channelCfg[ci].fxCols || 1) + 1);
                        clampCursorAndScroll(); renderOrdersAndInsts(); drawGrid();
                    }
                };
            });
            chStrip.querySelectorAll("[data-tr-fxdec]").forEach(function (b) {
                b.onclick = function () {
                    var ci = Number(b.getAttribute("data-tr-fxdec"));
                    if (song.channelCfg[ci]) {
                        song.channelCfg[ci].fxCols = Math.max(1, (song.channelCfg[ci].fxCols || 1) - 1);
                        clampCursorAndScroll(); renderOrdersAndInsts(); drawGrid();
                    }
                };
            });
        }

        function ensureCursorVisible() {
            var h = gridWrap.clientHeight || 320;
            var w = gridWrap.clientWidth || 700;
            var cy = curRow * ROW_H;
            if (cy < scrollY + ROW_H * 2) scrollY = Math.max(0, cy - ROW_H * 2);
            if (cy > scrollY + h - ROW_H * 3) scrollY = Math.max(0, cy - h + ROW_H * 3);
            var cx = chOffsetX[curCh] || 0;
            var cw = chWidth[curCh] || 122;
            if (cx < scrollX) scrollX = cx;
            if (cx + cw > scrollX + w - ROW_NUM_W - 10) scrollX = Math.max(0, cx + cw - (w - ROW_NUM_W - 10));
            chStrip.style.transform = "translate3d(" + (-scrollX) + "px, 0, 0)";
        }

        function drawGrid() {
            if (activeTab !== "patterns") return;
            var w = gridWrap.clientWidth || 720;
            var h = gridWrap.clientHeight || 320;
            var dpr = Math.min(2, window.devicePixelRatio || 1);
            if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
                cv.width = Math.round(w * dpr);
                cv.height = Math.round(h * dpr);
                cv.style.width = w + "px";
                cv.style.height = h + "px";
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = "#121518";
            ctx.fillRect(0, 0, w, h);

            var s = E.getSnapshot();
            var pat = currentPat();
            if (!pat) return;
            var nCh = s.song.channels || 8;
            if (chWidth.length !== nCh) computeChannelLayout();
            var rows = pat.rows || 64;

            if (s.playing && followPlay) {
                var targetY = Math.max(0, s.row * ROW_H - Math.floor(h * 0.42));
                scrollY = Math.min(Math.max(0, rows * ROW_H - h + 24), targetY);
            }

            var firstRow = Math.max(0, Math.floor(scrollY / ROW_H));
            var visRows = Math.ceil(h / ROW_H) + 2;
            var lastRow = Math.min(rows - 1, firstRow + visRows);

            ctx.font = '11.5px "JetBrains Mono", Consolas, monospace';
            ctx.textBaseline = "middle";

            for (var r = firstRow; r <= lastRow; r++) {
                var y = r * ROW_H - scrollY;
                var isPlayRow = s.playing && r === s.row;
                var isCurRow = r === curRow;
                if (isPlayRow) ctx.fillStyle = editMode ? "rgba(255,107,114,0.16)" : "rgba(92,214,255,0.17)";
                else if (r % 16 === 0) ctx.fillStyle = "#20231e";
                else if (r % 4 === 0) ctx.fillStyle = "#192028";
                else ctx.fillStyle = "#13171b";
                ctx.fillRect(0, y, w, ROW_H);

                if (r % 16 === 0) { ctx.fillStyle = "rgba(255,180,67,0.22)"; ctx.fillRect(0, y, w, 1); }
                if (isPlayRow) {
                    ctx.fillStyle = editMode ? "#ff6b72" : "#5cd6ff";
                    ctx.fillRect(0, y, w, 1); ctx.fillRect(0, y + ROW_H - 1, w, 1);
                }

                ctx.fillStyle = (r % 4 === 0) ? "#8fa7bc" : "#516170";
                ctx.fillText(hex2(r), 10, y + ROW_H * 0.52);

                var rowData = pat.data[r] || [];
                for (var c = 0; c < nCh; c++) {
                    var cw = chWidth[c];
                    var x = ROW_NUM_W + chOffsetX[c] - scrollX;
                    if (x + cw < ROW_NUM_W || x > w) continue;
                    var chCfg = s.song.channelCfg[c] || { fxCols: 1, defaultInst: c + 1 };
                    var fxCols = Math.max(1, Math.min(4, chCfg.fxCols || 1));

                    if (selStart && selEnd) {
                        var r0 = Math.min(selStart.r, selEnd.r), r1 = Math.max(selStart.r, selEnd.r);
                        var c0 = Math.min(selStart.c, selEnd.c), c1 = Math.max(selStart.c, selEnd.c);
                        if (r >= r0 && r <= r1 && c >= c0 && c <= c1) {
                            ctx.fillStyle = "rgba(92,214,255,0.18)";
                            ctx.fillRect(x + 1, y, cw - 2, ROW_H);
                        }
                    }

                    ctx.fillStyle = "#222a32";
                    ctx.fillRect(x, y, 1, ROW_H);

                    var cell = rowData[c] || F.createEmptyCell();
                    var nStr = F.midiToTrackerNote(cell.n);
                    var iStr = cell.i ? hex2(cell.i) : "..";
                    var vStr = cell.v >= 0 ? hex2(cell.v) : "..";
                    var ty = y + ROW_H * 0.52;

                    // Active edit cursor highlight
                    if (isCurRow && c === curCh) {
                        var colX = 4, colW = 24;
                        if (curCol === 0) { colX = 4; colW = 24; }
                        else if (curCol === 1) { colX = 31; colW = 8; }
                        else if (curCol === 2) { colX = 38; colW = 8; }
                        else if (curCol === 3) { colX = 50; colW = 8; }
                        else if (curCol === 4) { colX = 57; colW = 8; }
                        else {
                            var fk = Math.floor((curCol - 5) / 3);
                            var fSub = (curCol - 5) % 3;
                            var fxObjC = F.getCellFx(cell, fk);
                            var isZ = fxObjC.c >= 0x51 && fxObjC.c <= 0x5D;
                            var fxBaseX = BASE_CH_W + fk * FX_COL_W;
                            colX = fxBaseX + (fSub === 0 ? 0 : (fSub === 1 ? (isZ ? 14 : 8) : (isZ ? 21 : 15)));
                            colW = (fSub === 0 && isZ) ? 14 : 8;
                        }
                        ctx.fillStyle = editMode ? "#ffb443" : "#5cd6ff";
                        ctx.fillRect(x + colX - 1, y + 1, colW, ROW_H - 2);
                    }

                    // Note
                    ctx.fillStyle = (isCurRow && c === curCh && curCol === 0) ? "#111417"
                        : (cell.n === -1 || cell.n === -2 ? "#ff6b72" : (cell.n !== null ? "#e6eef5" : "#3a4652"));
                    ctx.fillText(nStr, x + 4, ty);

                    // Inst
                    ctx.fillStyle = (isCurRow && c === curCh && (curCol === 1 || curCol === 2)) ? "#111417"
                        : (cell.i ? "#ffb443" : "#333f4a");
                    ctx.fillText(iStr, x + 31, ty);

                    // Vol
                    ctx.fillStyle = (isCurRow && c === curCh && (curCol === 3 || curCol === 4)) ? "#111417"
                        : (cell.v >= 0 ? "#64e8a4" : "#333f4a");
                    ctx.fillText(vStr, x + 50, ty);

                    // Bus Color Pip + Per-Note Phrase/Param Override Glyph (between Vol and FX1)
                    var hasBusOvr = cell.b !== null && cell.b !== undefined;
                    var hasPhrOvr = cell.p !== null && cell.p !== undefined;
                    var hasParamOvr = !!(cell.ov && Object.keys(cell.ov).length);
                    if (cell.n !== null && cell.n >= 0 || hasBusOvr || hasPhrOvr || hasParamOvr) {
                        var instObj = s.song.instruments[(cell.i || chCfg.defaultInst || (c + 1)) - 1];
                        var bIdx = hasBusOvr ? cell.b : ((chCfg.busOverride !== null && chCfg.busOverride !== undefined) ? chCfg.busOverride : (instObj ? (instObj.defaultBus | 0) : 0));
                        var bCol = (F.BUS_PALETTE[bIdx] || F.BUS_PALETTE[0]).color;
                        ctx.fillStyle = bCol;
                        ctx.globalAlpha = hasBusOvr ? 1.0 : 0.45;
                        ctx.fillRect(x + 68, y + 4, 3, ROW_H - 8);
                        ctx.globalAlpha = 1.0;
                        if (hasPhrOvr || hasParamOvr) {
                            ctx.fillStyle = hasPhrOvr ? "#c49bff" : "#ffb443";
                            ctx.fillText("♦", x + 73, ty);
                        } else if (hasBusOvr) {
                            ctx.fillStyle = bCol;
                            ctx.fillText(String(bIdx), x + 73, ty);
                        }
                    }

                    // Dynamic FX Columns (1..4)
                    for (var fk2 = 0; fk2 < fxCols; fk2++) {
                        var fxObj = F.getCellFx(cell, fk2);
                        var fxStr = fmtFx(fxObj.c, fxObj.v);
                        var isPhaseFx = (fxObj.c >= 0x51 && fxObj.c <= 0x64);
                        var fxStartCol = 5 + fk2 * 3;
                        var curInFx = (isCurRow && c === curCh && curCol >= fxStartCol && curCol < fxStartCol + 3);
                        ctx.fillStyle = curInFx ? "#111417" : (isPhaseFx ? "#b892ff" : ((fxObj.c || fxObj.v) ? "#5cd6ff" : "#333f4a"));
                        ctx.fillText(fxStr, x + BASE_CH_W + fk2 * FX_COL_W, ty);
                    }
                }
            }
            ctx.fillStyle = "#2f3a45";
            ctx.fillRect(ROW_NUM_W - 1, 0, 1, h);
            updateScrollbars();

            var colLabel = curCol < 5 ? ["Note", "InstHi", "InstLo", "VolHi", "VolLo"][curCol]
                : ("FX" + (Math.floor((curCol - 5) / 3) + 1) + ["Cmd", "Hi", "Lo"][(curCol - 5) % 3]);
            cursorInfo.textContent = "ORD " + hex2(s.order) + " · PAT " + hex2(s.pattern) +
                " · ROW " + hex2(curRow) + " · CH" + String(curCh + 1).padStart(2, "0") + " · " +
                (pendingZFx ? "Z? (5-D)" : colLabel);
        }

        // Mouse click, right-click note inspector, & wheel on pattern canvas
        cv.addEventListener("pointerdown", function (ev) {
            shell.focus();
            pendingZFx = false;
            var rect = cv.getBoundingClientRect();
            var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
            var pat = currentPat(), s = E.getSnapshot();
            curRow = Math.max(0, Math.min((pat ? pat.rows : 64) - 1, Math.floor((my + scrollY) / ROW_H)));
            if (mx > ROW_NUM_W) {
                var relX = mx - ROW_NUM_W + scrollX;
                for (var c = 0; c < s.song.channels; c++) {
                    if (relX >= chOffsetX[c] && relX < chOffsetX[c] + chWidth[c]) {
                        curCh = c;
                        var inCh = relX - chOffsetX[c];
                        if (inCh < 29) curCol = 0;
                        else if (inCh < 48) curCol = 1;
                        else if (inCh < 67) curCol = 3;
                        else if (inCh < BASE_CH_W) { toggleNoteInspector(true); break; }
                        else {
                            var fk = Math.floor((inCh - BASE_CH_W) / FX_COL_W);
                            var maxFk = Math.max(0, ((s.song.channelCfg[c] && s.song.channelCfg[c].fxCols) || 1) - 1);
                            curCol = 5 + Math.min(maxFk, fk) * 3;
                        }
                        break;
                    }
                }
            }
            if (!ev.shiftKey) { selStart = { r: curRow, c: curCh }; selEnd = { r: curRow, c: curCh }; }
            else selEnd = { r: curRow, c: curCh };
            if (!s.playing) cursorMovedWhilePaused = true;
            updateSignalFlowBar();
            if (notePopOpen) renderNoteInspector();
            drawGrid();
        });
        cv.addEventListener("contextmenu", function (ev) {
            ev.preventDefault();
            toggleNoteInspector(true);
        });

        gridWrap.addEventListener("wheel", function (ev) {
            ev.preventDefault();
            var pat = currentPat();
            var maxY = Math.max(0, (pat ? pat.rows : 64) * ROW_H - gridWrap.clientHeight + 36);
            var maxX = Math.max(0, totalGridW - (gridWrap.clientWidth - ROW_NUM_W) + 20);
            if (ev.shiftKey) scrollX = Math.max(0, Math.min(maxX, scrollX + ev.deltaY));
            else scrollY = Math.max(0, Math.min(maxY, scrollY + ev.deltaY * 0.6));
            chStrip.style.transform = "translate3d(" + (-scrollX) + "px, 0, 0)";
            drawGrid();
        }, { passive: false });

        function startTrackerPlayback(patternOnly) {
            var s = E.getSnapshot();
            if (patternOnly && s.mode !== "tracker") E.convertCurrentToTracker();
            if (cursorMovedWhilePaused) {
                cursorMovedWhilePaused = false;
                var s2 = E.getSnapshot();
                E.seekOrderRow(s2.order, curRow);
            }
            E.play(!!patternOnly);
        }

        // ModPlug / OpenMPT + PhaseTracker 2.0 Keyboard Workflow
        shell.addEventListener("keydown", function (ev) {
            if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "SELECT" || ev.target.tagName === "TEXTAREA")) return;
            ev.stopPropagation();

            // Global Alt+1..6 Tab Switching
            if (ev.altKey && ev.code >= "Digit1" && ev.code <= "Digit6") {
                ev.preventDefault();
                var tabIds = ["patterns", "instruments", "phrases", "samples", "buses", "replayer"];
                switchTab(tabIds[parseInt(ev.code.slice(5), 10) - 1]);
                return;
            }
            if (ev.code === "Escape" && notePopOpen) { ev.preventDefault(); toggleNoteInspector(false); return; }

            var s = E.getSnapshot();
            if (ev.code === "F5") { ev.preventDefault(); startTrackerPlayback(false); return; }
            if (ev.code === "F6") { ev.preventDefault(); startTrackerPlayback(true); return; }
            if (ev.code === "F8") { ev.preventDefault(); cursorMovedWhilePaused = false; E.stop(); return; }
            if (ev.code === "Space" && activeTab === "patterns") {
                ev.preventDefault();
                if (ev.repeat) return;
                if (s.playing) E.pause(); else startTrackerPlayback(false);
                return;
            }
            if (activeTab !== "patterns") return;

            var pat = currentPat();
            if (!pat) return;
            var rows = pat.rows || 64;
            var nCh = s.song.channels || 8;
            curRow = Math.max(0, Math.min(rows - 1, curRow));
            curCh = Math.max(0, Math.min(nCh - 1, curCh));
            var chCfg = s.song.channelCfg[curCh] || { fxCols: 1 };
            var maxCol = 4 + Math.max(1, Math.min(4, chCfg.fxCols || 1)) * 3;
            var cell = pat.data[curRow][curCh];

            if (ev.code === "Enter") { ev.preventDefault(); toggleNoteInspector(); return; }
            if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyE") { ev.preventDefault(); editMode = !editMode; editBtn.classList.toggle("is-coral", editMode); drawGrid(); return; }
            if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyZ") { ev.preventDefault(); E.undo(); clampCursorAndScroll(); renderOrdersAndInsts(); updateSignalFlowBar(); drawGrid(); return; }
            if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyY") { ev.preventDefault(); E.redo(); clampCursorAndScroll(); renderOrdersAndInsts(); updateSignalFlowBar(); drawGrid(); return; }
            if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyC") { ev.preventDefault(); copySelection(); return; }
            if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyV") { ev.preventDefault(); pasteSelection(); return; }
            if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyI") { ev.preventDefault(); interpolateSelection(); return; }
            if (ev.altKey && ev.code === "KeyQ") { ev.preventDefault(); transposeSelection(ev.shiftKey ? 12 : 1); return; }
            if (ev.altKey && ev.code === "KeyA") { ev.preventDefault(); transposeSelection(ev.shiftKey ? -12 : -1); return; }

            var moveCur = function () {
                if (!s.playing) cursorMovedWhilePaused = true;
                ensureCursorVisible(); updateSignalFlowBar();
                if (notePopOpen) renderNoteInspector();
                drawGrid();
            };
            if (ev.code === "ArrowDown") { ev.preventDefault(); pendingZFx = false; curRow = (curRow + 1) % rows; if (ev.shiftKey) selEnd = { r: curRow, c: curCh }; moveCur(); return; }
            if (ev.code === "ArrowUp") { ev.preventDefault(); pendingZFx = false; curRow = (curRow - 1 + rows) % rows; if (ev.shiftKey) selEnd = { r: curRow, c: curCh }; moveCur(); return; }
            if (ev.code === "PageDown") { ev.preventDefault(); pendingZFx = false; curRow = Math.min(rows - 1, curRow + 16); moveCur(); return; }
            if (ev.code === "PageUp") { ev.preventDefault(); pendingZFx = false; curRow = Math.max(0, curRow - 16); moveCur(); return; }
            if (ev.code === "Home") { ev.preventDefault(); pendingZFx = false; curRow = 0; moveCur(); return; }
            if (ev.code === "End") { ev.preventDefault(); pendingZFx = false; curRow = rows - 1; moveCur(); return; }
            if (ev.code === "Tab") { ev.preventDefault(); pendingZFx = false; curCh = (curCh + (ev.shiftKey ? -1 : 1) + nCh) % nCh; curCol = 0; moveCur(); return; }
            if (ev.code === "ArrowRight") { ev.preventDefault(); pendingZFx = false; curCol++; if (curCol > maxCol) { curCol = 0; curCh = (curCh + 1) % nCh; } moveCur(); return; }
            if (ev.code === "ArrowLeft") {
                ev.preventDefault(); pendingZFx = false; curCol--;
                if (curCol < 0) {
                    curCh = (curCh - 1 + nCh) % nCh;
                    var prevFx = Math.max(1, Math.min(4, (s.song.channelCfg[curCh] && s.song.channelCfg[curCh].fxCols) || 1));
                    curCol = 4 + prevFx * 3;
                }
                moveCur(); return;
            }

            if (!editMode) return;

            if (ev.code === "Delete" || ev.code === "Backspace") {
                ev.preventDefault(); pendingZFx = false; E.pushUndo();
                if (curCol === 0) { cell.n = null; cell.i = 0; }
                else if (curCol <= 2) cell.i = 0;
                else if (curCol <= 4) cell.v = -1;
                else {
                    var delFk = Math.floor((curCol - 5) / 3);
                    F.setCellFx(cell, delFk, 0, 0);
                }
                curRow = (curRow + editStep) % rows;
                moveCur(); return;
            }

            if (curCol === 0) {
                if (ev.code === "Digit1" || ev.code === "CapsLock") {
                    ev.preventDefault(); if (ev.repeat) return; E.pushUndo(); cell.n = -1; curRow = (curRow + editStep) % rows; moveCur(); return;
                }
                if (ev.code === "Backquote") {
                    ev.preventDefault(); if (ev.repeat) return; E.pushUndo(); cell.n = -2; curRow = (curRow + editStep) % rows; moveCur(); return;
                }
                if (QWERTY_PIANO[ev.code] !== undefined && !ev.ctrlKey && !ev.altKey) {
                    ev.preventDefault();
                    if (ev.repeat) return;
                    var midi = Math.max(12, Math.min(108, (octave + 1) * 12 + QWERTY_PIANO[ev.code]));
                    E.pushUndo();
                    cell.n = midi;
                    cell.i = curInst;
                    if (cell.v < 0) cell.v = 60;
                    if (s.mode === "openmpt") {
                        E.auditionOpenMptInst(Math.max(0, curInst - 1), midi);
                    } else if (E.auditionInstrument) {
                        var h = E.auditionInstrument(curInst, midi, 112, cell.p || null);
                        if (h) setTimeout(function () { h.stop(); }, 280);
                    }
                    curRow = (curRow + editStep) % rows;
                    moveCur(); return;
                }
            } else {
                var chKey = ev.key.toUpperCase();
                var hexVal = parseInt(chKey, 16);
                if (curCol >= 5) {
                    var fkEdit = Math.floor((curCol - 5) / 3);
                    var fSubEdit = (curCol - 5) % 3;
                    var fxCur = F.getCellFx(cell, fkEdit);
                    if (fSubEdit === 0 && pendingZFx) {
                        ev.preventDefault(); pendingZFx = false;
                        if (!isNaN(hexVal) && hexVal >= 1 && hexVal <= 13) {
                            E.pushUndo(); F.setCellFx(cell, fkEdit, 0x50 + hexVal, fxCur.v); curCol++;
                        }
                        drawGrid(); return;
                    }
                    if (fSubEdit === 0 && /^[0-9A-Z]$/.test(chKey)) {
                        ev.preventDefault();
                        if (chKey === "Z") { pendingZFx = true; drawGrid(); return; }
                        E.pushUndo();
                        var codeVal = chKey === "P" ? 0x60 : (chKey === "X" ? 0x63 : (chKey === "S" ? 0x64 : parseInt(chKey, 36)));
                        F.setCellFx(cell, fkEdit, codeVal, fxCur.v);
                        curCol++; drawGrid(); return;
                    }
                    if (!isNaN(hexVal) && hexVal >= 0 && hexVal <= 15 && fSubEdit > 0) {
                        ev.preventDefault(); E.pushUndo();
                        var nv = fSubEdit === 1 ? ((hexVal << 4) | (fxCur.v & 0x0F)) : ((fxCur.v & 0xF0) | hexVal);
                        F.setCellFx(cell, fkEdit, fxCur.c, nv);
                        if (fSubEdit === 2) curRow = (curRow + editStep) % rows; else curCol++;
                        moveCur(); return;
                    }
                } else if (!isNaN(hexVal) && hexVal >= 0 && hexVal <= 15) {
                    ev.preventDefault(); E.pushUndo();
                    if (curCol === 1) cell.i = (hexVal << 4) | (cell.i & 0x0F);
                    else if (curCol === 2) cell.i = (cell.i & 0xF0) | hexVal;
                    else if (curCol === 3) cell.v = Math.min(64, (hexVal << 4) | (Math.max(0, cell.v) & 0x0F));
                    else if (curCol === 4) cell.v = Math.min(64, (Math.max(0, cell.v) & 0xF0) | hexVal);
                    if (curCol === 2 || curCol === 4) curRow = (curRow + editStep) % rows; else curCol++;
                    moveCur();
                }
            }
        });
        shell.addEventListener("keyup", function (ev) {
            if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "SELECT" || ev.target.tagName === "TEXTAREA")) return;
            ev.stopPropagation();
        });

        function selBounds() {
            var r0 = selStart ? Math.min(selStart.r, selEnd.r) : curRow;
            var r1 = selStart ? Math.max(selStart.r, selEnd.r) : curRow;
            var c0 = selStart ? Math.min(selStart.c, selEnd.c) : curCh;
            var c1 = selStart ? Math.max(selStart.c, selEnd.c) : curCh;
            return { r0: r0, r1: r1, c0: c0, c1: c1 };
        }
        function copySelection() {
            var b = selBounds(), pat = currentPat();
            clipboard = [];
            for (var r = b.r0; r <= b.r1; r++) {
                var rowC = [];
                for (var c = b.c0; c <= b.c1; c++) rowC.push(JSON.parse(JSON.stringify(pat.data[r][c])));
                clipboard.push(rowC);
            }
            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Copied " + clipboard.length + " rows");
        }
        function pasteSelection() {
            if (!clipboard) return;
            var pat = currentPat(), s = E.getSnapshot();
            E.pushUndo();
            for (var r = 0; r < clipboard.length && (curRow + r) < pat.rows; r++) {
                for (var c = 0; c < clipboard[r].length && (curCh + c) < s.song.channels; c++) {
                    pat.data[curRow + r][curCh + c] = JSON.parse(JSON.stringify(clipboard[r][c]));
                }
            }
            updateSignalFlowBar(); drawGrid();
        }
        function transposeSelection(delta) {
            var b = selBounds(), pat = currentPat();
            E.pushUndo();
            for (var r = b.r0; r <= b.r1; r++) {
                for (var c = b.c0; c <= b.c1; c++) {
                    var cl = pat.data[r][c];
                    if (cl && cl.n !== null && cl.n >= 0) cl.n = Math.max(12, Math.min(108, cl.n + delta));
                }
            }
            drawGrid();
        }
        function interpolateSelection() {
            var b = selBounds(), pat = currentPat();
            if (b.r1 <= b.r0 + 1) return;
            E.pushUndo();
            for (var c = b.c0; c <= b.c1; c++) {
                var a = pat.data[b.r0][c], z = pat.data[b.r1][c];
                var span = b.r1 - b.r0;
                for (var r = b.r0 + 1; r < b.r1; r++) {
                    var t = (r - b.r0) / span;
                    if (a.v >= 0 && z.v >= 0) pat.data[r][c].v = Math.round(a.v + (z.v - a.v) * t);
                    if ((a.fx || a.fv) && a.fx === z.fx) F.setCellFx(pat.data[r][c], 0, a.fx, Math.round(a.fv + (z.fv - a.fv) * t));
                }
            }
            drawGrid();
            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Interpolated Vol / FX ramp!");
        }

        // Toolbar handlers
        playBtn.onclick = function () { var s = E.getSnapshot(); if (s.playing) E.pause(); else startTrackerPlayback(false); };
        body.querySelector("#tr-play-pat").onclick = function () { startTrackerPlayback(true); };
        body.querySelector("#tr-stop").onclick = function () { cursorMovedWhilePaused = false; E.stop(); };
        editBtn.onclick = function () { editMode = !editMode; editBtn.classList.toggle("is-coral", editMode); drawGrid(); };
        followBtn.onclick = function () { followPlay = !followPlay; followBtn.classList.toggle("is-on", followPlay); };
        bpmInp.onchange = function () { var v = parseInt(bpmInp.value, 10); if (!isNaN(v)) E.setEngineOption("bpm", Math.max(40, Math.min(255, v))); };
        spdInp.onchange = function () { var v = parseInt(spdInp.value, 10); if (!isNaN(v)) E.setEngineOption("speed", Math.max(1, Math.min(31, v))); };
        octInp.onchange = function () { var v = parseInt(octInp.value, 10); if (!isNaN(v)) octave = Math.max(1, Math.min(7, v)); };
        stepInp.onchange = function () { var v = parseInt(stepInp.value, 10); if (!isNaN(v)) editStep = Math.max(0, Math.min(16, v)); };
        body.querySelector("#tr-open").onclick = function () { fileInp.click(); };
        fileInp.onchange = function () {
            var f = fileInp.files && fileInp.files[0]; fileInp.value = "";
            if (!f) return;
            f.arrayBuffer().then(function (ab) {
                return E.addPlaylistFile(f.name, new Uint8Array(ab), true).then(function () {
                    clampCursorAndScroll(); renderOrdersAndInsts(); updateSignalFlowBar(); drawGrid();
                    if (activeTab !== "patterns" && tabsCtrl) tabsCtrl.renderTab(activeTab);
                });
            });
        };
        body.querySelector("#tr-undo").onclick = function () { E.undo(); clampCursorAndScroll(); renderOrdersAndInsts(); updateSignalFlowBar(); drawGrid(); };
        body.querySelector("#tr-redo").onclick = function () { E.redo(); clampCursorAndScroll(); renderOrdersAndInsts(); updateSignalFlowBar(); drawGrid(); };
        body.querySelector("#tr-interp").onclick = interpolateSelection;
        body.querySelector("#tr-trup").onclick = function () { transposeSelection(1); };
        body.querySelector("#tr-trdn").onclick = function () { transposeSelection(-1); };

        demoSel.onchange = function () {
            if (demoSel.value === "") return;
            E.loadPlaylistIndex(Number(demoSel.value), true).then(function () {
                clampCursorAndScroll(); renderOrdersAndInsts(); updateSignalFlowBar(); drawGrid();
                if (activeTab !== "patterns" && tabsCtrl) tabsCtrl.renderTab(activeTab);
            });
            demoSel.value = "";
        };

        body.querySelector("#tr-ord-add").onclick = function () {
            var s = E.getSnapshot(); E.pushUndo();
            var newIdx = s.song.patterns.length;
            s.song.patterns.push(F.createEmptyPattern(64, s.song.channels, "Pat " + hex2(newIdx)));
            s.song.orders.push(newIdx);
            E.seekOrderRow(s.song.orders.length - 1, 0);
            renderOrdersAndInsts(); drawGrid();
        };
        body.querySelector("#tr-ord-del").onclick = function () {
            var s = E.getSnapshot(); if (s.song.orders.length <= 1) return;
            E.pushUndo(); s.song.orders.splice(s.order, 1);
            E.seekOrderRow(Math.min(s.order, s.song.orders.length - 1), 0);
            renderOrdersAndInsts(); drawGrid();
        };
        body.querySelector("#tr-pat-clone").onclick = function () {
            var s = E.getSnapshot(); E.pushUndo();
            var clone = JSON.parse(JSON.stringify(currentPat()));
            var newIdx = s.song.patterns.length;
            s.song.patterns.push(clone);
            s.song.orders.splice(s.order + 1, 0, newIdx);
            E.seekOrderRow(s.order + 1, 0);
            renderOrdersAndInsts(); drawGrid();
        };

        instSel.onchange = function () { curInst = Number(instSel.value) || 1; };

        body.querySelector("#tr-export").onchange = function (ev) {
            var fmt = ev.target.value; ev.target.value = "";
            if (!fmt) return;
            var s = E.getSnapshot();
            var base = (s.song.title || "PhaseTrack").replace(/[^A-Za-z0-9_-]+/g, "_");
            if (fmt === "phtrk") downloadBytes(base + ".phtrk", new TextEncoder().encode(F.exportPhtrk(s.song)));
            else if (fmt === "xm") downloadBytes(base + ".xm", F.exportXm(s.song));
            else if (fmt === "mod") downloadBytes(base + ".mod", F.exportMod(s.song));
            else if (fmt === "mid") downloadBytes(base + ".mid", F.exportMidi(s.song));
            if (window.PhaseOS && window.PhaseOS.toast) window.PhaseOS.toast("Exported " + base + "." + fmt + "!");
        };

        var unsubLoad = E.on("load", function () {
            selStart = null; selEnd = null; cursorMovedWhilePaused = false;
            clampCursorAndScroll(); populateDemos(); renderOrdersAndInsts(); updateSignalFlowBar();
            if (activeTab === "patterns") drawGrid();
            else if (tabsCtrl) tabsCtrl.renderTab(activeTab);
        });
        var unsubState = E.on("state", function () {
            var s = E.getSnapshot();
            playBtn.classList.toggle("is-on", s.playing);
            playBtn.textContent = s.playing ? "⏸ Pause" : "▶ Song";
            if (activeTab === "patterns") { renderOrdersAndInsts(); drawGrid(); }
        });

        populateDemos();
        computeChannelLayout();
        renderOrdersAndInsts();
        updateSignalFlowBar();
        setTimeout(drawGrid, 50);

        var onDocAltTab = function (ev) {
            if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
            var stOs = window.PhaseOS && window.PhaseOS.getState ? window.PhaseOS.getState() : null;
            if (stOs && stOs.focusedId !== "tracker") return;
            var tabKeys = { "1": "patterns", "2": "instruments", "3": "phrases", "4": "samples", "5": "buses", "6": "replayer" };
            if (tabKeys[ev.key]) {
                ev.preventDefault();
                switchTab(tabKeys[ev.key]);
            }
        };
        document.addEventListener("keydown", onDocAltTab);

        var lastDrawnRow = -1, lastDrawnPat = -1, lastDrawnPlaying = false;
        return {
            onFrame: function () {
                var s = E.getSnapshot();
                if (activeTab === "patterns") {
                    if (s.row !== lastDrawnRow || s.pattern !== lastDrawnPat || s.playing !== lastDrawnPlaying) {
                        lastDrawnRow = s.row; lastDrawnPat = s.pattern; lastDrawnPlaying = s.playing;
                        drawGrid();
                    }
                    if (s.order !== lastActiveOrd) {
                        lastActiveOrd = s.order;
                        ordersEl.querySelectorAll("[data-ord-jump]").forEach(function (b) {
                            b.classList.toggle("is-active", Number(b.getAttribute("data-ord-jump")) === s.order);
                        });
                        if (s.playing && followPlay) scrollActiveOrderIntoView(s.order);
                    }
                    if (s.playing) {
                        if (document.activeElement !== bpmInp) bpmInp.value = String(Math.round(s.bpm));
                        if (document.activeElement !== spdInp) spdInp.value = String(s.speed);
                    }
                    for (var c = 0; c < vuFillEls.length; c++) {
                        var bar = vuFillEls[c];
                        if (bar) bar.style.width = Math.round(Math.min(1, s.chVus[c] || 0) * 100) + "%";
                    }
                } else if (tabsCtrl) {
                    tabsCtrl.onFrame(activeTab);
                }
            },
            onResize: function () {
                if (activeTab === "patterns") { clampCursorAndScroll(); drawGrid(); }
                else if (tabsCtrl) tabsCtrl.renderTab(activeTab);
            },
            onMessage: function (opts) {
                if (!opts) return;
                if (opts.importWav && tabsCtrl) tabsCtrl.importWavSample(opts.importWav);
                if (opts.tab) switchTab(opts.tab);
            },
            onClose: function () {
                document.removeEventListener("keydown", onDocAltTab);
                unsubLoad(); unsubState();
                if (tabsCtrl) tabsCtrl.destroy();
            }
        };
    }

    // ==================== Register Both Flagship Apps with PhaseOS 2.0 ====================
    if (window.PhaseOS && window.PhaseOS.registerApp) {
        window.PhaseOS.registerApp({
            id: "player",
            title: "PhasePlayer — 60-Format ModPlug / VGM / MIDI Deck",
            shortTitle: "PhasePlayer",
            desc: "ModPlug/VGM/MIDI + FM Re-Synth",
            category: "Sequencing & Playback",
            col: "left",
            glyph: "▶",
            accent: "#5cd6ff",
            pinned: true,
            w: 500, h: 530, minW: 440, minH: 205,
            resizable: true,
            build: buildPhasePlayer
        });
        window.PhaseOS.registerApp({
            id: "tracker",
            title: "PhaseTracker 2.0 — Modular Pattern, Instrument, Phrase & Bus Studio",
            shortTitle: "PhaseTracker",
            desc: "Patterns · Inst · Phrases · Buses · FMOD",
            category: "Sequencing & Playback",
            col: "left",
            glyph: "▦",
            accent: "#ffb443",
            pinned: true,
            w: 980, h: 600, minW: 680, minH: 430,
            resizable: true,
            build: buildPhaseTracker
        });
    }
})();
