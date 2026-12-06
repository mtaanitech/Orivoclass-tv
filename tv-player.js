import { runTransaction } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { parseLink, cleanState } from "./common.js";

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

const elapsed = c => Math.max(0, (Date.now() - c.startedAt) / 1000);

// Length of each YouTube video in seconds, learned on this device (videoId -> seconds)
const durs = {};

// Which programme is on air right now, following the playlist as a repeating schedule.
// Needs every programme's length. Returns null otherwise.
export function locate(s, now = Date.now()) {
  const n = s.playlist.length;
  if (!s.playing || n === 0 || s.playlist.some(x => !(x.dur > 0))) return null;
  const total = s.playlist.reduce((a, x) => a + x.dur, 0);
  let rem = ((now - s.startedAt) / 1000) % total;
  if (rem < 0) rem += total;
  let idx = s.index;
  for (let k = 0; k <= n; k++) {
    if (rem < s.playlist[idx].dur) break;
    rem -= s.playlist[idx].dur;
    idx = (idx + 1) % n;
  }
  return { index: idx, startedAt: Math.round(now - rem * 1000) };
}

// Moves the shared schedule, only if nobody has moved it since we read it.
async function moveTo(db, ref, stale, target) {
  try {
    await runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      const d = cleanState(snap.exists() ? snap.data() : null);
      if (!d.playing || d.index !== stale.index || d.startedAt !== stale.startedAt) return;
      tx.update(ref, { index: target.index, startedAt: target.startedAt });
    });
  } catch (e) { /* another client already moved it */ }
}

// Moves to the next programme at its scheduled start time, when the current one has ended.
async function advance(db, ref, ended) {
  try {
    await runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      const d = cleanState(snap.exists() ? snap.data() : null);
      if (!d.playing || d.playlist.length === 0 || d.index !== ended.index || d.startedAt !== ended.startedAt) return;
      tx.update(ref, { index: (d.index + 1) % d.playlist.length, startedAt: ended.scheduled || Date.now() });
    });
  } catch (e) { /* another client already moved on */ }
}

// Learns the length of videos we do not know yet, using a hidden player. Returns true when all are known.
async function learnLengths(ids) {
  await loadYouTubeAPI();
  for (const id of ids) {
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
      setTimeout(finish, 15000);
    });
  }
  return ids.every(id => durs[id] > 0);
}

export function createTV({ root, offEl, db, ref, muted = false, onRemaining, onDuration }) {
  const ytWrap = root.querySelector(".yt");
  const fbWrap = root.querySelector(".fb");
  const shield = root.querySelector(".shield");
  let started = false, player = null, ready = false, cur = null, last = null, fbKey = "";
  let lastSeek = 0, loads = 0, dbg = null;
  let joinedOnce = false, probing = false, probeTried = false;

  function showOff() {
    offEl.hidden = false;
    ytWrap.hidden = true; fbWrap.hidden = true; shield.hidden = true;
    fbWrap.textContent = ""; fbKey = ""; cur = null;
    if (player && ready) { try { player.stopVideo(); } catch (e) {} }
  }

  // Joining late: go straight to the programme that is on air now, without replaying the ones that were missed.
  function syncToSchedule(s) {
    if (joinedOnce) return false;
    const withLengths = {
      ...s,
      playlist: s.playlist.map(x => {
        const p = parseLink(x.url);
        return { ...x, dur: p && p.kind === "youtube" ? (durs[p.videoId] || 0) : x.dur };
      })
    };
    const t = locate(withLengths);
    if (!t) return false;          // lengths not all known yet: try again on the next update
    joinedOnce = true;
    if (t.index === s.index && Math.abs(t.startedAt - s.startedAt) <= 3000) return false;
    moveTo(db, ref, { index: s.index, startedAt: s.startedAt }, t);
    return true;
  }

  function apply(s) {
    last = s;
    if (!started) return;

    // Learn lengths in the background, then join the programme that is on air. Playback starts right away.
    if (s.playing && !joinedOnce && !probeTried && !probing) {
      const need = [...new Set(s.playlist.map(x => parseLink(x.url))
        .filter(p => p && p.kind === "youtube").map(p => p.videoId))].filter(id => !(durs[id] > 0));
      if (need.length) {
        probing = true;
        learnLengths(need).then(() => { probing = false; probeTried = true; apply(last); });
      } else {
        probeTried = true;
      }
    }

    if (s.playing && syncToSchedule(s)) return;

    const item = s.playlist[s.index];
    const p = s.playing && item ? parseLink(item.url) : null;
    if (!p) { showOff(); return; }
    offEl.hidden = true;

    if (p.kind === "facebook") {
      // Facebook cannot be controlled or synced, so it plays as-is.
      if (player && ready) { try { player.pauseVideo(); } catch (e) {} }
      cur = null;
      ytWrap.hidden = true; shield.hidden = true; fbWrap.hidden = false;
      if (fbKey !== p.href) {
        fbKey = p.href; fbWrap.textContent = "";
        const f = document.createElement("iframe");
        f.src = "https://www.facebook.com/plugins/video.php?href=" + encodeURIComponent(p.href) + "&show_text=false&autoplay=true&width=1280";
        f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
        f.allowFullscreen = true;
        fbWrap.appendChild(f);
      }
      return;
    }

    fbWrap.hidden = true; fbWrap.textContent = ""; fbKey = "";
    ytWrap.hidden = false; shield.hidden = false;
    const key = p.videoId + "|" + s.index + "|" + s.startedAt;
    if (!cur || cur.key !== key) {
      cur = { key, videoId: p.videoId, index: s.index, startedAt: s.startedAt, ended: false };
      load("new item");
    }
  }

  function load(reason) {
    if (!player || !ready || !cur) return;
    loads++;
    log("load #" + loads + " (" + reason + ") at " + elapsed(cur).toFixed(1) + "s");
    player.loadVideoById({ videoId: cur.videoId, startSeconds: elapsed(cur) });
  }

  // Small debug panel, shown only when the page address ends with ?debug=1
  function log(msg) {
    if (!/[?&]debug=1/.test(location.search)) return;
    if (!dbg) {
      dbg = document.createElement("div");
      dbg.style.cssText = "position:absolute;left:6px;bottom:6px;z-index:9;font:11px monospace;color:#0f0;background:rgba(0,0,0,.7);padding:4px 6px;border-radius:4px;max-width:90%;pointer-events:none";
      root.appendChild(dbg);
    }
    dbg.textContent = msg;
  }

  async function ensurePlayer() {
    if (player) return;
    await loadYouTubeAPI();
    const host = document.createElement("div");
    ytWrap.appendChild(host);
    player = new YT.Player(host, {
      width: "100%", height: "100%",
      playerVars: {
        autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0,
        modestbranding: 1, iv_load_policy: 3, playsinline: 1, mute: muted ? 1 : 0
      },
      events: {
        onReady: () => {
          ready = true;
          if (muted) player.mute(); else player.unMute();
          if (last) { cur = null; apply(last); }
        },
        onStateChange: e => {
          // Playing, but later than the programme's length: go to the right second, not to 0:00 (once per programme)
          if (e.data === 1 && cur && !cur.fixed) {
            cur.fixed = true;
            const d = player.getDuration();
            if (d > 0 && elapsed(cur) > d + 2) player.seekTo(elapsed(cur) % d, true);
          }
          // Report the length once, so the schedule can follow the playlist
          if (e.data === 1 && cur && !cur.dd) {
            cur.dd = true;
            const d = player.getDuration();
            if (d > 0) { durs[cur.videoId] = Math.round(d); if (onDuration) onDuration(cur.videoId, Math.round(d)); }
          }
          // Ended for real (at the last seconds): move on, starting at the scheduled time
          if (e.data === 0 && cur && !cur.ended) {
            const dur = player.getDuration(), t = player.getCurrentTime();
            if (dur > 0 && t >= dur - 3) {
              cur.ended = true;
              advance(db, ref, { index: cur.index, startedAt: cur.startedAt, scheduled: cur.startedAt + Math.round(dur * 1000) });
            }
          }
        }
      }
    });
  }

  // No seeking while playing. The only correction is resuming if the video has paused.
  setInterval(() => {
    if (player && ready && cur) log("state " + player.getPlayerState() + " t=" + player.getCurrentTime().toFixed(1) + " loads=" + loads);
    if (!player || !ready || !cur || !last || !last.playing) return;
    const st = player.getPlayerState();
    if (st === 1 || st === 3 || st === 0) return;
    if (st === -1 && elapsed(cur) < 4) return;
    player.playVideo();
  }, 3000);

  // Tells the page how many seconds are left on the current programme (NEXT shows in the last 30 seconds)
  setInterval(() => {
    if (!onRemaining) return;
    if (!player || !ready || !cur || !last || !last.playing) { onRemaining(null); return; }
    const dur = player.getDuration();
    if (dur > 0) onRemaining(dur - elapsed(cur));
  }, 1000);

  return {
    start() {
      if (started) return;
      started = true;
      ensurePlayer();
      if (last) apply(last);
    },
    unmute() {
      if (player && ready) { try { player.unMute(); } catch (e) {} }
    },
    isMuted() {
      return !(player && ready) || player.isMuted();
    },
    update: apply
  };
}
