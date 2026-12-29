---
name: workflow-development
description: Build, validate, save and run graphs.
---

Use exact live types in available and schemas. Search if truncated. existing=null means absent. operations lists permitted calls (? optional). Fetch only missing details.

One-off query: action:run.node or action:run.temporary without triggers. See skill:app-usage. For reusable workflows use flowx_call. If unavailable, explain and stop. Export files only on request.

Validate, save and run in one request when execution is requested

    {"id":"action:workflow.create","args":{"id":"demo","graph":{"nodes":[{"id":"start","type":"trigger.manual","position":{"x":0,"y":100}},{"id":"wait","type":"delay","position":{"x":360,"y":100},"config":{"durationMs":"{{input.ms}}"}}],"edges":[{"id":"e1","from":"start","to":"wait"}]},"run":{"input":{"ms":1}}}}

- Validate only with action:workflow.validate. Save only with create/update, verify=true and no run. Before update use action:workflow.get, preserve graph and positions, pass current revision. Changes may stop runs. Reread conflicts.
- Fix issues, missingNodes or incompleteReason. Check saved ID and revision. Never recreate if saved=true. Execution may need separate approval. Check run.status/output or action:run.inspect {runId,callIndex?} (1-based).
- Automatic triggers start disabled. For requested automation call action:workflow.triggers {id,revision,enabled:true}, verify triggersEnabled. Never test-send unasked. For one-time schedules use trigger.schedule (cron,timezone) -> workflow.disableTriggers (no config, disables all future automatic starts even on manual runs) -> task.
- Workflow ID ^[A-Za-z][A-Za-z0-9_-]*$. Unique node/edge IDs. Avoid input,prev,loop and prototype keys. Distinct {x,y} positions, columns 360px, rows 260px, extra space for bash.
- One entry. Triggers have no inputs and connect to the same first step. Manual runs skip triggers. Without triggers one step has no incoming edges. Reach every step sequentially. One edge per exit. Merges/back edges allowed. No self edges or parallel branches.
- Omit fromPort except flow.if (left,operator,right) with "true"/"false" and flow.loop (count) or flow.foreach (items) with "body"/"done". Return body paths to the controller, closing both branches. Continue from done or leave open for {count,results}. Inner done resumes outer body.
- Whole {{input.x}}, {{prev}}, {{stepId.field}}, {{loop.index}}, {{loop.item}}, {{loop.results}} preserve types. Executed steps only. No expressions. In js use ctx.input/ctx.prev and return a JSON object. Scripts run with host privileges.
