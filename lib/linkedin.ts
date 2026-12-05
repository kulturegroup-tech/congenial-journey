// LinkedIn addresses and pasted profiles. Covaro never reads LinkedIn itself: a person brings a profile
// in with LinkedIn's own Save to PDF, or by copying the page and pasting it. These helpers only tidy
// what they brought. No imports, so the tests load it straight from Node (tests/linkedin.test.mjs).
// The Chrome extension keeps its own copy of profileUrl (extension/lib.js); the tests hold the two
// to the same answers.

/** Every kind of member-profile address becomes https://www.linkedin.com/in/<name>, or null. */
export function profileUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = /(?:^|[/.@\s"'(])linkedin\.com\/in\/([^/?#\s"'<>)]+)/i.exec(String(raw).trim());
  if (!m) return null;
  let slug = m[1];
  try {
    // Keep the address's own spelling of non-English names (%C3%A9), but never a half-decoded one.
    slug = encodeURIComponent(decodeURIComponent(slug));
  } catch {
    return null;
  }
  slug = slug.toLowerCase();
  if (!slug || slug.length > 120) return null;
  return `https://www.linkedin.com/in/${slug}`;
}

/**
 * The owner's address in a copied profile page. A copied page links to other people too (People also
 * viewed, recommendations), so the owner is the one with the links only a profile has about itself
 * (its contact info, its full experience, its activity), and failing those, the most-linked one.
 */
export function ownerProfileUrl(copied: string): string | null {
  const own = new Map<string, number>();
  const any = new Map<string, number>();
  // Full addresses, and the site's own short ones (href="/in/…") in copied HTML.
  const re = /(?:linkedin\.com|href=["'])\/in\/([^/?#\s"'<>)]+)(\/[^\s"'<>)]*)?/gi;
  for (const m of copied.matchAll(re)) {
    const url = profileUrl(`linkedin.com/in/${m[1]}`);
    if (!url) continue;
    any.set(url, (any.get(url) ?? 0) + 1);
    if (/^\/(overlay\/contact-info|details\/|recent-activity)/i.test(m[2] ?? "")) own.set(url, (own.get(url) ?? 0) + 1);
  }
  const top = (counts: Map<string, number>) => [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return top(own) ?? top(any);
}

/** Copied HTML to plain text: links' words kept, menus' line breaks kept, everything else dropped. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|section|tr|ul|ol|header|footer|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const MAX_PASTE_CHARS = 60_000;
export const MIN_PASTE_CHARS = 200;

/** A pasted profile, ready to read: tidied, cut to size, or a reason it can't be used. */
export function tidyPaste(text: string): { text: string } | { error: string } {
  const t = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (t.length < MIN_PASTE_CHARS) return { error: "That's too little to read. On the profile, select everything (Ctrl or Cmd + A), copy it, and paste it here." };
  if (!/experience|education|about|connections|followers/i.test(t))
    return { error: "This doesn't look like a LinkedIn profile. Open the person's profile, select everything, copy it and paste it here." };
  return { text: t.slice(0, MAX_PASTE_CHARS) };
}

/** What the AI is told about a profile, so it reads it like a CV and ignores LinkedIn's page around it. */
export function linkedinHint(source: "linkedin_pdf" | "linkedin_paste"): string {
  return source === "linkedin_pdf"
    ? "This is a LinkedIn profile saved with LinkedIn's Save to PDF, not a CV. Read it the same way. Its Experience section lists each role with dates; its Contact block may give the profile's LinkedIn address."
    : "This is text copied from a LinkedIn profile page, not a CV. Read it the same way, but only about the person whose profile it is (the name at the top). Ignore LinkedIn's menus, buttons, ads, \"People also viewed\", recommendations and anyone else named on the page.";
}
