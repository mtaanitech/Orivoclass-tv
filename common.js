export const STATION_NAME = "Orivoclass Tv";

// Turns a YouTube or Facebook link into a safe embed URL. Returns null if the link is not supported.
export function parseLink(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch (e) { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const h = u.hostname.toLowerCase().replace(/^(www\.|m\.|web\.)/, "");
  const idOk = s => /^[\w-]{11}$/.test(s || "");

  if (h === "youtu.be" || h === "youtube.com" || h === "youtube-nocookie.com") {
    const p = u.pathname.split("/").filter(Boolean);
    let id = h === "youtu.be" ? p[0] : u.searchParams.get("v");
    if (!id && ["live", "shorts", "embed", "v"].includes(p[0])) id = p[1];
    if (idOk(id)) return { kind: "YouTube", src: "https://www.youtube.com/embed/" + id + "?autoplay=1&mute=1&rel=0&playsinline=1" };
    const list = u.searchParams.get("list");
    if (list && /^[\w-]+$/.test(list)) return { kind: "YouTube", src: "https://www.youtube.com/embed/videoseries?list=" + list + "&autoplay=1&mute=1&playsinline=1" };
    if (p[0] === "channel" && /^UC[\w-]{22}$/.test(p[1] || "")) return { kind: "YouTube", src: "https://www.youtube.com/embed/live_stream?channel=" + p[1] + "&autoplay=1&mute=1" };
    return null;
  }
  if (h === "facebook.com" || h === "fb.watch" || h === "fb.com") {
    return { kind: "Facebook", src: "https://www.facebook.com/plugins/video.php?href=" + encodeURIComponent(u.href) + "&show_text=false&autoplay=true&mute=1&width=800" };
  }
  return null;
}

// Reads the Firestore document safely into a clean state object.
export function cleanState(d) {
  d = d || {};
  return {
    name: typeof d.name === "string" && d.name ? d.name : STATION_NAME,
    current: d.current && typeof d.current.url === "string"
      ? { url: d.current.url, title: d.current.title || "", at: d.current.at || 0 } : null,
    ticker: typeof d.ticker === "string" ? d.ticker : "",
    queue: Array.isArray(d.queue)
      ? d.queue.filter(x => x && typeof x.url === "string").map(x => ({ url: x.url, title: x.title || "" })) : []
  };
}
