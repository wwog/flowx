import type { Context, Disposer, PluginLike } from '@flowx/kernel'
import type { AnyNodeDefinition } from '@flowx/runtime'
import { HttpError, routeGroup, type RouteHandler, type RouteOptions } from '@flowx/server'

// Opt-in lifecycle contract, not a security boundary. Only expose registrations
// owned by this fiber. No child fibers or references to live host internals.
export function reloadablePlugin(plugin: PluginLike, requests: Set<object>, startup = false, group = {}): PluginLike {
  const requires = plugin.inject ?? []
  for (const name of requires) {
    if (name !== 'nodes' && name !== 'server') throw new Error('Hot reload does not support inject: ' + name)
  }
  return {
    ...plugin,
    apply(ctx, config) {
      function registering() {
        if (ctx.kernel.currentFiber !== ctx.fiber || ctx.fiber.state !== 'applying') {
          throw new Error('Register resources synchronously inside apply()')
        }
      }
      const api = {
        config,
        get storage() {
          return ctx.storage
        },
        provide(name: string, value: unknown) {
          registering()
          if (typeof name !== 'string' || !name || ['nodes', 'server', 'workflows', 'agents', 'runStore',
            'clientModules', 'definitions', 'apps', 'blobs', 'pluginDev', 'pluginInstaller', 'hostLifecycle', 'desktop'].includes(name)) {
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
        nodes: requires.includes('nodes') ? {
          z: ctx.nodes.z,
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
