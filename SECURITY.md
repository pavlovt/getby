# Security

## How to report

Use GitHub's private reporting: [Report a vulnerability](https://github.com/pavlovt/torioki/security/advisories/new),
on the Security tab of the repository. Do not open a public issue for it.

Say which version, what you did, what happened and what should have. A short script or test that shows it is
the most useful part. You will get an answer within a week. torioki is kept by one person, so a fix may take
longer than that, and you will be told how it goes.

## What counts first

**An answer that reaches someone it is not for.** torioki keeps answers, and on a server many users go
through one client. Anything that gives one visitor's answer, header or token to another is the worst that
can happen, and comes before everything else: in the cache, in what a server hands over to the page, or in a
query that shows an answer after its user left.

Then: a request that goes where the caller did not send it, such as credentials to another origin, and a
way for the answer of a server to run code.

## Which versions are fixed

The last one. Before 1.0 a fix is not carried back to an older minor version. See
[Versions](docs/versions.md).
