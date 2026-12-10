<!-- SPDX-License-Identifier: Apache-2.0 -->

# Privacy, projects and security

What stays on your computer, what an AI is given, how projects and secret
projects are kept apart, and which changes only you can make. To report a
vulnerability, follow [SECURITY.md](../SECURITY.md); do not open a public
issue for one. The full design, with the threat model, is in
[memory-design.md](memory-design.md).

> Project info stays in the project. Lessons carry over to your other work only when you approve them.

> **Not yet independently audited.** The project separation described here
> is tested in this repository, but it has not had an outside review yet.

## Projects

Memory has two layers.

- **Me** holds what every AI tool you connect knows about you.
- A **project** holds the cards of one piece of work, usually one folder or
  repository. The AI sees them only while it
  works in that project.

An AI session is in a project when it runs in the project's folder or a
folder inside it, or when `LOMET_PROJECT` names the project. Otherwise, when
Lomet is not sure which project you are in, the AI sees Me only, and what it
saves goes to Me, where the AI in every project can see it. If
`LOMET_PROJECT` names no project, the AI's tools save nothing.

A project's folder is saved as a fixed path. After you move or rename it, or
open the AI from a parent folder or another path to it, the session is in no
project, so the AI's cards go to Me. To keep a secret project's cards in it,
set `LOMET_PROJECT` to its name when you work on it (in the shell, or in the
project's AI tool settings). A secret project is chosen by name only from
inside its folder, so outside it the AI then saves nothing instead of saving
to Me. `brain_remember` and `brain_correct` say in their result whether the
card went to Me or to this project. `lomet doctor` warns about each project
whose folder is missing, and `lomet now` in a folder of no project says that
the AI's cards go to Me there.

In a project, every read an AI makes (`brain_recall`, `brain_expand`,
`brain_correct` and the hook) covers Me and that project only. What the AI
saves in a project stays in that project. The markdown view holds Me cards
only. `lomet now` shows which project a folder is and what the AI sees there.

### Secret projects

A secret project keeps its cards in the project. They never go to Me, and AI in other projects can't see them.

- An AI working in another project, or in a Me-only session, never sees its
  cards.
- No lessons come out of it: `brain_propose_lesson` is refused there, and
  its cards never become lessons for Me.
- It is picked by name (`--project`, `LOMET_PROJECT`) only from inside its
  own folder.
- Without a person at the keyboard (in a pipe, or inside Claude Code),
  `lomet now` and `lomet privacy` do not say whether secret projects
  exist, how many there are, or what they are called.
- A command that takes a card id, such as `lomet show` or `lomet approve`,
  does not print a card of another project. The exceptions are the first
  step of `lomet delete` and the code prompt of a `lomet undo` of another
  project's change, each after a typed code (the last item of this list).
- `lomet privacy` shows a secret project's card sent outside it as a
  warning.
- Making a project secret later lists the Me lessons that came from it, and
  asks whether to keep them in Me or remove them. Making it not secret asks
  you to type a code it shows.
- `lomet list --all` shows every project's cards, a secret one's too, only
  at a terminal and after you type a code it shows. So do the first step
  of `lomet delete` for another project's card, and a `lomet undo` of
  another project's change that would show the card above its own code,
  since they show the text.

This is what Lomet sends. An AI that can run commands in a secret project
can still copy its words into Me with `lomet remember`. Lomet does not block
that: it marks the card as added by AI, shows it to AIs as unconfirmed, and
`lomet now` counts it.

### Lessons and private words

A lesson moves something learned in a project into Me, where every project
sees it. It never moves on its own: an AI can only suggest one, and it waits
for you in `lomet review`, which needs a person at the keyboard and asks for a
typed code before the first approval. Each lesson shows the projects it came
from and what was left out.

A project's private words (its name is always one) are words to keep in it,
like a client's name. A lesson that contains one is refused, both when the
AI suggests it and again when you approve it.

The check is an exact whole-word match that ignores case, and also letter
width and spacing. It does not catch another spelling
(`Acmes` for `Acme`), the word joined to another word (`AcmePay`), spaces
inside the word, letters that only look the same (a Cyrillic `А`), or a
translation. The list of what the AI left out of a lesson is not checked;
only you see it. So read each lesson in `lomet review` before you approve
it. The check covers lessons only: a card saved in Me some other way, for
example with `lomet remember`, is not checked for private words.

### What only a person can do

An AI that has only Lomet's MCP tools (Claude Desktop, for example) has no
tool to approve, pin, unpin or delete a card, to review a lesson, or to
make a project. Those are terminal commands.

These commands need a person at the keyboard: stdin and stdout must be a
terminal, and neither `CLAUDECODE=1` nor `CLAUDE_CODE_CHILD_SESSION=1` may
be set. Otherwise Lomet refuses them and changes nothing:

- making a project, and making it secret or not secret;
- approving a card or a lesson, and `lomet review`;
- pinning or unpinning any card;
- a `lomet undo` that raises trust, in any layer (see the list below);
- editing, deleting (from the first step), pausing, resuming, or undoing a
  change to a card in Me (an AI tool can still pause a card over MCP with
  `brain_forget`; that is listed as its change);
- editing a project's card that you saved yourself, since an edit keeps the
  card's "added by AI" mark or its absence.

Confirming a permanent delete needs the same: after you type the delete
code from the first step, Lomet also asks for a new short code, as below.
The delete code was printed by an earlier run, so it alone does not show
that a person is typing. A program that reads the terminal can still type
the new code. The new code stops a run that types blind or types its
answers ahead, as for `lomet approve`.

The commands that raise trust also ask you to type a short code. Lomet
draws a new random code each time (5 characters, no look-alike letters),
shows it on the terminal and reads your answer from the terminal itself
(`/dev/tty`; on Windows, the console on stdin). It never takes the code from
an argument, a flag, an environment variable or piped input. If the code is
wrong or missing, Lomet refuses at once and does not ask again.

These commands ask for a typed code:

- `lomet approve` and `lomet ask yes`;
- the first approval in a `lomet review` run;
- `lomet pin` and `lomet unpin`;
- `lomet edit` of a rule or a lesson, into a rule, or of an approved card
  added by AI (see below);
- a `lomet undo` that raises trust;
- `lomet project not-secret`;
- `lomet list --all`;
- the first step of `lomet delete` for another project's card;
- `lomet delete <id> --confirm`, after its delete code matched;
- an undo whose code prompt would show another project's card, which first
  asks for a code to show it.

Each change made this way is marked in the change log, and for a card in Me
the markdown view's log says "code typed".

An undo raises trust when it would make a card current again (for example
undoing a pause, or putting a lesson back in Me), pin or unpin a card, give
other text or another kind to a card that is current or paused and that you
typed, approved or pinned (it has no "unconfirmed" label, or it is pinned;
a rule counts as approved), or undo a change made before a later approval
of the same card. Undo puts back only the fields a change set, so without
this rule it could put old text under a later approval. A paused card
counts because `lomet resume` makes it current again with no code in a
project. Any other undo needs no code, such as one that hides a card or
sends it back to pending.

The code prompt for a change to a card shows the card first: its full id,
kind and status, and its text, stripped of control and invisible
characters. The whole text is shown, however long, so the code confirms
all of it. Only `lomet pin` and `lomet unpin`, which leave the text as it
is, cut it after four lines (`lomet show` has all of it). For an edit or
an undo it shows the card as the change leaves it. When you have typed the
code, Lomet reads the card again in the same write and changes nothing if
it changed after the prompt showed it.

Cards an AI saves over MCP, and cards `lomet remember` saves from a pipe or
script, are marked as added by AI, never as typed by you. `lomet now` and
`lomet privacy` count them, and `lomet list --added-by-ai` lists them. A
card saved from a pipe or script is shown to AIs as unconfirmed. It waits for
`lomet approve` when it reads like an instruction (also when a pipe or
script edits it into one). It never replaces a card you typed or approved
until you approve it, and a pipe cannot undo a change to put back text
under your approval.

An approval covers the words it showed you. A card added by AI counts as
approved when it has no "unconfirmed" label (you approved it, or a recent
prompt of yours held its quote) or is pinned. When a pipe, a script or an
AI's shell edits the text or kind of such a card, the card goes back to
pending, so the AI stops seeing it until you run `lomet approve`;
`lomet ask` lists it, still marked as added by AI. At the keyboard the same
edit asks for the code and shows the card as the edit leaves it; with the
code, the card stays current. Cards you typed at the keyboard are not
affected: a pipe cannot edit them.

### Limits

- Lomet's separation decides what Lomet gives an AI. It is not a sandbox. An
  AI that can run commands as you (for example Claude Code with shell access)
  can read any file your user account can read, including `brain.db`.
- The keyboard check is not proof that a person typed. An AI tool that runs
  shell commands in a real terminal, or one that opens a pseudo terminal
  with a script (this repository's tests do), passes the terminal check, and
  other AI tools do not set `CLAUDECODE`. The typed code stops a command
  run blind with answers typed ahead, but a program that reads the screen
  can read the code and type it. So the code makes an AI approval harder
  and visible; it does not make it impossible. A change confirmed this way
  is logged as yours, marked as confirmed with a code (the markdown view's
  log, which holds Me cards only, says "code typed"), and not listed in
  `lomet changes`. Check `lomet rules`, `lomet list --status all` and the
  log page of the markdown view after you let an AI run commands, and undo
  what you did not do with `lomet undo`.
- Some terminal commands still need no code: `lomet remember`, and
  `lomet edit` of a card that is not a rule, a lesson or an approved card
  added by AI. At the keyboard these are saved as typed by you, so an AI
  driving a terminal can save or change such a card as yours. `lomet undo`
  asks no code for an undo that does not raise trust, such as one that puts
  back the text of a card still marked unconfirmed and not pinned (a pipe
  can edit that card anyway). At a terminal, `lomet project list` and
  `lomet privacy` name secret projects and show the ids of their cards sent
  to an AI, but not their text.
- Such an AI can also fake a recent prompt: `lomet hook user-prompt` takes
  whatever it is given on stdin. A correction over MCP whose quote and text
  sit in that fake prompt counts as your own word, so it can replace a card
  you approved in Me at once. The change is written as the AI's, marked as
  added by AI, listed in `lomet changes`, and can be undone; it is not
  refused.
- Lomet cannot tell who changed a markdown view page. A program that can
  write files in the data folder, such as an AI with a file edit tool, can
  add a line there, and Lomet queues it in `lomet ask` like a change of
  yours. It is labeled "A change in the markdown view" and is logged as
  yours, not listed in `lomet changes`, and it is not used until you say
  yes. Read it before you do.
- The check for text that reads like an instruction is a word list in
  English and Thai, not a guarantee (see the trust gate below). An
  instruction in another language or in other words can become a current
  card labeled unconfirmed.
- The memory is not encrypted.
- Once a card is sent to an AI, it is with that AI's provider. Lomet cannot
  take it back.

## Privacy

- Your memory stays on your computer. There is no sync, no telemetry and no
  background process. Lomet's own code (`src/`) has no network code and makes no
  model calls. ESLint bans network modules in `src/`.
- An AI tool sends the cards it is given to its own service, so those cards
  reach that AI provider (for example Anthropic or OpenAI). `lomet privacy`
  shows every card Lomet sent to an AI through its hooks and MCP tools
  (`brain_recall`, `brain_expand` and the hook), when, and from which
  project. `lomet where` lists, for each card, which AI tool was sent it,
  how, how many times, and when last. Neither one records an AI that reads
  the markdown view's files or runs `lomet` commands such as `lomet list`,
  `lomet show` or `lomet rules`. A permanent delete removes a card's send
  records with it, so afterwards no record shows which AI got that card.
- Search is keyword search with SQLite full-text indexes, including Thai
  word splitting when your Node.js has the ICU data for it (`lomet doctor` says
  when it does not). There are no embeddings and no semantic match.
- The `UserPromptSubmit` hook keeps the text of every prompt you type in
  Claude Code, from every project. Rows older than 24 hours are deleted the
  next time a hook runs or Lomet opens the memory, but deleted text can stay
  in `brain.db-wal` until the next WAL checkpoint. Some obvious secrets
  (`sk-` keys, GitHub tokens, AWS key ids, PEM blocks) are replaced with
  `[redacted]` before a prompt is saved; other secrets are kept as typed.
  These prompts are never sent to the AI, written to the markdown view or
  written to a log. `lomet doctor` reports how many there are.
- The hook also gets prompts you did not type: `claude -p` (without
  `--bare`), scheduled tasks and `/loop`, background subagent reports, and
  messages from another session. Claude Code does not say who wrote a
  prompt, so Lomet treats each as yours for quote checks. When a script runs
  `claude` with text you do not trust, run it with `--bare`,
  `--settings '{"disableAllHooks": true}'` or a separate `LOMET_HOME`
  ([claude-code-hooks.md](claude-code-hooks.md)).
- Keep `LOMET_HOME`, and with it the markdown view, out of iCloud Drive,
  OneDrive, Dropbox and other synced folders. A sync service copies your
  memory off your computer, and a permanent delete removes text only from
  Lomet's own files: copies outside them, such as file system snapshots, OS
  backups or a sync service's versions, are out of its reach.

## Safety model

**Only current cards reach the AI.** A card the AI may see has status
`current`. Lomet never gives pending, paused, rejected, superseded, archived
or unclear cards to the AI: not through MCP results, not through the hook,
and not in the markdown view. One module produces the only type that
AI-facing output accepts, and canary tests check every channel for leaks.

### The trust gate

Every new card gets its status from where it came from.
Rules are the exception: every rule waits for approval (see below).

When an AI saves a card and says you said it, it passes a quote: your own
words, copied from your message. Lomet looks for that quote in the prompts
it kept (see [Privacy](#privacy)).

| Where the card came from                                                                                      | Status                       |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `lomet remember` typed at the keyboard, and it is not a rule                                                  | current                      |
| `lomet remember` from a pipe or script (added by AI), not a rule, and the text is plain                       | current, labeled unconfirmed |
| `lomet remember` from a pipe or script, and the text reads as an instruction                                  | pending                      |
| The AI says you said it, the text is plain, and its quote is found in a recent prompt                         | current                      |
| The AI says you said it, the text is plain, and the quote is not found                                        | current, labeled unconfirmed |
| The AI says you said it, the text reads as an instruction, and one recent prompt holds the quote and the text | current                      |
| The AI says you said it, the text reads as an instruction, and no recent prompt holds both                    | pending                      |
| The AI inferred it                                                                                            | pending                      |
| A tool, a web page, a file or another agent                                                                   | pending                      |
| A change found in the markdown view (Lomet cannot tell who made it)                                           | pending                      |

The quote check works like this today. Lomet compares the quote and the card
text with the prompts you typed in Claude Code in the last 24 hours, in any
session of the card's own layer: the same project, or no project for a card
in Me. It folds case, spacing, curly apostrophes, full-width letters and
invisible characters first. The quote must be at least 8 characters and
appear in a prompt. A prompt holds the text only when all of these are true:

- The text is at least 8 characters.
- It sits in the prompt as whole words, not cut out of a longer word (Thai
  text at a word boundary).
- No negation, such as not, never, don't, avoid, stop, instead of, ไม่, ห้าม,
  อย่า or เลิก, comes earlier in its sentence.
- No not, n't, no, never or ไม่ comes after it in its sentence.
- Its sentence does not end with a question mark.

Text that reads as an instruction needs both in one prompt, and so does a
correction of a card you approved. Plain text with a found quote is current
even when the prompt does not hold the text. So for plain text, Lomet does
not check that the card says what the quote says.

Whether text reads as an instruction is decided by a list of English and
Thai words and patterns (`src/memory/instruction-like.ts`). It is a
heuristic, not a guarantee. An instruction in another language, or one
reworded to avoid the listed words, counts as plain text. An AI that says
you said it can then save it as a current card, labeled unconfirmed, with
no quote at all, and AIs in the same layer see it at once. Such a card is
never a rule without your approval, it is marked as added by AI and listed
in `lomet changes`, and you can undo it. A letter that only looks like a
Latin one (a Cyrillic `і`, for example) also gets past the list.

Lomet removes control characters, terminal escape sequences and invisible
characters (zero-width characters, direction marks, tag characters,
variation selectors, fillers) from card text before it checks or stores it,
and again in MCP results, the `SessionStart` hook output and the markdown
view, so the AI sees the text Lomet checked. One variation selector after an
emoji stays. Text with nothing visible left is refused.

**Rules need your approval.** Every rule waits for one `lomet approve`,
whatever its origin, including a rule you type yourself. A correction of a
rule, or a correction that turns a card into a rule, waits too. With no
person at the keyboard (a pipe, a script, an AI's shell), `lomet edit` of a
rule, or into a rule, is refused in every project and in Me. You can edit a
rule yourself at the keyboard, after typing the code it shows.

**Corrections cannot replace what you approved.** When an AI tool corrects
a card you typed, approved or pinned, the correction waits for `lomet approve`,
unless one recent prompt holds both its quote and its text, as above. Until
then the old card stays in use.

**Pinned rules come back on their own.** In Claude Code, the `SessionStart`
hook sends them when a session starts, resumes or is cleared, and after
compaction. It sends your approved pinned rules (current rules, pinned, with
no label) word for word, up to 8,000 characters, with a last line that says
how many were left out. The hook always exits 0 and never blocks a session.
When it fails, Claude Code shows you a message, the AI is told the rules
could not be loaded, and the failure is recorded for `lomet doctor`. If an
AI tool sets a pinned rule aside, `lomet view` and `lomet doctor` say so.

**Changes can be undone** with `lomet undo`. A permanent delete cannot.
Changes made by an AI tool are logged with the tool's name and listed in
`lomet changes`, as are cards saved from a pipe or script (added by AI). A
card left pending for more than 30 days is archived: not used, not deleted.

**Permanent delete is yours alone.** It is not available over MCP, and its
confirm needs a code typed at a terminal outside Claude Code. See
[Deleting a card for good](usage.md#deleting-a-card-for-good). A delete does
not reach a lesson learned from the card: the lesson in Me keeps its own
text and its list of what the AI left out, and either may hold the card's
words. Delete the lesson too to remove them.
