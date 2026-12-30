/* BlackBaron chip + ambience sound (WebAudio, no assets). */
(function () {
  let ctx = null, ambNodes = null;
  const prefs = JSON.parse(localStorage.getItem("bb-sound") || '{"on":true,"ambience":false,"chipVol":0.85,"ambVol":0.4}');
  function save() { localStorage.setItem("bb-sound", JSON.stringify(prefs)); }
  function ac() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }
  function blip(freq, dur, gain, type) {
    if (!prefs.on) return;
    try {
      const a = ac(), o = a.createOscillator(), g = a.createGain();
      o.type = type || "triangle"; o.frequency.value = freq;
      g.gain.setValueAtTime(gain * prefs.chipVol, a.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
      o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + dur);
    } catch (e) { /* audio unavailable */ }
  }
  function noise(dur, gain, filterFreq) {
    if (!prefs.on) return;
    try {
      const a = ac(), len = Math.floor(a.sampleRate * dur);
      const buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = a.createBufferSource(); src.buffer = buf;
      const f = a.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = filterFreq; f.Q.value = 2.5;
      const g = a.createGain(); g.gain.value = gain * prefs.chipVol;
      src.connect(f).connect(g).connect(a.destination); src.start();
    } catch (e) { /* ignore */ }
  }
  const api = {
    prefs,
    chip(amount) { const n = Math.min(6, 1 + Math.floor(Math.log10(Math.max(10, amount || 10)))); for (let i = 0; i < n; i++) setTimeout(() => noise(0.05, 0.22, 3200 + Math.random() * 1800), i * 45); },
    card() { noise(0.09, 0.12, 1800); },
    check() { blip(220, 0.07, 0.12, "sine"); },
    win() { [523, 659, 784].forEach((f, i) => setTimeout(() => blip(f, 0.22, 0.16), i * 110)); },
    lose() { blip(196, 0.3, 0.1, "sine"); },
    click() { blip(660, 0.04, 0.06); },
    set(patch) { Object.assign(prefs, patch); save(); if (!prefs.ambience) api.stopAmbience(); },
    startAmbience() {
      if (!prefs.on || !prefs.ambience || ambNodes) return;
      try {
        const a = ac(), len = a.sampleRate * 2;
        const buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
        let last = 0;
        for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.2; }
        const src = a.createBufferSource(); src.buffer = buf; src.loop = true;
        const f = a.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 420;
        const g = a.createGain(); g.gain.value = 0.05 * prefs.ambVol;
        src.connect(f).connect(g).connect(a.destination); src.start();
        ambNodes = { src, g };
      } catch (e) { /* ignore */ }
    },
    stopAmbience() { if (ambNodes) { try { ambNodes.src.stop(); } catch (e) {} ambNodes = null; } }
  };
  window.BBSound = api;
})();
