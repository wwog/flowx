---
name: workflow-debugging
description: Diagnose runs and handle waits safely.
---

Use flowx_call with action:run.recent {id?,limit?}, then action:run.inspect {runId,offset?,callIndex?}. Steps start at 1. Read the pinned graph via action:workflow.get {id,revision}. Avoid unrelated data and credentials.

- waiting: action:run.resume {runId,waitId,input}. The answer completes the current call without reentry.
- retry_wait: automatic backoff. interrupted: verify external effects and get confirmation before action:run.retry. failed: fix, validate via action:workflow.validate and start again. Stop active runs with action:run.cancel.
- Replay consumes journaled calls in order. Edits preserve history. Report unverified conditions.
