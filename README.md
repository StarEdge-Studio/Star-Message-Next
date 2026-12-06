# Star Message

基于后量子混合加密的一次性临时端到端加密对话服务。

消息在浏览器里加密，服务器只负责转发它看不懂的密文。房间在一小时无活动后自动消失。

```
pnpm install
pnpm build          # 构建 web 前端
pnpm dev            # 服务端 8787 + Vite 5173（代理 /ws）
```

打开 http://127.0.0.1:8787 即可使用（生产构建由服务端直接托管）。开第二个窗口用无痕模式，
或另开一个浏览器配置文件，就能用同一台机器验证两个人的对话。

```
pnpm test           # 73 个测试，含真 WebSocket 端到端
pnpm typecheck
```

页面默认连自己所在的这台服务器（同源 `/ws`）。要连别处的中继，见[中继地址](#中继地址)。

## 它保证什么

- **服务器看不到消息内容。** 加密在浏览器里完成，服务端只接触密文信封。
- **新人看不到旧消息。** 成员名单变化即开启新一代（epoch），发送链全部轮换；新成员拿不到旧链种子，因此"看不到旧消息"是结构性的，不是策略性的。
- **前向保密。** 每条消息推进一次对称棘轮，用完的密钥立刻丢弃——拿到某一刻的密钥也解不开之前或之后的消息。每次 DH 轮换还额外做一次 ML-KEM-768 封装，所以"今天录流量、日后用量子计算机解"这条路也被堵上。
- **能发现服务器在中间人。** 服务器可以撒谎，但它没法让两个不同名单的人在安全码上达成一致。

## 它不保证什么

这些是设计边界，不是实现缺陷，写出来是为了不被误读：

- **前端 JavaScript 来自服务器。** 服务器（或攻破它的人、或能改 CDN 的人）可以对某个用户返回一份"加密前先抄一份明文"的版本，上面所有密码学保证瞬间归零。这是所有 Web 端端到端加密的结构性弱点，不是本项目独有的。真要闭环需要可复现构建 + 签名发布的桌面客户端。页面底部展示构建时的 git 提交号（工作区不干净时带 `+dirty`），构建日志里另打印产物哈希——这只能把"我跑的到底是哪份代码"变成一个可核对的事实，挡不住恶意服务器。
- **元数据是公开的。** 服务器知道谁在什么时候和谁说话、发了多大的包、谁发得多。它不知道内容。
- **群组前向保密有上限，和 Signal 一样。** 群发用的是对称发送棘轮，没有 DH 棘轮。发送链每 100 条或 10 分钟主动轮换，把风险压到最多 10 分钟的窗口。
- **这不是经过审计的实现。** 有 73 个测试覆盖协议性质，但没有形式化验证、没有第三方审计。密码学代码自己写自己用可以，别拿它保护会要命的东西。

## 协议

五个阶段，代码在 `packages/crypto` 与 `packages/protocol`：

1. **房间与临时身份。** 每个成员一份混合身份：ML-KEM-768 + X25519。私钥是**单个 32 字节种子**（`Ndk == Nseed`），经 SHAKE256 展开成 PQ 种子与经典种子——内存里只有一份秘密，销毁简单，也少一个"只漏删一半"的失败模式。身份绝不落盘：不在 `localStorage`、不在 `IndexedDB`、不在 URL。

2. **两两 PQXDH 握手。** 每人 9 个配对（10 人满房），共享密钥 = HKDF(ML-KEM 密文共享值 ‖ dh1..dh4))，**`salt` 是房间名单的哈希**。这一条是承重的：服务器若给两个人看不同的名单，两边会派生出不同的根密钥，第一条密文认证就失败——硬失败，不是静默降级。

3. **双棘轮。** DH 棘轮 + 对称棘轮，承载控制消息（成员变更、发送链种子分发）。每一步 DH 轮换都同时做一次 ML-KEM 封装，两段共享密钥合流更新根密钥。

4. **Sender Key 群发。** 种子经两两加密信道分发一次，之后每条消息只加密一次而不是十次。用 HKDF + XChaCha20-Poly1305 替代 Signal 的 HMAC 棘轮 + AES-CBC（XChaCha 的 24 字节随机 nonce 没有 12 字节 nonce 复用焦虑，且不需要手动管理 IV）。

5. **安全码。** 主人话形式是 8 个 BIP39 英文单词（88 位），辅以 12 组 × 5 位数字。念出来能比对，截图也能比对。**它随名单变化而变化——这是功能不是缺陷**：名单变化正是中间人风险最高的时刻。任何成员加入或离开，安全码变红，在用户重新确认前禁止发送。

### 混合 KEM 的选择

用的是 [`draft-irtf-cfrg-hybrid-kems-06`](https://github.com/cfrg/draft-irtf-cfrg-hybrid-kems) 的 **UG 框架**（`smn1kem1`），不是更常见的 X-Wing。

X-Wing 是 CG 框架：为了性能，它故意不把 ML-KEM 的密文和公钥喂进 KDF，安全性依赖 ML-KEM 的 C2PRI 性质。而 ML-KEM 已知不满足 MAL-BIND-K-CT 与 MAL-BIND-K-PK（[eprint 2024/523](https://eprint.iacr.org/2024/523.pdf)）。UG 把全部材料都哈希进去，多哈希 2336 字节，代价是每次握手一次、10 人房间最多 90 次——可以忽略。

label 固定 8 字节 ASCII `SMNUG768`，信封里带 `kemId`，所以将来换 ML-KEM-1024 或换框架不需要改协议形状。当前草案是 Internet-Draft 不是 RFC，IANA 的 Hybrid KEM Labels 注册表还是空的，所以 label 必须自管——这也是为什么它被写死成常量而不是查表。

## 浏览器特有的坑

这些在实现里都处理了，但值得知道，因为它们决定了用户看到什么：

- **刷新页面 = 重新入房 = 新身份 = 新一代。** 你看不到刷新前的消息。对一次性房间这是正确行为，不是 bug。`beforeunload` 会发 `leave`，让其他人立刻轮换。
- **BFCache。** 从往返缓存恢复时（`pageshow` 的 `event.persisted === true`）WebSocket 可能已经死了，必须强制重新握手。
- **后台标签页节流。** 计时器被压到一分钟一次，`setInterval` 心跳会假死。浏览器不暴露 WebSocket 的 ping，所以只能靠服务端 ping + 客户端监听 `onclose`。
- **XSS 是头号敌人。** 注入的脚本可以在 `seal()` 之前读明文。所以没有第三方脚本、没有 `eval`、CSP 是 `script-src 'self'`。
- **需要安全上下文。** `crypto.getRandomValues` 在非 HTTPS 的非 localhost 页面上不可用。

## 中继地址

页面连哪台中继，按这个顺序决定：

1. **URL 参数 `?relay=`** —— 例如 `https://example.github.io/?relay=wss://relay.example`。`wss://` 可以省略主机前的前缀（裸主机名自动补 `wss://`，`localhost`/`127.0.0.1` 走 `ws://`），路径缺省补 `/ws`。只接受 `ws:`/`wss:`，带账号密码的地址会被拒绝；HTTPS 页面拒绝 `ws://`（浏览器本来也会拦，这里只是给出原因而不是留一个连不上的房间）。
2. **构建期 `RELAY_URL`** —— `RELAY_URL=wss://relay.example pnpm build`。地址被烘进产物，页脚的提交号同时描述页面和中继。
3. 以上都没有 —— 连自己所在的这台服务器（同源 `/ws`）。

`?relay=` 生效时页面顶部会出现一条橙色提示。这是故意的：链接自带中继而地址栏看不出差别，不提示就等于允许别人悄悄换掉你的中继。

### 为什么要把两件事拆开

Web 端端到端加密的结构性弱点是**发代码的人**可以投毒——它在 `index.html` 里改一行 `<script src>` 就够了，而服务器返回的 JS 由它决定。把文件放到 CDN 上并不解决这个问题：CDN 上的文件一个字节没改，指向它的那一行仍然可以改。实测 jsDelivr 也确实不托管入口 HTML（返回 `text/plain` + `nosniff`，浏览器拒绝当 HTML 解析），它能托管的只有 JS。

真正有意义的做法是把两个角色分给**两个不同的主体**：

```
GitHub Pages（只发静态文件，永远看不到任何消息）
        │  页面里烘死 RELAY_URL=wss://relay.example
        ▼
中继 VPS（只转发密文，永远没有投递 JS 的能力）
```

这样攻击者要同时拿下两方才能既投毒又读到内容，安全码才成为一条独立的防线而不是装饰。它挡不住 GitHub Pages 自己被攻破、作者输错域名、或用户设备上的恶意扩展——只是把"攻破一个"变成"攻破两个"。

也不能把 CDN 当成"可验证"：页脚的提交号是页面自己报的，能改 HTML 的人就能让它报别的号。要闭环得有可复现构建 + 通过带外渠道公布产物哈希。

### 部署到 GitHub Pages

`.github/workflows/pages.yml` 已经接好了：推到 `main` 就跑 typecheck 和测试，全绿才构建、才发布。

两个前置动作：

1. 仓库 Settings → Pages → Source 选 **GitHub Actions**。
2. Settings → Secrets and variables → Actions → **Variables** 加一条 `RELAY_URL = wss://你的中继地址`。

`RELAY_URL` 没有时页面会回退到自己所在的源（Pages 那边没有中继），建房会失败——这是故意让它失败得明显，而不是假装能用。

资源路径用相对地址（`base: './'`），所以 `https://<user>.github.io/Star-Message-Next/` 这种项目页子路径能直接跑，不需要额外配置。产物由 CI 生成，`dist` 仍然留在 `.gitignore` 里，不进仓库。

## 房间生命周期

默认 TTL 一小时，**滑动**：有活动就续期。

- 刷新 TTL 的活动：连接建立、**发送或转发消息**。
- 不刷新的：WS 心跳（否则一个忘关的标签页能让房间永不死，"一次性"就失效了）、typing 指示器。
- 续期做 60 秒节流，避免每条消息都写一次。
- 用一个全局定时器扫描所有房间，不是每个房间挂一个 `setTimeout`——后者在几百个房间时 GC 压力差一个量级，而且重启后无法恢复。

房间没有绝对上限，只要还有人说话，它就活着。

## 结构

```
packages/crypto     ML-KEM+X25519 混合 KEM、X25519、HKDF、XChaCha20-Poly1305
packages/protocol   PQXDH、双棘轮、Sender Key、名单哈希、安全码、RoomSession
apps/server         Fastify + @fastify/websocket，房间注册表、限流、静态托管
apps/web            React 19 + Vite，relay（中继解析）/ transport / useRoom / App
                    theme（Material 3 Expressive 色板，随系统明暗）/ icons
```

界面取 Material 3 Expressive 的姿态：圆角、低饱和的松绿与米色、弹簧缓动。色板在
`apps/web/src/theme.ts` 里是普通常量，跟着 `prefers-color-scheme` 切换，**不写
localStorage**——本应用没有跨房间的偏好可记，明暗选择也不该成为可被追踪的痕迹。

`apps/server/test/manual/carol.ts` 是一个从 Node 模拟第三人的脚本，用来验证"迟到者看不到旧消息"：

```
pnpm tsx apps/server/test/manual/carol.ts <房间码> Carol
```

## 许可

见 [LICENSE](LICENSE)。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
