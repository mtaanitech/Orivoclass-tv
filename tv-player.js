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
      tx.update(ref, { index: (d.index + 1) % d.playlist.length, startedAt: Date.now() });
    });
  } catch (e) { /* another client already moved on */ }
}

export function createTV({ root, offEl, db, ref, muted = false }) {
  const ytWrap = root.querySelector(".yt");
  const fbWrap = root.querySelector(".fb");
  const shield = root.querySelector(".shield");
  let started = false, player = null, ready = false, cur = null, last = null, fbKey = "";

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
      load();
    }
  }

  function load() {
    if (!player || !ready || !cur) return;
    player.loadVideoById({ videoId: cur.videoId, startSeconds: elapsed(cur) });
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
          if (e.data === 0 && cur && !cur.ended) {
            cur.ended = true;
            advance(db, ref, { index: cur.index, startedAt: cur.startedAt });
          }
        }
      }
    });
  }

  // Keeps every viewer on the same second. If anyone seeks, pauses or drifts, it snaps back within half a second.
  setInterval(() => {
    if (!player || !ready || !cur || !last || !last.playing) return;
    const st = player.getPlayerState(), exp = elapsed(cur);
    if (st === 2 || st === 5 || st === -1) { player.seekTo(exp, true); player.playVideo(); return; }
    if (st === 1 || st === 3) {
      if (Math.abs(player.getCurrentTime() - exp) > 1.5) player.seekTo(exp, true);
    }
  }, 500);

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
