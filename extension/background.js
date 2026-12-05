/* global chrome */
// The Covaro Clipper. It never reads a LinkedIn page, never clicks, scrolls, visits or messages on
// LinkedIn, and runs nothing in the background except listening for a finished download.
// It only opens the firm's own Covaro, with the address of the profile the person is looking at.
import { covaroBase, covaroLink, fileName, isLinkedinPdf, profileUrl } from "./lib.js";

async function settings() {
  const { covaro, onPdf } = await chrome.storage.sync.get({ covaro: "", onPdf: true });
  return { base: covaroBase(covaro), onPdf: onPdf !== false };
}

// Clicked on a LinkedIn profile: open Covaro's From LinkedIn page, which says at once whether this
// person is already in Covaro. Clicked anywhere else: open that page anyway, ready for a PDF or a paste.
// The tab's address is visible here only because it was clicked (Chrome's activeTab), and only the
// address is used.
chrome.action.onClicked.addListener(async (tab) => {
  const { base } = await settings();
  if (!base) {
    await chrome.runtime.openOptionsPage();
    return;
  }
  const from = profileUrl(tab && tab.url);
  await chrome.tabs.create({ url: covaroLink(base, from ? { from } : {}), index: tab ? tab.index + 1 : undefined });
});

// LinkedIn's own Save to PDF has just finished: open Covaro ready for that file, on the profile it
// was saved from. The file itself stays where Chrome saved it until the person drops it in.
chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state || delta.state.current !== "complete") return;
  const { base, onPdf } = await settings();
  if (!base || !onPdf) return;
  const [item] = await chrome.downloads.search({ id: delta.id });
  if (!isLinkedinPdf(item)) return;
  const from = profileUrl(item.referrer) || undefined;
  await chrome.tabs.create({ url: covaroLink(base, { from, pdf: fileName(item.filename) }) });
});

// First install: ask for the firm's Covaro address.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.runtime.openOptionsPage();
});
