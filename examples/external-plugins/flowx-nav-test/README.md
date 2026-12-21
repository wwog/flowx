# flowx-nav-test

外部视图插件示例（不在 `plugins/` 系统插件目录里，**默认不加载**）：

- 只有 `client` 入口，没有 host 入口，因此安装后不需要重启 host 就能加载/替换。
- 通过 `ctx.shell.registerPage({ id, label, icon, order }, view)` 往左侧导航插入「导航测试」页面。
- 页面使用宿主共享的 React 运行时：浏览器通过 `flowx-client-modules` 注入的 import map 把
  `react`、`react-dom/client` 解析到 `/flowx/vendor/react.js`，所以不需要自己打包 React。
- 视图函数返回 `{ node, dispose }`，slot 在切换页面或插件卸载时会调用 `dispose`（React unmount）。

## 自己安装测试

1. 启动 `pnpm flowx`，打开终端打印的带 token 地址。
2. 左侧导航点 **插件** →「从本地文件夹安装」的 host 本机路径填
   `examples/external-plugins/flowx-nav-test`（或它的绝对路径）→ 点 **安装路径**。
3. 插件会被复制到 `<dataDir>/plugins/flowx-nav-test`。它只有 `client` 入口且当前启用，
   所以安装后立即热加载（`restartRequired: false`、`hotReloaded: true`），左侧出现
   **导航测试**。插件页把它列在「数据目录插件」，来源标为 **数据目录**，不是系统插件。
4. 验证热重载可以编辑安装后的 `.flowx/data/plugins/flowx-nav-test/client.js` 保存；
   或修改本目录的 `client.js` 后在插件页重新安装一次。两者都会触发浏览器侧热替换。
5. 如果希望**原地加载**本目录（不复制），可以在 `flowx.config.json` 加：
   ```json
   { "externalPluginDirs": ["examples/external-plugins"] }
   ```
   重启 host 后插件页来源显示 **外部**，之后直接修改本目录的 `client.js` 保存即可热重载。
   默认配置故意不包含这一项，避免替你安装。
