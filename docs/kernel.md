# 插件内核与生命周期

[系统架构](architecture.md)中的主机负责发现插件和启动服务。[内核源码](../packages/kernel/src/index.ts)只处理插件实例、服务依赖、事件和资源回收。它可以脱离 HTTP、SQLite 和工作流独立使用。

一个插件实例在内核中叫 **Fiber**。加载一次节点插件可以服务很多次工作流运行。卸载插件会撤销它注册的能力，已经写入数据库的运行记录仍归[运行时](runtime.md)管理。

## 对象和所有权

| 对象 | 保存什么 | 有效期 |
| --- | --- | --- |
| `Kernel` | 服务表、按服务名登记的消费者、待调度的 Fiber、事件监听器、错误列表和正在执行 `apply` 的 Fiber | 从 `createKernel()` 到 `shutdown()` |
| `Fiber` | 插件、父实例、依赖名、已解析配置、状态和按注册顺序保存的清理函数 | 从 `ctx.plugin()` 到永久卸载，期间可反复停用和激活 |
| `Context` | 当前激活所用的 `ctx`，提供服务访问和资源登记接口 | 依赖丢失后重新创建，旧回调不能替新一轮注册资源 |
| 服务记录 | 服务名、值和提供它的 Fiber | 当前提供方激活期间。一个名字只能有一个提供方 |
| 资源清理函数 | 撤销某次注册、移除监听或停止定时器的方法 | 手动释放或所属 Fiber 停止时执行 |

`createKernel(storageFor?)` 创建已激活的根 Fiber。主机传入存储工厂，内核在每个上下文首次读取 `ctx.storage` 时创建该插件的[存储接口](extensions.md#插件存储)。独立使用内核时可以省略工厂，此时访问 `ctx.storage` 会抛错。主机通过 `rootContext.plugin(plugin, config)` 注册顶层插件。插件也能通过自己的 `ctx.plugin` 创建子插件。**父子关系决定谁负责销毁，服务依赖决定什么时候可以启动**。两个同级插件也能通过服务互相协作。

## 依赖如何生效

1. 主机加载插件和 `ctx.plugin()` 直接注册共用 `pluginEntry` 检查。插件必须提供 `apply`，声明的 `inject` 必须是非空服务名组成的数组。若提供 `Config.safeParse`，创建 Fiber 前先解析配置，成功后把转换结果同时交给 `ctx.config` 和 `apply(ctx, config)`。
2. 新 Fiber 进入 `pending`。内核按 `inject` 把它登记到各服务的消费者集合，随后只检查这个新实例。所需服务全部存在才进入 `applying`。例如依赖名填 `nodes`，提供方插件名是 `flowx-nodes`。
3. `start()` 暂时把 `kernel.currentFiber` 设为自己，调用同步的 `apply`，最后恢复上一个值。返回 Promise 或抛异常都会导致初始化失败。异步工作可以放在路由处理器、节点 `execute` 或带清理逻辑的后台任务中。
4. `ctx.provide(name, value)` 将服务及其所有者写入表中。`ctx.nodes` 这类属性由代理动态查表。读取可选服务或名称与上下文属性冲突时用 `ctx.get(name)`。只调用 `get` 不会建立自动停启的依赖。
5. 服务增删只将直接消费者加入队列。每批按插件注册顺序处理，重复通知合并。即使同名服务已补回，内核仍会沿依赖链清理所有失效的消费者，再用新 Context 激活就绪的插件。激活期间发生新的撤销时，内核暂停本批后续激活，先完成清理。永久卸载会同时取消排队和依赖登记。
6. 队列清空即结束。互相等待的插件停在 `pending`。同一次调度中，仅把重复启动同一实例或继续创建插件的批次计入循环保护，超过 1000 批报错。依赖链中各实例的首次启动不受链长限制，插件一次注册整批子实例也只计一批。相关用例见[内核测试](../tests/kernel.test.ts)。

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> applying: 依赖就绪
    applying --> active: 同步注册成功
    applying --> failed: 抛错或返回 Promise
    active --> stopping: 依赖消失或手动停止
    stopping --> pending: 清理完毕，更换上下文
    stopping --> disposed: dispose
    active --> disposed: dispose
    pending --> disposed: dispose
    applying --> disposed: dispose
    failed --> disposed: dispose
    disposed --> [*]
```

`stop()` 保留实例和已解析配置。重新满足依赖后，它用新的 Context 再次执行 `apply`。`dispose()` 永久移除实例。在 `apply` 内自行释放后又抛错的实例仍为 `disposed`，错误照常记录。`failed` 会清理部分注册并记录错误，依赖恢复不会自动重试失败的初始化。主机启动时会检查 `kernel.errors`。

### 可以独立运行的例子

在仓库根目录执行下列命令。先注册依赖 `clock` 的插件，再依次添加、卸载、重新添加提供方。观察同一个消费者如何重新激活。

```bash
node --input-type=module <<'JS'
import { createKernel } from './packages/kernel/src/index.ts'

const kernel = createKernel()
const root = kernel.rootContext
const consumer = root.plugin({
  name: 'display',
  inject: ['clock'],
  apply(ctx) {
    ctx.on('tick', () => console.log(ctx.clock.read()))
    ctx.effect(() => () => console.log('清理显示器'))
  }
})
const clock = {
  name: 'clock-source',
  apply(ctx) {
    ctx.provide('clock', { read: () => '收到时钟事件' })
  }
}

console.log(consumer.state)       // pending
const first = root.plugin(clock)
console.log(consumer.state)       // active
root.emit('tick')                 // 收到时钟事件
first.dispose()                   // 清理显示器
console.log(consumer.state)       // pending
root.emit('tick')                 // 没有监听器
root.plugin(clock)
root.emit('tick')                 // 只打印一次
kernel.shutdown()                 // 清理显示器
JS
```

## 资源如何安全卸载

**注册归调用方所有。** 以 [NodesRegistry.register](../packages/runtime/src/nodes.ts) 为例，注册表由 `flowx-nodes` 创建。`flowx-node-human` 调用 `ctx.nodes.register` 时，注册表从 `kernel.currentFiber` 找到正在 `applying` 的调用方，用它的 `ctx.effect` 登记撤销逻辑。卸载 `flowx-node-human` 只移除 `human.confirm`，其余节点和注册表继续可用。延迟到定时器回调里注册节点会被拒绝。

**清理按注册的逆序执行。** `ctx.effect(setup)` 同步运行 `setup`，把它返回的清理函数包成可重复调用、只生效一次的释放函数。手动释放会立即移除登记。子插件卸载后，父实例也会移除对它的引用。`stopping` 期间即使服务变化触发依赖解析，也要等本轮清理完成才能重新激活。若初始化资源时插件恰好卸载，新资源立即清理。清理异常会设置 `cleanupFailed` 并记入错误列表，其余清理继续执行。服务撤销前还会核对记录身份，避免删除后续同名服务。

**过期回调不能重新登记资源。** `provide`、`on`、`plugin` 和 `effect` 都检查 Context 身份与 Fiber 状态。旧回调仍可能执行已经发出的外部操作，插件应主动清除定时器、中止请求并关闭资源。主机关闭时内核暂停依赖解析，逐个销毁实例和根上下文。

**事件只在进程内传递。** 每次 `ctx.on` 都有独立的解绑操作，随所属插件一起释放。`ctx.emit` 同步遍历监听器快照。同一事件多次注册同一函数时，每次派发只调用一次，最后一份订阅解除后才停止通知。某个监听器同步抛错时，内核记录到控制台并继续通知其他监听器。运行时先追加日志再发 `flowx/run-event`，重启后从日志恢复。订阅事件本身没有持久化或补发机制。

注意两个名字相近的概念。`ctx.effect` 管理插件资源。节点定义的 `effect: 'pure' | 'idempotent' | 'external'` 描述调用能否安全重做，由运行时用于恢复决策。

## 浏览器内核与热更新

[浏览器内核](../packages/client-kernel/src/kernel.js)单独维护服务、插件上下文和视图插槽。客户端事件和插槽变更通知遵循相同的订阅与解绑规则。启动时按模块的 `inject` 逐轮加载，允许等待客户端 `apply` 完成。初次加载全部成功后触发 `client-ready`，先启动的模块可据此刷新可选服务提供的内容。若剩余模块都无法启动，页面会列出缺失的服务。主机侧同样的缺依赖情形可以保持 `pending`。

`ui-shell` 定义页面布局和插槽，视图插件通过 `ctx.slots.register` 或 `ctx.shell.registerPage` 挂载。同一视图可以挂载到多个容器。普通 `renderInto` 替换容器内容时只清理本次挂载，注销视图时清理所有剩余挂载。启动失败时按逆序释放已激活的插件。模块版本变化时，内核沿服务依赖和插槽所有权找出受影响的视图，按启动清单顺序导入新模块，再清理和重新挂载。卸载后的上下文不能再提供服务、添加清理函数或订阅事件，包括 `ctx.storage.onChange`。若新模块初始化失败，浏览器会尝试用内存中的旧模块恢复。该恢复仅作用于当前页面。

需要跨导航复用视图时，容器所有者可用 `ctx.slots.createViewCache(container, limit = 8, reserved = [])` 创建独立缓存，调用 `cache.show(slot, { cache, target, setup })` 显示插槽。首次挂载时 `setup(attach)` 返回附加的视图参数，并可调用 `attach(parent, node)` 将侧栏等节点纳入同一生命周期。插槽注册变化会使该插槽的缓存失效。容器所有者可调用 `cache.remove(slot)` 主动失效，卸载时调用 `cache.dispose()` 释放所有挂载和监听器。

`reserved` 中的每一项是一个 `[插槽名, 定义该插槽的插件名]` 二元组。容器最多接受 `limit - 1` 个永久常驻视图，预留名额只供指定视图使用。调用 `cache.declare(slot, policy)` 可在访问前登记策略，返回的函数用于撤销登记和释放实例。已登记的策略优先于 `show` 参数。`ctx.shell.viewPolicies()` 提供按插件名分组的注册视图快照，记录插槽、声明策略、当前申请和实际基础策略。普通导航页使用 [Shell 的注册接口](extensions.md#一级页面的缓存与生命周期)即可。

主机热更新由[版本控制器](../packages/host/src/hot-plugins.ts)协调，另有预检、运行状态检查和文件提交步骤。详见[插件开发与安装](extensions.md)。

## 排查插件没有生效的原因

- 列表里找不到插件时先查清单、目录、启用名单和停用记录。能发现插件只说明主机读取到了清单。
- `pending` 时对照 `kernel.pluginServices()` 的 `requires` 与各插件的 `provides`，检查服务名及依赖环。该接口不返回配置或服务值。
- `failed` 时按 `fiberId` 和 `pluginName` 查 `kernel.errors`。优先检查重复服务、重复节点、异步 `apply` 和清理异常。

对应测试包括[主机内核](../tests/kernel.test.ts)、[客户端内核](../tests/client-kernel.test.ts)、[视图热更新](../tests/client-hot-reload.test.ts)和[主机停机](../tests/host-shutdown.test.ts)。
