# 02 — Agent framework / runtime ve Model Gateway araştırması

> **Düzeltme (2026-12-22, owner geri bildirimi):** OpenRouter'ın yeniden satış yasağı (§7) ile ürüne AI özelliği gömme (§5.1) bu notun yorum kısmında yeterince ayrılmamıştı; yorum güncellendi. Ayrıntılı değerlendirme: [16-agent-sdk-openrouter-reassessment.md](16-agent-sdk-openrouter-reassessment.md).


- Tarih: 2026-12-22. Aşama: architecture discovery (kod yok, kurulum yok).
- Kapsam dışı (başka ajanlar): Claude Agent SDK / Managed Agents / Anthropic legal, memory, job queue, observability.
- Durum: bu dosyadaki tüm öneriler **Proposed**.

## 0. Okuma kuralı

- **[V]** = VERIFIED: bugün birincil kaynaktan (resmi doküman, repo, registry) okundu.
- **[U]** = UNVERIFIED: ikincil kaynak, arama özeti, çıkarım veya hiç bakılmadı.
- Web kaynakları küçük bir özetleme modeliyle okunan WebFetch çıktısıdır; hukuki maddeler (terms) sözleşme öncesi elle okunmalı.
- Repo kaynakları 2026-12-20…22 tarihli shallow clone'lardan okundu (hiçbir kod çalıştırılmadı; clone'lar silindi). Kaynak listesi bölüm 6'da `[Sxx]`.

## 1. Kısa sonuç

| # | Öneri | Gereksinim |
|---|---|---|
| R1 | Kendi dar `ModelPort` + `AgentRuntime` arayüzümüz; altında **Vercel AI SDK Core 7** (provider adapter + loop). Domain kodu `ai` tiplerini import etmez. | provider-agnostic, lock-in yok |
| R2 | Approval, budget, audit **bizim DB'mizde** bir `ProposedAction` state machine; framework'ün approval'ı yalnız UI/loop sinyali. | human approval, authorized backend tools |
| R3 | Model gateway **modular monolith içinde kendi modülümüz** (ayrı proxy değil). OpenRouter yalnız bir **provider adapter**. | BYOK, metering, budgets, private deployment |
| R4 | Mastra ve LangGraph başlangıçta **alınmasın**. LangGraph, uzun ömürlü/dallı graph ihtiyacı kanıtlanırsa yeniden değerlendirilsin. | küçük ekip, basitlik |
| R5 | UI: AI SDK UI message stream (transport) + **kendi tipli `UIBlock` / `ProposedAction` sözleşmemiz**; AG-UI / A2UI / MCP Apps ertelensin. | rich UI, proposed vs executed |

---

## A. Agent framework / runtime (TypeScript)

### A.1 Sürüm, lisans, bakım

| Aday | Sürüm (yayın) | Lisans | Bakım sinyali | Kaynak |
|---|---|---|---|---|
| Vercel AI SDK (`ai`) | 7.1.17 (2026-12-21) | Apache-2.0 | Günlük yayın. Major'lar: 4.0 2024-11, 5.0 2025-07, 6.0 2025-12, 7.0 2026-06 | [V] [S1][S2] |
| LangGraph JS | 1.8.1 (2026-12-14); `langchain` 1.6.13 | MIT | 90 günde 23 stable release | [V] [S1][S3] |
| OpenAI Agents SDK TS | 0.25.0 (2026-12-21), **hâlâ 0.x** | MIT | 90 günde 9 release | [V] [S1][S4] |
| Mastra (`@mastra/core`) | 1.91.0 (2026-12-18), Node >=22.13 | Apache-2.0 **+ `ee/` dizinleri Enterprise License** | 90 günde 24 release | [V] [S1][S5] |
| Google ADK TS (`@google/adk`) | 2.7.0 (2026-12-18) | Apache-2.0 | Yalnız registry bakıldı, **değerlendirilmedi** | [V] sürüm [S1] / [U] özellik |
| TanStack AI (`@tanstack/ai`) | 1.15.0 (2026-12-16) | MIT | Yalnız registry bakıldı, **değerlendirilmedi** | [V] sürüm [S1] |

### A.2 Agent loop yetenekleri

| Yetenek | AI SDK 7 | LangGraph JS / LangChain | OpenAI Agents SDK | Mastra | Framework yok (direct SDK) |
|---|---|---|---|---|---|
| Tool calling + loop | `ToolLoopAgent` [V][S2] | Graph / `createAgent` [V][S6] (tool loop ayrıntısı [U]) | `Runner` [V][S4] | `Agent` [V][S5] | Her provider için kendimiz (Anthropic SDK'da tool runner var [V][S20]) |
| Streaming | var [V][S2] | var [U] | var [V][S4] | var [V][S5] | provider'a özgü |
| Structured output | var [V][S2] | var [U] | var [V][S4] | var (doküman sayfası mevcut) [V][S5] | provider'a özgü şema alt kümeleri |
| Tool approval (HITL) | `toolApproval` (approved/denied/user-approval, input'a göre fonksiyon) [V][S2] | `interrupt()` + `humanInTheLoopMiddleware` (approve/edit/reject/respond) [V][S6] | `needsApproval`, `interruptions`, serileşen `RunState` [V][S4] | `requireApproval` + snapshot; storage zorunlu [V][S5] | kendimiz |
| Stop conditions | `isStepCount`, custom, `prepareStep` [V][S2] | recursion/graph kontrolü [U] | `maxTurns` (default 10) [V][S4] | [U] | kendimiz |
| MCP client | `@ai-sdk/mcp` (HTTP/stdio; tools, resources, prompts) [V][S2] | `langchain-mcp-adapters` [U] | stdio + Streamable HTTP + hosted [V][S4] | `MCPClient` + `MCPServer`, spec 2026-07-28 [V][S5] | `@modelcontextprotocol/sdk` 1.32.3 [V] sürüm [S1] |
| Persistence / checkpoint | Core loop'ta **yok**. `WorkflowAgent` (`@ai-sdk/workflow`, Workflow DevKit) veya Azure Durable Task adapter [V][S2]; `@workflow/world-postgres` 5.9.0 mevcut [V][S1], VPS'te olgunluğu [U] | `PostgresSaver` 1.2.0; HITL için checkpointer zorunlu [V][S3][S6] | `Session` arayüzü; hazır olan `OpenAIConversationsSession` ve dev amaçlı `MemorySession` [V][S4] | Storage provider + workflow snapshot [V][S5] | kendimiz |
| Sub-agents | subagent = tool deseni [V][S2] | graph/subgraph, supervisor/swarm paketleri [V][S3] | handoffs + agents-as-tools [V][S4] | subagents, networks [V][S5] | kendimiz |
| Provider kapsamı | çok sayıda 1st-party adapter (anthropic, openai, google, deepseek, azure, bedrock, openai-compatible, …) [V][S2] | LangChain model paketleri [U] | OpenAI native; diğerleri **beta** AI SDK adapter ile [V][S4] | model router + AI SDK provider'ları; model fallback [V][S5] | yazdığımız kadar |

### A.3 Abstraction sızıntısı, lock-in, operasyon

**AI SDK**
- Anthropic'e özgü özellikler `providerOptions` / `providerMetadata` ile korunuyor: `cacheControl` (5m/1h), reasoning (redacted dahil) ve signature, `part.citations`, context editing / compaction, batch (experimental). [V][S7]
- Yani prompt caching, thinking, citations **kaybolmuyor ama provider'a özgü kod gerektiriyor**; abstraction "ortak payda + kaçış kapısı". Üst düzey `reasoning` parametresi taşınabilir. [V][S2]
- **Tuzak 1:** düz string model ID (`"anthropic/..."`) default olarak **Vercel AI Gateway**'e gider. Private deployment'ta `AI_SDK_DEFAULT_PROVIDER` / provider registry zorunlu; CI'da string-model yasaklanmalı. [V][S8]
- **Tuzak 2:** approval client'tan gelen history'den yeniden kurulur; `experimental_toolApprovalSecret` (HMAC) olmadan şema-uyumlu sahte approval HITL'i atlayabilir. İmza özelliği **experimental**. [V][S2]
- **Tuzak 3:** provider-executed tool'lar `toolApproval`'a tabi **değil**. [V][S2]
- Upgrade maliyeti: 19 ayda 3 major; 7.0 ESM-only, Node >=22, telemetry/callback isimleri değişti. [V][S1][S9]

**LangGraph JS**
- En güçlü yanı checkpoint + interrupt. Ancak resume'da **node baştan çalışır**; `interrupt()` öncesi side effect idempotent olmalı. [V][S10]
- Lock-in: state şeması, checkpoint formatı, `@langchain/core` mesaj tipleri. Debug/deploy dokümantasyonu LangSmith'e yönlendiriyor (ticari). [V][S3]
- Prompt caching / citations'ın LangChain katmanından geçişi: **[U]** (bakılmadı).

**OpenAI Agents SDK**
- Non-OpenAI yol beta; reasoning item'lı handoff'ta `Unknown item type: reasoning` hatası dokümante; OpenAI file ID adapter'dan geçmiyor. [V][S4]
- **Tracing server'da default açık ve OpenAI'a export eder**; ZDR org'larda kullanılamaz. Kullanılırsa `OPENAI_AGENTS_DISABLE_TRACING=1` zorunlu (tenant verisi sızıntı riski). [V][S4]
- Sonuç: "provider lock-in yok" gereksinimine en zayıf uyum.

**Mastra**
- Production'da EE lisansı isteyenler: **RBAC, FGA**, Agent Builder, agent identity, 3rd-party SSO ile Studio sign-in. [V][S11]
- Lisans dokümanı: `@mastra/core` içinde EE kodu var; Docker image ile üçüncü tarafa **dağıtım** EE lisansına tabi ("Contact Mastra before you distribute a product that includes EE code"). Müşteri EE özelliğini açarsa her müşteri ayrı lisans ister. [V][S11] → Private deployment modelimiz için **hukuki görüş olmadan kullanılamaz**.
- Avantaj: hepsi bir arada (workflow, suspend/resume, memory, MCP). Bedel: geniş yüzey, hızlı değişim, AI SDK üstüne ikinci abstraction (v5/v6/v7 provider paketlerini birlikte taşıyor). [V][S5]

**Framework yok**
- Tam kontrol, sıfır abstraction kaybı. Bedel: N provider × (stream parse, tool-call formatı, şema alt kümesi, cache usage muhasebesi, hata/retry). Provider farkları bölüm C'de görüldüğü gibi büyük ve hızlı değişiyor; küçük ekip için yüksek sürekli bakım. Maliyet tahmini ölçülmedi [U].

### A.4 Öneri ve riskler

**Proposed:** AI SDK Core yalnız `AiSdkModelAdapter` içinde. Arayüz bizim: `generate/stream(runContext, messages, tools, policy)`; kendi `Message`, `ToolSpec`, `UsageRecord`, `ProviderPassthrough` tipleri. Tool'lar bizim authorization katmanımızdan geçen sunucu fonksiyonları. Durability'yi framework'e bağlamadan `agent_run` + `agent_step` + `proposed_action` tabloları (queue seçimi başka ajanda).

Riskler: (1) AI SDK major churn → adapter sınırı + contract test; (2) provider-özel özellikler passthrough'ta birikir → capability registry ile yönet; (3) kendi durable loop'umuz büyürse LangGraph/Workflow yeniden değerlendirilmeli (tetikleyici: çok günlük, paralel dallı, crash-resume zorunlu akışlar); (4) Vercel merkezli ürün yönü (Gateway default, `eve` framework) izlenmeli. [V][S8][S12]

PoC önerisi (kod bu fazda yazılmayacak): aynı 3 senaryo (tool + approval, PDF + citations, prompt cache) Anthropic, OpenAI, bir OpenAI-compatible endpoint üzerinde; ölçüt: cache usage token'larının doğru raporlanması, approval'ın process restart sonrası devamı.

---

## B. Model / provider gateway

### B.1 OpenRouter (ayrıntılı)

| Konu | Bulgu | Durum |
|---|---|---|
| Key provisioning | `POST /api/v1/keys`, **management key** ile; alanlar: `name`, `limit` (USD), `limit_reset` (daily/weekly/monthly/null), `include_byok_in_limit`, `expires_at`, `workspace_id`, `tags` (≤5), `external.user`, `creator_user_id` | [V][S13] |
| Per-key limit | Var. Key-management çağrıları için 10.000/gün limit | [V][S13][S14] |
| Guardrails/budget | Key, member, workspace kapsamında USD budget; en düşük kazanır; BYOK harcaması default **sayılmaz** (`include_byok_in_budgets`) | [V][S15] |
| Rate limit | **Global/hesap bazlı**; ek key açmak limiti artırmaz. Ücretli modellerde platform request cap yok; yeni hesaplarda geçici model RPM limiti olabilir | [V][S14] |
| Ücret | Kredi alımında kartla %5,5 (min $0,80), crypto %5; Business planda %8; inference'a markup yok | [V][S16][S17] |
| BYOK | PAYG'de ayda $25.000 list-price kullanıma kadar ücretsiz, sonrası %5. Workspace ayarından yönetilir; BYOK management API var. **Default:** kendi key'in hata verirse OpenRouter paylaşımlı kapasitesine düşer (kredi yakar; "Never use shared capacity" seçilmeli) | [V][S16][S18] |
| BYOK'ta tenant ayrımı | Sayfa workspace düzeyini anlatıyor; key'i tek API key'e bağlama belirtilmiyor. Tenant başına BYOK için tenant başına workspace gerekebilir | [U][S18] |
| Kredi modeli | Kullanılmayan kredi 365 gün sonra sona erdirilebilir; iade yalnız 24 saat içinde; crypto iade yok | [V][S19] |
| Retention | Prompt/response default saklanmaz (opt-in logging; CSAM istisnası); metadata saklanır | [V][S21] |
| ZDR | Hesap (model grubu bazında), guardrail ve per-request `provider.zdr`; self-serve hesaplarda "Safety Retention" default izinli. Plugin/tool'ları kapsamaz | [V][S22] |
| Routing | `order`, `only`, `ignore`, `allow_fallbacks` (default true), `require_parameters` (default **false** → desteklenmeyen parametre sessizce atlanır), `data_collection`, `zdr`, `quantizations` | [V][S23] |
| EU routing | `eu.openrouter.ai`, yalnız **Business/Enterprise** | [V][S23][S17] |
| OAuth PKCE | Var; kullanıcı kendi kredisiyle öder; dönen key kullanıcıya ait; `limit`, `expiration`, `workspace_id` önerilebilir | [V][S24] |
| SLA / faturalama | Sözleşmeli SLA ve invoicing yalnız Enterprise | [V][S17] |
| **Reselling** | Terms (2026-08-31) §7: "**reselling API access to Models** or otherwise developing a competing service" yasak. §5.1 civarı "your customers (to the extent you incorporate the Service into your own products)" kullanımını öngörüyor; müşterilerin kurallara uymasından biz sorumluyuz | [V][S19] |
| Kısıtlı modeller | §5.7: bazı provider'lar ülke/kuruluş kısıtlar; VPN/proxy ile aşma yasak. Türkiye için durum | [V] madde / [U] TR |

**Yorum (hukuki görüş değil; 2026-12-22'de güncellendi):** §5.1 OpenRouter'ı kendi ürün ve hizmetlerimize gömmeyi ve müşterilerimize sunmayı açıkça öngörüyor; §7'nin yasakladığı şey modellere **API erişiminin** yeniden satışı ve rakip hizmet geliştirmektir. Abonelik içi veya kullanım bazlı faturalanan ürün özellikleri bu yasağa girmiyor görünüyor; müşteriye ham model erişimi veya OpenRouter anahtarı/kredisi satmak giriyor. Yazılı teyit yalnız AI kullanımını sağlayıcı birimine yakın kalemlerle yansıtan bir fiyat modeli seçilirse anlamlı. Yükümlülükler ve ayrıntı: [not 16](16-agent-sdk-openrouter-reassessment.md).

### B.2 Gateway karşılaştırması

| Ürün | Lisans / dil | Virtual key, budget, fallback | Self-host (private deployment) | Riskler | Kaynak |
|---|---|---|---|---|---|
| OpenRouter | SaaS | key + budget + routing var | **Yok** | tek hesap rate limit, reselling maddesi, veri 3. taraftan geçer | [V] B.1 |
| LiteLLM proxy 1.114.2 | MIT + `enterprise/` ayrı lisans; **Python** | virtual keys, budgets, fallback; **PostgreSQL zorunlu** | Evet (sidecar) | Enterprise kapıları: key regenerate, JWT auth, team `model_max_budget`, enforced params, custom UI SSO vb. Güvenlik geçmişi (aşağıda) | [V][S1][S25][S26] |
| Portkey gateway | MIT, TypeScript | OSS'te routing/fallback; kurumsal governance hosted/enterprise (README) | Evet | npm 1.15.2 (2026-01); main son commit 2026-05-25; "2.0 pre-release" branch son commit 2026-03-14. Palo Alto Networks satın alması [U] | [V][S27] / [U][S28] |
| Bifrost (Maxim) | Apache-2.0, Go | virtual key + hiyerarşik budget | Evet | clustering, MCP gateway, guardrails vb. enterprise | [V][S29] |
| Vercel AI Gateway | SaaS | budget (team/project/key/member); markup yok; BYOK yalnız paid | **Yok** | BYOK hata verirse **default olarak Vercel key'ine fallback**; budget'lar BYOK token harcamasını saymaz; EU regional endpoint +%5; team-wide ZDR $0,10/1k | [V][S30] |
| Cloudflare AI Gateway | SaaS | caching, rate limit; unified billing %5 | **Yok** | Spend limit BYOK'u da kapsar, ZDR yalnız unified billing [U] | [V][S31] / [U][S32] |
| Helicone ai-gateway | Rust; repo `LICENSE` **GPL-3.0** (README rozeti "Apache" diyor, çelişki) | "Public Beta" | Evet | son commit 2025-11-20; Helicone satın alındı, maintenance mode | [V][S33] / [U][S34] |

**LiteLLM güvenlik kaydı**
- 2026-10-21: `litellm==1.107.0` PyPI ve container registry'lerde ele geçirilmiş yayın. [V][S35]
- 2026-03: 1.82.7 / 1.82.8 supply-chain compromise. [U] (ikincil) [S36]
- 2026-04 pre-auth SQLi (CVE-2026-42208), 2026-06 RCE zinciri, 2026-12-18'de 5 yeni proxy advisory (virtual key → admin). [U] (ikincil; GitHub advisory'den doğrulanmalı) [S37]

### B.3 Build vs adopt

**Proposed: build (in-process modül), provider çağrıları AI SDK adapter'ları ile.** Gerekçe: (a) private/dedicated deployment'ta harici SaaS gateway olamaz; (b) TypeScript monolith + küçük ekipte Python sidecar ek runtime, ek DB şeması, ek patch yükü ve tüm provider key'lerini tutan yeni saldırı yüzeyi demek; (c) budget/metering tenant ve agent modelimize bağlı, zaten kendi DB'mizde olmalı. Adopt edilen: OpenRouter (opsiyonel provider), ileride istenirse OpenAI-compatible base URL üzerinden müşterinin kendi gateway'i (LiteLLM, Bifrost, …) — bu bize bağımlılık yaratmaz.

**In-house gateway'in minimum sahipliği**
1. **Key vault:** tenant/BYOK key'leri envelope encryption; key asla client'a/log'a gitmez; rotate/revoke; son doğrulama durumu.
2. **Routing policy:** tenant × agent × görev → (provider, model, region, ZDR zorunluluğu, fallback listesi). **BYOK'tan platform key'ine sessiz fallback yasak.**
3. **Metering:** her çağrı için input / output / cache-write (TTL bazında) / cache-read / reasoning token, batch bayrağı, **o anki fiyat snapshot'ı**, `tenant_id`, `agent_id`, `run_id`, provider request id.
4. **Budgets:** çağrı öncesi rezervasyon + sonrası mutabakat (paralel agent'larda aşımı önlemek için), soft/hard limit.
5. **Capability registry:** model başına tool/parallel/strict/PDF/vision/context/reasoning/cache/ZDR/region bayrakları; versiyonlu; emeklilik tarihleri.
6. **Rate limit / retry:** provider modelleri farklı (RPM/ITPM, concurrency, RPD); tenant adil kullanım kuyruğu.

Riskler: fiyat tablosu bakımı sürekli iştir (ör. Gemini 4 cache-write ücreti 2027-01-12'de başlıyor [V][S48]); provider fatura mutabakatı aylık yapılmalı.

---

## C. Provider capability matrix

Hücre biçimi: değer + **V[kaynak]** / **U**. "—" = bakılmadı (U). Model'e göre değişen özelliklerde amiral modeller esas.

### C.1 Tool / output / girdi

| Provider | Tool calling | Parallel tools | Strict / structured | Vision | Native PDF |
|---|---|---|---|---|---|
| Anthropic | Evet V[S20] | Evet V[S20] | Evet (strict tool use + structured outputs) V[S20] | Evet V[S38] | Evet V[S20] |
| OpenAI | Evet V[S39] | Evet, kapatılabilir V[S40] | `strict:true` + şema kuralları V[S40] | Evet V[S39] | Evet (50 MB) V[S41] |
| Google Gemini | Evet V[S42] | Evet V[S42] | `validated` modu V[S42]; JSON Schema **alt kümesi**, bazı kısıtlar sessizce atlanır V[S43] | Evet V[S44] | Evet (PDF + Office) V[S44] |
| DeepSeek | Evet V[S45] | U (çoklu `tool_calls` ima ediliyor) | strict **beta**, ayrı base URL V[S46] | yalnız `deepseek-flash` V[S45] | U |
| Azure / Foundry | U (OpenAI ile aynı request yapıları V[S57]) | U | U | U | `input_file` breakpoint'i var V[S57] |
| AWS Bedrock | Evet V[S59] | U | Structured + strict tool; model'e göre limitler V[S59] | U | U |
| NVIDIA NIM | U | U | U | U | U |
| HF Inference Providers | Evet V[S62] | U | U (model bazlı "supported parameters") | U | U |
| Ollama (OpenAI-compat) | Evet; **`tool_choice` yok** V[S63] | U | `response_format`/JSON V[S63] | yalnız base64 V[S63] | dokümanda yok U |
| Generic OpenAI-compatible | **Garanti yok** U — her endpoint için probe gerekir | U | U | U | U |
| OpenRouter | U (model bazlı) | U | JSON Schema, model bazlı U[S65]; `require_parameters` V[S23] | U (model bazlı) | **Her modelde** (native değilse parser; `mistral-ocr` $2/1000 sayfa) V[S64] |

### C.2 Context / stream / embeddings / reasoning

| Provider | Max context (amiral) | Streaming | Embeddings | Reasoning/thinking kontrolü |
|---|---|---|---|---|
| Anthropic | 1M (out 128K): Fable 5.2 / Opus 5.6 / Sonnet 5.6 / Haiku 5.5 V[S38] | Evet V[S20] | yok U | adaptive thinking + `effort` V[S38] |
| OpenAI | 1,05M (out 128K): GPT-6.3 Astra, GPT-6.2 Sol, 6.1 Terra, 6 Luna V[S39] | U | Evet (`/v1/embeddings`) V[S49] | effort none/low…max V[S39] |
| Google | 1M: Gemini 4 Carbon / Neon / Helium V[S44] | U | `gemini-embedding-2`, `-001` V[S47] | U |
| DeepSeek | 1M (out ≤384K): `deepseek-v4-pro`, `deepseek-flash` V[S45] | U (keep-alive'lı stream var V[S51]) | U | thinking / non-thinking V[S45] |
| Azure / Foundry | U | U | Evet V[S52] | U |
| Bedrock | model'e göre (Claude 1M V[S38]) | Evet (ConverseStream) V[S59] | U | U |
| NIM | U | U | U | U |
| HF | model bazlı (`/v1/models` döner) V[S62] | Evet V[S62] | Evet V[S62] | model listesinde reasoning seçenekleri V[S62] |
| Ollama | U (model + donanım) | Evet V[S63] | Evet V[S63] | `reasoning_effort` V[S63] |
| Generic compat | U | U | U | U |
| OpenRouter | model bazlı U | U | Evet U[S65] | U |

### C.3 Caching / batch / rate limit

| Provider | Prompt caching ve faturalama | Batch API | Rate-limit modeli |
|---|---|---|---|
| Anthropic | explicit/auto; write 1,25x (5m) / 2x (1h); read 0,1x, yeni modellerde 0,05x / 0,025x V[S53] | Evet, %50 V[S38] | RPM + ITPM + OTPM, tier + aylık spend cap + ramp limit; cache read ITPM'e sayılmaz V[S54] |
| OpenAI | implicit + explicit; write 1,25x (30m) / 2,5x (12h); read 0,1x / 0,05x V[S55] | Evet, %50, 24h V[S56] | RPM/TPM, tier, project hard spend limit V[S58] |
| Google | implicit (Gemini 4 read %95 indirim); explicit Gemini 4'te yok; **2027-01-12'den itibaren Gemini 4 cache write 1,25x** V[S48] | Evet, %50 V[S50] | RPM/TPM/RPD, **project** bazlı; paid tier'da 10 dk spend cap V[S61] |
| DeepSeek | otomatik cache-hit fiyatı; peak/off-peak V[S45] | U | **concurrency** bazlı (hesap geneli) V[S51] |
| Azure / Foundry | OpenAI benzeri; 5.6+ write ücretli V[S57] | Global Batch V[S52] | U (deployment quota) |
| Bedrock | implicit/explicit, model bazlı; batch'te yok V[S60] | Evet; Converse batch'te tool calling yok V[S66] (indirim oranı U) | U; cache read token quota'ya sayılmaz V[S60] |
| NIM | U | U | trial limitleri yayımlanmıyor U[S67] |
| HF | fiyat listesinde caching fiyatı V[S62] (davranış U) | U | U |
| Ollama | U | dokümanda yok U | self-host kapasitesi U |
| Generic compat | U | U | U |
| OpenRouter | provider cache'leri geçer U[S65] | Evet, ~%50 U[S65] | hesap geneli; key sayısı artırmaz V[S14] |

### C.4 Retention / region

| Provider | Default retention / ZDR | Regional / EU |
|---|---|---|
| Anthropic (1st party) | İçerik default saklanmaz; **Fable 5.x ve Opus 5.6 için 30 gün zorunlu** (ZDR uygunluğu yoksa); Batch/Files ZDR dışı V[S68] | **EU yok**: `inference_geo` yalnız `us`/`global`; workspace geo yalnız `us` V[S69] |
| OpenAI | abuse log ≤30 gün; ZDR **onaya bağlı**; batch/files ZDR dışı V[S49] | EU (`eu.api.openai.com`), uygunluk şartlı, yeni modellerde +%10 V[S70] |
| Google Gemini API | paid: eğitimde kullanılmaz; 55 gün abuse log; garantili ZDR için Vertex öneriliyor V[S71][S72][S73]. **EEA/CH/UK kullanıcılarına sunulan client'lar yalnız paid** V[S71] | Developer API'de region seçimi U (Vertex) |
| DeepSeek | veri **Çin'de** işlenir/saklanır; API girdilerinin eğitim/retention durumu politikadan net değil V[S74] | EU yok U |
| Azure / Foundry | model provider'a gitmez; abuse monitoring; **2027-01-15'ten sonra çıkan modellerde Modified Abuse Monitoring olmayacak** V[S52] | EU Data Zone (işleme AB üyeleri içinde) V[S52]. Claude on Foundry için data zone yalnız US V[S69] |
| Bedrock | mod: `none`/`default`/`aws_review`; provider ile paylaşım yok; Opus 5.6 / Fable `aws_review` (30 gün) ister V[S75] | region / inference profile; Claude regional endpoint V[S38] (EU model listesi U) |
| NIM | self-host'ta veri bizde U; **hosted build.nvidia.com yalnız dev/test**; production için AI Enterprise (≈$4.500/GPU/yıl'dan) V[S76] | self-host U |
| HF | U. Not: routing **OpenRouter tarafından sağlanıyor** V[S62] | U |
| Ollama | self-hosted (lokal) U | bizim sunucumuz |
| Generic compat | operatöre bağlı U | U |
| OpenRouter | default saklamaz; ZDR routing V[S21][S22] | EU yalnız Business/Enterprise V[S17] |

Türkiye notu: hiçbir satırda Türkiye region'ı doğrulanmadı [U]; KVKK yurt dışı aktarım değerlendirmesi ayrı iş. "Veri yurtdışına çıkmasın" isteyen müşteri için tek doğrulanabilir yol self-hosted açık model (Ollama / NIM / vLLM); vLLM bu çalışmada incelenmedi.

**Matrix sonucu / riskler:** "OpenAI-compatible" tek başına capability garantisi değildir (Ollama `tool_choice`, DeepSeek strict beta). Registry'de capability'ler **probe testi** ile doğrulanmalı. Yapılandırma ekranı tenant'a yalnız agent'ın gerektirdiği capability'leri sağlayan modelleri göstermeli. JSON Schema için ortak en dar alt küme (flat, az optional, `additionalProperties:false`) hedeflenmeli ve sonuç her zaman sunucuda Zod ile doğrulanmalı.

---

## D. AI UI / agent↔frontend protokolleri

| Protokol | Neyi standartlaştırır | Olgunluk | Lisans | Proposed vs executed ayrımı |
|---|---|---|---|---|
| AI SDK UI message stream | SSE parça protokolü: text, reasoning, tool input/output, `data-*`, approval request/response, denied | Stabil çekirdek, major'larla değişebilir | Apache-2.0 | **Kısmen var**: `approval-requested` → `approval-responded` → `output-available` / `output-denied` V[S77][S2] |
| AG-UI 1.0 (`@ag-ui/core` 1.0.6) | agent↔UI event protokolü: run/text/tool/state/reasoning/subagent event'leri, interrupt/resume | 1.0; LangGraph, Mastra, AI SDK vb. entegrasyon dizinleri | MIT | **Var (run düzeyi)**: `outcome.type="interrupt"`, `responseSchema`, `expiresAt`, `toolCallId` V[S78] |
| A2UI v1.0 (Google) | agent'ın JSON ile **declarative component** tarif etmesi, component catalog | spec "Current" (2026-06 oluşturuldu, 2026-12 güncellendi); `@a2ui/react` 0.17.2 (0.x) | Apache-2.0 | **Yok** (protokol dokümanında approval/proposed kavramı bulunamadı; `action` = kullanıcı event'i) V[S79] |
| MCP Apps (`ext-apps` 2.2.0) | MCP tool'larının sandboxed iframe UI döndürmesi (`ui://`) | spec 2026-01-26 + draft | Apache-2.0'a geçiş (eski katkılar MIT) | Protokol ayrımı yok; `visibility: model/app`, host consent **MAY** V[S80] |
| MCP-UI (`@mcp-ui/server` 6.1.0, client 7.1.1) | MCP üstünde UI resource SDK'ları | son yayın 2026-02 / 2026-05 | Apache-2.0 | yok (MCP Apps ile aynı sınıf) V sürüm[S1] / U analiz |
| assistant-ui (0.15.45) | protokol değil: React chat bileşenleri + runtime adapter'ları (AI SDK, AG-UI, LangGraph…) | 0.x, çok aktif | MIT; opsiyonel Assistant Cloud | AI SDK approval'ını kart olarak gösterir V[S81] |
| CopilotKit (runtime 1.93.1) | protokol değil: tam agent UI stack (AG-UI + A2UI + HITL) | aktif; ticari "Intelligence" katmanı (threads, memory), license token, default telemetry | MIT | AG-UI interrupt üzerinden V[S82] |

MCP spec (2026-07-28): tool annotation'ları güvenilmeyen kaynaktan **untrusted** sayılmalı; hassas işlemlerde kullanıcı onayı SHOULD. [V][S83] → MCP'den gelen "readOnly" iddiasına göre approval atlanmamalı.

### D.1 Öneri: ne alınır, ne tanımlanır

**Al (Proposed)**
- Transport: AI SDK UI message stream (`data-*` part'ları ile kendi payload'larımız). Adapter sınırı arkasında.
- Chat UI: assistant-ui veya AI SDK `useChat` + kendi bileşenlerimiz (PoC ile seç).

**Kendimiz tanımla** (versiyonlu Zod/JSON Schema; transport'tan bağımsız)
- `UIBlock`: `text | table | chart | form | record_ref | action_preview`. Kapalı component catalog; model HTML/JS üretmez, veriyi tool sonucu verir (sayılar model çıktısından değil backend'den).
- `ProposedAction`: `id, tenant_id, agent_id, tool, args_hash, preview/diff, risk_level, required_permission, status, expires_at, idempotency_key, approved_by, executed_at, result_ref`.
- Status: `proposed → approved | rejected | expired → executing → executed | failed`. **"Executed" yalnız backend executor yazar**; UI bunu model metninden değil kayıttan okur. Onayda permission ve veri sürümü yeniden kontrol edilir.
- Sebep: hiçbir protokol kalıcı, yetkili, denetlenebilir action yaşam döngüsünü tanımlamıyor; protokoller en fazla "bekliyor/yanıtlandı" sinyali taşıyor.

**Ertele:** AG-UI (üçüncü taraf agent/istemci bağlamak gerekirse; kavramlarımızı AG-UI interrupt alanlarıyla uyumlu tut), A2UI (dinamik, cross-platform UI ihtiyacı kanıtlanırsa), MCP Apps (ürünümüzü ChatGPT/Claude gibi host'larda sunmak istersek; iframe sandbox + CSP güvenlik işi).

Riskler: AI SDK stream formatı major'larda değişebilir (kalıcı mesajları kendi şemamızda sakla, AI SDK `UIMessage`'ı DB formatı yapma); kendi catalog'umuz büyüdükçe "mini framework" olur — ilk sürümde 5-6 block ile sınırla.

---

## 5. Açık noktalar / doğrulanamayanlar

1. ~~OpenRouter reselling maddesinin abonelik-içi AI kullanımını kapsayıp kapsamadığı.~~ §5.1 ürüne gömmeyi öngörüyor; açık kalan yalnız kalem kalem yansıtmalı fiyat modelidir (not 16).
2. OpenRouter BYOK'un tenant başına izole edilebilirliği (workspace limiti/sayısı).
3. NIM capability'leri; Azure ve Bedrock'ta parallel tools / vision / context hücreleri.
4. LiteLLM CVE'leri ve 2026-12-18 advisory'leri (birincil GitHub advisory okunmadı).
5. Portkey ve Helicone sahiplik değişiklikleri (ikincil).
6. LangChain üzerinden prompt caching/citations geçişi; Google ADK, TanStack AI değerlendirmesi.
7. Workflow DevKit'in VPS + Postgres üzerinde self-host olgunluğu.
8. Mastra EE dağıtım maddesinin bizim senaryoya etkisi (hukuk).
9. Türkiye: provider'ların ülke kısıtları, KVKK aktarımı.

## 6. Kaynaklar

- S1 https://registry.npmjs.org/ (paket metadata: `ai`, `@langchain/langgraph`, `@openai/agents`, `@mastra/core`, …) ve https://pypi.org/pypi/litellm/json
- S2 https://github.com/vercel/ai (`content/docs/03-agents`, `03-ai-sdk-core`)
- S3 https://github.com/langchain-ai/langgraphjs (README, `libs/checkpoint-postgres`)
- S4 https://github.com/openai/openai-agents-js (`docs/src/content/docs`: models, ai-sdk, human-in-the-loop, tracing, sessions, mcp, running-agents)
- S5 https://github.com/mastra-ai/mastra (`docs/src/content/en`: agents, workflows, models, connections)
- S6 https://docs.langchain.com/oss/javascript/langchain/human-in-the-loop
- S7 https://github.com/vercel/ai/blob/main/content/providers/01-ai-sdk-providers/05-anthropic.mdx
- S8 https://github.com/vercel/ai/blob/main/content/docs/03-ai-sdk-core/45-provider-management.mdx
- S9 https://github.com/vercel/ai/blob/main/packages/ai/CHANGELOG.md
- S10 https://docs.langchain.com/oss/javascript/langgraph/interrupts
- S11 https://github.com/mastra-ai/mastra/blob/main/docs/src/content/en/docs/license.mdx ve /ee/LICENSE
- S12 https://github.com/vercel/ai/blob/main/content/docs/03-agents/10-eve.mdx
- S13 https://openrouter.ai/docs/api/api-reference/api-keys/create-a-new-api-key
- S14 https://openrouter.ai/docs/api/reference/limits
- S15 https://openrouter.ai/docs/guides/features/guardrails
- S16 https://openrouter.ai/docs/faq
- S17 https://openrouter.ai/pricing
- S18 https://openrouter.ai/docs/guides/overview/auth/byok
- S19 https://openrouter.ai/terms
- S20 https://platform.claude.com/docs/en/build-with-claude/overview
- S21 https://openrouter.ai/docs/guides/privacy/data-collection
- S22 https://openrouter.ai/docs/guides/features/zdr
- S23 https://openrouter.ai/docs/guides/routing/provider-selection
- S24 https://openrouter.ai/docs/guides/overview/auth/oauth
- S25 https://docs.litellm.ai/docs/proxy/virtual_keys
- S26 https://github.com/BerriAI/litellm (LICENSE; `litellm/proxy` içindeki enterprise kontrolleri)
- S27 https://github.com/Portkey-AI/gateway
- S28 https://thenewstack.io/palo-alto-portkey-ai-gateway/ ; https://www.globenewswire.com/news-release/2026/03/24/3261574/0/en/Portkey-s-Gateway-is-Now-Fully-Open-Source-Processing-over-1-Trillion-Tokens-Every-Day.html
- S29 https://github.com/maximhq/bifrost
- S30 https://vercel.com/docs/ai-gateway/pricing
- S31 https://developers.cloudflare.com/ai-gateway/reference/pricing/
- S32 https://developers.cloudflare.com/ai-gateway/features/spend-limits/ ; https://developers.cloudflare.com/ai-gateway/features/unified-billing/
- S33 https://github.com/Helicone/ai-gateway
- S34 https://helicone.ai/blog/joining-mintlify ; https://www.mintlify.com/blog/mintlify-acquires-helicone
- S35 https://docs.litellm.ai/blog/tags/security
- S36 https://securitylabs.datadoghq.com/articles/litellm-compromised-pypi-teampcp-supply-chain-campaign/
- S37 https://docs.litellm.ai/blog/cve-2026-42208-litellm-proxy-sql-injection ; https://labs.cloudsecurityalliance.org/research/csa-research-note-litellm-december-advisories-admin-takeover/
- S38 https://platform.claude.com/docs/en/models/overview
- S39 https://developers.openai.com/api/docs/models
- S40 https://developers.openai.com/api/docs/guides/function-calling
- S41 https://developers.openai.com/api/docs/guides/file-inputs
- S42 https://aistudio.google.com/docs/function-calling
- S43 https://aistudio.google.com/docs/structured-output
- S44 https://aistudio.google.com/docs/models
- S45 https://api-docs.deepseek.com/quick_start/pricing
- S46 https://api-docs.deepseek.com/guides/tool_calls
- S47 https://aistudio.google.com/docs/embeddings
- S48 https://aistudio.google.com/docs/caching
- S49 https://developers.openai.com/api/docs/guides/your-data
- S50 https://aistudio.google.com/docs/batch-api
- S51 https://api-docs.deepseek.com/quick_start/rate_limit
- S52 https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy
- S53 https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- S54 https://platform.claude.com/docs/en/api/rate-limits
- S55 https://developers.openai.com/api/docs/guides/prompt-caching
- S56 https://developers.openai.com/api/docs/guides/batch
- S57 https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/prompt-caching
- S58 https://developers.openai.com/api/docs/guides/rate-limits
- S59 https://docs.aws.amazon.com/bedrock/latest/userguide/structured-output.html
- S60 https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
- S61 https://aistudio.google.com/docs/rate-limits
- S62 https://huggingface.co/docs/inference-providers/index ; /pricing
- S63 https://docs.ollama.com/api/openai-compatibility
- S64 https://openrouter.ai/docs/guides/overview/multimodal/pdfs
- S65 https://openrouter.ai/docs/llms.txt (arama özeti; sayfalar ayrı ayrı okunmadı)
- S66 https://docs.aws.amazon.com/bedrock/latest/userguide/batch-inference.html
- S67 https://forums.developer.nvidia.com/t/nvidia-nim-faq/300317
- S68 https://platform.claude.com/docs/en/manage-claude/api-and-data-retention
- S69 https://platform.claude.com/docs/en/manage-claude/data-residency
- S70 https://developers.openai.com/api/docs/guides/data-residency
- S71 https://aistudio.google.com/docs/terms
- S72 https://aistudio.google.com/docs/usage-policies
- S73 https://aistudio.google.com/docs/zdr
- S74 https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html
- S75 https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html
- S76 https://docs.api.nvidia.com/nim/docs/product
- S77 https://github.com/vercel/ai/blob/main/content/docs/04-ai-sdk-ui/50-stream-protocol.mdx
- S78 https://github.com/ag-ui-protocol/ag-ui (`docs/concepts/interrupts.mdx`)
- S79 https://github.com/google/A2UI (README, `specification/v1_0/docs/a2ui_protocol.md`)
- S80 https://github.com/modelcontextprotocol/ext-apps (`specification/2026-01-26/apps.mdx`)
- S81 https://github.com/assistant-ui/assistant-ui (README, `recipes/tool-approval.mdx`)
- S82 https://github.com/CopilotKit/CopilotKit (README, `packages/`)
- S83 https://modelcontextprotocol.io/specification/2026-07-28/server/tools
