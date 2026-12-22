# 01 — Claude Agent SDK, Managed Agents, Messages API, ticari/hukuki koşullar, document capabilities, modeller

> **Düzeltme (2026-12-22, owner geri bildirimi):** Bu nottaki "Claude dışı model desteklenmiyor" tespiti resmî destek ile teknik imkânı ayırmıyordu ve OpenRouter'ın Agent SDK entegrasyon rehberini içermiyordu. Güncel ve ayrıştırılmış değerlendirme: [16-agent-sdk-openrouter-reassessment.md](16-agent-sdk-openrouter-reassessment.md). İlgili satırlar aşağıda güncellendi.


**Araştırma tarihi:** 2026-12-22. **Kapsam:** Phase 0 (kod yazılmadı, kurulum yapılmadı).
**Etiketler:** `[VERIFIED]` = birincil kaynak bugün okundu (veya paket/metadata bugün indirildi). `[UNVERIFIED]` = ikincil kaynak, çıkarım, tahmin veya ölçülmemiş.
Hiçbir şey çalıştırılmadı; "Supported" değerlendirmeleri dokümantasyona dayanır, davranış testi değildir.

**Kaynak kısaltmaları**
- `CC/x` = https://code.claude.com/docs/en/x
- `PL/x` = https://platform.claude.com/docs/en/x
- `SDK/x` = https://code.claude.com/docs/en/agent-sdk/x
- `BUNDLE/x` = `/tmp/claude-0/bundled-skills/2.1.355/e8fb6f53cec1d82feb7c1a245cb31c5f/claude-api/x` (yerel referans)

---

## 0. Kısa sonuç (öneri — statü: Proposed)

1. **Core runtime olarak Agent SDK önerilmiyor.** Kendi agent loop'umuz (Messages API; Tool Runner veya manual loop) + kendi Postgres session store'umuz daha uygun. Agent SDK yalnızca izole, sandbox isteyen batch işler için (dosya/kod çalıştırma) opsiyonel bir worker olarak düşünülebilir.
2. **Managed Agents core runtime olmamalı:** beta, hosted sürümü ZDR/HIPAA uygun değil, self-hosted sürümü tenant başına ayrı deployment istiyor ve lisansı ağır yükümlülükler içeriyor.
3. **Implementation öncesi Anthropic'ten yazılı hukuk teyidi şart** (bkz. §4.3 — "resell/intermediate" maddesi).
4. **EU data residency gerekiyorsa** first-party Claude API yetmez; Bedrock (EU profile) veya Vertex (`eu` multi-region) gerekir, bu da bazı feature'ları kaybettirir.

---

## 1. Claude Agent SDK

### 1.1 Paket gerçekleri

| Konu | Bulgu | Kaynak | Etiket |
|---|---|---|---|
| TS sürümü | `@anthropic-ai/claude-agent-sdk` **0.3.355** (2026-12-22 yayımlandı), hâlâ 0.x; `claudeCodeVersion` 2.1.355 | https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk | VERIFIED |
| Release cadence | Neredeyse her iş günü, bazen günde birkaç (0.3.333 30 Kas → 0.3.355 22 Ara); toplam 372 publish (ilk: 2025-09) | aynı | VERIFIED |
| Breaking changes | Patch sürümleri breaking change içerebilir (docs açıkça uyarıyor) | SDK/hosting | VERIFIED |
| Python sürümü | `claude-agent-sdk` **0.2.202**, Python >=3.10, classifier "Development Status :: 3 - Alpha" | https://pypi.org/pypi/claude-agent-sdk/json | VERIFIED |
| TS lisansı | **Open source değil.** Paket `LICENSE.md`: "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance." GitHub repo LICENSE: Commercial Terms of Service | npm tarball; https://github.com/anthropics/claude-agent-sdk-typescript | VERIFIED |
| Python lisansı | Repo kodu **MIT**, ama README: kullanım "governed by Anthropic's Commercial Terms of Service... except to the extent a specific component... is covered by a different license" | https://github.com/anthropics/claude-agent-sdk-python | VERIFIED |
| Python wheel içindeki binary | Wheel ~150–160 MB (platform başına); CLI binary'sini paketliyor, MIT kapsamında sayılmamalı | PyPI; SDK/hosting | VERIFIED (boyut) / UNVERIFIED (binary lisans çıkarımı) |
| Fiziksel yapı | SDK bir `claude` CLI **subprocess** spawn eder, stdio üzerinden konuşur. "One agent session maps to one subprocess." | SDK/hosting | VERIFIED |
| Binary boyutu | linux-x64 platform paketi: tgz ~166 MB, `claude` binary **326 MB** (unpacked). Ana JS paketi ~5.7 MB | npm tarball incelendi | VERIFIED |
| Runtime | Node >=18.14; CLI için ayrı Node gerekmez (native binary). Peer deps: `zod ^4`, `@anthropic-ai/sdk >=0.93`, `@modelcontextprotocol/sdk ^1.29` | npm metadata | VERIFIED |

### 1.2 Requirement-by-requirement

| Requirement | Durum | Nasıl / sınır | Kaynak | Etiket |
|---|---|---|---|---|
| Multi-turn conversation | Supported | streaming input (async iterable) veya `continue`/`resume` | SDK/sessions, SDK/streaming-vs-single-mode | VERIFIED |
| Resume / fork | Supported | `resume`, `continue`, `forkSession` | SDK/sessions | VERIFIED |
| Session state nerede | Partially | **Local disk JSONL** (`~/.claude/projects/` veya `CLAUDE_CONFIG_DIR`). Subprocess önce diske yazar | SDK/hosting | VERIFIED |
| Kendi DB'mizde saklama | Partially | `SessionStore` adapter (`append`, `load` zorunlu) — **mirror**, replacement değil; best-effort: batch başarısız olursa düşürülür, `mirror_error` yayınlanır, query devam eder. Resume store'dan yapılınca local kopya silinir. `persistSession:false` ile birlikte kullanılamaz. Sadece transcript; memory/workdir dosyaları değil | SDK/session-storage | VERIFIED |
| Tool calling | Supported | agent loop dahili | SDK/agent-loop | VERIFIED |
| Custom tools (in-process MCP) | Supported | `tool()` + `createSdkMcpServer()`; `isError`; `readOnlyHint` olmayanlar sequential; `tools: []` tüm built-in'leri kaldırır | SDK/custom-tools | VERIFIED |
| MCP | Supported | stdio, HTTP/SSE, in-process; `strictMcpConfig` | SDK/mcp | VERIFIED |
| Streaming | Supported | `includePartialMessages` → raw stream events. Structured output JSON'u unvalidated delta olarak akar | SDK/streaming-output | VERIFIED |
| Subagents | Supported | `agents`, varsayılan background; depth/concurrency/spend cap; per-subagent wall-clock deadline yok | SDK/subagents, SDK/hosting | VERIFIED |
| Hooks | Supported | `PreToolUse` (allow/deny/ask/**defer**), `PostToolUse`, `Stop`, `PreCompact` vb.; app process içinde çalışır; timeout davranışı tanımlı, `onFailure:"block"` | SDK/hooks | VERIFIED |
| Structured outputs | Supported | `outputFormat: json_schema`; validate + re-prompt; `error_max_structured_output_retries` | SDK/structured-outputs | VERIFIED |
| File access | Supported (fazlasıyla) | built-in Read/Write/Edit/Bash/Glob/Grep. Business SaaS'ta kapatılmalı (`tools: []`) | SDK/overview, SDK/custom-tools | VERIFIED |
| Multimodal input | Partially | user message'da base64 image (docs örneği); tool result'ta PNG/JPEG/GIF/WebP; PDF'i Read tool okuyabilir (document block). User message'da doğrudan PDF `document` block davranışı docs'ta açık doğrulanmadı | SDK/streaming-vs-single-mode, SDK/custom-tools, SDK/typescript | VERIFIED (image) / UNVERIFIED (user-message PDF) |
| Context management / compaction | Supported | otomatik compaction + `/compact` + `PreCompact` hook; compaction erken talimatları kaybedebilir | SDK/agent-loop | VERIFIED |
| Error handling | Supported | result subtypes (`error_max_turns`, `error_max_budget_usd`, `error_during_execution`, ...); API retry default 10, max 15; `fallbackModel`; crash'te result gelmeyebilir | SDK/agent-loop, SDK/typescript | VERIFIED |
| Cancellation / interrupt | Supported | `interrupt()` (yalnız streaming input mode), `abortController` | SDK/typescript | VERIFIED |
| Long-running ops | Partially | top-level session timeout yok (`maxTurns`, `maxBudgetUsd` ile sınırla); uzun human approval için `defer` + sonradan resume. Durable queue/orchestration bizim işimiz | SDK/hosting, SDK/user-input | VERIFIED |
| Auth | Supported | `ANTHROPIC_API_KEY`; `CLAUDE_CODE_USE_BEDROCK` / `_ANTHROPIC_AWS` / `_VERTEX` / `_FOUNDRY` | SDK/quickstart | VERIFIED |
| claude.ai Pro/Max login ile 3rd-party ürün | **Not permitted** (önceden onay yoksa) | bkz. §4 | SDK/overview | VERIFIED |
| Hosting guidance | Supported (ağır) | 4 pattern: ephemeral, long-running, hybrid, multi-agent container. Başlangıç: **1 GiB RAM, 5 GiB disk, 1 CPU per agent**; "floor, not the ceiling". Memory uzun session'da büyür. ~$0.05/saat minimal container | SDK/hosting | VERIFIED |
| Concurrency | Partially | host başına `(RAM - overhead) / per-session RAM`; consistent hashing ile session pinning. `startup()` pre-warm | SDK/hosting | VERIFIED |
| Observability | Supported / Partially | CLI dahili OTel: metrics, logs; **traces beta** (`CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1`); `TRACEPARENT` propagation. Export hataları sessiz | SDK/observability | VERIFIED |
| Cost tracking | Partially | `total_cost_usd` **client-side estimate**; docs: "Don't bill end users or trigger financial decisions from these fields." `maxBudgetUsd` aşılabilir | SDK/cost-tracking, SDK/agent-loop | VERIFIED |
| Tenant isolation | Partially (bizim sorumluluğumuz) | Default'lar tehlikeli: `settingSources` verilmezse user/project/local settings, CLAUDE.md, hooks yüklenir; `~/.claude.json`, managed policy, auto memory `settingSources`'tan **bağımsız** yüklenir. Docs: "Do not rely on default query() options for multi-tenant isolation... run each tenant in its own filesystem". Gerekli: `settingSources: []`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, per-tenant `CLAUDE_CONFIG_DIR` + `cwd`, `strictMcpConfig`, egress rules. TS'te `env` subprocess env'ini **replace** eder (`...process.env` yayılırsa app secret'ları subprocess'e gider — çıkarım) | SDK/claude-code-features, SDK/hosting, SDK/typescript | VERIFIED (son parantez UNVERIFIED) |
| Permission system | Supported | sıra: hooks → deny → ask → mode → allow → `canUseTool`. Modes: `default`, `dontAsk`, `acceptEdits`, `bypassPermissions`, `plan`, `auto`. **Allow edilmiş tool `canUseTool`'a hiç gelmez**; authorization `PreToolUse` hook'una veya tool handler'ın içine konmalı. `allowedTools`, `bypassPermissions`'ı kısıtlamaz. Custom tool `permission_policy: always_ask/always_deny` (TS) | SDK/permissions, SDK/custom-tools | VERIFIED |
| Sandboxing | Partially | Bash sandbox (`sandbox` option), `sandbox-runtime` (bubblewrap/seatbelt), Docker hardening, gVisor, Firecracker rehberi. In-process custom tool'lar bizim process'imizde, sandbox dışında çalışır (çıkarım) | SDK/secure-deployment | VERIFIED (son cümle UNVERIFIED) |
| Non-Claude modeller | **Teknik olarak mümkün; Anthropic desteklemiyor** | Anthropic: "doesn't support routing Claude Code to non-Claude models through any gateway." Model değişkenleriyle gateway'deki başka modellere yönlenebilir; OpenRouter bunu belgeliyor ama yalnız Anthropic sağlayıcısıyla garanti ediyor. Ayrıntı: [not 16](16-agent-sdk-openrouter-reassessment.md) | CC/llm-gateway; OpenRouter rehberi | VERIFIED |
| `ANTHROPIC_BASE_URL` → gateway (Claude modelleri) | Supported (gateway ürünü Anthropic tarafından endorse/audit edilmez) | Anthropic-format gateway desteklenen yapılandırma. OpenRouter kendi tarafında resmî bir Agent SDK entegrasyon rehberi yayımlıyor: [not 16](16-agent-sdk-openrouter-reassessment.md) | CC/llm-gateway, CC/llm-gateway-protocol; openrouter.ai/docs/guides/community/anthropic-agent-sdk | VERIFIED |
| Telemetry (private deployment) | Dikkat | API-key + first-party'de metrics **default açık** (Anthropic + 3rd-party logging infra); `DISABLE_TELEMETRY=1` / `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. WebFetch domain check ayrıca kapatılır | CC/data-usage | VERIFIED |
| System prompt | — | default "minimal" prompt; `claude_code` preset'in security/safety talimatlarını içermez | SDK/modifying-system-prompts | VERIFIED |

### 1.3 Multi-tenant business SaaS core runtime olarak — dürüst değerlendirme

**Avantajlar:** hazır ve olgun agent loop, compaction, prompt caching, subagents, hooks, permission katmanı, MCP, OTel; Bedrock/Vertex/Foundry auth; hızlı prototip.

**Dezavantajlar (bizim use case için belirleyici):**
- **Process-per-session mimarisi.** Vendor'ın kendi başlangıç rakamıyla 1.000 eşzamanlı *çalışan* session ≈ 1 TiB RAM / 1.000 CPU. Bu ölçülmedi; idle/kapalı tool'larla gerçek footprint daha düşük olabilir, PoC ile ölçülmeli. `[UNVERIFIED — vendor başlangıç değerinden hesap]`
- State local disk'te; DB yalnız best-effort mirror → "source of truth Postgres" hedefiyle çelişir. `[VERIFIED: SDK/session-storage]`
- Coding/filesystem agent default'ları; güvenli multi-tenant için çok sayıda opt-out ve her sürümde yeni default riski. `[VERIFIED + değerlendirme]`
- Proprietary, günlük release, 0.x; provider lock-in (yalnız Claude). `[VERIFIED]`
- Kullanmadığımız yetenekler (Bash, file edit) attack surface; prompt injection riski. `[değerlendirme]`
- Hukuki belirsizlik (§4.3). `[VERIFIED metin / UNVERIFIED yorum]`

---

## 2. Claude Managed Agents

| Konu | Bulgu | Kaynak | Etiket |
|---|---|---|---|
| Nedir | Anthropic-hosted agent loop + session başına sandbox; versioned Agent + Environment + Session + SSE events | PL/managed-agents/overview; BUNDLE/shared/managed-agents-overview.md | VERIFIED |
| Status | **Beta** (`managed-agents-2026-04-01`) | aynı | VERIFIED |
| Pricing | token + **$0.08 / session-hour** (yalnız `running`; idle ücretsiz). Self-hosted: "contact your Anthropic account team". Bedrock'ta AWS fiyatlandırır | PL/about-claude/pricing | VERIFIED |
| Retention / ZDR / HIPAA | Hosted: **ZDR ve HIPAA uygun değil**; session transcript'leri silinene kadar kalır. İstisna: self-hosted Managed Agents, Legacy ZDR altında | PL/managed-agents/overview; PL/manage-claude/api-and-data-retention | VERIFIED |
| Platform | Claude API, Claude Platform on AWS, Bedrock, Claude on Google Cloud (Anthropic managed) — beta. Google-managed Vertex ve Foundry: yok | PL/managed-agents/overview; BUNDLE/shared/platform-availability.md | VERIFIED |
| Rate limits | create 300 RPM, read 1.200 RPM (organization) | PL/managed-agents/reference | VERIFIED |
| `self_hosted` environment (sandbox) | Sadece **tool execution** bizde; orchestration ve transcript Anthropic'te, tool input/output oraya akar | PL/managed-agents/self-hosted-sandboxes | VERIFIED |
| **Self-hosted Claude Managed Agents (tüm servis)** | Yeni seçenek: `cma-server` + PostgreSQL 16+ + workers (Docker Compose dev; prod için Helm/Kubernetes önerilir). Inference: Claude API, Bedrock, Vertex, Foundry veya gateway. **Erişim talebe bağlı** (account team) | PL/managed-agents/self-hosted, .../quickstart, .../inference-provider | VERIFIED |
| Multitenancy | "Each deployment serves one tenant at one trust level." Tenant başına ayrı server + DB + API key + workers | PL/managed-agents/self-hosted-data-and-access | VERIFIED |
| Lisans (2026-12-21 yürürlük) | Binary-only, royalty-free; yazıda Purpose belirtilmezse **yalnız internal evaluation**. Managed Service (hosted) veya Internal Deployment; yalnız **Licensee'nin sahip olduğu/kontrol ettiği altyapı**; binary müşteriye dağıtılamaz; modification yasak; third-party model yalnız Documentation açıkça izin verirse. Safety Update **1 iş günü**, rollback **8 saat**, diğer update 30 gün; Usage Signals kaldırılamaz; incident bildirimi 48 saat; 90 gün notice ile iki taraf feshedebilir | https://www.anthropic.com/legal/self-hosted-managed-agents-license | VERIFIED |
| Eksikler (self-hosted) | cloud environments, webhooks, outcomes, prebuilt skills, Messages API yok; web tools/MCP/Files ayrıca açılır | PL/managed-agents/self-hosted/differences | VERIFIED |

**Uygunluk:** Cloud SaaS'ta embedded runtime olarak — beta + stateful retention + ZDR yok → KVKK hassas müşteri için zayıf. Private deployment'ta — müşterinin kendi datacenter'ına bizim kurmamız lisansla bağdaşmıyor görünüyor (müşteri ayrıca Licensee olmalı) `[UNVERIFIED hukuki yorum]`; air-gapped değil (model çağrısı dışarı çıkar). Sandbox gerektiren izole işler için ileride opsiyon.

---

## 3. Messages API tool loop / Tool Runner

- **Tool Runner** (`client.beta.messages.toolRunner`, `betaZodTool`): loop, error wrapping, type safety; **beta** (tüm platformlarda); `max_iterations`, streaming, compaction entegrasyonu; history'yi devralma mümkün. Docs: human-in-the-loop approval, custom logging veya conditional execution gerekiyorsa **manual loop** kullanın. Kaynak: PL/agents-and-tools/tool-use/tool-runner; BUNDLE/typescript/claude-api/tool-use.md `[VERIFIED]`
- `@anthropic-ai/sdk` güncel: 1.24.0 (2026-12-21), registry lisans alanı Apache-2.0. https://registry.npmjs.org/@anthropic-ai/sdk `[VERIFIED]`
- Server-side yardımcılar: prompt caching (ZDR uygun), threshold compaction (beta, ZDR uygun), context editing (beta), tool search (ZDR uygun), memory tool (client-side storage), token counting. BUNDLE/shared/agent-design.md; PL/manage-claude/api-and-data-retention `[VERIFIED]`

**Kendimizin yapacağı:** session/message persistence (Postgres, tenant-scoped), authorization her tool handler'da, approval queue (suspend/resume), cancellation (AbortSignal), retry/backoff + idempotency, rate limit ve per-tenant budget, usage metering (API `usage` alanı; estimate değil kaynak veri), OTel instrumentation, streaming fan-out (SSE/WebSocket), background job/long-running orchestration, subagent benzeri orkestrasyon, MCP client (gerekirse), eval/test harness. `[değerlendirme]`

**Dikkat (yeni modeller):** thinking blocks geri gönderilirken history değiştirilmemeli (preserved thinking; Sonnet 5.6 / Opus 5.6'da her hesapta enforce) — kendi session store'umuz append-only ve blok-bütünlüklü olmalı. Forced `tool_choice` yeni modellerde 400. BUNDLE/shared/models.md `[VERIFIED — yerel referans]`

---

## 4. Ticari / hukuki koşullar

### 4.1 Commercial Terms (Effective Jun 17, 2025) — https://www.anthropic.com/legal/commercial-terms `[VERIFIED]`
- A.1: "...Anthropic gives Customer permission to use the Services, **including to power products and services Customer makes available to its own customers and end users**."
- B: Customer Inputs'u korur, Outputs'a sahiptir; "**Anthropic may not train models on Customer Content from Services.**"
- C: DPA referansla dahil.
- D.4: "Customer may not ... access the Services to build a competing product or service, including to train competing AI models or **resell the Services except as expressly approved by Anthropic**".
- Sözleşme tarafı EEA/CH/UK için Anthropic Ireland, diğerleri (Türkiye dahil) Anthropic, PBC.

### 4.2 Consumer Terms (Effective Oct 8, 2025) — https://www.anthropic.com/legal/consumer-terms `[VERIFIED]`
- "You may not share your Account login information, Anthropic API key, or Account credentials with anyone else. You also may not make your Account available to anyone else."
- Automated/non-human erişim yasak: "Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it".

### 4.3 Claude Code "Legal and compliance" — CC/legal-and-compliance `[VERIFIED]`
- "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to **route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users**. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens."
- "**Developers** building products or services ... including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider."
- "Can customers offer Claude Code in their products?": preinstall/run ediliyorsa — binary değiştirilemez, auth yöntemleri kısıtlanamaz, ve "**Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf. Each end user must authenticate with their own** Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential."

**Kritik belirsizlik:** Agent SDK fiziksel olarak Claude Code binary'sini çalıştırıyor. Bu maddenin, API key'i bizde olan bir SDK tabanlı SaaS'a uygulanıp uygulanmadığı metinden net değil: aynı sayfa ve SDK/overview "developers/Agent SDK → Commercial Terms + API key, müşterilere sunulan ürünlerde dahil" diyor. Okumamız: madde "Claude Code'u ürün olarak sunma" (hosted sandbox) senaryosunu hedefliyor — **bu bir yorumdur `[UNVERIFIED]`; yazılı teyit alınmalı.**

### 4.4 Sorulara net cevaplar

| Soru | Cevap | Etiket |
|---|---|---|
| End user veya developer'ın Pro/Max OAuth/subscription'ı ile müşterilere hizmet? | **Hayır** (önceden onay yoksa). Tek istisna: end user'ın *değiştirilmemiş Claude Code binary'sine* kendi hesabıyla girmesi (bizim ürün modeli değil). Agent SDK'nın kendi planınla kişisel kullanımı plan limitinden düşer — bu ürün izni değildir | VERIFIED (CC/legal-and-compliance; SDK/overview; https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) |
| İzinli yol | Claude Console API key, Claude Platform on AWS, Bedrock, Vertex (Google/Anthropic managed), Foundry | VERIFIED (CC/legal-and-compliance, SDK/quickstart) |
| BYOK (müşteri kendi API key'ini verir) | Legal sayfa: müşterilerin kendi key/credential yönetmesi kısıtlanmıyor, kullanım key sahibine faturalanır ve resell/intermediate edilmemeli. Multi-tenant SaaS'ın müşteri key'ini saklayıp onun adına çağrı yapması açıkça onaylanmış değil; Consumer Terms key paylaşımını yasaklar (commercial key için Commercial Terms'te açık paylaşım maddesi yok) | Kısmen VERIFIED; SaaS BYOK izni **UNVERIFIED** |
| API erişimini ürüne gömmek | **İzinli** (Commercial A.1) | VERIFIED |
| Raw API resell | Açık onay olmadan **yasak** (D.4) | VERIFIED |
| Training on customer data | Commercial'da yok (opt-in programlar hariç; Development Partner Program yalnız first-party) | VERIFIED (Terms B; CC/data-usage) |
| DPA | Var, otomatik dahil (Effective Feb 24, 2025); EU SCCs Module 2/3, UK ve Swiss ekleri; subprocessor itirazı 15 gün. https://www.anthropic.com/legal/data-processing-addendum | VERIFIED |
| KVKK | DPA'da Türkiye/KVKK transfer mekanizması görmedim. KVKK standart sözleşmesi + imzadan sonra 5 iş günü içinde Kurum'a bildirim gerekebilir; Anthropic'in imzalayıp imzalamadığı bilinmiyor (https://www.kvkk.gov.tr/Icerik/7929/Standart-Sozlesmeler) | DPA taraması VERIFIED; KVKK yükümlülüğü **UNVERIFIED** (yalnız arama özeti) |
| Desteklenen ülke | Türkiye listede (PL/api/supported-regions; https://www.anthropic.com/supported-countries) | VERIFIED |

### 4.5 Usage Policy (Effective Dec 8, 2026) — https://www.anthropic.com/legal/aup `[VERIFIED]`
- Consumer-facing chatbot/agent "must disclose to users that they are interacting with AI" (en az chat başında veya arayüzde).
- **High-risk** (health, legal rights, **finances, livelihoods**, housing, education, essential services): qualified human-in-the-loop + AI disclosure zorunlu. ERP/HR/muhasebe modülleri için tasarım gereksinimi (approval queue).
- Agentic use: agent'ların tool'lar üzerinden yaptığından operatör sorumlu.

### 4.6 User profiles (SaaS için yeni gereksinim) — PL/manage-claude/user-profiles `[VERIFIED]`
End customer'lara ürün sunanlar için `user_profile` ID ile atıf. Zorunlu: (a) belirli modellerde (Covered Models) end customer'a ZDR sunuluyorsa, (b) Cyber Verification gibi programlar, (c) Anthropic platforma söylediyse. Amaç: tek müşterinin ihlali yüzünden tüm organizasyonun ban riskini azaltmak. "Promptable offering" (açık uçlu chat) için ZDR eligibility end-customer bazında + Platform ZDR terms. Mimari: request pipeline'da tenant → user_profile_id eşlemesi baştan tasarlanmalı (öneri).

### 4.7 Retention / ZDR / residency

- Retention sayfası (PL/manage-claude/api-and-data-retention): "Conversation content (your prompts and Claude's outputs) is **not retained by default**. The exception is Covered Models" (30 gün). CC/data-usage ise commercial için "Standard: 30-day retention period" diyor. **Kaynaklar arasında gerilim var; sözleşmeyle netleştirilmeli.** `[VERIFIED — iki metin de okundu]`
- Üç arrangement: **Legacy ZDR** (sales onayı, organization bazında), **HIPAA readiness**, **EFS ZDR (beta)**. Flagged content ve yasal zorunluluk her durumda saklanabilir. `[VERIFIED]`
- **ZDR dışı:** Batch API (29 gün), Files API, code execution (30 güne kadar), programmatic tool calling, Agent Skills, MCP connector, MCP tunnels, message threads, user profiles, web search/fetch dynamic filtering (`_20260209`+), hosted Managed Agents, Console, consumer ürünler, 3rd-party tool/MCP'ler. `[VERIFIED]`
- **ZDR uygun:** Messages, token counting, streaming tool use, PDF (inline), citations, structured outputs (JSON schema 24 saat cache'lenir; schema'ya PII koyma), prompt caching, compaction, context editing, tool search, memory tool, data residency. `[VERIFIED]`
- Bedrock / Google-managed Vertex'te data processor **cloud provider**'dır; Foundry'de Anthropic processor. `[VERIFIED]`
- **Residency:** first-party `inference_geo` yalnız `global` (default) veya `us` (1.1x); workspace geo (at rest) yalnız `us`. **EU seçeneği yok.** EU için: Bedrock EU inference profile / eu-* region; Vertex `eu` multi-region (+%10; yeni modellerde tekil regional yok). Foundry data zone yalnız US. Türkiye region'ı hiçbirinde görülmedi. PL/manage-claude/data-residency; PL/build-with-claude/claude-in-amazon-bedrock; .../claude-models-on-google-cloud/google-managed; .../claude-in-microsoft-foundry `[VERIFIED; "Türkiye yok" UNVERIFIED/negatif]`
- Bedrock/Vertex'te **Batch API, Files API, code execution, Agent Skills, inference_geo, MCP connector yok** (Vertex'te web search basic var; Bedrock'ta yok). BUNDLE/shared/platform-availability.md `[VERIFIED — yerel referans]`

---

## 5. Document intelligence (ayrı OCR engine olmadan)

### 5.1 Capabilities
- **PDF:** request 128 MB (1P), 600 sayfa (context <1M ise 100), şifresiz. Her sayfa **text + page image** olarak işlenir → scanned PDF vision ile okunur. Maliyet: ~1.500–3.000 text token/sayfa + sayfa görseli en çok 1.568 visual token; ek PDF ücreti yok. Dense PDF limit dolmadan context'i doldurabilir. PL/build-with-claude/pdf-support `[VERIFIED]`
  - Kaba maliyet (yalnız input, liste fiyatı, hesap): ~3.000–4.500 token/sayfa → Sonnet 5.6 ~$0.006–0.009; Haiku 5.5 ~$0.0003–0.0005 (≤100K prompt). `[UNVERIFIED — hesap]`
- **Image:** yalnız JPEG, PNG, GIF, WebP (**TIFF yok**); max 8000x8000; request başına 600 (200K modellerde 100); >20 görselde daha sıkı boyut limiti; high-res tier long edge 2576 px / 4.784 token. PL/build-with-claude/vision `[VERIFIED]`
- **Files API:** 500 MB/dosya; **workspace-scoped** (end user bazında değil) — multitenant için tenant başına workspace önerisi (org başına default 1.000 workspace); ZDR dışı. PL/build-with-claude/files `[VERIFIED]`
- **Citations:** PDF (sayfa no), plain text (char index), custom content. **Scanned PDF (extractable text yok) cite edilemez**; image citation yok. **Structured outputs ile birlikte 400.** PL/build-with-claude/citations `[VERIFIED]`
- **Structured outputs:** `output_config.format` ve `strict: true`; Claude 5.5 sonrası modellerde (Opus/Sonnet 5.6, Fable 5.2 vb.) output şemaya hiç uyamazsa `schema_enforcement_failed` ile durabilir — handle edilmeli. Refusal/max_tokens da şemayı bozar. PL/build-with-claude/structured-outputs, .../output-that-never-matches; BUNDLE/shared/models.md `[VERIFIED]`
- **Batch API:** %50 indirim; 100K request / 256 MB; çoğu <1 saat, 24 saatte expire; sonuçlar 29 gün; ZDR dışı. PL/build-with-claude/batch-processing `[VERIFIED]`
- **Code execution / Agent Skills (xlsx, docx, pptx, pdf):** Anthropic-hosted container (5 GiB RAM/disk, internet yok, pandas/openpyxl/python-docx/pdfplumber vb.); $0.05/saat (1.550 saat/ay ücretsiz; web search/fetch ile ücretsiz); container data 30 güne kadar; **ZDR dışı**; Bedrock/Vertex'te yok. PL/agents-and-tools/tool-use/code-execution-tool, .../agent-skills/overview `[VERIFIED]`

### 5.2 Format tablosu

| Format | API'ye native? | Not | Etiket |
|---|---|---|---|
| PDF (digital) | Evet (`document`) | citations var | VERIFIED |
| Scanned PDF | Evet (vision) | citation yok; doğruluk kendi eval setimizle ölçülmeli | VERIFIED (doğruluk UNVERIFIED) |
| PNG / JPEG | Evet (`image`) | | VERIFIED |
| TIFF | **Hayır** | PNG/JPEG/PDF'e deterministic dönüşüm (multi-page split) | VERIFIED |
| CSV | Evet, `text/plain` olarak | büyük veri için deterministic parse/SQL; tüm CSV'yi context'e koyma | VERIFIED (öneri ayrı) |
| TXT / Markdown | Evet (`text/plain`) | | VERIFIED |
| XLSX | **Hayır** (`document` block) | text/CSV'ye dönüştür veya code execution (`container_upload`) | VERIFIED |
| DOCX | **Hayır** | text'e; görsel içeriyorsa PDF'e dönüştür | VERIFIED |
| PPTX | **Hayır** | text/PDF'e veya code execution/Skill | VERIFIED (PPTX'in `document` block dışı olduğu genel kuraldan) |
| .eml | Docs'ta yok | MIME parse + attachment'ları ayrı işle (plain text olarak gönderilebilir ama base64 attachment'lar okunmaz) | UNVERIFIED |
| .msg | Docs'ta yok | binary; dönüşüm gerekir | UNVERIFIED |

**Sonuç:** "Ayrı OCR engine yok" PDF/görsel için makul; ama **ayrı bir deterministic conversion/ingestion pipeline yine zorunlu** (TIFF, Office, e-mail). Scanned belgede kaynak gösterme (grounding) isteniyorsa OCR text layer gerekebilir.

---

## 6. Modeller ve liste fiyatları (USD / MTok)

Kaynak: PL/about-claude/models/overview, PL/about-claude/pricing `[VERIFIED]`

| Model ID | Input | Output | Cache read | Batch in/out | Context / max out | ZDR |
|---|---|---|---|---|---|---|
| `claude-fable-5-2` | 8 | 40 | 0.20 | 4/20 | 1M/128K | **Hayır** (özel yetki yoksa) |
| `claude-opus-5-6` | 4 | 20 | 0.20 | 2/10 | 1M/128K | **Koşullu** (eligibility; yoksa 30 gün) |
| `claude-sonnet-5-6` | 2 | 10 | 0.10 | 1/5 | 1M/128K | Evet |
| `claude-haiku-5-5` (≤100K prompt) | 0.10 | 0.50 | 0.01 | 0.05/0.25 | 1M/128K | Evet |
| `claude-haiku-5-5` (>100K) | 0.50 | 2.50 | 0.05 | 0.25/1.25 | | Evet |

- **Covered Models** (30 gün retention): Fable 5/5.1/5.2, Mythos 5/5.1/5.2, **Opus 5.6**. ZDR olan org'da 400 (Mythos 404). PL/manage-claude/api-and-data-retention `[VERIFIED]`
- Mythos 5.x: yalnız verified org. Hâlâ servis edilenler: Fable 5.1/5 ($10/$50), Opus 5.5 ($4/$20), Opus 5/4.8/4.7/4.6 ($5/$25), Sonnet 5.5/5 ($2/$10), Sonnet 4.6 ($3/$15), Haiku 4.5 ($1/$5). Opus 4.5 deprecated, 2027-01-22'de retire (BUNDLE/shared/models.md). `[VERIFIED]`
- Retirement alt sınırları: Opus/Sonnet 5.6 ≥ 2027-12-21; Haiku 5.5 ≥ 2027-10-07 — model ID'leri yaklaşık yıllık döner; model config olmalı, hardcode değil. `[VERIFIED / öneri]`
- Claude 4.6+ 1M context standart fiyatta (Haiku 5.5 hariç kademeli). `[VERIFIED]`

---

## 7. Karşılaştırma: Agent SDK vs Managed Agents vs Messages API loop

| Kriter | Agent SDK | Managed Agents (hosted) | Messages API + Tool Runner/manual |
|---|---|---|---|
| Loop nerede | bizim container'da CLI subprocess | Anthropic (veya self-hosted `cma-server`) | bizim app process'inde |
| Olgunluk | 0.x, günlük release | beta | Messages GA; Tool Runner beta |
| Lisans | proprietary | servis / binary lisansı | SDK açık lisanslı |
| Session store | local disk + best-effort mirror | Anthropic (self-hosted: bizim Postgres) | tamamen bizim |
| Footprint/session | 1 GiB / 1 CPU / 5 GiB başlangıç | bizde yok; $0.08/running-hour | yalnız app memory + HTTP stream |
| Built-in tools/sandbox | var | var | yok |
| Approval / authz | hooks + canUseTool | tool confirmations, custom tools | tamamen bizim |
| Compaction/caching | otomatik | otomatik | API feature'ları, biz bağlarız |
| Multi-tenant | zor (FS/config izolasyonu) | workspace/environment; self-hosted: tenant başına deployment | en doğal (app-level tenancy) |
| ZDR | ZDR'li commercial API key ile mümkün | hayır (self-hosted + Legacy ZDR istisna) | evet (eligible feature'lar) |
| Bedrock/Vertex/Foundry | evet | Bedrock beta; Google-managed Vertex/Foundry yok (self-hosted: hepsi) | evet |
| Non-Claude | gateway ile teknik olarak mümkün, Anthropic desteklemiyor (not 16) | self-hosted: lisans kısıtlı | bizim provider abstraction'ımız ile |
| Effort to build | düşük başlangıç, yüksek hardening | düşük | orta-yüksek |
| Uygun rol | izole dosya/kod görevleri | uzun async görevler, hassas olmayan veri | **core chat/business agent (öneri)** |

Claude-specific loop'u bile olsa kendi `AgentRuntime` interface'imizin arkasına koymalıyız (öneri).

---

## 8. Yaygın varsayımlarla çelişenler

1. **"Agent SDK open source bir library"** — TS paketi proprietary ("All rights reserved"); Python MIT ama kullanım Commercial Terms'e bağlı ve binary paketliyor. `[VERIFIED]`
2. **"SDK hafif bir API wrapper"** — 326 MB native binary spawn ediyor; session başına bir process. `[VERIFIED]`
3. **"SessionStore ile state DB'de"** — yalnız best-effort mirror. `[VERIFIED]`
4. **"`settingSources: []` izolasyon sağlar"** — `~/.claude.json`, managed policy, auto memory yine yüklenir. `[VERIFIED]`
5. **"`canUseTool` authorization kapısıdır"** — allow edilmiş tool'lar oraya hiç gelmez. `[VERIFIED]`
6. **"`total_cost_usd` ile müşteriye fatura kesilir"** — docs açıkça "yapma" diyor. `[VERIFIED]`
7. **"Managed Agents self-host edilemez"** — artık edilebiliyor (talebe bağlı), ama one tenant per deployment ve sıkı lisans. `[VERIFIED]`
8. **"Anthropic EU data residency sunar"** — first-party'de yalnız global/us. `[VERIFIED]`
9. **"Her Claude modeli ZDR ile kullanılabilir"** — en güçlü modeller (Fable/Mythos; koşullu Opus 5.6) kullanılamaz. `[VERIFIED]`
10. **"Pro/Max ile prototip → ürün"** — üçüncü taraf ürünlerde yasak. `[VERIFIED]`
11. **"SDK default'u güvenli Claude Code system prompt'u"** — default minimal prompt. `[VERIFIED]`
12. **"Claude her dokümanı okur"** — TIFF/Office/e-mail dönüşüm ister; scanned PDF cite edilemez; citations + structured outputs birlikte olmaz. `[VERIFIED]`
13. **"Fiyat/limit bilgisi stabil"** — 2026 içinde subscription/SDK politikası birkaç kez değişti (15 Haziran duraklatma; 7 Ekim monthly API credits). https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan `[VERIFIED]`

---

## 9. Açık sorular / UNVERIFIED (Anthropic'e veya hukuka sorulacak)

1. "Customers may not ... intermediate Claude usage" maddesi Agent SDK tabanlı SaaS'a uygulanır mı?
2. Multi-tenant SaaS'ta BYOK (müşteri key'ini saklayıp çağrı yapmak) açıkça izinli mi?
3. KVKK standart sözleşmesi Anthropic / AWS / Google ile imzalanabiliyor mu; kamuya/regüle sektöre yurt içi işleme şartı var mı?
4. Standart API retention: "not retained by default" mı, 30 gün mü?
5. ZDR eligibility kriterleri; Platform ZDR terms ve user_profile zorunluluğu bize uygulanır mı?
6. Self-hosted Managed Agents: erişim, fiyat, müşteri on-prem senaryosu.
7. **PoC ölçümleri:** Agent SDK gerçek RSS/CPU per session (tools kapalı); Türkçe scanned belge (e-fatura, irsaliye, GÇB benzeri) extraction doğruluğu ve sayfa başı gerçek maliyet; Tool Runner vs manual loop approval/suspend akışı.
8. ~~OpenRouter'ı `ANTHROPIC_BASE_URL` ile kullanmaya dair Anthropic beyanı bulunamadı.~~ Düzeltildi: OpenRouter'ın kendi entegrasyon rehberi var; Anthropic tarafı gateway'leri genel olarak belgeliyor ama üçüncü taraf ürünleri endorse etmiyor. Bkz. [not 16](16-agent-sdk-openrouter-reassessment.md).
