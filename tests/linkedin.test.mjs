// LinkedIn capture helpers: the app's (lib/linkedin.ts) and the Chrome extension's (extension/lib.js).
// Run: node --no-warnings tests/linkedin.test.mjs. Fake people only.
import assert from "node:assert/strict";
import { htmlToText, linkedinHint, ownerProfileUrl, profileUrl, tidyPaste } from "../lib/linkedin.ts";
import * as ext from "../extension/lib.js";

let n = 0;
const eq = (a, b, msg) => (assert.deepEqual(a, b, msg), n++);
const yes = (v, msg) => (assert.ok(v, msg), n++);

// --- Profile addresses: every form becomes one, and the app and the extension agree ---------------
const addresses = [
  ["https://www.linkedin.com/in/asha-testcase-1/", "https://www.linkedin.com/in/asha-testcase-1"],
  ["linkedin.com/in/Asha-Testcase-1", "https://www.linkedin.com/in/asha-testcase-1"],
  ["https://in.linkedin.com/in/asha-testcase-1?trk=people-guest", "https://www.linkedin.com/in/asha-testcase-1"],
  ["https://www.linkedin.com/in/asha-testcase-1/details/experience/", "https://www.linkedin.com/in/asha-testcase-1"],
  ["www.linkedin.com/in/ren%C3%A9e-sample#top", "https://www.linkedin.com/in/ren%c3%a9e-sample"],
  ["https://www.linkedin.com/in/renée-sample", "https://www.linkedin.com/in/ren%c3%a9e-sample"],
  ["Profile: linkedin.com/in/asha-testcase-1 (LinkedIn)", "https://www.linkedin.com/in/asha-testcase-1"],
  ["https://www.linkedin.com/company/example-law/", null],
  ["https://www.notlinkedin.com/in/someone", null],
  ["https://www.linkedin.com/in/bad%E0%A4", null],
  ["", null],
  [null, null],
];
for (const [raw, want] of addresses) {
  eq(profileUrl(raw), want, `app: ${raw}`);
  eq(ext.profileUrl(raw), want, `extension: ${raw}`);
}
yes(/^https:\/\/www\.linkedin\.com\/in\/[^/?#\s]+$/.test(profileUrl("linkedin.com/in/x-y-z")), "matches the database's check on cv_inbox.profile_url");

// --- Whose profile a copied page is ----------------------------------------------------------------
const page = `
  <a href="https://www.linkedin.com/in/asha-testcase-1/overlay/contact-info/">Contact info</a>
  <a href="/in/asha-testcase-1/details/experience/">Show all experiences</a>
  <h2>People also viewed</h2>
  <a href="https://www.linkedin.com/in/someone-else-2/">Someone Else</a>
  <a href="https://www.linkedin.com/in/someone-else-2/">Someone Else</a>
  <a href="https://www.linkedin.com/in/someone-else-2/">Message</a>`;
eq(ownerProfileUrl(page), "https://www.linkedin.com/in/asha-testcase-1", "the owner is the one with contact info and full experience, however often others are linked");
eq(ownerProfileUrl("linkedin.com/in/only-one and linkedin.com/in/only-one again"), "https://www.linkedin.com/in/only-one", "with no owner-only links, the most linked");
eq(ownerProfileUrl("no links at all"), null, "no profile in it: none");

// --- Pasted pages ----------------------------------------------------------------------------------
eq(htmlToText("<div>Asha&nbsp;Testcase</div><p>Associate &amp; counsel</p><script>x()</script>"), "Asha Testcase\nAssociate & counsel", "copied HTML becomes plain text");
const profileText = `Asha Testcase\nAssociate at Example Law LLP\nMumbai\n\nAbout\n${"Corporate lawyer. ".repeat(10)}\n\nExperience\nAssociate\nExample Law LLP\nJun 2023 - Present\n\nEducation\nNational Law School`;
const t = tidyPaste(`  ${profileText}\r\n\r\n\r\n  `);
yes("text" in t && t.text.startsWith("Asha Testcase") && !t.text.includes("\r"), "a pasted profile is tidied");
yes("error" in tidyPaste("Asha"), "too little to read: refused with a reason");
yes("error" in tidyPaste("x ".repeat(200)), "not a profile at all: refused with a reason");
yes("text" in tidyPaste(`${profileText}\n${"y".repeat(70_000)}`) && tidyPaste(`${profileText}\n${"y".repeat(70_000)}`).text.length === 60_000, "cut to 60,000 characters");
yes(/People also viewed/.test(linkedinHint("linkedin_paste")) && /Save to PDF/.test(linkedinHint("linkedin_pdf")), "the AI is told what it's reading");

// --- The extension: which downloads, which Covaro ----------------------------------------------------
yes(ext.isLinkedinPdf({ mime: "application/pdf", filename: "/Users/k/Downloads/Profile.pdf", referrer: "https://www.linkedin.com/in/asha-testcase-1/" }), "LinkedIn's Save to PDF is spotted");
yes(ext.isLinkedinPdf({ mime: "", filename: "C:\\Downloads\\Profile (2).pdf", url: "https://media.licdn.com/dms/document/x" }), "…also when served from LinkedIn's file site");
yes(!ext.isLinkedinPdf({ mime: "application/pdf", filename: "CV.pdf", referrer: "https://mail.google.com/" }), "a PDF from anywhere else is left alone");
yes(!ext.isLinkedinPdf({ mime: "image/png", filename: "x.png", referrer: "https://www.linkedin.com/" }), "anything but a PDF is left alone");
yes(!ext.isLinkedinPdf(undefined), "no download: nothing");
eq(ext.covaroBase("paradigm-shifters.onrender.com/today"), "https://paradigm-shifters.onrender.com", "the Covaro address is reduced to its origin, https added");
eq(ext.covaroBase("http://localhost:3000"), "http://localhost:3000", "this computer may use http");
eq(ext.covaroBase("http://example.com"), null, "anywhere else must be https");
eq(ext.covaroBase("https://www.linkedin.com"), null, "never LinkedIn itself");
eq(ext.covaroBase("covaro"), null, "not an address");
eq(
  ext.covaroLink("https://covaro-app.vercel.app", { from: "https://www.linkedin.com/in/asha-testcase-1", pdf: "Profile (2).pdf" }),
  "https://covaro-app.vercel.app/candidates/inbox?from=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fasha-testcase-1&pdf=Profile+%282%29.pdf",
  "the link to Covaro's From LinkedIn page",
);
eq(ext.fileName("C:\\Users\\k\\Downloads\\Profile (2).pdf"), "Profile (2).pdf", "Windows path to file name");
eq(ext.fileName("/Users/k/Downloads/Profile.pdf"), "Profile.pdf", "Mac path to file name");

console.log(`linkedin: ${n} checks passed`);
