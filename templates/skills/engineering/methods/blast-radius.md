<!-- hiro-harness's own; it replaces pstack's shorter one (MIT, see ../NOTICE.md). ../SKILL.md's house rules win. -->

# Blast radius

The diff shows what changed. This method finds what else depends on it, and proves the one
fact that makes the change safe. Listing callers is not the job: anyone can grep those. The
job is the breakage grep doesn't show.

A writeup that sounds right is worth nothing on its own: it reads the same whether or not it
is true. So the result is not a list of maybes but one fact, proven.

## 1. Read the change, and the map

Run `{{EXEC}} hiro-harness blast-radius` first. It reads the diff against where this branch
left its base and lists the exports, HTTP routes and environment variables the change removed
or changed, who still names each one (here, and in the repositories listed under `related`
in `harness.config.json`), and the stored-data and configuration files it touched. It is the
map, not the answer: a name nothing else uses can still change behaviour, and a caller it
lists may be fine.

Then read the diff itself (`git diff $(git merge-base HEAD origin/<base>)`): what now behaves
differently, including what the diff doesn't spell out: a default that moved, an error that
is no longer thrown, an order that changed.

If the change crosses repositories (a web app calls this API, a worker reads its payloads)
and `related` doesn't name them, add them, with paths relative to this root, so the next run
searches them too.

## 2. Find the one fact it is safe because of

Most changes that look risky are safe because of one fact. "This field is only read by the
form that this PR also updates." "Rows written before this migration never reach the new
branch, because the job only reads today's rows." Find it, and write it as one sentence. If
it holds, most of the risky cases are cleared at once. Spend your time here.

## 3. Look where grep stops

Follow the change past the symbol search:

- **Wire formats:** an API response, a queued payload, a webhook, a JSON column. Who reads
  these bytes, in this repository and in the other one (a web app mirroring an API's types,
  a worker reading a frozen payload)?
- **Stored data:** rows written by the old code that the new code will read, and the other
  way round during a rollout.
- **Time:** what runs before or after: startup, a retry, a cron, an unmount, a cache entry
  that outlives the deploy.
- **Configuration:** a feature flag, an environment variable, a default in another
  environment.
- **Libraries:** read the source of the dependency you call, at the version the lockfile
  pins, not your memory of it.

Cite a real `file:line` for every claim. A search that finds nothing is an answer: say what
you searched.

## 4. Prove the fact

Rate how far you got, and go as far as is cheap:

1. You said so. Worth nothing alone.
2. You pointed at the line: `file:line`, or the library's source.
3. You walked the failure step by step and showed it can't be reached.
4. You ran it: a test or a script that calls the real code and fails loud if you are wrong.
5. You reproduced it in the running app (the verify-app skill).

Level 4 is usually one small script or test that imports the real module and calls the exact
function you're worried about. Keep it as a test when it guards something that could regress.

## 5. Write it into the pull request

The "## Blast radius" section of the PR body:

```markdown
## Blast radius

Safe because: <the one fact> — <how far you proved it: the test, the command and its output, or "unproven">

- Risk: <how it breaks>, `<file:line>`, <likelihood and cost>, <how to check>
- Cleared: <what you checked and why it is fine>
```

A change that reaches nothing outside its own feature (a copy change, a new page nothing
links to yet) writes `None: <why>` instead. `{{PR}}` refuses an empty section, and one that
gives neither, and names a "Safe because" line with no proof after " — " or one marked
unproven, so the reviewer knows what is left to check.

Every entry in the `blast-radius` output is either a Risk or Cleared in the section: one you
looked at and dropped without a word is the one the reviewer will ask about.
