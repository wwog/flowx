Inject nodes. Define JSON input and output with Zod 4 via ctx.nodes.z. Register a globally unique name with ctx.nodes.register. Keep description short and put details in help. Validate static fields synchronously in checkConfig(config,dynamic), skipping dynamic fields. Declare requiresApp for app authorization.

Read reference:i18n and template:node-plugin for zh/en display metadata. Declare a client entry exporting translate(source) even when the plugin has no page. Keep host declarations stable. Never translate node IDs, schema keys, enum values, defaults, templates, inputs or outputs.

execute(input,exec) may be async. Pass exec.signal to cancellable calls. Use pure for computation, idempotent with exec.idempotencyKey for repeatable actions or external for side effects requiring manual review after interruption. Never catch exec.suspend(payload). It does not return and resumption skips reentry.
