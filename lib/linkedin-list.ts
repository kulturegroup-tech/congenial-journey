// LinkedIn lists: the comments under a job post, or a page of people search results, that a person
// copied on LinkedIn and pasted into Covaro. Covaro never opens LinkedIn; everything here only reads
// what was pasted. The copied page carries its links, and a link to linkedin.com/in/<name> is the one
// thing that says who someone is, so the text is kept with a short tag ([P3]) where each profile link
// was. The AI lists the people from that (lib/ai/list-reader.ts) and can only point at tags that exist;
// without the AI, the links alone still give names.
// No imports, so tests/linkedin-list.test.mjs loads it straight from Node. profileUrl here must agree
// with lib/linkedin.ts; the tests hold the two to the same answers.

export type Ref = { ref: string; slug: string; url: string; label: string | null };
export type Annotated = { text: string; refs: Ref[]; cut: boolean };

export type ListKind = "post_comments" | "search_results" | "other";

export type ListPerson = {
  name: string;
  /** https://www.linkedin.com/in/<slug>, when the paste linked them */
  url: string | null;
  slug: string | null;
  headline: string | null;
  designation: string | null;
  firm: string | null;
  city: string | null;
  comment: string | null;
  emails: string[];
  phones: string[];
  pqe_years: number | null;
};

/** Someone in a pasted list who may already be here (people_already_here). */
export type ListMatch = {
  candidate_id: string;
  full_name: string;
  current_firm: string | null;
  pqe_today: number | null;
  owner_id: string | null;
  last_called_at: string | null;
  has_linkedin: boolean;
  matched_on: string;
  on_mandate: boolean;
  blocked: boolean;
  deletion_requested: boolean;
};
export type ListEntry = ListPerson & { matches: ListMatch[]; at_client: boolean };
export type ListReply = { people: ListEntry[]; kind: ListKind; how: "ai" | "links"; note: string | null } | { error: string };

/** Long pastes are read in parts; past this much text the rest is left out (and the person told). */
export const MAX_LIST_CHARS = 150_000;
export const MAX_LIST_PEOPLE = 300;

/** Every kind of member-profile address becomes https://www.linkedin.com/in/<name>, or null. (As lib/linkedin.ts.) */
export function profileUrl(raw: string | null | undefined): string | null {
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

/** A link in copied HTML to someone's profile: the site's own short form (/in/…) or the full address. */
function profileFromHref(href: string): string | null {
  const h = href.trim();
  if (/^\/in\//i.test(h)) return profileUrl(`linkedin.com${h}`);
  if (/^https?:\/\/([a-z]{2,3}\.|www\.)?linkedin\.com\/in\//i.test(h)) return profileUrl(h);
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", middot: "·", bull: "•", hellip: "…", ndash: "–", mdash: "—" };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "") : null;
};

const BLOCK = new Set(["address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "section", "table", "td", "th", "tr", "ul"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
// Never text to read: code, drawings, buttons (Like, Reply, Connect…), and screen-reader copies.
const SKIP = new Set(["script", "style", "svg", "noscript", "template", "button", "select", "option", "head", "title"]);
const HIDDEN_CLASS = /\b(visually-hidden|a11y-text|sr-only|screen-reader-text)\b/i;

/** "View Asha Testcase’s profile" (an avatar's alt text, or a screen-reader label) → "Asha Testcase". */
function nameFromViewLabel(s: string): string | null {
  const m = /^\s*View\s+(.+?)[’']s?\s+(?:profile|graphic link)\b/i.exec(s);
  return m ? m[1].trim() : null;
}

/** Looks like a person's name: 1 to 6 words of letters, no digits, not one of LinkedIn's labels. */
export function isNameLike(s: string | null | undefined): boolean {
  if (!s) return false;
  const t = s.trim();
  if (t.length < 2 || t.length > 80 || /\d|@|https?:/i.test(t)) return false;
  if (/^(view|see|show|connect|message|follow|following|more|like|reply|comment|send|share|repost|load|report|hide|pending|author|premium)\b/i.test(t)) return false;
  const words = t.split(/\s+/);
  return words.length <= 6 && words.every((w) => /^[\p{L}][\p{L}\p{M}.'’-]*$/u.test(w));
}

/** A tidy name: LinkedIn's extras ("• 2nd", pronouns, emoji, "(She/Her)") taken off. */
export function cleanName(s: string | null | undefined): string {
  return (s ?? "")
    .replace(/\[P\d+\]/g, " ")
    .replace(/[•·]\s*(1st|2nd|3rd\+?|Author|You)\b.*$/i, " ")
    .replace(/\((?:he|she|they)\/\w+\)/gi, " ")
    .replace(/\b(?:he|she|they)\/(?:him|her|them)\b/gi, " ")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// LinkedIn's own words that are never about a person: dropped so the text stays short.
const NOISE = new RegExp(
  "^(" +
    [
      "like", "reply", "comment", "comments", "repost", "send", "share", "follow", "following", "connect", "message", "more", "pending",
      "load more comments", "load previous replies", "load more replies", "see more", "…see more", "\\.\\.\\.see more", "show more", "show less",
      "most relevant", "most recent", "celebrate", "support", "love", "insightful", "funny", "report", "report this comment", "edited",
      "add a comment…", "add a comment...", "open emoji keyboard", "status is (online|offline|reachable|away)", "view (my )?profile",
      "(1st|2nd|3rd\\+?) degree connection", "\\d+ (reactions?|comments?|repl(y|ies)|reposts?|followers?|likes?)", "\\d{1,4}", "[•·|]",
    ].join("|") +
    ")$",
  "i",
);

/**
 * A copied page, as text with a tag before each link to someone's profile: "[P1] Asha Testcase".
 * Takes the clipboard's HTML (which keeps the links) and falls back to its plain text.
 */
export function annotate(html: string | null | undefined, plain?: string | null): Annotated {
  const refs = new Map<string, Ref>();
  const refFor = (url: string): Ref => {
    let r = refs.get(url);
    if (!r) {
      r = { ref: `P${refs.size + 1}`, slug: url.slice("https://www.linkedin.com/in/".length), url, label: null };
      refs.set(url, r);
    }
    return r;
  };
  const labelFor = (r: Ref, candidate: string | null) => {
    const name = cleanName(candidate);
    if (!r.label && isNameLike(name)) r.label = name;
  };

  let out = "";
  if (html && /<[a-z!]/i.test(html)) {
    type Frame = { tag: string; skip: boolean; ref: Ref | null; tagged: boolean };
    const stack: Frame[] = [];
    const skipping = () => stack.some((f) => f.skip);
    const anchor = () => {
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === "a") return stack[i];
      return null;
    };
    const body = html.replace(/<!--[\s\S]*?-->/g, "");
    const re = /<(\/?)([a-zA-Z][\w:-]*)([^>]*)>|([^<]+)/g;
    for (const m of body.matchAll(re)) {
      if (m[4] !== undefined) {
        if (skipping()) continue;
        const text = decode(m[4]).replace(/\s+/g, " ");
        if (!text.trim()) {
          out += text;
          continue;
        }
        const a = anchor();
        if (a?.ref) {
          const viewName = nameFromViewLabel(text);
          if (viewName) {
            labelFor(a.ref, viewName);
            continue;
          }
          if (!a.tagged) {
            out += ` [${a.ref.ref}] `;
            a.tagged = true;
          }
          labelFor(a.ref, text);
        }
        out += text;
        continue;
      }
      const closing = m[1] === "/";
      const tag = m[2].toLowerCase();
      const rest = m[3] ?? "";
      if (closing) {
        const at = stack.map((f) => f.tag).lastIndexOf(tag);
        if (at >= 0) stack.length = at;
        if (BLOCK.has(tag)) out += "\n";
        continue;
      }
      if (tag === "img") {
        const a = anchor();
        const alt = attr(rest, "alt");
        if (a?.ref && alt && !skipping()) {
          const name = nameFromViewLabel(alt) ?? (isNameLike(cleanName(alt)) ? cleanName(alt) : null);
          if (name) {
            labelFor(a.ref, name);
            if (!a.tagged) {
              out += `\n[${a.ref.ref}] ${name}\n`;
              a.tagged = true;
            }
          }
        }
        continue;
      }
      if (BLOCK.has(tag)) out += "\n";
      if (VOID.has(tag) || /\/\s*$/.test(rest)) continue;
      const href = tag === "a" ? attr(rest, "href") : null;
      const url = href ? profileFromHref(href) : null;
      // Screen-reader copies ("View Asha’s profile", "2nd degree connection") and hidden elements.
      // (aria-hidden marks the visible copy, which is the one to keep.)
      const hidden = HIDDEN_CLASS.test(attr(rest, "class") ?? "") || /(^|\s)hidden(\s|=|$)/i.test(rest);
      stack.push({ tag, skip: SKIP.has(tag) || hidden, ref: url ? refFor(url) : null, tagged: false });
    }
  } else {
    // Plain text only: whole addresses, if any were copied, become tags.
    out = (plain ?? html ?? "").replace(/(?:https?:\/\/)?(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/[^\s/?#"'<>)]+\/?(?:\?[^\s]*)?/gi, (m) => {
      const url = profileUrl(m);
      return url ? ` [${refFor(url).ref}] ` : m;
    });
  }

  // Lines: trimmed, LinkedIn's buttons and counts dropped, repeats (screen-reader copies) dropped.
  const lines: string[] = [];
  let lastText = "";
  const bare = (l: string) => l.replace(/^\[P\d+\]\s*/, "");
  for (const raw of out.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+/g, " ").replace(/\[(P\d+)\]\s+\[\1\]/g, "[$1]").trim();
    if (!line) {
      if (lines.length && lines[lines.length - 1] !== "") lines.push("");
      continue;
    }
    if (NOISE.test(bare(line))) continue;
    // The same words again straight after (a name shown twice): keep one, the one with the tag and
    // the most words ("[P1] Asha Testcase" then "[P1] Asha Testcase • 2nd" is one line).
    if (lastText === line || (lastText && bare(lastText) === line)) continue;
    if (lastText && (lastText === bare(line) || (/^\[P\d+\]/.test(lastText) && line.startsWith(lastText + " ")))) {
      const at = lines.lastIndexOf(lastText);
      lines.length = at;
      lines.push(line);
      lastText = line;
      continue;
    }
    lines.push(line);
    lastText = line;
  }
  let text = lines.join("\n").trim();
  const cut = text.length > MAX_LIST_CHARS;
  if (cut) text = text.slice(0, text.lastIndexOf("\n", MAX_LIST_CHARS) > 0 ? text.lastIndexOf("\n", MAX_LIST_CHARS) : MAX_LIST_CHARS);
  // Only the tags still in the text, numbered as they first appear.
  const used = [...refs.values()].filter((r) => text.includes(`[${r.ref}]`));
  return { text, refs: used, cut };
}

/**
 * The page cut into entries: a new one starts at each line that begins with someone else's tag (a
 * comment, a reply, a search result). A tag in the middle of a line is someone @mentioned inside a
 * comment, not someone who wrote one, and the same tag twice in a row (avatar, then name) is one entry.
 */
function entries(lines: string[], refs: Ref[]): { ref: Ref; start: number; end: number }[] {
  const byTag = new Map(refs.map((r) => [r.ref, r]));
  const out: { ref: Ref; start: number; end: number }[] = [];
  lines.forEach((l, i) => {
    const m = /^\[(P\d+)\]/.exec(l);
    const ref = m ? byTag.get(m[1]) : undefined;
    if (!ref || out[out.length - 1]?.ref === ref) return;
    if (out.length) out[out.length - 1].end = i;
    out.push({ ref, start: i, end: lines.length });
  });
  return out;
}

/** Each person's first entry, in order: where they first speak or appear. */
function startLines(lines: string[], refs: Ref[]): { ref: Ref; line: number; end: number }[] {
  const seen = new Set<string>();
  return entries(lines, refs)
    .filter((e) => (seen.has(e.ref.ref) ? false : (seen.add(e.ref.ref), true)))
    .map((e) => ({ ref: e.ref, line: e.start, end: e.end }));
}

/** Tags LinkedIn marks "Author" anywhere (beside their name, or on the next lines): the post's author. */
function authorTags(lines: string[]): Set<string> {
  const out = new Set<string>();
  lines.forEach((l, i) => {
    const m = /^\[(P\d+)\]/.exec(l);
    if (!m) return;
    if (/[•·]\s*author\b/i.test(l) || lines.slice(i + 1, i + 3).some((n) => /^[•·]?\s*author$/i.test(n.trim()))) out.add(m[1]);
  });
  return out;
}

/**
 * Splits a long paste into parts of about `per` people each, always at the line where someone new
 * starts, so no one is cut in half. Each part keeps the tags that appear in it.
 */
export function splitList(a: Annotated, per = 30, maxChars = 40_000): Annotated[] {
  const lines = a.text.split("\n");
  const startsAt = new Map(entries(lines, a.refs).map((e) => [e.start, e.ref.ref]));
  const cutsAt: number[] = [];
  const people = new Set<string>();
  let chars = 0;
  let last = 0;
  for (let i = 0; i < lines.length; i++) {
    const tag = startsAt.get(i);
    if (tag !== undefined && i > last && (people.size >= per || chars >= maxChars)) {
      cutsAt.push(i);
      last = i;
      people.clear();
      chars = 0;
    }
    if (tag !== undefined) people.add(tag);
    chars += lines[i].length + 1;
  }
  const bounds = [0, ...cutsAt, lines.length];
  const parts: Annotated[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const text = lines.slice(bounds[i], bounds[i + 1]).join("\n").trim();
    if (!text) continue;
    parts.push({ text, refs: a.refs.filter((r) => text.includes(`[${r.ref}]`)), cut: false });
  }
  return parts;
}

const DEGREE = /^[•·]?\s*(1st|2nd|3rd\+?|Author|You|Following|Premium|Verified|Open to work|Hiring)\b/i;
const WHEN = /^(\d+\s?(s|m|h|d|w|mo|y|yr|min|mins|hr|hrs|hour|hours|day|days|week|weeks|month|months|year|years)( ago)?|now|just now)(\s*[•·]\s*(edited)?)?$/i;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+\s?\d{1,3}[\s-]?)?(?:\d[\s-]?){9,12}\d/g;

/** Email addresses written in a piece of text, lower-cased, no repeats. */
export function findEmails(s: string): string[] {
  return [...new Set((s.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase().replace(/\.+$/, "")))].slice(0, 4);
}

/** Phone numbers written in a piece of text (10 to 13 digits), as written. Dates and years aren't numbers. */
export function findPhones(s: string): string[] {
  const out: string[] = [];
  for (const m of s.match(PHONE_RE) ?? []) {
    const digits = m.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 13) continue;
    if (/^(19|20)\d{2}[\s-]?(19|20)\d{2}$/.test(m.trim())) continue;
    if (!out.some((o) => o.replace(/\D/g, "").endsWith(digits.slice(-10)))) out.push(m.trim());
  }
  return out.slice(0, 3);
}

/** "Senior Associate at Khaitan & Co | Ex-AZB" → role and firm. Anything less clear: neither. */
export function splitHeadline(h: string | null | undefined): { designation: string | null; firm: string | null } {
  const first = (h ?? "").split(/\s+[|•·]\s+|\s\|\s?|\s+-\s+(?=[A-Z])/)[0]?.trim() ?? "";
  const m = /^(.{2,80}?)\s+(?:at|@)\s+(.{2,80})$/i.exec(first);
  if (!m) return { designation: null, firm: null };
  const firm = m[2].replace(/[.,;]+$/, "").trim();
  return /^ex[- ]/i.test(firm) ? { designation: m[1].trim(), firm: null } : { designation: m[1].trim(), firm };
}

/**
 * Without the AI: one person per profile link, named from the link, with the headline that follows
 * the name and any email or phone they wrote. Rougher than the AI's list, never made up.
 */
export function listFromLinks(a: Annotated): ListPerson[] {
  const lines = a.text.split("\n");
  const starts = startLines(lines, a.refs);
  // The post's author answers in the thread but didn't apply to their own post.
  const authors = authorTags(lines);
  const people: ListPerson[] = [];
  starts.forEach(({ ref, line, end }) => {
    if (!ref.label || authors.has(ref.ref)) return;
    const block = lines.slice(line, end);
    const all = block.map((l) => l.replace(/\[P\d+\]\s*/g, "").trim()).filter(Boolean);
    const rest = all
      .slice(1)
      .map((l) => l.replace(/^[•·]\s*(1st|2nd|3rd\+?)\s*/i, "").trim())
      .filter((l) => l && !DEGREE.test(l) && cleanName(l) !== ref.label);
    const headline = rest.find((l) => !WHEN.test(l)) ?? null;
    const whenAt = rest.findIndex((l) => WHEN.test(l));
    const comment = whenAt >= 0 ? rest.slice(whenAt + 1).join(" ").slice(0, 300).trim() || null : null;
    const blockText = block.join("\n");
    const { designation, firm } = splitHeadline(headline);
    people.push({
      name: ref.label,
      url: ref.url,
      slug: ref.slug,
      headline: headline ? headline.slice(0, 200) : null,
      designation,
      firm,
      city: null,
      comment,
      emails: findEmails(blockText),
      phones: findPhones(blockText),
      pqe_years: null,
    });
  });
  return people.slice(0, MAX_LIST_PEOPLE);
}

export const LIST_TOOL_NAME = "record_people";

/** What the AI is told. Strict: people from the page only, tags as written, nothing sensitive. */
export const LIST_SYSTEM = `You read text a recruiter at a legal recruitment firm in India copied from LinkedIn: usually the comments under a job post, or a page of people search results. List the people in it with the record_people tool.

A tag like [P12] in the text marks a link to that person's own LinkedIn profile. It sits just before their name.

Rules:
- One entry per person who commented, or per search result. Skip the post's author (marked "Author", or the name above the post itself), anyone only @mentioned or tagged inside someone else's comment, companies and pages, LinkedIn's menus and buttons, ads, "People also viewed" and "People you may know".
- profile: the [P…] tag just before that person's own name, exactly as written. Leave it out if their name has none. Never make one up.
- name: as written, without "• 2nd", pronouns or emoji.
- headline: their headline as written (often "Role at Firm | …").
- designation and firm: only when clearly stated in their headline or comment: "Senior Associate at Khaitan & Co" gives designation "Senior Associate" and firm "Khaitan & Co". Never an "Ex-" firm.
- city: only if the page shows one for them (search results show a location).
- comment: what they wrote, under 300 characters, as written. Leave it out for search results.
- emails and phones: only ones written in their own comment.
- pqe_years: only if they state their experience in years ("5 years PQE", "3 yrs exp"), as a number.
- Never record age, gender, religion, caste, marital status, family or health, even if written.`;

export function listTool() {
  const text = (description: string) => ({ type: "string", description });
  return {
    name: LIST_TOOL_NAME,
    description: "Record the people found in the copied LinkedIn page.",
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["post_comments", "search_results", "other"], description: "What the page is" },
        people: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: text("Their name as written"),
              profile: text("The [P…] tag before their name, e.g. P12"),
              headline: text("Their headline as written"),
              designation: text("Their current role, e.g. Associate"),
              firm: text("Their current firm"),
              city: text("Their city, if shown"),
              comment: text("What they wrote, under 300 characters"),
              emails: { type: "array", items: { type: "string" } },
              phones: { type: "array", items: { type: "string" } },
              pqe_years: { type: "number", description: "Years of experience they state" },
            },
            required: ["name"],
          },
        },
      },
      required: ["kind", "people"],
    },
  };
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");

/**
 * The AI's list for one part of a paste → people we can trust the shape of. A person whose name isn't
 * in the text is dropped; a tag that isn't in this part is ignored; an email or phone that isn't
 * written in the text is dropped. Nothing the AI adds survives unless the page said it.
 */
export function tidyPeople(raw: unknown, part: Annotated): { kind: ListKind; people: ListPerson[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const kind: ListKind = r.kind === "post_comments" || r.kind === "search_results" ? r.kind : "other";
  const hay = fold(part.text);
  const digits = part.text.replace(/\D/g, "");
  const byRef = new Map(part.refs.map((x) => [x.ref, x]));
  const byLabel = new Map<string, Ref[]>();
  for (const x of part.refs) if (x.label) byLabel.set(fold(x.label), [...(byLabel.get(fold(x.label)) ?? []), x]);
  const taken = new Set<string>();
  const people: ListPerson[] = [];
  for (const item of Array.isArray(r.people) ? r.people.slice(0, MAX_LIST_PEOPLE) : []) {
    const p = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const name = cleanName(str(p.name, 120));
    if (name.length < 2 || !hay.includes(fold(name))) continue;
    if (people.some((x) => fold(x.name) === fold(name))) continue;
    const tag = str(p.profile, 12)?.replace(/[[\]\s]/g, "").toUpperCase() ?? null;
    let ref = tag && /^P\d+$/.test(tag) ? (byRef.get(tag) ?? null) : null;
    // A tag already given to someone else, or on a link with another name: find theirs by name instead.
    const other = (r: Ref) => !!r.label && !fold(r.label).includes(fold(name)) && !fold(name).includes(fold(r.label));
    if (ref && (taken.has(ref.ref) || other(ref))) ref = null;
    if (!ref) {
      const same = byLabel.get(fold(name));
      if (same?.length === 1 && !taken.has(same[0].ref)) ref = same[0];
    }
    if (ref) taken.add(ref.ref);
    const emails = (Array.isArray(p.emails) ? p.emails : [])
      .map((e) => str(e, 120)?.toLowerCase().replace(/^mailto:/, "") ?? "")
      .filter((e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e) && hay.includes(e))
      .slice(0, 4);
    const phones = (Array.isArray(p.phones) ? p.phones : [])
      .map((x) => str(x, 40) ?? "")
      .filter((x) => {
        const d = x.replace(/\D/g, "");
        return d.length >= 10 && d.length <= 13 && digits.includes(d.slice(-10));
      })
      .slice(0, 3);
    const pqe = typeof p.pqe_years === "number" && Number.isFinite(p.pqe_years) && p.pqe_years >= 0 && p.pqe_years <= 50 ? Math.round(p.pqe_years * 10) / 10 : null;
    const firm = str(p.firm, 120);
    people.push({
      name,
      url: ref?.url ?? null,
      slug: ref?.slug ?? null,
      headline: str(p.headline, 200),
      designation: str(p.designation, 120),
      firm: firm && !/^ex[- ]/i.test(firm) ? firm : null,
      city: str(p.city, 60),
      comment: kind === "search_results" ? null : str(p.comment, 300),
      emails: [...new Set(emails)],
      phones,
      pqe_years: pqe,
    });
  }
  return { kind, people };
}

/** The parts' lists as one: someone found in two parts (a long thread) appears once. */
export function mergePeople(parts: ListPerson[][]): ListPerson[] {
  const out: ListPerson[] = [];
  for (const p of parts.flat()) {
    const twin = out.find((o) => (p.slug && o.slug === p.slug) || (!p.slug && !o.slug && fold(o.name) === fold(p.name)));
    if (!twin) {
      out.push(p);
      continue;
    }
    twin.headline ??= p.headline;
    twin.designation ??= p.designation;
    twin.firm ??= p.firm;
    twin.city ??= p.city;
    twin.pqe_years ??= p.pqe_years;
    if (p.comment && p.comment !== twin.comment) twin.comment = [twin.comment, p.comment].filter(Boolean).join(" / ").slice(0, 300);
    twin.emails = [...new Set([...twin.emails, ...p.emails])].slice(0, 4);
    twin.phones = [...new Set([...twin.phones, ...p.phones])].slice(0, 3);
  }
  return out.slice(0, MAX_LIST_PEOPLE);
}

/** What goes in a new (or known) candidate's notes about where they came from. */
export function listNote(p: Pick<ListPerson, "comment" | "headline">, kind: ListKind, dateLabel: string): string {
  const lines =
    kind === "search_results"
      ? [`Found in a LinkedIn search (${dateLabel}).`]
      : kind === "post_comments"
        ? [`Commented on a LinkedIn post (${dateLabel})${p.comment ? `: “${p.comment}”` : "."}`]
        : [`From a LinkedIn list (${dateLabel})${p.comment ? `: “${p.comment}”` : "."}`];
  if (p.headline) lines.push(`Headline then: ${p.headline}`);
  return lines.join("\n");
}

/** "41 people", "1 person". */
export const peopleCount = (n: number) => (n === 1 ? "1 person" : `${n} people`);
