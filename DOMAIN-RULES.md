# Covaro domain rules

The business rules Covaro enforces, why each exists, who decided it, and where it lives in the code. The
code (Postgres functions and triggers in `supabase/migrations/`) is what runs; this file is what it is
meant to do. When the two disagree, one of them is a bug: change both in the same commit.

Sources, as cited below:
- **Brief**: Paradigm Shifters' "Recruitment Workflow Requirements Brief" (Nov 2026).
- **Khyati, 4 Nov**: confirmed with Paradigm's founder on 4 Nov 2026 (also in `CLAUDE.md`).
- **Review, 6 Dec**: decided after the technical review of the LinkedIn brief, 6 Dec 2026.
- **Firms' ask, 5 Dec**: the two demo firms' list ("candidates in from LinkedIn, CV emails and job-post comments").
- **Priyanshi, 17 Dec**: asked for by Priyanshi on 17 Dec 2026, not yet confirmed by a firm.
- **Ours**: a choice we made in the code that nobody at a firm has confirmed. Each one is an open question.

## PQE (years of post-qualification experience)

| Rule | Source | Code |
| --- | --- | --- |
| PQE is always worked out as of today from the date they started practising, never stored as a number | Brief ("PQE grows over time") | `pqe_years()` |
| They started practising on their enrolment or admission; if a CV doesn't say, on the start of their first full-time legal job after the law degree. Internships and trainee stints during the degree don't count | Ours | `CV_SYSTEM` in `lib/cv-extract.ts` |
| Seniority bands: newly qualified under 1 year, junior 1–3, mid-level 3–6, senior 6+ | Spec | `seniority_band()` |
| A mandate's PQE is a range (`pqe_min`, `pqe_max`), plus the client's own words for the level (`grade_label`, e.g. A1–A3) | Brief | `mandates` |
| Firm grades map to years (A0–A5, SA1–SA5 are in use) | Khyati, 4 Nov; the mapping itself is still to confirm | `firm_grades` |

## Who fits a mandate

Used by the "Past candidates who fit" panel and alerts (`match_candidates_for_mandate`, migration 12) and by "Fits these
open mandates" on a new candidate (`mandates_that_fit`, migration 21).

| Rule | Source | Notes |
| --- | --- | --- |
| Practice fits if any of the mandate's areas is any of the candidate's areas, or one they asked for | Brief (one area); several areas: Ours | Known looseness: a candidate has up to 4 areas and a secondary one counts as much as their main one (Review, 6 Dec). Open |
| PQE fits inside the range or up to half a year outside it; more than a year and a half outside is never shown | Ours | Open: confirm the half year with Khyati |
| City fits if the mandate's city is their current city, a preferred city, or one they asked for | Brief | Re-engagement requires it; "fits these mandates" only scores it |
| Never a role at their own firm; never one they're already on; never one whose client would refuse them as a duplicate | Ours (own firm), Brief (duplicates) | |
| Re-engagement shows someone who asked for that firm, or whose practice, PQE and city all fit | Brief | Score: asked for the firm 5, practice 2, PQE 2, city 1 |
| An alert goes to whoever last spoke to them, else the mandate's owner | Khyati, 4 Nov | `notify_reengagement()` |
| The mandate's owner gets a copy of every alert, saying who spoke to them last | Priyanshi, 17 Dec; Khyati to confirm | `notify_reengagement()`, migration 25 |
| "Not a fit" for a mandate is for the whole team: that person isn't suggested for that mandate again (it can be undone) | Priyanshi, 17 Dec | `set_recall_dismissal()`, `recall_dismissals` |
| An alert is done for everyone once the person is on the mandate | Ours | `pipeline_recall_done()` |
| Matching looks only at people with one of the mandate's practice areas on file or something they asked for (the only two ways to fit) | Ours (speed; same answers) | migration 25 |

## Duplicates and the fee

| Rule | Source | Code |
| --- | --- | --- |
| A CV can't go to a client it already reached by any route (another agency, a job portal, the client's website, an email to anyone at the firm) inside the cooling-off period | Brief | `check_duplicate()`, the `cv_shares` trigger |
| Cooling-off comes from the client's agreement; 6 months when it has none | Brief; the default is still open (Khyati, 4 Nov) | `current_agreement()`, `settings` |
| Sharing past a block needs a reason from a list plus a note | Khyati, 4 Nov | `OVERRIDE_REASONS` |
| Warned, not blocked: we already shared it and it's still valid; they're already in process for this client; they work at the client | Ours | `check_duplicate()` |
| One person, one record: a phone number (any format, stored as +91…), an email or a LinkedIn profile can belong to only one candidate | Ours | unique constraints, `normalize_phones()` |
| A similar name is a warning when adding someone, never a block | Ours | `lookup()` |

Known gap (Review, 6 Dec): the duplicate check looks at the record being shared. Someone entered twice with a different
phone and email, or under a maiden name, has two records, and a share from one doesn't see the other's history. Open.

## Money, invoices, replacement

| Rule | Source | Code |
| --- | --- | --- |
| Fee = the agreement's % (by role category) × annual fixed salary, where annual = monthly fixed × 12; bonuses and ESOPs never count | Khyati, 4 Nov | placements trigger |
| GST 18% on top: CGST + SGST when the client's GSTIN starts with 27 (Maharashtra), IGST otherwise | Khyati, 4 Nov | `create_invoice()` |
| Invoices are raised on the joining day, numbered `PS/2026-27/014`, the series restarting at 001 every 1 April | Khyati, 4 Nov | `create_invoice()`, `financial_year()` |
| Some agreements forfeit the fee if the invoice isn't raised within N days of joining (Trilegal: 30) | Brief | `agreements.invoice_deadline_days` |
| A CV we share stays ours at that client for the agreement's validity period, 12 months when it has none | Brief; the default is still open | `cv_shares.valid_until` |
| Replacement: one time, usually 3 months from joining, set per client; the standard letter excludes leaving for medical reasons | Brief, Khyati, 4 Nov | placements trigger |

## Mandates and the pipeline

| Rule | Source |
| --- | --- |
| 12 stages, in order: mapped, called, pitched, confirmed, cv_shared, interview, assignment, final_round, offer, documents, doj_fixed, joined | Khyati, 4 Nov |
| Moving to cv_shared or later needs a share on record | Ours (protects the duplicate check) |
| Leaving at any stage needs a reason; "asked for time" needs a follow-up date | Brief |
| An active mandate with no activity for 5 working days is stale | Khyati, 4 Nov |
| Reopening a mandate re-runs re-engagement | Brief |

## LinkedIn and personal data

| Rule | Source |
| --- | --- |
| Nothing in Covaro or the Clipper reads, scrapes, clicks, scrolls, visits or messages anything on LinkedIn. Reading LinkedIn pages directly is never built | Brief ("go slowly, stay within normal human usage"), Review, 6 Dec |
| A person brings a profile in: LinkedIn's own Save to PDF (dragged in), or the page copied and pasted | Review, 6 Dec |
| A LinkedIn profile is never filed or shared as a CV | Ours, kept at Review, 6 Dec |
| Pasted profile text is cleared after 7 days by a nightly job | Review, 6 Dec (`purge_pasted_profiles()`, migration 22) |
| One CV inbox for every source, so there is one duplicate check | Review, 6 Dec |
| A job post's comments or a page of search results can be pasted into a mandate (or into Intake): the people in it are listed, checked against the database in one go, and the ones ticked are added. What was pasted is never kept, only the people added, with their LinkedIn address, headline and what they wrote | Firms' ask, 5 Dec (part 3) |
| A person in a pasted list is the same as a candidate on file when the LinkedIn address, an email or a phone matches; the same name only is a "maybe", and only when the one on file has no LinkedIn address (a different address is a different person) | Ours |
| A headline never creates a firm: someone added from a list is put at a firm only if it's already on file | Ours |
| PQE from a list only when they state it themselves ("5 years PQE") | Ours |
| New people and free ones already here start ticked. Someone the client would refuse, who works at the client, or who shares a name with a person on file waits for a person to decide; someone already on the mandate, or who asked us to delete their data, can't be ticked | Ours, 22 Dec (`standing()`; a shared name used to start ticked as someone new) |
| A practice area from a list only when their headline or comment names it, from the firm's own list; saved only for someone with none on file, never over one | Ours, 22 Dec (Recall matches on it) |
| A list stopped part-way, or whose connection drops, keeps only the people already checked against the database | Ours, 22 Dec |
| Undo of a list add, within 15 minutes and only by whoever made it, also removes the candidates it created if nothing else has happened to them | Ours (like undoing any add) |
| A LinkedIn Save to PDF dropped in with the CVs, or emailed in, is spotted and treated as a profile: never filed or shared as a CV | Ours, from the rule above |
| CVs from a Gmail label: only the person whose mailbox it is turns it on, and only for a label they made (never the whole Inbox). PDF and Word attachments come in, one Intake item each; the sender, subject and date are kept; the email's text is never fetched | Firms' ask, 5 Dec (part 2) |
| It runs while someone has Covaro open; mail that comes with Covaro closed is picked up at the next look, which goes back to where the last one finished | Ours (as Calendar sync) |
| The CV reader never records date of birth, age, gender, religion, caste, marital status, family, health, or a home address beyond the city | Ours (DPDP Act) |

## AI use

| Rule | Source |
| --- | --- |
| Personal data goes to the AI service only once the firm's admin has switched AI reading on, and only for reading (CVs, profiles, pasted lists) | Guardrail (CLAUDE.md) |
| Every call is written down with the tokens it used and what that cost at the published price; nothing from the CV or page is kept with it | Ours (cost review, 6 Dec) |
| An admin can set a monthly limit in dollars; once this month's cost reaches it, AI reading pauses until the 1st | Ours |
| What the screen shows of the AI at work is what has really happened: no fake steps, delays or counts, and it never makes anyone wait longer | Priyanshi, 22 Dec (asked for showmanship, then said build it to the "real, not theatre" mockups) |
| A long LinkedIn list is read in parts of about 30 people, so each request stays under the price list's 100,000-token band | Ours |

## Open questions

1. PQE window: is half a year either side right, and is a year and a half the right outer limit?
2. Practice: should only a candidate's main area count, or should secondary areas rank lower?
3. Firm grades to years (A0–A5, SA1–SA5).
4. Cooling-off and CV validity when a client has no agreement (6 and 12 months for now).
5. Duplicates across two records of the same person.
6. Owners getting a copy of every Recall alert (Khyati to confirm; asked by Priyanshi, 17 Dec).
7. Gmail label: should it also run when nobody has Covaro open (a scheduled job)? Today it doesn't.
