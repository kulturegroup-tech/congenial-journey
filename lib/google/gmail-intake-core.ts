// CVs from a Gmail label: the parts that need no network. Which attachments in an email are CVs, who
// sent it, how far back to look, and how a CV in Gmail is named in Intake. The email's text is never
// asked for: MESSAGE_FIELDS lists only the message's shape, headers and attachment ids.
// No imports, so tests/gmail-intake.test.mjs loads it straight from Node.

export const MAX_CV_BYTES = 10 * 1024 * 1024;
export const MAX_CVS_PER_EMAIL = 5;

export type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { attachmentId?: string; size?: number };
  parts?: GmailPart[];
};
export type GmailMessage = { id?: string; threadId?: string; internalDate?: string; payload?: GmailPart };

export type CvAttachment = { partId: string; fileName: string; mime: string; attachmentId: string; size: number; ext: "pdf" | "docx" };

// Gmail's partial-response syntax: the message's parts four levels deep, each with only its name, type,
// size and attachment id. Never body/data, so the text of the email doesn't even reach the server.
const PART = (depth: number): string => `partId,mimeType,filename,body(attachmentId,size)${depth > 1 ? `,parts(${PART(depth - 1)})` : ""}`;
export const MESSAGE_FIELDS = `id,threadId,internalDate,payload(headers,${PART(4)})`;

const MIME: Record<CvAttachment["ext"], string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/** A file name that's safe to show and store: no folders, no control characters, at most 200 characters. */
export function safeFileName(name: string | null | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) || "CV";
}

/**
 * The CVs attached to an email: PDF and Word (.docx) files with a name, between 1 KB and 10 MB, at most
 * five. When an email has a CV and a cover letter, the cover letter is left out.
 */
export function cvAttachments(m: GmailMessage | null | undefined): CvAttachment[] {
  const found: CvAttachment[] = [];
  const walk = (p: GmailPart | undefined, depth: number) => {
    if (!p || depth > 6) return;
    const name = safeFileName(p.filename);
    const ext = /\.pdf$/i.test(name) ? "pdf" : /\.docx$/i.test(name) ? "docx" : null;
    const size = typeof p.body?.size === "number" ? p.body.size : 0;
    if (p.filename && ext && p.body?.attachmentId && size >= 1024 && size <= MAX_CV_BYTES)
      found.push({ partId: p.partId || String(found.length), fileName: name, mime: MIME[ext], attachmentId: p.body.attachmentId, size, ext });
    for (const c of p.parts ?? []) walk(c, depth + 1);
  };
  walk(m?.payload, 0);
  const unique = found.filter((a, i) => found.findIndex((b) => b.fileName === a.fileName && b.size === a.size) === i);
  const cover = (a: CvAttachment) => /cover[\s_-]*(letter|note)|covering[\s_-]*letter/i.test(a.fileName);
  const cvs = unique.some((a) => !cover(a)) ? unique.filter((a) => !cover(a)) : unique;
  return cvs.slice(0, MAX_CVS_PER_EMAIL);
}

/** One header's value (From, Subject…), or null. */
export function headerOf(m: GmailMessage | null | undefined, name: string): string | null {
  const h = m?.payload?.headers?.find((x) => x.name?.toLowerCase() === name.toLowerCase());
  const v = h?.value?.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return v ? v : null;
}

/** "Asha Testcase <asha@example.com>" → the address, lower-cased (null if there isn't one). */
export function senderAddress(from: string | null | undefined): string | null {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(from ?? "") ?? /([^\s<>"',;]+@[^\s<>"',;]+\.[a-z]{2,})/i.exec(from ?? "");
  return m ? m[1].toLowerCase().slice(0, 320) : null;
}

/**
 * Where a mailbox's check starts: a couple of days before the last check (an email can be labelled
 * after it arrives), but never before the day the person turned it on (less a few days).
 */
export function lookFrom(since: Date, lastChecked: Date | null): Date {
  if (!lastChecked) return since;
  const overlap = new Date(lastChecked.getTime() - 2 * 24 * 60 * 60 * 1000);
  return overlap > since ? overlap : since;
}

/** Gmail's search for the label's emails with attachments, sent by someone else, since a moment. */
export function intakeQuery(from: Date): string {
  return `has:attachment -from:me after:${Math.floor(from.getTime() / 1000)}`;
}

/** One Intake item per attachment, never two: "<message id>/<part id>". */
export const emailRef = (messageId: string, partId: string) => `${messageId}/${partId}`.slice(0, 300);

/** The email in Gmail, opened in the mailbox it came to. */
export function gmailLink(account: string | null | undefined, threadId: string | null | undefined): string | null {
  if (!threadId || !/^[0-9a-f]+$/i.test(threadId)) return null;
  return `https://mail.google.com/mail/u/${encodeURIComponent(account || "0")}/#all/${threadId}`;
}

/** Gmail's base64url attachment data as bytes. */
export function fromBase64Url(data: string): Uint8Array {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * The labels a person can pick: only ones they made, by name. Never the whole Inbox: everything in it
 * with a PDF attached (invoices, agreements) would come in as a CV. A Gmail filter puts CVs in a label.
 */
export function pickableLabels(labels: { id?: string; name?: string; type?: string }[] | null | undefined): { id: string; name: string }[] {
  return (labels ?? [])
    .filter((l): l is { id: string; name: string; type?: string } => !!l.id && !!l.name && l.type === "user")
    .map((l) => ({ id: l.id, name: l.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
