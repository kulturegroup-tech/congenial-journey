// The Covaro Clipper's helpers. Pure functions: background.js and options.js use them, and the app's
// tests load them from Node (tests/linkedin.test.mjs), which also hold profileUrl to the same answers
// as the app's own copy in lib/linkedin.ts.
//
// The extension never reads a LinkedIn page. It sees two things only: the address of the tab it is
// clicked on, and the addresses of LinkedIn PDF downloads (LinkedIn's own Save to PDF).

/** Every kind of member-profile address becomes https://www.linkedin.com/in/<name>, or null. */
export function profileUrl(raw) {
  if (!raw) return null;
  const m = /(?:^|[/.@\s"'(])linkedin\.com\/in\/([^/?#\s"'<>)]+)/i.exec(String(raw).trim());
  if (!m) return null;
  let slug = m[1];
  try {
    slug = encodeURIComponent(decodeURIComponent(slug));
  } catch {
    return null;
  }
  slug = slug.toLowerCase();
  if (!slug || slug.length > 120) return null;
  return `https://www.linkedin.com/in/${slug}`;
}

/** LinkedIn's own sites, and the one it serves files from. */
export function isLinkedinHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "linkedin.com" || host.endsWith(".linkedin.com") || host === "licdn.com" || host.endsWith(".licdn.com");
  } catch {
    return false;
  }
}

/** A finished download that is a PDF from LinkedIn: what its Save to PDF gives. */
export function isLinkedinPdf(item) {
  if (!item) return false;
  const pdf = item.mime === "application/pdf" || /\.pdf$/i.test(item.filename || "");
  return pdf && [item.referrer, item.finalUrl, item.url].some((u) => u && isLinkedinHost(u));
}

/** The firm's Covaro address, as typed in Options, reduced to its origin. https only (http for this computer). */
export function covaroBase(raw) {
  let text = String(raw || "").trim();
  if (!text) return null;
  if (!/^[a-z]+:\/\//i.test(text)) text = `https://${text}`;
  try {
    const u = new URL(text);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
    if (!u.hostname.includes(".") && !local) return null;
    if (isLinkedinHost(u.href)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Covaro's From LinkedIn page, told which profile (and which PDF) the person is on. */
export function covaroLink(base, { from, pdf } = {}) {
  const u = new URL("/candidates/inbox", base);
  if (from) u.searchParams.set("from", from);
  if (pdf) u.searchParams.set("pdf", pdf);
  return u.toString();
}

/** Just the file's name from where Chrome saved it ("Profile (2).pdf"). */
export function fileName(path) {
  return String(path || "").split(/[\\/]/).pop().slice(0, 80);
}
