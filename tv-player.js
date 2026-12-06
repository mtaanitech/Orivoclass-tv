import { runTransaction } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { parseLink, cleanState } from "./common.js";

// Everyone's position is calculated from the same start time, so all viewers see the same moment.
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

// Moves the shared playlist to the next item. Runs on whichever client sees the video end first.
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

export function createTV({ root, offEl, db, ref, muted = false, onRemaining }) {
  const ytWrap = root.querySelector(".yt");
  const fbWrap = root.querySelector(".fb");
  const shield = root.querySelector(".shield");
  let started = false, player = null, ready = false, cur = null, last = null, fbKey = "";
  let lastSeek = 0, stuck = 0, fallbackMuted = false, loads = 0, dbg = null;

  function showOff() {
    offEl.hidden = false;
    ytWrap.hidden = true; fbWrap.hidden = true; shield.hidden = true;
    fbWrap.textContent = ""; fbKey = ""; cur = null;
    if (player && ready) { try { player.stopVideo(); } catch (e) {} }
  }

  function apply(s) {
    last = s;
    if (!started) return;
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
    stuck = 0; loads++;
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
          // Ended for real (at the last seconds): move on. The next item starts at the scheduled time,
          // so the programme keeps running like a real TV channel even when nobody is watching.
          const finish = dur => {
            cur.ended = true;
            advance(db, ref, { index: cur.index, startedAt: cur.startedAt, scheduled: cur.startedAt + Math.round(dur * 1000) });
          };
          if (e.data === 0 && cur && !cur.ended) {
            const dur = player.getDuration(), t = player.getCurrentTime();
            if (dur > 0 && t >= dur - 3) finish(dur);
          }
          // Came back after the item should already have ended: catch up to the scheduled item.
          if ((e.data === 1 || e.data === 5) && cur && !cur.ended) {
            const dur = player.getDuration();
            if (dur > 0 && elapsed(cur) >= dur + 1) finish(dur);
          }
        }
      }
    });
  }

  // Gentle sync: the player only jumps when a viewer is more than 6 seconds away from the shared time,
  // at most once every 15 seconds. Small network hiccups are left alone, so the video plays through.
  let lastCheck = 0;
  function seekTo(t) {
    const n = Date.now();
    if (n - lastSeek < 15000) return;
    lastSeek = n;
    player.seekTo(t, true);
  }

  // No seeking while playing. On slower phones, the player falls a few seconds behind, and seeking to catch up
  // made it reload again and again. The video now plays straight through; the only correction is a resume if it pauses.
  setInterval(() => {
    if (player && ready && cur) log("state " + player.getPlayerState() + " t=" + player.getCurrentTime().toFixed(1) + " loads=" + loads);
    if (!player || !ready || !cur || !last || !last.playing) return;
    const st = player.getPlayerState();
    if (st === 1 || st === 3 || st === 0) return;      // playing, buffering, or ended: leave it alone
    if (st === -1 && elapsed(cur) < 4) return;          // just loading
    player.playVideo();
  }, 3000);

  // Tells the page how many seconds are left on the current programme (used to show NEXT in the last 30 seconds)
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
    update: apply
  };
}
