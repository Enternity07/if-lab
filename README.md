# 如果实验室 · If-Lab

把因果观点拆成明确前提和可观测指标，在确定性沙盘中预测、推演、修改规则并观察同种子分叉。

## 本地运行

需要 Node.js 22 或以上版本，无需 npm install。

    node server.mjs

打开 http://127.0.0.1:4173 。离线模式可直接使用。
在线语义编译可复制 .env.example 为 .env.local，在本机填写 DeepSeek Key。
不要将 .env.local 上传到仓库。

## Render 公网部署

1. 把此目录推到 GitHub 仓库，默认分支 main。
2. Render 选择 New > Blueprint，连接该仓库。
3. Blueprint Path 使用 render.yaml，选择 main 分支。
4. 为 DEEPSEEK_API_KEY 填写服务端密钥，确认 Free 方案后部署。
5. 部署完成后打开公网地址及 /api/health。
6. 用手机流量导入 docs/REPRODUCTION-CHECK.txt 中的完整 IF3 码，并核对预期结果。

HOST、PORT、模型名称、公共配额和健康检查已包含在 render.yaml 中。
Key 只填写到 Render 的秘密环境变量，不写进 render.yaml。
免费实例闲置后会休眠，演示前提前打开。

## 验证

    node --test tests/engine.test.mjs tests/worlds.test.mjs tests/server.test.mjs

真人试测按 docs/USER_TRIAL_PROTOCOL.md 记录，保留受试者原话。

## 模型边界

支持职场内卷、信息茧房、财富分化、排队公平四类机制。
AI 负责语义编译，所有实验数字由确定性引擎生成。
简化模型用于前提推演与反事实比较，不构成现实因果实证。
