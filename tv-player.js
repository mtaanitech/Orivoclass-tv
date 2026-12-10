import { parseLink } from "./common.js";

let apiPromise = null;
function loadYouTubeAPI() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (apiPromise) return apiPromise;
  apiPromise = new Promise(resolve => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); resolve(); };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  });
  return apiPromise;
}

// Length of each YouTube video in seconds, learned on this device (videoId -> seconds)
const durs = {};

async function learnLengths(ids) {
  await loadYouTubeAPI();
  for (const id of ids) {
    if (durs[id] > 0) continue;
    await new Promise(resolve => {
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-10px;top:-10px";
      document.body.appendChild(host);
      let p = null, done = false;
      const finish = () => { if (done) return; done = true; try { p && p.destroy(); } catch (e) {} host.remove(); resolve(); };
      p = new YT.Player(host, {
        width: 1, height: 1, videoId: id,
        playerVars: { mute: 1, controls: 0 },
        events: {
          onStateChange: e => {
            if (e.data === 1 || e.data === 5) {
              const d = p.getDuration();
              if (d > 0) { durs[id] = Math.round(d); finish(); }
            }
          },
          onError: finish
        }
      });
      // If YouTube does not report a length in time, use an estimate so the playlist keeps running
      setTimeout(() => { if (!(durs[id] > 0)) durs[id] = 300; finish(); }, 15000);
    });
  }
}

// Index of the entry on air at time `now`: the latest one whose start time has passed. -1 if none.
export function currentIndex(schedule, now = Date.now()) {
  if (!Array.isArray(schedule)) return -1;
  let idx = -1;
  for (let i = 0; i < schedule.length; i++) if (schedule[i].start <= now) idx = i;
  return idx;
}

// Where a playlist is at time `now`, used only when a viewer first arrives. null while lengths are unknown.
function playlistPos(items, startMs, now) {
  const ids = items.map(i => parseLink(i.url).videoId);
  if (ids.some(id => !(durs[id] > 0))) return null;
  const len = ids.map(id => durs[id]);
  const total = len.reduce((a, b) => a + b, 0);
  let rem = ((now - startMs) / 1000) % total;
  if (rem < 0) rem += total;
  let k = 0;
  for (let guard = 0; guard <= items.length && rem >= len[k]; guard++) {
    rem -= len[k];
    k = (k + 1) % items.length;
  }
  return { k, startSec: rem };
}

export function createTV({ root, offEl, muted = false }) {
  const ytWrap = root.querySelector(".yt");
  const fbWrap = root.querySelector(".fb");
  const shield = root.querySelector(".shield");

  let started = false, last = null, probing = false, fbKey = "", act = 0;
  let cur = null;        // what is on screen now
  let nxt = null;        // key of the programme already loaded (hidden) and waiting to start
  const P = [null, null], R = [false, false], H = [];
  const pl = { entryStart: null, k: 0, anchor: 0, n: 0, learning: false };
  let dbg = null;

  function log(msg) {
    if (!/[?&]debug=1/.test(location.search)) return;
    if (!dbg) {
      dbg = document.createElement("div");
      dbg.style.cssText = "position:absolute;left:6px;bottom:6px;z-index:9;font:11px monospace;color:#0f0;background:rgba(0,0,0,.75);padding:4px 6px;border-radius:4px;max-width:92%;white-space:pre-wrap;pointer-events:none";
      root.appendChild(dbg);
    }
    dbg.textContent = msg;
  }

  function stopAll() { P.forEach(p => { try { p && p.stopVideo(); } catch (e) {} }); }

  function showOff() {
    offEl.hidden = false;
    ytWrap.hidden = true; fbWrap.hidden = true; shield.hidden = true;
    fbWrap.textContent = ""; fbKey = "";
    stopAll();
  }

  function setVisible(i) { H.forEach((h, j) => { h.style.visibility = j === i ? "visible" : "hidden"; }); }

  // What should be on screen at time `now`, for the entry at index `idx`
  function targetFor(s, now, idx) {
    if (idx < 0) return null;
    const it = s.schedule[idx];
    const nextEntry = s.schedule[idx + 1] || null;

    if (it.items) {
      const n = it.items.length;
      if (pl.entryStart !== it.start) {
        // First time we see this playlist: join it where it is now.
        // Until every length is known we do NOT start it, so it never restarts from video 1.
        const pos = playlistPos(it.items, it.start, now);
        if (!pos) return { hold: true, item: it };
        pl.entryStart = it.start;
        pl.k = pos.k;
        pl.anchor = now - pos.startSec * 1000;
      }
      pl.n = n;
      if (pl.k >= n) pl.k = 0;
      const vid = parseLink(it.items[pl.k].url).videoId;
      const nk = (pl.k + 1) % n;
      const startSec = Math.max(0, (now - pl.anchor) / 1000);
      const dur = durs[vid] || 0;
      return {
        key: "pl|" + it.start + "|" + pl.k, videoId: vid, startSec, live: false, pl: true,
        dur, learning: pl.learning, item: it,
        remaining: dur ? dur - startSec : Infinity,
        nextKey: "pl|" + it.start + "|" + nk, nextVideoId: parseLink(it.items[nk].url).videoId
      };
    }

    const p = parseLink(it.url);
    if (!p) return null;
    if (p.kind === "facebook") return { key: idx + "|" + it.start, fb: p.href, item: it };

    // Next entry, so it can be loaded (hidden) just before it starts
    let nextKey = null, nextVideoId = null;
    if (nextEntry) {
      if (nextEntry.items) { nextKey = "pl|" + nextEntry.start + "|0"; nextVideoId = parseLink(nextEntry.items[0].url).videoId; }
      else {
        const np = parseLink(nextEntry.url);
        if (np && np.kind === "youtube") { nextKey = (idx + 1) + "|" + nextEntry.start; nextVideoId = np.videoId; }
      }
    }
    const videoId = p.videoId;
    const startSec = it.live ? 0 : Math.max(0, (now - it.start) / 1000);
    return {
      key: idx + "|" + it.start, videoId, startSec, live: it.live, pl: false,
      dur: durs[videoId] || 0, item: it,
      remaining: nextEntry ? nextEntry.start - now : Infinity,
      nextKey, nextVideoId
    };
  }

  // Start the programme: swap to the one already loaded, or load it now
  function switchTo(t) {
    if (nxt === t.key && P[1 - act] && R[1 - act]) {
      const old = act;
      act = 1 - act;
      setVisible(act);
      const p = P[act];
      if (!t.live && t.startSec > 1) { try { p.seekTo(t.startSec, true); } catch (e) {} }
      try { p.playVideo(); } catch (e) {}
      try { P[old].stopVideo(); } catch (e) {}
      nxt = null;
    } else {
      if (!P[act] || !R[act]) return false;
      setVisible(act);
      const o = { videoId: t.videoId };
      if (!t.live) o.startSeconds = t.startSec;
      P[act].loadVideoById(o);
    }
    cur = { key: t.key, videoId: t.videoId, pl: t.pl, live: t.live, done: false };
    return true;
  }

  // Load the next programme into the hidden player, ready to start at once
  function preload(t) {
    const o = 1 - act;
    if (!P[o] || !R[o] || !t.nextVideoId) return;
    if (nxt === t.nextKey) return;
    try { P[o].cueVideoById({ videoId: t.nextVideoId, startSeconds: 0 }); } catch (e) {}
    nxt = t.nextKey;
  }

  function update(s) {
    if (!s || !Array.isArray(s.schedule)) return;
    last = s;
    if (!started) return;
    const now = Date.now();
    let t = targetFor(s, now, currentIndex(s.schedule, now));
    // A scheduled video that has finished hands over to the playlist, which goes on by itself
    const finished = t && !t.pl && !t.fb && !t.live && ((t.dur > 0 && t.startSec >= t.dur - 1) || (cur && cur.key === t.key && cur.done));
    if (finished) {
      let f = -1;
      s.schedule.forEach((x, i) => { if (x.items && x.start <= now) f = i; });
      if (f >= 0) t = targetFor(s, now, f);
    }
    if (!t) { showOff(); cur = null; return; }

    if (t.hold) {
      // Waiting for lengths to be known: keep the screen as it is, do not start anything yet
      if (!probing) {
        probing = true;
        const ids = [...new Set(t.item.items.map(i => parseLink(i.url).videoId))];
        learnLengths(ids).catch(() => {}).then(() => { probing = false; update(last); });
      }
      return;
    }

    if (t.fb) {
      stopAll();
      ytWrap.hidden = true; shield.hidden = true; fbWrap.hidden = false; offEl.hidden = true;
      cur = { key: t.key, fb: true, done: false };
      const k = t.fb + "|" + t.key;
      if (fbKey !== k) {
        fbKey = k; fbWrap.textContent = "";
        const f = document.createElement("iframe");
        f.src = "https://www.facebook.com/plugins/video.php?href=" + encodeURIComponent(t.fb) + "&show_text=false&autoplay=true&width=1280";
        f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
        f.allowFullscreen = true;
        fbWrap.appendChild(f);
      }
      return;
    }

    // A single recorded programme: know its length first, and never restart one that has already finished
    if (!t.pl && !t.live) {
      if (!(t.dur > 0)) {
        if (!probing) { probing = true; learnLengths([t.videoId]).catch(() => {}).then(() => { probing = false; update(last); }); }
        return;
      }
      if (t.startSec >= t.dur - 1) {
        if (!cur || cur.key !== t.key) cur = { key: t.key, videoId: t.videoId, done: true };
        showOff();
        return;
      }
    }

    if (cur && cur.key === t.key && cur.done) { showOff(); return; }

    offEl.hidden = true; ytWrap.hidden = false; shield.hidden = false;
    fbWrap.hidden = true; fbWrap.textContent = ""; fbKey = "";

    if (!cur || cur.key !== t.key || cur.fb) {
      if (!switchTo(t)) return;
    }
    if (t.nextKey && t.remaining <= 20) preload(t);
    log("on air: " + t.videoId + " at " + Math.round(t.startSec) + "s" + (nxt ? " | next ready" : ""));
  }

  // A playlist item ended: the next one starts now, from its first second
  function playlistAdvance() {
    pl.k = (pl.k + 1) % pl.n;
    pl.anchor = Date.now();
  }

  function onState(i, e) {
    if (e.data === 2 && i === act && cur && !cur.done) { try { P[i].playVideo(); } catch (err) {} }
    if (e.data !== 0 || i !== act || !cur || cur.fb) return;
    if (cur.pl) playlistAdvance();
    else if (!cur.live) cur.done = true;
    if (last) update(last);
  }

  async function ensurePlayers() {
    if (P[0]) return;
    await loadYouTubeAPI();
    for (let i = 0; i < 2; i++) {
      const host = document.createElement("div");
      host.style.visibility = i === 0 ? "visible" : "hidden";
      H.push(host);
      ytWrap.appendChild(host);
      P[i] = new YT.Player(host, {
        width: "100%", height: "100%",
        playerVars: {
          autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0,
          modestbranding: 1, iv_load_policy: 3, playsinline: 1, mute: muted ? 1 : 0
        },
        events: {
          onReady: e => {
            R[i] = true;
            try { e.target.getIframe().setAttribute("allow", "autoplay; encrypted-media; picture-in-picture; fullscreen"); } catch (err) {}
            if (muted) e.target.mute(); else e.target.unMute();
            if (last) update(last);
          },
          onStateChange: ev => onState(i, ev)
        }
      });
    }
  }

  // If the browser has not started the visible video, start it again
  let tries = 0;
  setInterval(() => {
    if (!cur || cur.done || cur.fb || !R[act] || !P[act]) return;
    const st = P[act].getPlayerState();
    if (st === -1 || st === 5 || st === 2) {
      tries++;
      try { P[act].playVideo(); } catch (e) {}
      if (tries >= 2) { try { P[act].mute(); P[act].playVideo(); } catch (e) {} }
    } else {
      tries = 0;
    }
  }, 2000);

  return {
    start() {
      if (started) return;
      started = true;
      ensurePlayers();
      if (last) update(last);
    },
    unmute() { if (P[act] && R[act]) { try { P[act].unMute(); } catch (e) {} } },
    isMuted() { return !(P[act] && R[act]) || P[act].isMuted(); },
    update
  };
}
