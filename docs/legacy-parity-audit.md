# Legacy ↔ Rewrite 功能对照审计

日期：2026-12-17。方法：逐项核对 `legacy/src` 与重写代码库，只记录**有证据**的缺口或存在项。范围纪律仍按计划：非清单功能不做——本审计输出供用户拍板，不自动扩大范围。

## 用户点名的三项

### 1. 注射部位轮换
- **legacy 无此功能**。gelSite 是凝胶涂抹部位（PK 吸收参数），不是注射部位轮换记录。证据：全库 grep `rotation|injectionSite` 仅命中无关注释（cookie 旋转动画等）。
- 结论：这是**新功能**而非对齐项。需求推断：注射事件记录部位（左/右臀、左/右大腿、腹部等），历史页/表单可提示上次部位以助轮换。

### 2. 贴片佩戴/摘除生命周期
- legacy 有：apply 事件 `patchWearH`（计划佩戴时长，超时自动视为摘除）+ `patchRemove` 路由 + `patchInstanceId`/`patchRemovalFor` 事件配对（显式摘除优先于计划时长）。
- 重写现状：`patchWearH` **已支持**（DoseForm.vue + ExtraKey + 引擎）；`patchRemove` 存在于 `Route` 枚举且引擎处理，但**表单无法录入摘除事件**，也没有配对字段。
- 缺口：表单加 patchRemove 录入（选择摘除哪片/或直接以"摘除"快捷动作记录）；`patchInstanceId`/`patchRemovalFor` 配对。

### 3. FCM/推送提醒
- legacy：`firebase.ts`/`pushRegister.ts` FCM 推送，服务端扫描 plaintext 计划触发——**明文时代的设计**。
- 重写现状：仅打开标签页的 60s tick 通知（`useReminders.ts`），无 service worker，无任何离线推送。
- **架构冲突**：v2 加密下服务器看不到计划内容，无法按内容触发提醒。照搬 legacy 设计在架构上不可能。
- 采用设计：**server-tickle 模式**。客户端把未来的触发时刻（不含内容）上传为定时 ping 列表；服务器按时刻发送**空内容 Web Push**；端侧 service worker 收到 ping 后读取本地明文计划决定显示什么。服务器最多看到"某时刻有个提醒"，元数据泄露最小化，符合自托管威胁模型。Web Push 用 VAPID（不绑定 FCM/厂商），端侧消息构造保持加密架构完整。

## 顺带记录的其他缺口（仅供用户知情，本次不做）

| legacy 功能 | 状态 | 备注 |
|---|---|---|
| OCR 化验单扫描 (ppocr/scanBoxes) | 计划内已评估砍除 | Phase 4 决定改为照片附件，已落地 |
| OCR 模型 (ocrModels) | 同上 | |
| 导入 (foreignImport/labAnalyteImport/importMerge/restoreDiff) | 未做 | 破坏性重写无迁移义务；但"从其他 app 导入"是新用户场景，未在清单 |
| Google/X OAuth | 已评估砍除 | Phase 4 决定 |
| Tauri Android (nativeBack/androidSafeArea/secureStore) | 清单外可选 | Phase 5 列"可选"，未做 |
| AppLock 密码锁屏 | 未做 | 清单外 |
| 里程碑/连续记录 (hrtMilestone/hrtStreak) | 未做 | 清单外，游戏化 |
| 主题外观细调 (AppearanceSettings) | 部分（暗色有） | 清单内"暗色模式"已达成 |
| featherlineBackup 加密备份文件 | 未做 | 与导出 JSON 重叠，清单外 |
| 分享密钥本地管理 (shareKeyStore) | 由重写 share 流程内建 | 不需要 |
| 估算说明/免责声明模态 | 部分 | 重写有 SAFETY 文案，无独立模态 |

## 执行决定（用户已批准）

本轮实施：注射部位轮换（新功能）、patchRemove 生命周期补全、server-tickle Web Push。其余缺口维持不做。
