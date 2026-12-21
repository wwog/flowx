# flowx-nav-test

外部视图插件示例（不在 `plugins/` 系统插件目录里）：

- 只有 `client` 入口，没有 host 入口，因此不需要重启 host 就能加载/替换。
- 通过 `ctx.shell.registerPage({ id, label, icon, order }, view)` 往左侧导航插入「导航测试」页面。
- 页面使用宿主共享的 React 运行时：浏览器通过 `flowx-client-modules` 注入的 import map 把
  `react`、`react-dom/client` 解析到 `/flowx/vendor/react.js`，所以不需要自己打包 React。
- 视图函数返回 `{ node, dispose }`，slot 在切换页面或插件卸载时会调用 `dispose`（React unmount）。

仓库根 `flowx.config.json` 的 `pluginDirs` 已包含 `examples/external-plugins`，运行 `pnpm flowx`
即可在左侧导航看到「导航测试」。修改 `client.js` 后保存，已打开的页面会通过
`GET /flowx/client-events` 收到 revision 变化并热重载这个插件。
