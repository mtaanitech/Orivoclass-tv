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

// Learns the lengths of videos we do not know yet, with hidden players.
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
}

// Index of the programme on air at time `now`: the latest one whose start time has passed. -1 if none.
export function currentIndex(schedule, now = Date.now()) {
  if (!Array.isArray(schedule)) return -1;
  let idx = -1;
  for (let i = 0; i < schedule.length; i++) if (schedule[i].start <= now) idx = i;
  return idx;
}

// Where a playlist is at time `now`: which item, and at which second. null while some lengths are unknown.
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
  let started = false, player = null, ready = false, cur = null, last = null, fbKey = "", probing = false;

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

  function showOff() {
    offEl.hidden = false;
    ytWrap.hidden = true; fbWrap.hidden = true; shield.hidden = true;
    fbWrap.textContent = ""; fbKey = "";
    if (player && ready) { try { player.stopVideo(); } catch (e) {} }
  }

  // Works out what should be on screen right now
  function plan(s, now) {
    const idx = currentIndex(s.schedule, now);
    if (idx < 0) return null;
    const it = s.schedule[idx];

    if (it.items) {
      const pos = playlistPos(it.items, it.start, now);
      if (!pos) {
        // Lengths still being learned: start the first item, and correct it as soon as they are known
        return { key: "pl|" + it.start + "|learning", videoId: parseLink(it.items[0].url).videoId, startSec: 0, live: false, item: it, learning: true };
      }
      return { key: "pl|" + it.start + "|" + pos.k, videoId: parseLink(it.items[pos.k].url).videoId, startSec: pos.startSec < 3 ? 0 : pos.startSec, live: false, item: it, pl: true };
    }

    const p = parseLink(it.url);
    if (!p) return null;
    if (p.kind === "facebook") return { key: idx + "|" + it.start, fb: p.href, item: it };
    return {
      key: idx + "|" + it.start,
      videoId: p.videoId,
      startSec: it.live ? 0 : Math.max(0, (now - it.start) / 1000),
      live: it.live,
      item: it
    };
  }

  function loadNow(videoId, startSec, live) {
    if (!player || !ready) return;
    const o = { videoId };
    // Recorded video: start at the right second. Live: join the live stream as it is now.
    if (!live) o.startSeconds = Math.max(0, Math.round(startSec || 0));
    log("playing " + videoId + " from " + (o.startSeconds || 0) + "s");
    player.loadVideoById(o);
  }

  function update(s) {
    if (!s || !Array.isArray(s.schedule)) return;
    last = s;
    if (!started) return;
    const t = plan(s, Date.now());
    if (!t) { showOff(); cur = null; return; }

    // Learn playlist lengths in the background, then correct the position
    if (t.learning && !probing) {
      probing = true;
      const ids = [...new Set(t.item.items.map(i => parseLink(i.url).videoId))].filter(id => !(durs[id] > 0));
      learnLengths(ids).then(() => { probing = false; update(last); });
    }

    // This recorded programme has finished: stand-by until the next one starts
    if (cur && cur.key === t.key && cur.done) { showOff(); return; }
    offEl.hidden = true;

    if (t.fb) {
      if (player && ready) { try { player.pauseVideo(); } catch (e) {} }
      ytWrap.hidden = true; shield.hidden = true; fbWrap.hidden = false;
      cur = { key: t.key, fb: true, done: false };
      const key = t.fb + "|" + t.key;
      if (fbKey !== key) {
        fbKey = key; fbWrap.textContent = "";
        const f = document.createElement("iframe");
        f.src = "https://www.facebook.com/plugins/video.php?href=" + encodeURIComponent(t.fb) + "&show_text=false&autoplay=true&width=1280";
        f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
        f.allowFullscreen = true;
        fbWrap.appendChild(f);
      }
      return;
    }

    fbWrap.hidden = true; fbWrap.textContent = ""; fbKey = "";
    ytWrap.hidden = false; shield.hidden = false;
    if (!cur || cur.key !== t.key || cur.fb) {
      cur = { key: t.key, videoId: t.videoId, live: t.live, done: false, pl: !!t.pl };
      loadNow(t.videoId, t.startSec, t.live);
    }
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
          try { player.getIframe().setAttribute("allow", "autoplay; encrypted-media; picture-in-picture; fullscreen"); } catch (e) {}
          if (muted) player.mute(); else player.unMute();
          cur = null;
          if (last) update(last);
        },
        onError: e => {
          // 2 = bad link, 100 = removed or private, 101/150 = the owner does not allow it on other sites
          log("YouTube error " + e.data + " on " + (cur && cur.videoId));
          if (cur) { cur.done = true; if (last) update(last); }
        },
        onStateChange: e => {
          // A recorded video that reaches its end is finished (playlists move on by the clock)
          if (e.data === 0 && cur && cur.videoId && !cur.live && !cur.done) {
            cur.done = true;
            if (last) {
              if (cur.pl) setTimeout(() => last && update(last), 800);
              else update(last);
            }
          }
          // Keep it playing if the browser pauses it
          if (e.data === 2 && cur && cur.videoId) { try { player.playVideo(); } catch (err) {} }
        }
      }
    });
  }

  // If the browser did not start the video (or it is cued and waiting), start it again
  setInterval(() => {
    if (!player || !ready || !cur || !cur.videoId || cur.done) return;
    const st = player.getPlayerState();
    if (st === -1 || st === 5 || st === 2) {
      log("starting " + cur.videoId + " (state " + st + ")");
      try { player.playVideo(); } catch (e) {}
      // Still not started after a retry: start muted so the picture plays; the sound button turns it back on
      if (cur.tries = (cur.tries || 0) + 1, cur.tries >= 2) { try { player.mute(); player.playVideo(); } catch (e) {} }
    } else {
      cur.tries = 0;
    }
  }, 2000);

  return {
    start() {
      if (started) return;
      started = true;
      ensurePlayer();
      if (last) update(last);
    },
    unmute() { if (player && ready) { try { player.unMute(); } catch (e) {} } },
    isMuted() { return !(player && ready) || player.isMuted(); },
    update
  };
}
