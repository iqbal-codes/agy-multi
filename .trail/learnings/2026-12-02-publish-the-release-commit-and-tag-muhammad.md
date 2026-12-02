---
title: Publish the release commit and tag together so a rejected tag cannot strand a version
author: Muhammad
date: 2026-12-02
branch: main
id: l-d0611da5
scope: repo
status: active
src: agent
touches:
  - ".github/workflows/release.yml"
---

## Decided
Push the release commit and annotated tag atomically. Reuse the prepared files if the version and changelog already match, so a fresh dispatch can recover an earlier partial release.

## Tried and ruled out
The v1.6.0 workflow passed typecheck and tests, then advanced main to the version commit but GitHub rejected the separate tag push. There was no tag or published release. The server accepted a dry-run atomic push with a would-be tag. Rerunning the original event would check out the original input commit, so recreating the version commit could collide with the already-advanced main.

## Watch out
Fetch main and tags after a failed run before dispatching again. Check both the tag and the published GitHub Release. Do not treat a bumped package.json version on main as proof of publication.

In the code: .github/workflows/release.yml uses git push --atomic for the release commit and tag, and skips committing when package.json and CHANGELOG.md already match.
