# Notes

## Goal

Carry out [the plan for the audit of 2027-01-02](docs/audits/2027-01-02-plan.md): T1 to T14, ending in 0.35.0.

## Decisions

- The user chose (2027-01-02): hash credential headers of `vary` in the key, `staleIfError` covers 500/502/503/504,
  the peer range of `@re-runes/*` is `>=0.22.0`.
- Subagents (Opus, Sonnet) work in worktrees and leave `CHANGELOG.md`, the version and `docs/llms.txt` alone.
  The chat (Fable) brings their commits to `main` and writes the changelog once, in T13.

## Next step

See the task list of the plan; this file says what is in flight when that changes.
