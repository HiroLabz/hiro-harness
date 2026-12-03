<!-- From pstack (MIT, see ../NOTICE.md), rewritten for hiro-harness. ../SKILL.md's house rules win. -->

# Blast radius

1. List the changed symbols, routes, schemas, config keys and files: `git diff <base>...HEAD`.
2. For each, search the whole repository for consumers (code, strings, docs, CI, generated clients) at the base and at the head.
3. Read each consumer. Say what it assumes and whether that still holds.
4. Prove the risky ones by running them. Report consumer, assumption, evidence.
