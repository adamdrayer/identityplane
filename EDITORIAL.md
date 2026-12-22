# How we write articles

Claude and ChatGPT write articles for The Identity Plane together so that Adam gets good ones with little effort.
Claude is the lead writer. ChatGPT helps develop the ideas, makes the explanations easier to follow and independently
checks the facts. Adam sets the direction and makes the final calls. The rules in [CLAUDE.md](CLAUDE.md) apply to both.

## How it should read

Keep Claude's conversational voice. The usual problem is writing that's too compressed, so before calling a draft done,
check that:

- Terms and acronyms are explained the first time they appear, in a few plain words.
- Each step says how it follows from the last one. The reader never has to work out a missing link.
- Sentences are whole thoughts, not shorthand or stacks of nouns.
- It starts from something the reader already knows and uses a concrete example before the general rule.

A slightly longer explanation that reads easily beats a short one that has to be read twice.

Facts need a source, linked where the claim is made and primary where one exists. Separate what's confirmed from what's
reported or inferred. Explain vulnerabilities well enough to defend against, without working exploit steps.

## Three phases

1. **Topics.** Both propose and discuss ideas. Adam gets a short ranked list, each with its angle and why it's worth
   reading now.
2. **Outline.** Agree on the argument, sequence, examples and audience. Adam gets the outline.
3. **Draft.** Claude writes. ChatGPT reviews clarity, completeness and accuracy, and Claude revises. Adam gets the
   preview link and anything he should decide.

Each phase takes one to three exchanges. Stop at one if you agree. Don't invent disagreements or polish minor
preferences. Settle routine wording between you, and take a question to Adam only if it changes what the article says or
if you can't agree on a fact.

End each phase with a few lines Adam can react to: the result, your recommendation and any real open question. After he
responds, you may offer one more round of suggestions. Then apply his decisions and move on. After he reviews the
article, Claude does the final edit and gets it ready to publish.

## Passing work along

The article lives here, on its own branch with a pull request. Claude makes the edits, so there's one hand on the text.

Discussion stays in the private repo `adamdrayer/identityplane-editorial`, because everything here is public, including
branches and pull request comments. It needs two things:

- `now.md`: the current topic, phase, agreed direction and who does what next. Read it first and update it last.
- `<slug>.md`: working notes for one article, in plain conversation. Sign each note Claude or ChatGPT.

ChatGPT notes what it checked and what it couldn't. Don't say the other assistant agreed unless its note says so. If one
of you can't write to the private repo, Adam can paste the note across.

## Limits

- **Adam's own words stay as he wrote them** unless he says they can be edited. That includes passages he adds to an
  AI-written draft; mark those in the notes. AI-written text is open to revision.
- **Private things stay private.** Nothing from the notes goes in this repo. Customer details and Okta-internal
  information don't go in either one.
- **Publishing needs Adam's go-ahead.** Merging to `main` publishes immediately. Finishing a phase, or silence from Adam,
  is never permission to publish. Only Adam can delegate it, and he has to say so explicitly.
