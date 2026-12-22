// LinkedIn lists (lib/linkedin-list.ts): a post's comments or a search page, copied and pasted.
// Run: node --no-warnings tests/linkedin-list.test.mjs. Fake people and fake pages only; the markup
// copies the shape of LinkedIn's (links, avatars, screen-reader copies, buttons), not its words.
import assert from "node:assert/strict";
import * as list from "../lib/linkedin-list.ts";
import { profileUrl } from "../lib/linkedin.ts";
import * as live from "../lib/list-live.ts";

let n = 0;
const eq = (a, b, msg) => (assert.deepEqual(a, b, msg), n++);
const yes = (v, msg) => (assert.ok(v, msg), n++);

// --- Profile addresses agree with the rest of the app -----------------------------------------------
for (const raw of [
  "https://www.linkedin.com/in/asha-testcase-1/",
  "linkedin.com/in/Asha-Testcase-1?miniProfileUrn=urn%3Ali%3Afs",
  "https://in.linkedin.com/in/asha-testcase-1",
  "www.linkedin.com/in/ren%C3%A9e-sample#top",
  "https://www.linkedin.com/in/renée-sample",
  "https://www.linkedin.com/company/example-law/",
  "https://www.linkedin.com/in/bad%E0%A4",
  "",
]) eq(list.profileUrl(raw), profileUrl(raw), `same address as lib/linkedin.ts: ${raw}`);

// --- A job post with its comments, as copied in Chrome -----------------------------------------------
const comment = (slug, name, degree, headline, when, text) => `
  <article class="comments-comment-entity">
    <div class="comments-comment-meta__container">
      <a class="comments-comment-meta__image-link" href="/in/${slug}/"><img alt="View ${name}’s profile" src="x.jpg"></a>
      <div class="comments-comment-meta__description-container">
        <a class="comments-comment-meta__description-link" href="/in/${slug}/">
          <h3><span class="comments-comment-meta__description-title">${name}</span><span class="comments-comment-meta__data"> • ${degree}</span></h3>
          <div class="comments-comment-meta__description-subtitle">${headline}</div>
        </a>
        <time>${when}</time>
      </div>
    </div>
    <div class="comments-comment-item__main-content"><span dir="ltr">${text}</span></div>
    <div class="comments-comment-social-bar"><button><span>Like</span></button><span>·</span><button><span>Reply</span></button></div>
  </article>`;
const post = `<html><body><!--StartFragment-->
<div class="feed-shared-update-v2">
  <div class="update-components-actor">
    <a href="https://www.linkedin.com/in/kopal-recruits?miniProfileUrn=urn"><img alt="View Kopal Recruits’ graphic link" src="k.jpg"></a>
    <a href="https://www.linkedin.com/in/kopal-recruits?miniProfileUrn=urn">
      <span><span aria-hidden="true">Kopal Recruits</span><span class="visually-hidden">Kopal Recruits</span></span>
      <span><span aria-hidden="true">Legal recruiter at Example Search</span></span>
    </a>
    <span><span aria-hidden="true">1d • </span></span>
  </div>
  <div class="update-components-text"><span>We&#39;re hiring: Senior Associate, Banking &amp; Finance, Mumbai, 4–6 PQE. Comment &quot;interested&quot;.</span></div>
  <div><span>87</span><button>42 comments</button></div>
  <div><button><span>Like</span></button><button><span>Comment</span></button><button><span>Repost</span></button></div>
  <script>window.tracking = "ignored"</script>
</div>
<div class="comments-comments-list">
  ${comment("asha-testcase-1", "Asha Testcase", "2nd", "Associate at Example Law LLP | Banking &amp; Finance", "2h", "Interested! Reach me at Asha.Test@example.com or 90000 00001.")}
  ${comment("bharat-sample", "Bharat Sample", "3rd+", "Senior Associate at Other Firm &amp; Co", "1d", 'Interested. 5 years PQE in banking. cc <a href="https://www.linkedin.com/in/rahul-mentioned/">Rahul Mentioned</a>')}
  ${comment("kopal-recruits", "Kopal Recruits", "Author", "Legal recruiter at Example Search", "20h", "Thanks Bharat, sent you a message.")}
  ${comment("chitra-dummy", "Chitra Dummy", "2nd", "Legal Counsel | Ex-Example Law", "3h", "Interested 🙂")}
  <button>Load more comments</button>
</div>
<!--EndFragment--></body></html>`;

const a = list.annotate(post, "plain text that should be ignored");
eq(a.refs.map((r) => r.slug), ["kopal-recruits", "asha-testcase-1", "bharat-sample", "rahul-mentioned", "chitra-dummy"], "every profile linked, once, in the order met");
eq(a.refs.map((r) => r.label), ["Kopal Recruits", "Asha Testcase", "Bharat Sample", "Rahul Mentioned", "Chitra Dummy"], "each named from its link");
eq(a.refs[1].url, "https://www.linkedin.com/in/asha-testcase-1", "a tag's address is the clean one");
yes(a.text.includes("[P2] Asha Testcase") && a.text.includes("Associate at Example Law LLP | Banking & Finance"), "names carry their tag; entities are decoded");
yes(a.text.includes("cc [P4] Rahul Mentioned"), "someone @mentioned keeps their tag, inside the comment");
yes(!/^(Like|Reply|Comment|Repost|Load more comments|42 comments|87)$/m.test(a.text), "LinkedIn's buttons and counts are dropped");
yes(!a.text.includes("tracking") && !a.text.includes("View Asha") && !a.text.includes("graphic link"), "scripts and screen-reader labels are dropped");
eq(a.text.split("\n").filter((l) => l.startsWith("[P2] Asha Testcase")).length, 1, "a name shown twice (avatar and link) is kept once");
yes(!a.cut, "a normal paste is read whole");

const fallback = list.listFromLinks(a);
eq(fallback.map((p) => p.name), ["Asha Testcase", "Bharat Sample", "Chitra Dummy"], "without the AI: one person per commenter; the author and the @mentioned are left out");
const asha = fallback[0];
eq([asha.headline, asha.designation, asha.firm], ["Associate at Example Law LLP | Banking & Finance", "Associate", "Example Law LLP"], "the headline gives role and firm");
eq(asha.emails, ["asha.test@example.com"], "an email they wrote is found, lower-cased");
eq(asha.phones, ["90000 00001"], "a phone they wrote is found, as written");
yes(asha.comment?.startsWith("Interested! Reach me"), "and what they wrote");
eq(fallback[1].comment, "Interested. 5 years PQE in banking. cc Rahul Mentioned", "a comment with a mention reads as written, without tags");
eq([fallback[2].designation, fallback[2].firm], [null, null], "a headline that names no current firm gives none (never an Ex- firm)");

// --- A page of search results ------------------------------------------------------------------------
const result = (slug, name, headline, place) => `
  <li class="reusable-search__result-container"><div class="entity-result">
    <div><a href="https://www.linkedin.com/in/${slug}?miniProfileUrn=x"><img alt="${name}" src="p.jpg"></a></div>
    <div class="entity-result__content">
      <span class="entity-result__title-text"><a class="app-aware-link" href="https://www.linkedin.com/in/${slug}?miniProfileUrn=x"><span dir="ltr"><span aria-hidden="true">${name}</span><span class="visually-hidden">View ${name}’s profile</span></span></a></span>
      <span><span aria-hidden="true">• 2nd</span><span class="visually-hidden">2nd degree connection</span></span>
      <div class="entity-result__primary-subtitle">${headline}</div>
      <div class="entity-result__secondary-subtitle">${place}</div>
      <div><button>Connect</button></div>
    </div>
  </div></li>`;
const search = `<ul>${result("dev-placeholder", "Dev Placeholder", "Associate at Southern Partners", "Bengaluru, Karnataka, India")}${result("esha-internal", "Esha Internal", "Principal Associate @ Example Law LLP", "Mumbai")}</ul>`;
const s = list.annotate(search);
eq(s.refs.map((r) => r.label), ["Dev Placeholder", "Esha Internal"], "search results: one tag each");
eq(list.listFromLinks(s).map((p) => [p.name, p.designation, p.firm]), [["Dev Placeholder", "Associate", "Southern Partners"], ["Esha Internal", "Principal Associate", "Example Law LLP"]], "role and firm from each headline");

// --- Plain text only (no links came along) ------------------------------------------------------------
const plain = list.annotate(null, "Asha Testcase\n• 2nd\nAssociate at Example Law\nSee https://www.linkedin.com/in/asha-testcase-1/ for more\nLike\nReply");
eq(plain.refs.map((r) => r.slug), ["asha-testcase-1"], "whole addresses in plain text still become tags");
yes(!/^Like$|^Reply$/m.test(plain.text), "…and the buttons are dropped there too");
eq(list.annotate(null, "Asha Testcase\nAssociate").refs, [], "no links at all: no tags");

// --- Long pastes are read in parts, never cutting someone in half --------------------------------------
const many = list.annotate(`<div>${Array.from({ length: 70 }, (_, i) => comment(`person-${i}`, `Person ${String.fromCharCode(65 + (i % 26))}${i}x`, "2nd", "Associate at Example Law", "1d", `Interested ${i}`)).join("")}</div>`);
const parts = list.splitList(many, 30);
eq(parts.length, 3, "70 people in parts of 30: three parts");
yes(parts.every((p) => /^\[P\d+\]/.test(p.text)), "each part starts with someone's name");
eq(parts.reduce((t, p) => t + p.refs.length, 0), 70, "everyone is in exactly one part");
const huge = list.annotate(`<p>${"word ".repeat(40_000)}</p>`);
yes(huge.cut && huge.text.length <= list.MAX_LIST_CHARS, "a paste past 150,000 characters is cut, and says so");

// --- The AI's list is checked against the page ---------------------------------------------------------
const part = { text: a.text, refs: a.refs, cut: false };
const ai = list.tidyPeople(
  {
    kind: "post_comments",
    people: [
      { name: "Asha Testcase • 2nd", profile: "[P2]", headline: "Associate at Example Law LLP", designation: "Associate", firm: "Example Law LLP", comment: "Interested!", emails: ["ASHA.TEST@example.com", "made.up@example.com"], phones: ["+91 90000 00001", "99999 99999"], pqe_years: 4.26 },
      { name: "Bharat Sample", profile: "P99", firm: "Ex-Southern Partners", pqe_years: 5 },
      { name: "Someone Invented", profile: "P5" },
      { name: "Chitra Dummy", profile: "P2" },
      { name: "Rahul Mentioned" },
    ],
  },
  part,
);
eq(ai.kind, "post_comments", "the kind of page is kept");
eq(ai.people.map((p) => p.name), ["Asha Testcase", "Bharat Sample", "Chitra Dummy", "Rahul Mentioned"], "a name that isn't on the page is dropped");
eq(ai.people[0].slug, "asha-testcase-1", "a tag is turned into the person's address");
eq(ai.people[0].emails, ["asha.test@example.com"], "an email the page doesn't have is dropped");
eq(ai.people[0].phones, ["+91 90000 00001"], "a phone the page doesn't have is dropped");
eq(ai.people[0].pqe_years, 4.3, "PQE they state, to one decimal");
eq(ai.people[1].slug, "bharat-sample", "a tag that doesn't exist is ignored; the name still finds its link");
eq(ai.people[1].firm, null, "never an Ex- firm");
eq(ai.people[2].slug, "chitra-dummy", "a tag already used by someone else is not reused: the name finds the right one");
eq(list.tidyPeople({ people: "nope" }, part).people, [], "an answer of the wrong shape gives nobody");
eq(list.tidyPeople({ kind: "search_results", people: [{ name: "Asha Testcase", comment: "Interested" }] }, part).people[0].comment, null, "no comments in search results");

const merged = list.mergePeople([
  [{ ...ai.people[0], comment: "First part" }],
  [{ ...ai.people[0], comment: "Second part", city: "Mumbai", emails: ["second@example.com"] }],
]);
eq(merged.length, 1, "someone in two parts of a long thread appears once");
eq([merged[0].comment, merged[0].city, merged[0].emails.length], ["First part / Second part", "Mumbai", 2], "…with what both parts said");

// --- Small helpers ----------------------------------------------------------------------------------------
eq(list.findPhones("Call 9000000001 or +91 80000-00002 (2019-2023 at AZB)"), ["9000000001", "+91 80000-00002"], "phones found; years are not phones");
eq(list.findEmails("Mail X@Example.COM. or x@example.com"), ["x@example.com"], "emails found once, lower-cased");
eq(list.splitHeadline("Senior Associate at Khaitan & Co | Ex-AZB"), { designation: "Senior Associate", firm: "Khaitan & Co" }, "role and firm from a headline");
eq(list.splitHeadline("Lawyer | Arbitration"), { designation: null, firm: null }, "no role-at-firm: nothing guessed");
eq(list.cleanName("Asha Testcase (She/Her) 🌸 • 2nd"), "Asha Testcase", "a name without LinkedIn's extras");
yes(list.isNameLike("Ananya Rao-Desai") && !list.isNameLike("View profile") && !list.isNameLike("Message") && !list.isNameLike("Ravi 2"), "what looks like a name");
yes(/Commented on a LinkedIn post \(17 Dec 2026\): “Interested”/.test(list.listNote({ comment: "Interested", headline: "Associate at X" }, "post_comments", "17 Dec 2026")), "the note says where they came from and what they wrote");
yes(/Headline then: Associate at X/.test(list.listNote({ comment: null, headline: "Associate at X" }, "search_results", "17 Dec 2026")), "…and their headline at the time");
yes(/never|Never/.test(list.LIST_SYSTEM) && /record age, gender, religion, caste/.test(list.LIST_SYSTEM), "the AI is told never to record anything sensitive");
eq(list.listTool().input_schema.properties.people.items.required, ["name"], "the tool asks for people with names");

// --- One person at a time, and practice areas from the firm's own list ----------------------------------
const one = list.personReader(part, ["Banking & Finance", "Disputes"]);
eq(one({ name: "Asha Testcase", profile: "P2", practice_areas: ["banking & finance", "Space Law"] }).practice_areas, ["Banking & Finance"], "a practice area is the firm's own, spelled its way; others are dropped");
eq(one({ name: "Asha Testcase", profile: "P2" }), null, "the same person twice is read once");
eq(one({ name: "Someone Invented" }), null, "someone who isn't on the page isn't read");
eq(one({ name: "Chitra Dummy" }).slug, "chitra-dummy", "the next person still finds their link");
yes(JSON.stringify(list.listTool(["Disputes"])).includes('"enum":["Disputes"]') && !JSON.stringify(list.listTool()).includes("practice_areas"), "the AI may only pick from the firm's list, and isn't asked without one");

// --- What was pasted, beside the people ------------------------------------------------------------------
const pasted = list.pastedEntries(a);
eq(pasted.map((e) => [e.name, e.author]), [["Kopal Recruits", true], ["Asha Testcase", false], ["Bharat Sample", false], ["Kopal Recruits", true], ["Chitra Dummy", false]], "one entry per comment, the author's marked; someone @mentioned isn't one");
eq([pasted[1].headline, pasted[2].text], ["Associate at Example Law LLP | Banking & Finance", "Interested. 5 years PQE in banking. cc Rahul Mentioned"], "each with their headline and words");
const long = list.pastedEntries(many);
eq([long.length, long[29].part, long[30].part, long[69].part], [70, 0, 1, 2], "each in the part it's read in, the same parts as the reader's");
eq(list.pastedEntries(list.annotate(null, "Asha Testcase\nAssociate\n\nBharat Sample\nInterested")).map((e) => e.text), ["Asha Testcase Associate", "Bharat Sample Interested"], "a paste without links is shown as its blocks of text");

// --- Where someone stands ---------------------------------------------------------------------------------
const match = (over) => ({ candidate_id: "c", full_name: "Asha Testcase", matched_on: "linkedin", on_mandate: false, blocked: false, deletion_requested: false, ...over });
const at = (matches, at_client = false) => list.standing({ matches, at_client });
eq([at([]), at([match()]), at([match({ blocked: true })]), at([], true), at([match({ on_mandate: true, blocked: true })]), at([match({ matched_on: "name" })]), at([match({ deletion_requested: true })])],
  ["new", "known", "conflict", "client", "on", "maybe", "gone"], "new, known, conflict, at the client, on it already, maybe, asked to be deleted");
eq(["new", "known", "conflict", "client", "on", "maybe", "gone"].filter(list.startsTicked), ["new", "known"], "only new people and free ones already here start ticked: a shared name waits for a person");

// --- The reading, as the page sees it ----------------------------------------------------------------------
const who = (name) => list.listFromLinks(a).find((p) => p.name === name);
const say = (s, ...events) => events.reduce(live.onEvent, s);
let s1 = say(live.begin("other"), { t: "start", how: "ai" }, { t: "kind", kind: "post_comments" }, { t: "person", n: 0, part: 0, person: who("Asha Testcase") });
eq([s1.phase, s1.kind, s1.people[0].checked], ["reading", "post_comments", false], "someone lands before they're checked");
let p1 = live.progress(pasted, s1);
eq([p1.read, p1.current, p1.tags], [2, 1, ["author", "pulled", null, null, null]], "the reading has got to Asha's comment; nothing after it is claimed as read");
s1 = say(s1, { t: "checked", rows: [{ n: 0, matches: [match({ blocked: true })], at_client: false }] }, { t: "fits", n: 0, fits: [{ mandate_id: "m", label: "JSA, TMT", sure: true }] }, { t: "person", n: 1, part: 0, person: who("Bharat Sample") });
eq([list.standing(s1.people[0]), s1.people[0].fits.length, s1.people[1].checked], ["conflict", 1, false], "the check fills in on the right person");

const cutShort = live.endEarly(s1, "Stopped early.");
eq([cutShort.phase, cutShort.result.people.map((p) => p.name), cutShort.result.note], ["done", ["Asha Testcase"], "Stopped early."], "stopped part-way: whoever was checked can still be added, the rest are left out");
eq(live.progress(pasted, cutShort).tags, ["author", "pulled", null, null, null], "…and comments never reached aren't called skipped");
eq(live.endEarly(say(live.begin("other"), { t: "start", how: "ai" }), "Dropped.").phase, "failed", "stopped before anyone was checked: it says so");

const entry = (name, extra = {}) => ({ ...who(name), matches: [], at_client: false, fits: [], ...extra });
const done = say(s1, { t: "part", part: 0 }, { t: "done", ns: [1, 0, 2], result: { kind: "post_comments", how: "ai", note: null, people: [entry("Bharat Sample"), entry("Asha Testcase", { at_client: true }), entry("Chitra Dummy")] } });
eq(done.people.map((p) => [p.n, p.person.name]), [[0, "Asha Testcase"], [1, "Bharat Sample"], [2, "Chitra Dummy"]], "the finished list keeps people where they landed");
eq([list.standing(done.people[0]), [...live.resultIndex(done)]], ["client", [[0, 1], [1, 0], [2, 2]]], "…with its own answer about each, and the tick that goes with them");
p1 = live.progress(pasted, done);
eq([p1.read, p1.current, p1.tags], [5, -1, ["author", "pulled", "pulled", "author", "pulled"]], "at the end every comment is accounted for");
eq(live.endEarly(done, "Dropped."), done, "a finished list isn't undone by the connection closing");
eq(say(live.begin("other"), { t: "error", error: "Couldn't find anyone." }).error, "Couldn't find anyone.", "an error is shown as it came");

// Three parts read at once: the page follows the first unfinished one, and marks the others as they come.
const person = (i) => ({ ...who("Asha Testcase"), name: long[i].name, slug: long[i].slug });
const many1 = say(live.begin("post_comments"), { t: "person", n: 0, part: 1, person: person(32) }, { t: "person", n: 1, part: 0, person: person(4) });
eq([live.progress(long, many1).current, live.progress(long, many1).read, live.progress(long, many1).tags[32]], [4, 8, "pulled"], "it follows the first part; five read there, three in the next");
eq(live.progress(long, say(many1, { t: "part", part: 0 })).current, 32, "then moves to the next part, where that one has got to");

console.log(`linkedin lists: ${n} checks passed`);
