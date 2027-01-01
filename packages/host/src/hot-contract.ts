import type { Context, Disposer, PluginLike } from '@flowx/kernel'
import type { AnyNodeDefinition } from '@flowx/runtime'
import { HttpError, routeGroup, type RouteHandler, type RouteOptions } from '@flowx/server'

// Opt-in lifecycle contract, not a security boundary. Only expose registrations
// owned by this fiber. No child fibers or references to live host internals.
export function reloadablePlugin(plugin: PluginLike, requests: Set<object>, startup = false, group = {}): PluginLike {
  const requires = plugin.inject ?? []
  for (const name of requires) {
    if (!['nodes', 'server', 'apps', 'definitions', 'workflows', 'discovery'].includes(name)) throw new Error('Hot reload does not support inject: ' + name)
  }
  return {
    ...plugin,
    apply(ctx, config) {
      function registering() {
        if (ctx.kernel.currentFiber !== ctx.fiber || ctx.fiber.state !== 'applying') {
          throw new Error('Register resources synchronously inside apply()')
        }
      }
      const apps = new Set<string>()
      const lifetime = new AbortController()
      ctx.effect(() => () => lifetime.abort())
      const owns = (name: string) => !lifetime.signal.aborted && requires.includes('nodes') &&
        ctx.nodes.entry(name)?.plugin === ctx.fiber.name
      function checkApp(id: string) {
        if (!apps.has(id) || lifetime.signal.aborted) throw new Error('Inactive app: ' + id)
      }
      const api = {
        on(event: string, callback: () => void) {
          registering()
          if (!['flowx/host-ready', 'flowx/bindings-changed', 'flowx/nodes-changed'].includes(event)) {
            throw new Error('Unsupported hot plugin event: ' + event)
          }
          // A replacement is committed synchronously. Never start a rolled-back revision.
          if (event === 'flowx/host-ready' && ctx.get<{ ready: boolean }>('hostLifecycle')?.ready) {
            return ctx.on('flowx/hot-ready', id => { if (id === ctx.fiber.id) callback() })
          }
          return ctx.on(event, () => callback())
        },
        emit(event: string) {
          if (event !== 'flowx/nodes-changed' || ctx.fiber.state !== 'active') throw new Error('Invalid hot plugin event')
          ctx.emit(event)
        },
        apps: requires.includes('apps') ? {
          channelHealth(...args: Parameters<Context['apps']['channelHealth']>) {
            lifetime.signal.throwIfAborted()
            return ctx.apps.channelHealth(...args)
          },
          register(connector: Parameters<Context['apps']['register']>[0]) {
            registering()
            const dispose = ctx.apps.register(connector)
            apps.add(connector.id)
            return () => { apps.delete(connector.id); dispose() }
          },
          connection(id: string) {
            checkApp(id)
            return ctx.apps.connection(id)
          },
          isCurrent(id: string, grant: Parameters<Context['apps']['isCurrent']>[1]) {
            return !lifetime.signal.aborted && apps.has(id) && ctx.apps.isCurrent(id, grant)
          },
          checkRequest: ctx.apps.checkRequest?.bind(ctx.apps),
        } : undefined,
        agents: requires.includes('apps') && ctx.agents ? {
          channelProjects: () => ctx.agents.channelProjects(),
          prepareChannel(...args: Parameters<Context['agents']['prepareChannel']>) {
            lifetime.signal.throwIfAborted()
            const create = ctx.agents.prepareChannel(...args)
            return () => { lifetime.signal.throwIfAborted(); return create() }
          },
          attachChannel(...[id, signal, channel]: Parameters<Context['agents']['attachChannel']>) {
            return ctx.agents.attachChannel(id, AbortSignal.any([signal, lifetime.signal]), channel)
          },
        } : undefined,
        blobs: requires.includes('apps') && ctx.blobs ? {
          has: ctx.blobs.has.bind(ctx.blobs), get: ctx.blobs.get.bind(ctx.blobs), put: ctx.blobs.put.bind(ctx.blobs),
        } : undefined,
        triggers: requires.includes('nodes') && ctx.triggers ? {
          register(descriptor: Parameters<NonNullable<Context['triggers']>['register']>[0]) {
            registering()
            return ctx.triggers!.register({ ...descriptor, plugin: ctx.fiber.name })
          },
        } : undefined,
        definitions: requires.includes('definitions') ? {
          list: () => ctx.definitions.list().map(({ id, revision }) => ({ id, revision })),
          triggersEnabled: (id: string) => ctx.definitions.triggersEnabled(id),
          get(id: string) {
            const record = ctx.definitions.get(id)
            if (record) return { id, revision: record.revision, title: record.title }
          },
          load({ id, revision }: { id: string; revision: string }) {
            const record = ctx.definitions.get(id, revision)
            if (!record) throw new Error('Unknown definition')
            const { triggers, graph } = ctx.definitions.load(record)
            return { triggers: structuredClone(triggers.filter(t => owns('trigger.' + t.type))),
              graph: { edges: graph.edges.map(({ from }) => ({ from })) } }
          },
        } : undefined,
        workflows: requires.includes('workflows') ? {
          async listWaits() {
            return (await ctx.workflows.listWaits({ onlyOpen: true })).filter(wait => owns(wait.node))
          },
          async getWait(id: string) {
            const wait = await ctx.workflows.getWait(id)
            if (wait && owns(wait.node)) return wait
          },
          async resume(id: string, input: unknown, key: symbol) {
            const wait = await ctx.workflows.getWait(id)
            if (!wait || !owns(wait.node)) throw new Error('Unknown plugin wait')
            return ctx.workflows.resume(id, input, key)
          },
          start(id: string, input: unknown, { runId, trigger }: { runId: string; trigger: { type: string; triggerId: string } }) {
            if (!owns('trigger.' + trigger.type)) throw new Error('Unknown plugin trigger')
            return ctx.workflows.start(id, input, { runId, trigger: { type: trigger.type, triggerId: trigger.triggerId, definitionId: id } })
          },
        } : undefined,
        config,
        get storage() {
          return ctx.storage
        },
        provide(name: string, value: unknown) {
          registering()
          if (typeof name !== 'string' || !name || ['nodes', 'server', 'workflows', 'agents', 'runStore',
            'clientModules', 'definitions', 'apps', 'blobs', 'triggers', 'discovery', 'github', 'pluginDev', 'pluginInstaller', 'hostLifecycle', 'desktop'].includes(name)) {
            throw new Error('Invalid hot service: ' + name)
          }
          if (!startup && ctx.kernel.pluginServices().some(p => p.requires.includes(name))) {
            throw new Error('Service has dependents: ' + name)
          }
          ctx.provide(name, value)
        },
        effect(setup: () => Disposer) {
          registering()
          return ctx.effect(() => {
            const cleanup = setup()
            if (typeof cleanup !== 'function') throw new Error('Hot effects must return a synchronous cleanup')
            return () => {
              const result: unknown = cleanup()
              if (result instanceof Promise) {
                void result.catch(() => {})
                throw new Error('Hot cleanup must be synchronous')
              }
            }
          })
        },
        discovery: requires.includes('discovery') ? {
          register(resource: Parameters<NonNullable<Context['discovery']>['register']>[0]) {
            registering()
            return ctx.discovery!.register(resource)
          },
        } : undefined,
        nodes: requires.includes('nodes') ? {
          z: ctx.nodes.z,
          entry: (name: string) => owns(name) ? ctx.nodes.entry(name) : undefined,
          register(definition: AnyNodeDefinition) {
            registering()
            if (definition.builtin) throw new Error('External nodes cannot be built-in')
            return ctx.nodes.register(definition)
          },
        } : undefined,
        server: requires.includes('server') ? {
          HttpError,
          route(method: string, path: string, handler: RouteHandler, options?: RouteOptions) {
            registering()
            if (typeof handler !== 'function') throw new Error('Invalid route handler')
            return ctx.server.route(method, path, async request => {
              if (ctx.fiber.state !== 'active') throw new HttpError(409, 'PLUGIN_CHANGED', '插件已更新，请重试')
              requests.add(request)
              try {
                return await handler(request)
              } finally {
                const res = request.response
                if (res.headersSent && !res.writableEnded && !res.destroyed) {
                  res.once('close', () => requests.delete(request))
                } else requests.delete(request)
              }
            }, { ...options, [routeGroup]: group })
          },
        } : undefined,
      }
      return plugin.apply(api as unknown as Context, config)
    },
  }
}
