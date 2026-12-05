# Covaro Clipper (Chrome extension)

Brings a LinkedIn profile into the firm's own Covaro. Built so that nothing about it can get anyone's LinkedIn account in trouble.

## What it does

- **On someone's LinkedIn profile, click the Covaro button.** Covaro opens its From LinkedIn page (`/candidates/inbox?from=<profile>`) and says at once whether that person is already in Covaro: owner, last call, mandates they're on.
- **LinkedIn's own Save to PDF.** When a PDF from LinkedIn finishes downloading, the extension opens the same page (`&pdf=<file name>`), ready for that file. The person drops it in (or pastes the page instead). AI reads it like a CV, Covaro checks for duplicates and shows which open mandates fit, and a person clicks Add.

## What it never does

- It never reads, clicks, scrolls, visits or messages anything on LinkedIn, and never runs on its own.
- It has no content scripts and no access to any website. It sees only the address of the tab it is clicked on (Chrome's `activeTab`, and only when clicked) and the addresses of finished downloads (to spot LinkedIn PDFs).
- It sends nothing anywhere. It only opens the firm's Covaro in a new tab; Covaro's own sign-in protects everything.

Permissions: `activeTab` (the clicked tab's address), `downloads` (to notice a LinkedIn PDF has finished), `storage` (the firm's Covaro address).

## Install (until it's on the Chrome Web Store)

1. Download this `extension` folder (or the zip of it) to the computer.
2. In Chrome open `chrome://extensions`, switch on **Developer mode** (top right), click **Load unpacked** and pick the folder.
3. The Options page opens: type the firm's Covaro address (for example `paradigm-shifters.onrender.com`) and Save.
4. Pin the extension (the puzzle icon in Chrome's toolbar) so its button is always visible.

## Decided (6 Dec 2026)

- **The PDF is dragged in.** No "access to file URLs" (a setting a recruiter has to find, for two seconds saved) and no re-fetching LinkedIn's download link (that would put Covaro back in contact with LinkedIn). Revisit only if real users complain about the drag.
- **Reading the LinkedIn page is never built**, in any form, as a switch or otherwise. Why, for prospects: `docs/sales-notes.md`.

## Not built yet

- A badge that shows "already in Covaro" without clicking.

## Code

- `lib.js`: pure helpers (profile addresses, LinkedIn PDF downloads, the Covaro link). Tested by `tests/linkedin.test.mjs`, which also holds `profileUrl` to the same answers as `lib/linkedin.ts`.
- `background.js`: the click and the download listener.
- `options.html`, `options.js`: the firm's Covaro address.
