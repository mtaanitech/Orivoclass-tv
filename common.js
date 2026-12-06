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

// Converts the Firestore document into a clean, safe state object.
// dur = length of each programme in seconds (0 means not known yet).
export function cleanState(d) {
  d = d || {};
  const playlist = Array.isArray(d.playlist)
    ? d.playlist.filter(x => x && typeof x.url === "string" && parseLink(x.url))
        .map(x => ({
          url: x.url,
          title: typeof x.title === "string" ? x.title : "",
          dur: typeof x.dur === "number" && x.dur > 0 ? x.dur : 0
        }))
    : [];
  const index = Number.isInteger(d.index) && d.index >= 0 && d.index < playlist.length ? d.index : 0;
  return {
    name: typeof d.name === "string" && d.name ? d.name : STATION_NAME,
    ticker: typeof d.ticker === "string" ? d.ticker : "",
    playlist,
    index,
    startedAt: typeof d.startedAt === "number" ? d.startedAt : 0,
    playing: d.playing === true && playlist.length > 0
  };
}
