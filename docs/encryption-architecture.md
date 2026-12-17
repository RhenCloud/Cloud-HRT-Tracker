# 加密架构（v2）：DEK 多包裹 + apikey 半分离

**状态：已采纳** · 取代：Phase 3 单包裹（仅密码）模型 · 日期：2026-12-17

## 威胁模型（先写清楚，因为设计是它的函数）

自托管个人工具。对手按概率排序：

1. **数据库文件/备份失窃**（对象存储泄漏、备份错位、CF 后台、磁盘报废未擦除）——主要威胁，本设计的核心防御对象；
2. **apikey 泄露**（粘贴进日志、客户端配置外泄）——由 scope 与独立撤销缓解；
3. **服务器运行时被控**——明示**不在防御范围**：携带 apikey 的请求存续期内服务器内存可读，服务端下发的 JS 同理。自托管下攻击者控制服务器 ≈ 攻击者控制用户自己的机器，威胁面重合。

## 密钥层级

```
DEK（随机 32B，账户唯一主密钥）──AES-256-GCM──▶ 全部记录/设置/分享快照密文
 │
 ├─ 包裹副本（密码）：KEK_pw = PBKDF2-HMAC-SHA256(password, salt_pw, 600k)
 │     密码登录的浏览器解包 → 客户端加密路径与 Phase 3 一致
 │
 └─ 包裹副本（每把 apikey 一份）：KEK_key = HKDF-SHA256(enc_half, salt_key)
       撤销 apikey = 删除该副本，数据本身无需重加密

wrapped_deks 表: (id, user_id, kind: 'password'|'apikey', ref_id NULL|apikey_id,
                  salt, wrapped_dek, created_at)
```

**数据库中不存在任何明文密钥材料**：apikey 只存 SHA256(auth 半)，wrapped_dek 全是密文，DEK 从不落盘。数据库整体泄露 → 攻击者得到加密数据 + 加密密钥的密文 + 认证哈希，解密材料为零。

## apikey 的半分离结构（核心设计）

```
apikey = hrt_<A: 24字节 base64url>_<B: 24字节 base64url>     ← 客户端/服务器生成均可，
          │                    │                              但只在创建时完整展示一次
          │                    │
          │                    └─ enc 半：解密能力。KEK = HKDF(B)，服务器永不存储
          │                       （不以任何形式：hash 也不存——B 的 hash 同样是解密 oracle 的半价票，
          │                        尽管 HKDF 单向性已使 hash(B) 泄露不等于 B 泄露，不存是更干净的纪律）
          │
          └─ auth 半：认证能力。服务器存 SHA256("hrt-auth-v1:" + A)
             256bit 强密钥用快哈希——慢 KDF 防御的是弱秘密，不是强秘密

api_keys 表: (id, user_id, name, key_prefix[前10字符供辨认], auth_hash,
              scopes JSON, expires_at NULL, last_used_at, created_at, revoked_at NULL)
```

### 为什么 A/B 必须都随请求传输

服务器执行 MCP 时需要解密能力，而解密能力只存在于 B。因此 apikey 认证请求携带完整 key，服务器在请求存续期内：验证 SHA256(A) → HKDF(B) 得 KEK → 解包 DEK → 解密所需数据 → 响应后丢弃。**A 验证身份但不授权解密，B 授权解密但不证明身份——分开没有意义，合起来才是这把钥匙。** 半分离保护的不是在线服务器，而是静态数据库。

## scope 模型

```
read:doses read:labs read:curves read:plans read:settings read:journals
write:records decrypt mcp export share:manage
```

- `decrypt`：允许服务端为此请求解密数据。无此 scope 的 key 调用读接口得到密文信封（诚实的空能力——UI 会暗示 `mcp` 依赖 `decrypt`）。
- scope 检查在路由层：`requireScope(event, 'read:doses')`。
- session cookie（浏览器）= 全 scope，因为浏览器路径的解密在客户端、风控在密码。

## 密码的角色

密码参与包裹（KEK_pw），行为与 Phase 3 一致：注册时客户端派生 KEK_pw 生成并包裹 DEK，登录后浏览器内存持有 DEK。改密码 = 重包裹密码副本（DEK 不变，数据不重加密）。apikey 与密码相互独立：撤销 key 不影响密码登录，改密码不影响已发 key。

## 同步与分享的变化

- **同步**：与 Phase 3 相同——客户端加密 pipe，服务器存密文。v2 不改变同步协议，只改变密钥的来源多样性。
- **分享**：fragment-key 机制保留其设计（分享密钥在 URL fragment，服务器零知识）。但 v2 增加第二个选项：服务端代渲染分享（用 apikey/owner-session 解密后密封进分享行）。**第一版分享保持现状，服务端渲染分享作为后续增强。**

## 服务端解密端点（MCP 的基石）

MCP 请求流程：

```
Authorization: Bearer hrt_A_B
  → api_keys 查 SHA256(auth-v1:A)：无/撤销/过期 → 401
  → scope 含 mcp？否 → 403
  → scope 含 decrypt？否 → 返回密文+说明
  → wrapped_deks WHERE kind='apikey' AND ref_id=key.id
  → KEK = HKDF(B, salt) → AES-GCM 解包 → DEK（请求内存）
  → 解密该响应用到的行 → JSON 明文响应 → 内存清零依赖 GC（如实记录）
```

`last_used_at` 在每次认证成功时更新——给用户审计能力。

## 诚实声明（替代 Phase 3 版，措辞同样不粉饰）

> 记录以密文存储，解密材料不在数据库中。但这不是端到端加密：浏览器加密发生在服务端下发的 JavaScript 里，且携带 apikey 的请求存续期间服务器内存中持有明文密钥。自托管部署下这些对手与"控制你自己的机器"重合；请勿将本应用作为多租户服务部署给不信任的第三方用户。
