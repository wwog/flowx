---
name: plugin-development
description: Build and publish standalone node, page and mixed plugins.
---

Use files as template. existing/existingNode are live lookups (null means absent). operations lists allowed arguments (? optional). Fetch only missing details.

- For a tunnel or device connector, read skill:device-link first. Use the Device Link Protocol for access to the workbench. Never publish the original local URL.
- Check hostPlatform and bundled dependencies. Portable plugins omit platforms. Otherwise set plugin.json platforms to a nonempty list like ["macos-arm64","windows-x64","linux"]. Bare OS covers all architectures. Stop on platformError.
- Create sourceRoot/name exclusively, writing only on success in the same command. For updates inspect existing.sourceDir first, copying from dir if missing. Never edit installed/system copies or scan data. Use standalone ESM, bundle dependencies, register synchronously in apply. No symlinks. Keep tests inside the plugin.
- Nodes use ctx.nodes.z, omit builtin. Pages skip node lookup and follow the DOM template. Store JSON via ctx.storage (async on pages, sync on host). No browser persistence. Secrets stay on host. Details: reference:node, reference:client, reference:storage, reference:lifecycle.
- When creating or updating UI or metadata, support Simplified Chinese (zh) and English (en). Use navigationLabels for exact Flowx terms. Read reference:i18n via flowx_read. Use defineMessages from @flowx/client-modules/i18n, t.label for navigation and locale/change for mounted views. Export translate(source) from client.js for plugin, node, trigger and app metadata. Keep identifiers, workflow data and user text unchanged.
- Test both languages and switch while editing. Preserve drafts, focus, selections and scroll. Verify that translated node labels leave saved configurations and outputs unchanged.
- ctx.shell.registerPage uses cache 'default' (8 views per window including active and pinned), 'disposable' releases on exit, 'pinned' requests residency. Of 7 permanent pins, 4 are reserved for first-party pages. Others share 3 in request order, overflow uses default LRU until promoted. Check effective policy in plugin details. Pause in deactivate, resume in activate, clean up in dispose. See reference:client for page.pin(), targets and eviction.
- Publish only on request. One flowx_call to action:plugin.install or action:plugin.reload with {name,verify:true}. For node checks add node,input,expected. Staged test failures or JSON mismatches block publishing. Separate approvals may apply.
- Verify checked, tested, active, restartRequired and for nodes output and nodeRegistered. Fix failures before retry. Skip redundant checks. clientRegistered confirms registration only. Test pages on target or disclose mock DOM coverage.
- Standalone checks: action:plugin.check or action:plugin.test {name,node?,input?}. Tests are unsandboxed. Use synthetic data.
