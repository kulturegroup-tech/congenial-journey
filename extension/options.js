/* global chrome */
import { covaroBase, covaroLink } from "./lib.js";

const form = document.getElementById("form");
const input = document.getElementById("covaro");
const onPdf = document.getElementById("onPdf");
const status = document.getElementById("status");

function say(text, bad = false) {
  status.textContent = "";
  status.className = bad ? "bad" : "";
  if (typeof text === "string") status.textContent = text;
  else status.append(...text);
}

chrome.storage.sync.get({ covaro: "", onPdf: true }).then((s) => {
  input.value = s.covaro;
  onPdf.checked = s.onPdf !== false;
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const base = covaroBase(input.value);
  if (!base) {
    say("That isn't a Covaro address. Copy it from the address bar when you're signed in to Covaro.", true);
    return;
  }
  await chrome.storage.sync.set({ covaro: base, onPdf: onPdf.checked });
  input.value = base;
  const link = document.createElement("a");
  link.href = covaroLink(base);
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "Open it to check";
  say(["Saved. ", link]);
});
