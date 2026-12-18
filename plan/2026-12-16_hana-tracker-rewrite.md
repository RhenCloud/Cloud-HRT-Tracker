# Hana Tracker — 全项目重写实施计划

> fork 自 Cloud HRT Tracker，已完全独立。破坏性重写，无迁移义务。
> 技术栈：**Nuxt 4 + Tailwind CSS 4 + Nuxt UI**，双部署目标（CF Workers / VPS node-server），SQLite 单一数据方言。

## 已确认的决策（grill 结果）

| # | 决策 | 结论 |
|---|---|---|
| Q1 | 旧安全修复 | 已推送远端，安全 |
| Q2 | 重写范围 | 前端 + 后端全部重写，后端改为 Nuxt server routes |
| Q3 | 兼容性 | 破坏性重写，无账号/数据迁移义务 |
| Q4 | 交付方式 | 分阶段，每阶段独立可验证 |
| Q5 | 加密模型 | 简化信封加密：密码派生 KEK 包裹 DEK，去 OCI KMS 绑定 |
| Q6 | 新旧实例 | 完全无关，从零开始 |
| Q7 | MCP | 后置到 Phase 5 |
| Q8 | 视觉 | 自由重设计，使用 frontend-design skills |
| Q10 | 数据层 | SQLite 方言：CF D1 / node:sqlite 薄抽象 |
| Q11 | 分发 | Web 优先，SPA+远程 API 架构，Tauri 后置 |
| Q12/13 | 命名 | **Hana Tracker**（花/はな，日系命名，呼应"花开"隐喻） |

## 架构总览

```
┌─────────────────────────────────────────────────────┐
│ Nuxt 4 应用（SPA 模式，ssr: false）                    │
│  ├─ app/        前端（Vue 3 + Nuxt UI + Tailwind 4）   │
│  │   ├─ pages/          页面（文件路由）                │
│  │   ├─ components/     组件                           │
│  │   ├─ composables/    数据层（useRecords/useAuth…）   │
│  │   └─ utils/pk/       PK 引擎（纯函数，零框架依赖）    │
│  └─ server/     Nitro server routes                    │
│      ├─ api/            REST-ish API                   │
│      ├─ plugins/        启动迁移等                      │
│      └─ utils/          db 抽象 / crypto / auth        │
└─────────────────────────────────────────────────────┘
         │                                │
   preset: cloudflare-workers      preset: node-server
   D1 binding (SQLite)             node:sqlite 单文件
   + static assets                 + 静态资源自托管
```

### 数据层抽象

```ts
// server/utils/db.ts —— 唯一接口，两端各自实现
interface Db {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>
}
// CF: 直接包 D1Database；node: 包 node:sqlite DatabaseSync
// 均为占位符 ? 风格、SQLite 方言。迁移用有序 .sql 文件 + schema_migrations 表。
```

### 加密模型（简化信封）

```
password ──scrypt/argon2id──▶ KEK ──包裹──▶ DEK(随机32B) ──AES-GCM──▶ 记录字段
                                        └─ 服务器存 wrapped_dek
                                        └─ 登录后内存中持有 KEK/DEK 一段时间（会话窗）
```

- 与旧模型一致的功能效果（服务端可解密→同步、分享、未来的 MCP 可用），去掉 OCI KMS/Instance Principals 单云绑定
- Workers 用 WebCrypto（原生支持 AES-GCM/scrypt via PBKDF2 替代——Workers 无 argon2，统一用 **PBKDF2-HMAC-SHA256 高迭代** 或 scrypt 的纯 JS/WASM 实现，需基准测试后定）
- 诚实文档化：服务端在会话窗内持有密钥材料，不是 E2EE

## 阶段计划

### Phase 1 — 地基（验收：CI 全绿 + 空壳应用可部署两端）

- [x] Nuxt 4 工程初始化（SPA 模式），Tailwind 4 + Nuxt UI 接入
- [x] **PK 引擎移植**（最高优先级）：`src/utils/` 下两套引擎纯 TS 移植，**带现有全部数值回归测试**（`check-pk-engine`/`check-pk-models` 的 fixture 直接搬）
- [x] vitest 测试基建 + CI（GitHub Actions：typecheck + test + build 双预设）
- [x] CF Workers 部署管线打通（hello-world 级）+ VPS node-server 产物验证
- [x] DB 抽象层 + 迁移机制 + schema v1（users/records/settings/sessions 核心表）
- [x] 设计系统奠基：Hana 品牌 token（色板/圆角/字体/暗色模式），药瓶等核心插画资产迁移

### Phase 2 — 核心闭环（验收：无账号状态下完整可用）

- [x] 本地记录层：localforage + 增量同步准备（变更版本号设计兼容未来）
- [x] 用药记录（注射/口服/舌下/凝胶/贴片，含凝胶细节、贴片佩戴追踪）
- [x] 化验记录（浓度/单位/激素类型）+ 体感日记
- [x] 首页（当前浓度、快捷模板、逾期高亮）+ 历史时间线
- [x] 浓度曲线页（折线/K线，当前水平，剂量参考）+ 校准（4 种估计器）
- [x] 用药方案 + 提醒（web 端 60s 检查机制）
- [x] 国际化（中/英）+ 暗色模式 + 响应式

### Phase 3 — 账号与云（验收：注册→记录→换设备→同步一致）

- [x] server routes：注册/登录/会话（WebCrypto/PBKDF2 路线）、scrypt 密码哈希
- [x] 信封加密全链路（KEK/DEK/包裹/旋转）
- [x] 增量云同步（变更版本 + 推拉）+ 设置同步
- [x] Turnstile 注册门禁（创作瞬间强制，吸取本轮审计教训的设计直接沿用）
- [x] 限流（D1/内存双策略——Workers 无共享内存，用 D1 计数，沿用本次的落库设计）
- [x] 数据导出 + 账号删除

### Phase 4 — 增强（验收：功能面基本对齐旧版）

- [x] 分享（只读链接、过期、密码、选内容——服务端渲染分享页可用 nitro SSR 单路由）
- [x] 导入导出（CSV/JSON——导出已落地，导入在本批工作中）
- [x] 化验单 OCR——**评估后砍除**（Phase 4 决定：体积成本不符收益，照片附件替代）
- [x] 推送提醒——**改为 server-tickle Web Push 实现**（v2 加密下 FCM 内容扫描架构上不可能；见 docs/legacy-parity-audit.md 与 README）
- [x] Google/X OAuth——**评估后砍除**（Phase 4 决定：自托管单用户场景成本不符）

### Phase 5 — MCP 与打磨（验收：MCP 客户端可接入 + Lighthouse/性能达标）

- [x] MCP Streamable HTTP 重做（工具集精简：读类优先）
- [x] 性能打磨：包体积、首屏、虚拟滚动、曲线渲染
- [x] 视觉打磨 + 设计审计（frontend-craft/impeccable skill 复审）
- [ ] 可选：Tauri Android 接线

## 关键风险与对策

| 风险 | 对策 |
|---|---|
| PK 引擎数值漂移 | fixture 原样搬运，逐值比对；移植期不改算法 |
| D1 与 node:sqlite 行为差异（事务/类型） | 薄抽象内统一；测试矩阵双跑 |
| Workers 无 argon2/scrypt 原生 | WebCrypto PBKDF2 高迭代为基线，scrypt WASM 为可选增强，Phase 1 基准测试定案 |
| Nuxt UI 在 SPA+静态模式下 SSR 红利丧失 | 接受；选型理由是组件质量而非 SSR |
| FCM cron 精度（Workers cron 最小粒度） | 提醒以端侧为主、FCM 为辅助的双重去重设计沿用 |
| 重写范围蔓延 | 每阶段验收定义如上；"基础功能一致"字面执行，非清单功能不做 |

## 工作方式

- 全部在 main 分支进行（用户明确要求），每阶段内部按功能 commit
- 旧代码在 Phase 1 工程初始化时整体移除（git 历史保留），重写期间的参考随时可查历史
- 每阶段结束：跑全套测试 + 部署冒烟 + 向用户汇报后进入下一阶段
