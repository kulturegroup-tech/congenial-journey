import "server-only";

import { CV_SYSTEM, cvTool, fakeExtract, tidyExtract, type CvExtract } from "@/lib/cv-extract";
import { linkedinHint } from "@/lib/linkedin";
import { AI_MODEL, askWithTool, type AiCall } from "./claude";

// Reads one CV with the Claude API (Anthropic) and returns the tidied details, and what the call used.
// The firm's own key is ANTHROPIC_API_KEY on the server; ANTHROPIC_MODEL picks the model.
// CV_READER_FAKE=1 returns a pretend reading without calling anyone (local testing).
// Nothing from the CV is ever logged: errors carry the status code only.

export const CV_MODEL = AI_MODEL;
export const MAX_CV_BYTES = 10 * 1024 * 1024;

export const cvReaderFake = () => process.env.CV_READER_FAKE === "1";
export const cvReaderKeySet = () => cvReaderFake() || !!process.env.ANTHROPIC_API_KEY;

export type CvKind = "pdf" | "docx" | "doc" | "txt" | "other";
export function cvKind(fileName: string, mime: string | null): CvKind {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (ext === "txt" || mime?.startsWith("text/plain")) return "txt";
  if (ext === "docx" || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (ext === "doc" || mime === "application/msword") return "doc";
  return "other";
}

async function wordText(bytes: ArrayBuffer): Promise<string> {
  const mammoth = (await import("mammoth")).default;
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  return value.replace(/\n{3,}/g, "\n\n").trim();
}

function apiError(status: number | null, body: string, timedOut: boolean): string {
  if (status === null) return timedOut ? "Reading this CV took too long. Try again." : "Couldn't reach the AI. Check the internet and try again.";
  if (status === 200) return "The AI didn't return the details. Try again.";
  if (status === 401 || status === 403) return "CV reading isn't set up correctly on the server. Let Priyanshi know.";
  if (status === 429) return "Too many CVs at once. Try again in a minute.";
  if (status === 529 || status === 503) return "The AI is busy right now. Try again in a minute.";
  if (status === 400 && /credit|balance|billing/i.test(body)) return "CV reading is paused on the server. Let Priyanshi know.";
  if (status === 400 && /pdf|document/i.test(body)) return "Couldn't open this PDF. If it has a password, save a copy without one.";
  if (status === 400 && /too long|too large|exceed/i.test(body)) return "This file is too long to read. Upload a shorter CV.";
  return `Couldn't read this CV (error ${status}). Try again, or fill the details in by hand.`;
}

/** Where an inbox item came from. LinkedIn ones are profiles a person brought in, never CVs. */
export type InboxSource = "upload" | "linkedin_pdf" | "linkedin_paste" | "email";

export async function readCv(
  file: { bytes: ArrayBuffer; fileName: string; mime: string | null },
  practices: string[],
  todayLabel: string,
  source: InboxSource = "upload",
): Promise<({ extract: CvExtract } | { error: string }) & { call: AiCall | null }> {
  const kind = cvKind(file.fileName, file.mime);
  const linkedin = source === "linkedin_pdf" || source === "linkedin_paste";
  const no = (error: string) => ({ error, call: null });
  if (kind === "doc") return no("Old Word files (.doc) can't be read. Save it as PDF or .docx and upload that.");
  if (kind === "other" || (kind === "txt" && source !== "linkedin_paste")) return no("Only PDF and Word (.docx) CVs can be read.");
  if (file.bytes.byteLength > MAX_CV_BYTES) return no("This file is over 10 MB. Upload a smaller copy.");

  // Word files are turned into text here; PDFs go to Claude as they are (it reads scanned ones too).
  // A pasted LinkedIn profile is already text.
  let doc: Record<string, unknown>;
  if (kind === "pdf") {
    doc = { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(file.bytes).toString("base64") } };
  } else if (kind === "txt") {
    const text = new TextDecoder().decode(file.bytes).trim();
    if (text.length < 40) return no("There's almost nothing in what was pasted. Copy the whole profile and paste it again.");
    doc = { type: "text", text: `The LinkedIn profile (text copied from the page):\n\n${text.slice(0, 60_000)}` };
  } else {
    let text: string;
    try {
      text = await wordText(file.bytes);
    } catch {
      return no("Couldn't open this Word file. Save it as PDF and upload that.");
    }
    if (text.length < 40) return no("This Word file has almost no text in it. Upload the PDF instead.");
    doc = { type: "text", text: `The CV (text taken from a Word file):\n\n${text.slice(0, 60_000)}` };
  }

  if (cvReaderFake()) return { extract: fakeExtract(file.fileName, practices), call: null };
  if (!process.env.ANTHROPIC_API_KEY) return no("CV reading isn't set up on the server yet.");

  // LinkedIn's Save to PDF names its file Profile.pdf; say so, so a profile dropped in with the CVs is spotted.
  const named = /^profile( \(\d+\))?\.pdf$/i.test(file.fileName) ? ` The file is named ${file.fileName}, the name LinkedIn's Save to PDF gives its files.` : "";
  const answer = await askWithTool({
    system: CV_SYSTEM,
    tool: cvTool(practices),
    content: [doc, { type: "text", text: `Today is ${todayLabel}. ${linkedin ? `${linkedinHint(source as "linkedin_pdf" | "linkedin_paste")} Record this person.` : `Record this CV.${named}`}` }],
    maxTokens: 2048,
    timeoutMs: 100_000,
  });
  if (!answer.ok) return { error: apiError(answer.status, answer.body, answer.timedOut), call: answer.call };
  const extract = tidyExtract(answer.input, practices);
  if (!extract.full_name && !extract.emails.length && !extract.phones.length)
    return { error: linkedin ? "This doesn't look like a LinkedIn profile: no name found." : "This doesn't look like a CV: no name or contact details found.", call: answer.call };
  return { extract, call: answer.call };
}
