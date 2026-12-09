export const STATION_NAME = "Orivoclass Tv";

// Returns { kind: "youtube", videoId } or { kind: "facebook", href } or null if unsupported.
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
    if (idOk(id)) return { kind: "youtube", videoId: id };
    return null;
  }
  if (h === "facebook.com" || h === "fb.watch" || h === "fb.com") {
    return { kind: "facebook", href: u.href };
  }
  return null;
}

const isYT = u => { const p = parseLink(u); return !!p && p.kind === "youtube"; };

// Clean schedule. Each entry has a start time (ms) and is one of:
//   a single video:  { url, title, start, live }
//   a playlist:      { title, start, items: [{ url, title }] }  (YouTube links only, plays in a loop)
export function cleanState(d) {
  d = d || {};
  const schedule = Array.isArray(d.schedule)
    ? d.schedule
        .filter(x => x && typeof x.start === "number" && (
          (typeof x.url === "string" && parseLink(x.url)) ||
          (Array.isArray(x.items) && x.items.length > 0 && x.items.every(i => i && isYT(i.url)))
        ))
        .map(x => Array.isArray(x.items) && x.items.length > 0
          ? {
              title: typeof x.title === "string" ? x.title : "Playlist",
              start: x.start,
              live: false,
              items: x.items.filter(i => i && isYT(i.url)).map(i => ({ url: i.url, title: typeof i.title === "string" ? i.title : "" }))
            }
          : { url: x.url, title: typeof x.title === "string" ? x.title : "", start: x.start, live: x.live === true })
        .sort((a, b) => a.start - b.start)
    : [];
  return {
    name: typeof d.name === "string" && d.name ? d.name : STATION_NAME,
    ticker: typeof d.ticker === "string" ? d.ticker : "",
    schedule
  };
}
