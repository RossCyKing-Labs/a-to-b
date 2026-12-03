# Security policy

a → b runs entirely in your browser: there is no upload endpoint, no server-side
code and no user data store. The most serious issue we can imagine is anything
that makes a file leave the device, or lets a crafted file run script in the
page. Please report those (and anything else) privately.

## Reporting a vulnerability

Email **rosscykinglabs@gmail.com** with "a → b security" in the subject, or use
GitHub's private vulnerability reporting on this repository if it's enabled.
Please include steps to reproduce, and use synthetic test files, not real
documents.

We aim to acknowledge reports within 5 working days and will tell you what we
plan to do. Please give us a reasonable chance to fix the issue before
disclosing it publicly. There is no paid bug bounty.

## Scope

- In scope: https://fromatob.app and the code in this repository.
- Out of scope: Cloudflare's platform, denial-of-service testing, and social
  engineering.
