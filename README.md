# dsh-tool-adapt

**0.2.18 · DSH 0.3.0-rc.1** — Avoids retrying concatenated tool arguments twice when the host already handles recovery. 宿主已处理拼接参数重试时，插件不再重复重试。

## English

**Portable settings transport** — the plugin now resolves its settings scope on both the `settingsScope` (≤ 0.1.5) and `configForms` (≥ 0.1.7-rc.1) hosts, so the Settings card and pill switch keep working across the rename.

A compatibility and safety adaptation layer for non-DeepSeek model families in DeepSeek Harness Web. It guards dead escalation states, injects model-family conventions, fuses repeated failures, and provides a lifecycle-safe Settings card and optional composer pill. Its DSH 0.1.2+ `remote.settings` path falls back to the legacy connection API on older RC hosts.

## 中文

面向 DeepSeek Harness Web 非 DeepSeek 模型族的兼容与安全适配层：处理不可升级权限状态、注入模型族惯例、熔断连续失败，并提供生命周期安全的设置卡片与可选输入框胶囊。DSH 0.1.2+ 使用 `remote.settings`，旧版 RC 自动回退到 connection API。

Adaptation layer for foreign models in DSH web — official bundle form
(host pipeline wiring + `__ModuleLoader__` client, no tapIndex injection).

ONE RULE: in a "dead" session (sandbox already `danger-full-access`, or
approval policy `never`) the model-facing tool schemas no longer offer
`sandbox_permissions` / `justification` (remove), and calls that still carry
them run with the fields stripped (strip) — no error, no loop.

- **guard** — remove + strip, derived from one `escalationDeadState(session)`
  predicate.
- **L2** — DSH tool-call conventions section, gated by model family (default
  excludes `deepseek-*`).
- **L0** — consecutive-failure loop fuse: remind after N failures, optional
  veto.
- **gateway compat** — passive diagnosis for the `developer`-role rejection.
  DSH lets pi-ai pick the system-message role at dispatch
  (`model.reasoning && compat.supportsDeveloperRole` → `developer`), and pi-ai
  auto-detects only the vendors its own catalog ships — so an unknown gateway
  receives `developer` and, if it rejects that shape, answers HTTP 422
  `invalid_request_error`. Because the history is fixed, every retry rebuilds
  the same rejected request and the session wedges permanently. This half
  observes `agent/request-error`, recognizes that signature (including the real
  adapter shape, where the numeric 422 lives in the message and never in
  `failure.status`), and names the exact one-line fix:

  ```yaml
  providers:
    <route>:
      compat:
        supportsDeveloperRole: false
  ```

  It reports rather than acts on its own: the finding surfaces on
  `GET /api/tool-adapt/status` (`gateway.summary`, `gateway.findings[].fix`) and
  in the ADAPT card, which also offers **「应用修复」** — a one-click write of that
  single key through the host's own config editor (`configEditor.edit`, which
  validates and reconciles it on the normal Loader path). The unattended path is
  the `网关 compat 自动修复` switch (`gateway.autoRepair`, default **off**), which
  runs at most once per route per process. Either way the change is exactly one
  key on one already-declared route: it refuses a route that already pins the
  role, or one whose `api` is not `openai-completions`. A failure the harness
  already classified as `CONTEXT_WINDOW_EXCEEDED` is deliberately not reported:
  that is a genuine overflow whose fix is a smaller route `contextWindow`, not a
  role pin.
- **surface-overflow recovery** — `api.commandcode.ai` (the baseURL behind both
  the `commandcode` and `goat-163` routes) refuses a whole request once its
  internal path-expansion budget is spent. Measured against the live gateway on
  2026-09-30: the budget is 512 candidates consumed at ~2 per tool call, so a
  request that replays more than ~256 tool calls answers
  `400 a single path expansion cannot exceed 512 candidates` — 200 calls pass and
  300 fail, while file paths in the text, image count, `max_tokens` and body size
  (tested to 2 MB) are all irrelevant. DSH resends the whole surface every turn,
  so once a session crosses the cap every later turn dies the same way and the
  session can never recover on its own. `dsh-compaction-basic` already owns the
  recovery for the one code that means "the replayed surface is too large"
  (`CONTEXT_WINDOW_EXCEEDED`: compact the prefix into a checkpoint, then re-issue
  the step), and pi-ai cannot classify this wording — it names a gateway budget,
  not the model's window — so the failure is born `INVALID_REQUEST`. This half
  registers its `agent/request-error` listener with `prepend: true`, ahead of
  `dsh-compaction-basic`'s append, relabels exactly that signature into
  `CONTEXT_WINDOW_EXCEEDED` for the duration of the waterfall, and restores the
  original code on every exit (retry, decline and throw alike). It writes no
  configuration: the `网关 surface 超限自动恢复` switch
  (`surfaceOverflow.autoRelabel`, default **on**) turns it off, and
  `GET /api/tool-adapt/status` (`surfaceOverflow.relabeled` /
  `surfaceOverflow.last`) plus the ADAPT card report the recoveries.

Config is hot. When Host `ctx.settings` is available the plugin registers the
`tool-adapt` namespace and an official-style expandable Settings Card (same
disclosure chrome as Shell / Agent loop) becomes the writable source of truth.
That card registers on both settings seats DSH has used: the legacy
`settings.plugin.item` (key `tool-adapt`) on ≤ 0.1.5, and the keyed row seat
`plugins.row.config` (key `dsh-tool-adapt#tool-adapt`, i.e.
`<package name>#<row id>`) on ≥ 0.1.7-rc.2, where the **插件** panel (the first
sidebar panel icon) shows a
configure control for the row only while that exact key is registered.
The same card is also registered, additively and never as a gate, on the
root-scope `settings.section` list seat — identity `YOTK · ADAPT`, id
`yotk-tool-adapt`, order `61` — so on a host that declares that seat it is a
first-class page one click deep in 设置.
`@deepseek-ai/schemastery` is a private `dependencies` entry whose floor must be
≥ 3.18.4 (`^3.18.4`): the profile hoists an older line (3.18.2) that satisfies a
lower floor, and an entry whose Config exposes no volatile field is dropped from
`SettingsForms.describe()` — the card then renders nothing with no error.
A legacy `plugins/tool-adapt.config.json` is migrated once if the
settings user layer is empty; the old file is kept for rollback. The
`GET/POST /api/tool-adapt/status|set` routes remain as a compatibility
surface (loopback + same-origin fenced, 8 KiB body cap). The pill snaps to
one of the chat input's four corners (drag to switch); the anchor is
remembered in `localStorage` (`dsh.toolAdapt.anchor`). The pill mounts inside
the composer seat (same stacking level as the input box) at a normal
`z-index`, so DSH web popups (modal / menu / toast) can cover it. The pill
itself is status-only — edit the full form in the **插件** panel (on ≤ 0.1.5:
Settings → Plugins). The
pill is hidden by DEFAULT: the「显示状态胶囊」switch (`ui.pill`, default
`false`) at the top of the ADAPT card owns its visibility, and the pill
follows the hot `/status` config within one poll (or instantly after a save
in the same tab).

## Install

```powershell
dsh plugin --profile web add dsh-tool-adapt
```

Restart the existing DSH Web process afterwards: the Host scans the browser plugin roster at startup, so the Settings card and the optional pill appear only after that restart. Then open the ADAPT card — on ≤ 0.1.5 it is a card in **Settings → Plugins**; on ≥ 0.1.7-rc.2 open the **插件** panel (the first sidebar panel icon), find the `dsh-tool-adapt` bundle, and use the `tool-adapt` row's configure control; the「显示状态胶囊」switch (`ui.pill`, default `false`) owns the composer pill's visibility.

Local development, from this package directory:

```powershell
dsh plugin --profile web add .
```

Either form records the package in the profile's `dsh.profile.bundles`, which is what mounts the Host half and serves the client bundle.

## OpenDesign concatenated-arguments recovery / 参数拼接失败恢复

`concatenatedArguments.enabled` defaults to `true`, with an **exact route allowlist**
`concatenatedArguments.providers: ['open-design-go']`. Change that list in the ADAPT
card if your OpenDesign provider id differs, or disable the switch / empty the list.
No model-name or provider-substring matching is used.

On DSH 0.2.2-rc.5, pi-ai rejects a finished call whose arguments are
two or more concatenated JSON objects with `MALFORMED_RESPONSE`; on DSH
0.3.0-rc.1 the same shape is
`INVALID_TOOL_ARGUMENTS`. This happens **before tools execute**, not in the tool
execution middleware. The plugin strictly recognizes both codes and can permit
**one extra request per signal/turn/step/route** through `agent/request-error`.

Recovery is host-first. DSH 0.3.0's default `retryPolicy` already retries
`INVALID_TOOL_ARGUMENTS` (up to 5 retries, 500 ms initial backoff).
Rather than relying on listener order, the plugin
reads the resolved `retryPolicy` carried by `agent/request-error` and declines
whenever the policy already owns the code — a `normal` policy whose
`retryableCodes` contains it, or an `always` policy. That preserves the host's
`maxRetries` budget and prevents a second plugin-initiated retry after it is
exhausted. Only a route whose policy excludes the code, or an older host with no
`retryPolicy`, gets the one-shot fallback. Existing downstream decisions still
take priority; cancellation, other errors, unlisted routes, and a second failure
keep the original outcome. Tracking is bounded to 128 recovery keys per signal
(then fails closed).

It never truncates, merges, splits, or guesses tool calls from malformed arguments;
never recodes this as context overflow; never modifies provider configuration or
replays executed tools. Additional requests can incur provider charges and may
fail again. `/api/tool-adapt/status` reports `concatenatedArguments.retries` (requests
initiated, **not successes**) and scalar metadata only, not raw arguments.

**中文：**此功能是偶发失败的一次性恢复，不是网关根因修复。旧宿主报
`MALFORMED_RESPONSE`，DSH 0.3.0-rc.1 报
`INVALID_TOOL_ARGUMENTS`，两者都识别。默认仅匹配 `open-design-go`；不同名称需在
设置里填写精确路由 id。DSH 0.3.0 默认由宿主重试该错误码（最多 5 次、500ms 起退避），
插件读取事件上的 `retryPolicy`，只要宿主策略已包含该码（`normal` 的
`retryableCodes` 或 `always`）就让宿主决定，不额外请求、也不突破宿主的
`maxRetries` 预算；只有路由策略排除该码或旧宿主没有 `retryPolicy` 时才补一次。
失败响应不会执行工具，原始参数不会被拆分、合并或截断，也不会触发压缩。
只有插件自己发起的请求才计入状态计数，不代表成功；再次失败保留原错误；有请求费用。
底层流式适配器优先按 tool-call index 归并。公开的
[OpenDesign #9369](https://github.com/nexu-io/open-design/issues/9369)
已附同网关、同模型不同调用复用 index 的 SSE 证据；这支持网关协议转换缺陷的定位，
但不代表本插件已经修复网关，也不能替代每个用户失败请求的原始响应取证。

Verification scope: fixture tests, the exact installed adapter contract, and an
isolated DSH 0.2.2-rc.1 cold start using the packed release. The DSH 0.3.0-rc.1
`retryPolicy` shape is pinned by unit fixtures; no live 0.3.0 cold start is
claimed here. The settings card was
rendered in a browser; a synthetic local SSE provider exercised malformed-response
recovery through one retry, a valid tool result, and a completed reply. This does
not claim a live OpenDesign wire diagnosis or a gateway fix. Older hosts without
this error/event contract do not get recovery.

## Config

The mounting row (in this package's `cordis.patch.yml`) passes
`config.configFile` — the JSON config path, resolved against the profile
working directory (default `<cwd>/plugins/tool-adapt.config.json`, keeping the
legacy location so existing configs migrate unchanged).
