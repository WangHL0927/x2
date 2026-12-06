# console

Umi Max 4、React 19、antd 6、ProComponents 3、Tailwind 4；Biome 检查，Vitest + happy-dom 测试，接口请求用 @tanstack/react-query。命令见 [README.md](README.md)。

## 约定

- 页面规范以 [console UI 规范](../docs/04-ui.md) 为准：沿用 Ant Design Pro 模板和 antd 默认主题，不自定义配色；偏离模板的做法必须先写进该文档的差异表。
- 路由在 `config/routes.ts`，不手改 `src/.umi*` 生成物。
- 文案走 i18n（`useIntl().formatMessage({ id })`，id 写完整字面量），支持 `zh-CN` 和 `en-US`，新增文案两种语言都要写。
- API 类型在 `src/api/types/`，按 server 的业务模块拆分，与 [API 参考](../docs/03-api.md) 保持一致。
- 本机开发时 `npm run dev` 把 `/v1` 代理到 `127.0.0.1:18787`，需先启动 server。

## 测试

- 测试放 `test/`，测用户能看到和能操作的页面，请求用 mock 返回最小的真实形状数据。按 [测试规范](../docs/05-testing.md)。
- 提交前 `npm run lint && npm test && npm run build`。
