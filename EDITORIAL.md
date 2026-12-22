# Editorial process

How articles for The Identity Plane are written and reviewed. Claude and ChatGPT both follow this file. The rules in
[CLAUDE.md](CLAUDE.md) (disclosure, Adam's wording, publishing) also apply to both.

## Who does what

- **Adam** sets direction and audience, settles substantive disagreements, and decides when to publish.
- **Claude** is the lead writer: outlines, drafts, a consistent voice, and revisions after review.
- **ChatGPT** is the independent reviewer: structure, readability, technical accuracy and source support. It proposes
  specific corrections and checks the revisions. It does not edit the article file.

## Files

| File | Holds | Written by |
| --- | --- | --- |
| `src/content/posts/<slug>.md` | The authoritative article | Claude |
| `<slug>/brief.md`, private repo | Audience, thesis, scope, outline, Adam's preferences for this piece | Claude, from Adam's direction |
| `<slug>/review.md`, private repo | Findings, sources, responses, open questions | ChatGPT's findings and closures; Claude's responses |

The article lives here. Briefs and review logs live in the private repository `adamdrayer/identityplane-editorial`,
committed to its `main` branch. Start them from the blank templates in `editorial/_template/` here.

If Adam edits a copy somewhere else, such as a shared doc, the brief says so. That copy is authoritative, and review
pauses, until his edits are back in the repo.

**This repository is public, including its branches, history and pull request comments.** Never put a brief, a review log,
findings or responses in it. Commit messages and pull request text here describe what changed in the article, without
quoting the review. Even in the private repository, leave out customer details and Okta-internal information.

## Writing standards

- Deeply technical and easy to follow. Start from the flow readers already know, then show what changes.
- One thesis per article, stated early. Cut sections that don't serve it.
- Link each technical claim to a source that supports it, next to the claim. Prefer the specification, vendor
  documentation or advisory over coverage of it. "Red Hat says" needs a Red Hat link.
- Say what is confirmed, what is reported and what is our inference. Label examples that were reconstructed, not captured.
- Describe vulnerabilities well enough to defend against. No working exploit steps.
- Plain Markdown. No callout boxes or other in-article components.

## What may be changed

- **Text Adam supplied** stays as he wrote it unless he authorizes editing. This includes passages he added to an
  AI-generated draft; list them in the brief. Reviewers may still raise findings on them, and Adam decides.
- **AI-generated drafts Adam asked to have refined** are open to revision.
- Agree with Adam before changing the title, thesis, scope, opening or overall structure. Claude can commit factual
  corrections and local wording fixes to an AI-generated draft without asking first.

## Review rounds

A round is one ChatGPT review plus Claude's response. Adam triggers each handoff.

1. Claude commits an outline (in the brief) or a draft (the article) and gives Adam the repository and full commit SHA.
2. ChatGPT reviews that exact commit and records numbered findings (`R1-1`, `R1-2`, ...).
3. Claude answers every finding: fixed, with the commit, or disagreed, with the reason and evidence.
4. ChatGPT checks the revision and closes what is resolved. This check opens the next round if anything remains.

After three rounds, remaining substantive disagreements go to Adam, with each position in a sentence or two.

From round 2 on, raise new findings only on text that changed, or if they are blockers.

### Findings

- **Blocker**: a factual error, an unsupported or misattributed claim, a gap that breaks the argument, a major
  readability problem, unsafe detail, or a broken rule in CLAUDE.md. State the problem, the evidence and a specific
  correction.
- **Suggestion**: optional style or polish. Claude may decline it with a short reason, and it never holds up completion.

A finding about a fact cites a source the reviewer opened. If the reviewer couldn't check something, say so; don't
report it as correct or as wrong.

Status is one of `open`, `fixed` (Claude says so), `disputed`, `closed` or `Adam decides`. Only ChatGPT closes a blocker,
except where Adam has ruled on it.

### Recording a review

Every review names the assistant, the repository, the full SHA, and exactly what was covered. A review of the opening is not a review of
the article, so list the sections not yet reviewed.

- Any later change to the article makes a review out of date for the text that changed.
- If ChatGPT can't read or write the private repository, Adam passes its review to Claude, who records it word for word and notes
  "recorded by Claude".
- Never claim the other assistant approved something unless a review recorded here says so. Both assistants may act
  through Adam's GitHub account, so a GitHub approval, commit or comment doesn't show who reviewed.

## When review is complete

- The argument is coherent.
- Technical claims are supported.
- Major readability problems are resolved.
- No blocker is open or disputed.
- Reviews together cover the whole article, and the final text of every changed section has been checked.

ChatGPT records completion in `review.md` with the SHA. Then stop: leftover suggestions are not a reason for another round.

## Publishing

Editorial completion is not permission to publish. Merging to `main` publishes immediately, whatever the `date` field
says. In this repository, neither assistant merges, enables auto-merge or pushes to `main`. Adam merges, or explicitly authorizes it for
that article. Check the preview and the `date` field first.

## Handoff messages

To ChatGPT:

> Review `<file>` in `<repository>` at commit `<full SHA>`, branch `<branch>`. Follow AGENTS.md and
> EDITORIAL.md in adamdrayer/identityplane. This is round `<n>`, covering `<whole article or sections>`. Record findings in
> `<slug>/review.md` in adamdrayer/identityplane-editorial, or give me the text in that format if you can't write there.
> Don't post findings on the public repo.

To Claude:

> ChatGPT finished round `<n>` on `<slug>`. Its review is `<in the private repo at commit SHA / pasted below>`. Respond to each
> finding and give me the new commit SHA.
