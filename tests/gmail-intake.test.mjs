// CVs from a Gmail label (lib/google/gmail-intake-core.ts). Run: node --no-warnings tests/gmail-intake.test.mjs
// Fake people and fake emails only.
import assert from "node:assert/strict";
import * as g from "../lib/google/gmail-intake-core.ts";

let n = 0;
const eq = (a, b, msg) => (assert.deepEqual(a, b, msg), n++);
const yes = (v, msg) => (assert.ok(v, msg), n++);

// --- The email's text is never asked for -----------------------------------------------------------
yes(!g.MESSAGE_FIELDS.includes("data") && /body\(attachmentId,size\)/.test(g.MESSAGE_FIELDS), "only attachment ids and sizes, never body data");
yes((g.MESSAGE_FIELDS.match(/parts\(/g) ?? []).length === 3 && g.MESSAGE_FIELDS.startsWith("id,threadId,internalDate,payload(headers,"), "headers, and parts four levels deep");

// --- Which attachments are CVs ----------------------------------------------------------------------
const msg = {
  id: "18c0ffee",
  threadId: "18c0ffee",
  payload: {
    mimeType: "multipart/mixed",
    headers: [
      { name: "From", value: "Asha Testcase <Asha.Test@Example.com>" },
      { name: "Subject", value: "Application:\r\n TMT associate" },
    ],
    parts: [
      { partId: "0", mimeType: "multipart/alternative", parts: [{ partId: "0.0", mimeType: "text/plain", body: { size: 300 } }] },
      { partId: "1", mimeType: "application/pdf", filename: "Asha Testcase CV.pdf", body: { attachmentId: "att-1", size: 182_000 } },
      { partId: "2", mimeType: "application/pdf", filename: "Cover letter - Asha.pdf", body: { attachmentId: "att-2", size: 40_000 } },
      { partId: "3", mimeType: "image/png", filename: "signature.png", body: { attachmentId: "att-3", size: 9_000 } },
      { partId: "4", mimeType: "application/msword", filename: "old.doc", body: { attachmentId: "att-4", size: 50_000 } },
      { partId: "5", mimeType: "application/pdf", filename: "huge.pdf", body: { attachmentId: "att-5", size: 11 * 1024 * 1024 } },
      { partId: "6", mimeType: "application/pdf", filename: "tiny.pdf", body: { attachmentId: "att-6", size: 200 } },
      { partId: "7", mimeType: "application/pdf", filename: "Asha Testcase CV.pdf", body: { attachmentId: "att-7", size: 182_000 } },
      { partId: "8", mimeType: "application/octet-stream", filename: "../../Writing sample.docx", body: { attachmentId: "att-8", size: 70_000 } },
    ],
  },
};
const cvs = g.cvAttachments(msg);
eq(cvs.map((a) => a.fileName), ["Asha Testcase CV.pdf", "Writing sample.docx"], "PDFs and Word files only, no cover letter when there's a CV, no repeats, no folders in names");
eq(cvs.map((a) => a.ext), ["pdf", "docx"], "each knows its kind");
eq(cvs[1].mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "the right file type for storage, whatever the email said");
eq(g.cvAttachments({ payload: { parts: [{ partId: "1", filename: "Cover letter.pdf", body: { attachmentId: "a", size: 5000 } }] } }).length, 1, "a cover letter on its own still comes in");
eq(g.cvAttachments({ payload: { parts: Array.from({ length: 8 }, (_, i) => ({ partId: String(i), filename: `CV ${i}.pdf`, body: { attachmentId: `a${i}`, size: 5000 + i } })) } }).length, 5, "at most five from one email");
eq(g.cvAttachments(null), [], "no email: nothing");

// --- Who sent it, and what it was about ------------------------------------------------------------------
eq(g.headerOf(msg, "subject"), "Application: TMT associate", "headers by name, line breaks taken out");
eq(g.senderAddress(g.headerOf(msg, "From")), "asha.test@example.com", "the sender's address, lower-cased");
eq(g.senderAddress("careers-noreply@portal.example.in"), "careers-noreply@portal.example.in", "a bare address");
eq(g.senderAddress("Nobody"), null, "no address: none");

// --- How far back to look ----------------------------------------------------------------------------------
const since = new Date("2026-12-14T00:00:00Z");
eq(g.lookFrom(since, null), since, "first check: from the day it was turned on (less a few days)");
eq(g.lookFrom(since, new Date("2026-12-20T10:00:00Z")).toISOString(), "2026-12-18T10:00:00.000Z", "later: two days before the last check, for emails labelled late");
eq(g.lookFrom(since, new Date("2026-12-15T00:00:00Z")), since, "…but never before it was turned on");
eq(g.intakeQuery(new Date("2026-12-18T10:00:00Z")), `has:attachment -from:me after:${Date.UTC(2026, 11, 18, 10) / 1000}`, "only emails with attachments, not ones the person sent, since then");

// --- Names and links ----------------------------------------------------------------------------------------
eq(g.emailRef("18c0ffee", "1"), "18c0ffee/1", "one Intake item per attachment");
eq(g.gmailLink("kopal@example.in", "18c0ffee"), "https://mail.google.com/mail/u/kopal%40example.in/#all/18c0ffee", "the email opens in the mailbox it came to");
eq(g.gmailLink("kopal@example.in", "javascript:alert(1)"), null, "only a real thread id makes a link");
eq([...g.fromBase64Url("SGVsbG8_LQ")].map((c) => String.fromCharCode(c)).join(""), "Hello?-", "Gmail's attachment data decoded");
eq(g.safeFileName("  C:\\Users\\x\\CV\u0007 final.pdf "), "CV final.pdf", "file names tidied");

// --- Labels a person can pick --------------------------------------------------------------------------------
eq(
  g.pickableLabels([
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "SPAM", name: "SPAM", type: "system" },
    { id: "Label_9", name: "CVs", type: "user" },
    { id: "Label_3", name: "Applications/2026", type: "user" },
    { id: "Label_x" },
  ]),
  [
    { id: "Label_3", name: "Applications/2026" },
    { id: "Label_9", name: "CVs" },
  ],
  "only labels they made, by name; never the whole Inbox, Spam or Trash",
);

console.log(`${n} Gmail intake checks passed`);
