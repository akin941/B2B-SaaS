# 15 — Build vs Adopt: in-house bileşenlerin dürüst incelemesi

- Tarih: 2026-12-22. Durum: tüm öneriler **Proposed**. Kod yazılmadı, hiçbir şey kurulmadı/çalıştırılmadı; yalnız registry metadata, doküman, LICENSE ve public repo okundu (geçici klonlar silindi).
- `[V]` = VERIFIED (bugün birincil kaynaktan okundu; davranışın **test edildiği** anlamına gelmez). `[V2]` = bugün ikincil kaynaktan (arama özeti/üçüncü taraf) görüldü. `[U]` = UNVERIFIED. `[Y]` = bu notun mühendislik yargısı/tahmini. `[N02]` vb. = önceki araştırma notu (yeniden doğrulanmadı).
- Sürüm/lisans/tarih değerleri, aksi belirtilmedikçe `https://registry.npmjs.org/<paket>` [V]. "stable/12ay" = son 12 ayda yayımlanan prerelease olmayan sürüm sayısı. npm "maintainer" sayısı bus factor değildir.
- Lisans yorumları hukuki görüş değildir. LOC tahminleri ölçüm değil, `[Y]`.

Verdict sözlüğü: **ADOPT** (olduğu gibi) · **WRAP** (kendi dar port'umuzun arkasında) · **BUILD THIN** (benimsenen primitive'lerin üstünde ince katman) · **BUILD** (ürüne özgü) · **BUY** · **DEFER**.

---

## 1. Agent loop (`AgentRuntime`)

| Aday | Sürüm / lisans / sinyal | Loop'tan bize ne kalır |
|---|---|---|
| Vercel AI SDK `ai` | 7.1.17 (2026-12-21), Apache-2.0; 7.0.0 = 2026-06-25, 6.0.0 = 2025-12-22 (yılda ~2 major); Node >= 22 [V] | Döngü yazılmaz. Kalan: kalıcılık, policy, onay kaydı, bütçe, resume |
| `@openrouter/agent` | 1.3.2, Apache-2.0, README "Beta", `@openrouter/sdk` zorunlu bağımlılık [V] | Döngü hazır, ama OpenRouter'a kilitli. Aynı ek işler kalır |
| `@openai/agents` | 0.25.0, MIT, 0.x; son 12 ay commit'lerinin ~%75'i tek kişi [V] | Döngü + `RunState` serileştirme ile onayda dur/devam hazır. OpenAI dışı modeller için AI SDK adapter'ı **beta** [V] |
| Mastra `@mastra/core` | 1.91.0, Apache-2.0 + `ee/` dizinleri ticari; 31 doğrudan bağımlılık, `posthog-node` dahil; birden çok AI SDK major'ı birlikte taşınıyor [V] | En çok hazır parça, en büyük framework yüzeyi |
| LangGraph JS | 1.8.1, MIT; `checkpoint-postgres` 1.2.0 [V] | Graph + checkpoint hazır. Resume'da node baştan koşar; `interrupt` öncesi side effect idempotent olmalı [V] |

**AI SDK 7'nin verdikleri** [V, `vercel/ai@382a415` `content/docs`]:
- Loop control: `stopWhen` (`isStepCount`, `hasToolCall`, `isLoopFinished`), `prepareStep`, `stoppedBy`; `ToolLoopAgent` varsayılan sınırı 20 adım.
- Human-in-the-loop: `toolApproval` / policy fonksiyonu; `experimental_toolApprovalSecret` ile HMAC imza (tool adı + call id + input'a bağlı). Secret yoksa ve mesaj geçmişi client'tan geliyorsa onay **atlatılabilir** (dokümanın kendi uyarısı). Özellik `experimental_`.
- Persistence hook'ları: `prepareStep`, `onStepEnd`, `onToolExecutionEnd`, `onEnd`. **Tuzak:** `onStepStart`/`onStepEnd` içinde atılan hata sessizce yutulur; checkpoint zorunluysa `prepareStep` içinde kaydedilmeli (await edilir, hata run'ı durdurur). [V, `tool-approvals.mdx` "Persistence and Crash Recovery"]
- MCP client (`@ai-sdk/mcp` 2.0.121): HTTP/stdio, resources, prompts, elicitation, OAuth resource binding.
- Durability: çekirdek loop process içinde. `WorkflowAgent` (`@ai-sdk/workflow` 2.0.139) Workflow DevKit ister (bkz. §2). `HarnessAgent` (Claude Code/Codex gibi runtime'ları saran) yeni ve bizim kapsamımız değil.

OpenAI Agents SDK uyarısı: server runtime'da **tracing varsayılan açık ve OpenAI'a gider** (`OPENAI_AGENTS_DISABLE_TRACING=1`). [V] https://openai.github.io/openai-agents-js/guides/tracing/ — tenant verisi için kabul edilemez bir varsayılan.

**Verdict: WRAP — Vercel AI SDK 7 tool loop, `AgentRuntime` arkasında.** İlk taslaktaki "döngü bizimdir" (D-040) daraltılmalı: model çağrısı ↔ tool çağrısı döngüsü, streaming, stop condition, MCP client **yazılmaz**. Bizim kalan: her tool `execute`'unu saran executor (authz + taint + onay + journal), `prepareStep`'te checkpoint, bütçe stop condition'ı, sunucuda tutulan mesaj geçmişi ve onay kaydı. `[Y]` ~400–800 LOC + test.
- Lisans: proprietary SaaS ve on-prem'e uygun. Library, ek servis yok.
- Lock-in/çıkış: mesaj formatını **kendi şemamızda** (versiyonlu) sakla; `ModelMessage`/`UIMessage` dönüşümü adapter'da. Çıkış = adapter + loop yeniden yazımı.
- Risk: hızlı major temposu, `experimental_` API'ler, tek şirket (Vercel). Vercel AI Gateway'e varsayılan string model ID'leri kullanılmamalı; provider instance açıkça verilmeli [Y].
- PoC-1 kapısı: crash-after-tool, onay forgery, iptal, prompt cache davranışı.

## 2. Durable agent runs / step journal

| Aday | Durum | Karar |
|---|---|---|
| DBOS Transact TS 5.9.0, MIT, library + Postgres | Conductor/Console **proprietary**, production lisans anahtarı ister; self-hosted Conductor anahtarı açılışta `cloud.dbos.dev`'de doğrular, erişemezse kapanır; air-gap için satışa başvurulur [V, `dbos-inc/dbos-docs` 2026-12-21] | Library on-prem'e uygun; çok node'lu otomatik recovery ve UI Conductor'da. Recovery aynı application version ile sınırlı [N04] — on-prem upgrade'de dikkat |
| Workflow DevKit `workflow` 5.13.2 + `@workflow/world-postgres` 5.9.0, Apache-2.0 | README: "**reference implementation**", **authentication yok**, production için klonlayıp uyarlayın [V]; `graphile-worker`, `drizzle-orm` getirir; compiler transform ister | Reddet (ikinci kuyruk, ikinci ORM, korumasız route) |
| Inngest (server SSPL), Restate (server BSL 1.1) | [N04] | Lisans + ek servis: reddet |
| Temporal (MIT), Hatchet (MIT) | Ek servis [N04] | DEFER; çok node'lu uzun workflow ihtiyacı ölçülürse Temporal |
| Absurd 0.5.1, OpenWorkflow 0.12.0 (tek maintainer), pg-workflows 0.19.0 (tek maintainer) | pre-1.0 [V] | Benimseme; Absurd tasarım referansı |

**"Kendi journal'ımız" aslında ne?** Kritik gözlem [Y]: agent run'ın durumu **kod değil veri** (mesaj listesi + bekleyen tool call'lar). Genel amaçlı workflow engine'lerin zor kısmı olan deterministic replay ve workflow versioning **gerekmez**; resume = mesajları yükle, sonucu olmayan tool call'ı uzlaştır, loop'u tekrar çağır.

| İş | Kim yapar |
|---|---|
| Claim, retry, backoff, DLQ, heartbeat, cron, iş iptali | pg-boss (hazır) |
| Lease/fencing | `agent_run.lease_epoch`; her yazma `WHERE lease_epoch = $n` (bizim, küçük) |
| Idempotency | `tool_execution` üzerinde unique key; niyet → çağrı → sonuç (bizim) |
| "Side effect oldu mu bilinmiyor" | `unknown` durumu + action bazında reconcile — **hiçbir library çözmez** |
| Onayda günlerce bekleme | Run `waiting_approval` durumuna yazılır, job biter; onay yeni job atar |
| Replay | Gerekmez (mesaj log'u) |

Tablolar: `agent_run`, `agent_message`, `tool_execution`, `approval`. `[Y]` ~500–1000 LOC; asıl maliyet fault-injection testleri (kod kadar veya daha fazla). DBOS step memoization ve tek node recovery'yi kaldırır; idempotency, `unknown`, onay/audit ve policy bizde kalır, üstüne ikinci bir iş yürütme modeli eklenir. Yani library işin çoğunu **kaldırmıyor**.

**Verdict: BUILD THIN** (pg-boss + 4 tablo, `AgentRunExecutor` arkasında). Kapsam disiplini: genel workflow engine'e (dallanma DSL'i, timer, fan-out, child workflow) dönüşürse **dur ve DBOS/Temporal'a geç**. PoC-8'de DBOS aynı testlerle yarışmalı. Risk: ince görünen kodda eşzamanlılık hatası.

## 3. Model gateway

| Aday | Durum |
|---|---|
| AI SDK `customProvider`, `createProviderRegistry`, `wrapLanguageModel` middleware [V] | Adapter, alias, model kısıtlama, logging/guardrail kancası hazır. Library |
| OpenRouter (hosted) | Yalnız bir provider. Resale/koşul konusu yazılı teyit bekliyor [N02]; enterprise ToS'ta "rent/resell/third-party access" yasağı ile End Customer'a sunma izni birlikte geçiyor [V2] https://openrouter.ai/terms-of-service-enterprise |
| LiteLLM | MIT + `enterprise/` [V LICENSE]; Python + Postgres [N02]; 2026'da KEV'e giren RCE/SQLi'ler ve Mart/Ekim'de ele geçirilmiş yayınlar [V2] https://labs.cloudsecurityalliance.org/research/csa-research-note-litellm-cve-2026-42271-ai-gateway-exploita/ |
| Bifrost | Apache-2.0 [V LICENSE]; Go; CVE-2026-90898 kimliksiz RCE (yönetim API'si varsayılan auth'suz) [V2] https://thehackernews.com/2026/09/critical-bifrost-ai-gateway-flaw-lets.html |
| Portkey gateway | MIT [V]; npm 1.15.2 = 2026-01-12, 12 ayda 3 sürüm; 2.0 pre-release [V]; Palo Alto Networks satın aldı (2026-05) [V2] https://www.paloaltonetworks.com/blog/2026/securing-and-governing-ai-agents/ |
| Katalog verisi: models.dev (`/api.json`, MIT, bugün 330 provider) [V]; LiteLLM `model_prices_and_context_window.json` (MIT kapsamında, 7686 kayıt) [V] | Topluluk verisi; doğruluk garantisi yok [Y] |

**Verdict:**
- Provider adapter + registry: **WRAP** (AI SDK, `ModelPort` arkasında).
- Routing/fallback: **BUILD THIN** (sıralı fallback + hata sınıflandırması + capability filtresi; `[Y]` ~150–300 LOC). Retry tek katmanda (SDK `maxRetries` ile çarpışmasın).
- Capability/price catalogue: **ADOPT veri olarak** — models.dev snapshot'ı build'e vendor et (runtime'da çekme; on-prem), diff'i PR ile incele. Faturalama fiyatı **bizim** versiyonlu tablomuzdur.
- Key vault (platform + BYOK), usage ledger, budget reservation: **BUILD** — tenant izolasyonu ve faturalama doğruluğu ürünün kendisi; hiçbir gateway'in verisi billing-grade kayıt yerine geçmez.
- Ayrı gateway servisi: **DEFER** (ek servis, tüm anahtarları tutan saldırı yüzeyi). Müşteri isterse OpenAI-compatible base URL ile kendi gateway'ini bağlar.

## 4. AI veri erişimi için typed query layer

| Seçenek | Güvenlik özelliği | Bizim kod | Sorun |
|---|---|---|---|
| **ZenStack v3** `@zenstackhq/orm` + `plugin-policy` 3.10.5, MIT | Policy, Kysely AST'ye filtre olarak enjekte edilir; `$qb`, join ve subquery'ler de filtrelenir; **raw `$queryRaw`/`sql` tag filtrelenmez** [V] https://zenstack.dev/docs/orm/access-control/query . `createQuerySchemaFactory` model bazında query argümanlarının Zod şemasını üretir [V kaynak] — yani **hazır bir "query AST"** | En az | v3 yeni (paket 2025-10); commit'lerin ~%70'i tek kişi [V]; şema kaynağı ZModel olur; migration Prisma Migrate üzerinden (`cli` → `prisma ^6`) [V]; RLS/`SET LOCAL`/pgvector uyumu [U]; `orm` kendi API'sini getirir, "Kysely + SQL migration" kararını (D-029) değiştirir |
| Kendi küçük AST → Kysely | Yalnız ifade edilebilen sorgu çalışır; default-deny doğal | Orta: `[Y]` ~800–1500 LOC (filter, sort, limit, ilan edilmiş relation, sınırlı aggregate) | Kapsam büyüme baskısı |
| Validated read-only SQL (`libpg-query` 18.3.0 / `pgsql-parser` / `pgsql-ast-parser` 12.0.2 — hepsi tek maintainer) + kısıtlı rol + RLS + `statement_timeout` | İfade gücü en yüksek; güvenlik allow-list'in eksiksizliğine bağlı (fonksiyonlar, CTE, lateral, cast…) | Parser hazır, **denylist/allowlist ve record-level scope bizde**; scope'un tamamı RLS'e yazılmalı | Saldırı yüzeyi büyük; `pgsql-ast-parser` Postgres'in gerçek parser'ı değil (12 ayda 1 sürüm) |
| PostgREST (MIT), PostGraphile 5.3.0 (MIT, tek maintainer), Hasura (repo Apache-2.0), Cube (Apache-2.0/MIT) [V LICENSE/registry] | DB/servis tabanlı | Az ama ikinci yetki modeli | PostgREST/Hasura/Cube ek servis; domain action/policy'mizi bypass eder. Cube yalnız ileride analitik için (DEFER) |

**Verdict: BUILD THIN** (küçük AST → Kysely; predicate'ler §5'teki aynı kaynaktan; kısıtlı DB rolü, RLS, timeout, satır limiti). AI'a ham SQL V1'de yok.
Dürüst not: satır başına en çok güvenliği **kâğıt üzerinde ZenStack** veriyor. Bugün benimsememe gerekçesi genç major + bus factor + data-access ve authz kararlarını birlikte kilitlemesi. **PoC-2'ye zorunlu rakip olarak ekle**; geçerse (cross-tenant sızıntı paketi, aggregate/groupBy, relation filter ile dolaylı sızıntı, denied field'a göre filtreleme, `SET LOCAL` transaction, pgvector) D-029 yeniden açılsın.
Risk (BUILD THIN): AST'nin sessizce query language'e dönüşmesi — desteklenen operatör listesi kapalı tutulmalı.

## 5. Authorization policy engine

| Aday | SQL predicate? | Açıklama? | Not |
|---|---|---|---|
| **CASL** `@casl/ability` 7.1.4, MIT | `rulesToAST`/`rulesToCondition` → koşul ağacı [V `stalniy/casl@6686595`]; Prisma adapter var, Kysely çevirisi **bizim** | Kısmen: `relevantRuleFor` + `because()` reason [V] | Library; fiilen tek geliştirici [V] |
| Cerbos | `PlanResources` AST [N05]; server ayrı servis (Go). **Embedded (WASM) PDP, Cerbos Hub'a bağlı** [V2] https://docs.cerbos.dev/cerbos-hub/decision-points-embedded | Decision metadata [U] | Apache-2.0; on-prem'de ek servis |
| ZenStack policies | Evet, otomatik [V] | Sınırlı (`RejectedByPolicyReason`) [V] | §4'teki koşullar |
| Better Auth organization + access control (dynamic roles) [V doküman] | Hayır (yalnız permission check) | Hayır | Üyelik/rol saklar; data scope bilmez |
| `accesscontrol` 3.1.7 | Hayır | Hayır | Gerek yok |
| OpenFGA/SpiceDB | ListObjects limitli [N05] | | DEFER (teyit) |

**Verdict: WRAP CASL** (`AuthorizationService` port'u). Bize kalan: DB'deki rol atamalarından ability üretimi, organizasyon ağacı scope'unun unit-id listesine açılması, `rulesToAST` → Kysely çevirici (`[Y]` ~150–300 LOC), "neden erişebiliyor" çıktısı (rol ataması zinciri — ürün özelliği). Hiçbir aday org-tree scope + açıklamayı kutudan vermiyor.
- Risk: tek maintainer; MIT ve küçük olduğu için fork edilebilir. Koşul operatörleri kapalı bir alt kümeyle sınırlanmalı ki tek kayıt kontrolü ile SQL filtresi ayrışmasın (property test).

## 6. Tek action/query registry → REST/OpenAPI, typed client, AI tools, MCP

| Aday | Durum [V] |
|---|---|
| oRPC 1.17.4, MIT | OpenAPI + RPC + `@orpc/ai-sdk`; MCP entegrasyonu `@orpc/mcp` **yalnız 2.0.0-beta**; commit'lerin ~%80'i tek kişi; 2.0 beta geçişi sürüyor |
| tRPC 11.37.2 + `trpc-to-openapi` 3.8.0 (tek maintainer) | OpenAPI ikinci sınıf |
| ts-rest 3.52.1 | 2025-03'ten beri stable sürüm yok — reddet |
| Hono 5.0.5 (2026-12-22; yeni major hattı) / Hono RPC | Stack Fastify; kazanç yok |
| Fastify 5.12.10 + `fastify-type-provider-zod` 7.0.0 + `@fastify/swagger` 9.10.0 + Zod 4.6.7 | Olgun parçalar |
| MCP `@modelcontextprotocol/server` 2.6.0, Apache-2.0 | `inputSchema` herhangi bir Standard Schema (Zod dahil) [V `typescript-sdk/docs`] |
| Client: `openapi-typescript` 7.13.0 + `openapi-fetch` 0.17.0; `@hey-api/openapi-ts` 0.99.0 (0.x) | Hazır |

Zod → JSON Schema için ayrı `zod-to-json-schema` gerekmez (Zod 4 yerleşik; AI SDK ve MCP Zod'u doğrudan alır).

**Verdict: BUILD THIN.** Bizim: `defineAction({ id, input, output, class: READ|SEARCH|WRITE|DESTRUCTIVE, permission, handler })` + 4 küçük adapter (Fastify route, AI SDK `tool()`, MCP `registerTool`, OpenAPI metadata). `[Y]` ~300–600 LOC. Kendi RPC protokolü, serializer, client üreteci, schema converter **yazılmaz**. oRPC 2.0 GA olursa ve ikinci maintainer görünürse yeniden değerlendir. Her action dışa açılmaz: MCP/AI exposure açık opt-in.

## 7. Authentication

- **Better Auth** 1.7.31 (1.8 beta), MIT; `@better-auth/sso`, `scim`, `oauth-provider` aynı sürüm hattında [V]. Organization, dynamic access control, api-key plugin'leri var [V]. **Vercel'e katıldı (2026-07-07)**, MIT devam [V] https://better-auth.com/blog/better-auth-joins-vercel . Güvenlik yayınları sık: Haziran 2026 advisory'leri ve 3 Kasım 2026'da 12 düzeltme [V blog listesi]; 1.7 hesap şeması değişikliği upgrade kırdı [V blog listesi]. `agent-auth` 0.6.2 olgun değil.
- SSO/SAML ve SCIM paketleri mevcut; **production-ready olduğu kanıtlanmadı** (gerçek IdP'lerle test yok) — PoC-10.
- Keycloak (Apache-2.0): ayrı JVM servisi; LDAP/AD federation zorunlu olursa [N05].

**Verdict: WRAP Better Auth** (`IdentityProvider` port'u). Makine kimliği: api-key / oauth-provider + kendi service identity tablomuz. Authorization kaynağı yapılmaz. Lisans SaaS+on-prem uygun; library. Risk: güvenlik yaması temposu → on-prem müşterilere yama yayınlama süreci şart; sahiplik değişimi. Parola/oturum/SAML **asla kendimiz yazmayız**.

## 8. OAuth client ve token lifecycle

- `openid-client` 6.9.1 / `oauth4webapi` 3.8.9, MIT, tek (tanınmış) maintainer [V]. `arctic` 3.7.0: 2025-05'ten beri sürüm yok [V] — kullanma.
- Better Auth generic OAuth/account linking: kullanıcı login/hesabı merkezli; organizasyon düzeyi connection, reauth durumu, sync sağlığı için uygun değil [Y].
- Nango 0.72.10 **Elastic-2.0** [V]; self-host'ta gerekli özellikler Enterprise [N09]. Pipedream Connect / Composio: hosted, on-prem yok [N09].

**Verdict: WRAP `openid-client`** (protokol) + **BUILD THIN** connection kaydı: şifreli token, refresh lock (`SELECT … FOR UPDATE`/advisory lock), revoke, reauth durumu (`[Y]` ~400–700 LOC; provider quirk'leri connector başına). **BUY: DEFER** — connector sayısı ~10'u geçerse ve yalnız SaaS için yeniden bak; iki token altyapısı maliyetini hesaba kat.

## 9. Transactional outbox ve domain events

pg-boss 12.43.0 (MIT) [V README/docs]: `send/insert` kendi transaction'ımızda (`db` opsiyonu), **hazır Kysely adapter'ı**; `publish/subscribe` fan-out; `flow()` bağımlı job'lar; `singletonKey`/`upsert`; transactional worker (job completion aynı tx'te). Yani outbox'ın kendisi hazır: iş verisi + job aynı commit.
- `pg-transactional-outbox` 0.7.0 (tek maintainer), `pg-logical-replication` 2.7.0 / Debezium: ek karmaşıklık, gerek yok.
- Sınırlar: tamamlanan job silinir (event history değil) [N04]; `publish()` kısmi hata semantiği tx içinde hata olarak ele alınmalı [V `pubsub.md`].

**Verdict: ADOPT pg-boss — ayrı outbox tablosu/relay yazma.** Bizim yalnız: tipli event zarfı, consumer idempotency (inbox unique key), event history gerekiyorsa tek `domain_event` tablosu. İlk taslaktaki "transactional outbox" (D-011) bir **pattern** olarak kalır, bileşen olarak kalkar. Risk: pg-boss bus factor (tek maintainer) ve Pro ürününe doğru ağırlık kayması; `JobQueue` port'u ile sınırla (Graphile Worker yedek).

## 10. Configuration / pack engine

- Doğrulama: Zod 4 (kod içi) / **Ajv** 8.20.0 (pack dosyalarındaki JSON Schema), MIT.
- Diff/patch: `rfc6902` 6.0.0, `jsondiffpatch` 0.7.7, `fast-json-patch` 3.2.0, `node-diff3` 4.0.0 (metin) — hepsi MIT, çoğu tek maintainer [V]. **ID-anahtarlı semantik three-way merge** yapan olgun genel library bulunamadı [U — kapsamlı tarama yapılmadı].
- Flags: `@openfeature/server-sdk` 1.23.0 (Apache-2.0) yalnız arayüz; Flagsmith (BSD-3 [V], ek servis), Unleash (ana repo v8 ile AGPLv3 [V2] https://www.getunleash.io/blog/unleash-moving-to-agplv3; LICENSE bugün AGPL-3.0 [V]).

**Verdict:** validation **ADOPT**; pack apply/dry-run/upgrade/rollback **BUILD** (ürüne özgü: stable ID, tenant override korunur, izin genişletmez, veri silmez) — ama küçük: pack = stable ID'li kayıt kümesi, üç yönlü karşılaştırma kayıt/alan bazında basit fonksiyon (`[Y]` ~500–900 LOC), genel JSON merge motoru **yazma**. Feature-flag servisi: **DEFER**; entitlement = kendi tablomuz.

## 11. Metering, entitlements, billing

| Aday | On-prem gömme |
|---|---|
| OpenMeter, Apache-2.0 [V]; Kong satın aldı (2025-09) [V2]; çalışması için **Kafka + ClickHouse + PostgreSQL** [V README/compose] | Teknik olarak olur, operasyonel olarak hayır |
| Lago, **AGPL-3.0** [V] | Ürüne gömme |
| Stripe meters | Yalnız SaaS (hosted). Türkiye'de tüzel kişi için Stripe hesabı erişilebilirliği **[U] — önce bunu doğrula** |
| Polar (repo Apache-2.0 [V], hosted odaklı), Autumn (`autumn-js` MIT [V]; sunucu lisansı [U]) | SaaS odaklı |

**Verdict:** append-only usage ledger + entitlements + budget: **BUILD THIN** (tek Postgres; §3 ledger'ı ile aynı tablo). Ödeme/fatura kesme: **BUY, DEFER** (M4; e-Fatura entegratörü ve yerel ödeme sağlayıcısı ayrıca). OpenMeter: DEFER (ölçek tetikleyicisi). On-prem'de billing yok, lisans dosyası + entitlement var.

## 12. Audit log

- `pgaudit` (PostgreSQL License) [V]: statement/session audit; iş anlamı, aktör-ajan zinciri, alan maskeleme vermez.
- Trigger tabanlı (`supabase/supa_audit`, Apache-2.0 [V LICENSE]; bakım durumu [U]): her yazmayı yakalar ama maskeleme, "kim adına", action id için session değişkeni ve alan politikası yine bizde.
- Uygulama düzeyi: action registry tek yazma yolu olduğundan before/after + maskeleme doğal yerinde.

**Verdict: BUILD THIN** (registry wrapper aynı tx'te `audit_event` yazar; alan hassasiyet etiketi; app rolüne UPDATE/DELETE yok). Library gerekmez. Risk: registry dışı yazma audit'siz kalır — CI kuralı; savunma derinliği için kritik tablolarda basit trigger opsiyonel. `pgaudit`: müşteri talebine bağlı DEFER.

## 13. AI evaluation harness

- Vitest (MIT) temel [N07]. `vitest-evals` 0.19.0, Apache-2.0 (Sentry), harness + judge soyutlaması; pre-1.0, npm'de tek maintainer [V]. `autoevals` 0.6.2 MIT [V]. `promptfoo` 0.128.0 MIT, **OpenAI'a ait** [V README]. `evalite` 2025-11'den beri sürümsüz [V].

**Verdict: ADOPT Vitest + BUILD THIN** (iki tenant'lı seed, state ve tool-call assertion'ları — zaten ürünün kendisi). `vitest-evals`/`autoevals`: yalnız LLM-judge ihtiyacı doğunca (**DEFER**); güvenlik kapıları judge'a değil deterministik assertion'a dayanır.

## 14. AI UI protocol ve component'ler

- AI SDK UI stream protocol + message parts; `@ai-sdk/react` 4.0.213 (Apache-2.0) [V].
- `@assistant-ui/react` 0.15.45, MIT, 0.x, tek şirket [V]. `@ag-ui/core` 1.0.6 MIT [V]. `@json-render/core` 0.24.0, `@a2ui/web_core` 0.19.0 (Apache-2.0, 0.x) [V]. CopilotKit 1.93.1 MIT (2.0 rc).

**Verdict:** transport + chat state: **WRAP** (AI SDK stream). Chat primitives: **DEFER/opsiyonel** assistant-ui (kopyalanabilir shadcn bileşenleri de yeter [Y]). `UIBlock` katalog (kapalı küme, Zod) ve `ProposedAction` yaşam döngüsü: **BUILD THIN** — güvenlik sınırı; "executed" yalnız backend yazar. AG-UI/A2UI/json-render: **DEFER**. Model üretimi serbest UI yok.

## 15. Secrets ve encryption

- **AWS Encryption SDK for JavaScript** (`@aws-crypto/client-node` 5.0.2, Apache-2.0) — **Raw AES keyring** paketi KMS'siz kullanım için var [V README]; KMS'siz/offline davranış ve bağımlılık ağırlığı [U].
- Node `crypto` AES-256-GCM; libsodium binding'leri (`sodium-native` 5.2.2 tek maintainer). OpenBao (**MPL-2.0** [V], ek servis), Infisical (MIT + `ee/` [V], ek servis), SOPS (deploy sırları için).

**Verdict: WRAP** AWS Encryption SDK (raw keyring; ileride SaaS'ta KMS keyring) — ciphertext formatı, data key üretimi, nonce yönetimini elle tasarlamaktan kaçınır. Bizim: `SecretVault` port'u, tenant başına sarılı KEK tablosu, rotation job'ı, tenant silmede anahtar imhası, anahtar yoksa başlamayı reddet (`[Y]` ~200–400 LOC). PoC ile ağırlık sorun çıkarsa: Node `crypto` GCM envelope (kabul edilebilir yedek). OpenBao/Infisical: **DEFER**.

## 16. Diğerleri

| Alan | Verdict |
|---|---|
| Notifications | **ADOPT** `nodemailer` (MIT-0) + in-app tablo + pg-boss. Novu vb. ek servis: DEFER |
| File upload | **ADOPT** S3 presigned/multipart; büyük/kesintili yükleme gerekirse `@tus/server` 2.4.7 + Uppy 6 (MIT) — DEFER |
| Search | **ADOPT** Postgres FTS + `pg_trgm`. Meilisearch (MIT + BUSL-1.1 EE bölümleri), Typesense (server **GPL-3.0**) [V LICENSE]: DEFER |
| i18n | **ADOPT** `i18next` 27 + `i18next-icu` (MIT); alternatif Lingui |
| PDF (teklif/fatura) | **ADOPT** `pdfmake` 0.3.16 (MIT) veya `@react-pdf/renderer` 4.9.2 (MIT, tek maintainer); Türkçe glyph içeren font gömülür. `pdf-lib` 2021'den beri sürümsüz. e-Fatura görseli entegratör/XSLT yolundan [U] |

---

## (a) Özet tablo

| # | Bileşen | Verdict | Benimsenen | Bizde kalan | Yeni servis? |
|---|---|---|---|---|---|
| 1 | Agent loop | **WRAP** | AI SDK 7, `@ai-sdk/mcp` | tool executor, checkpoint, onay kaydı | Hayır |
| 2 | Durable run journal | **BUILD THIN** | pg-boss | 4 tablo, fencing, idempotency | Hayır |
| 3a | Provider adapter/registry | **WRAP** | AI SDK | capability filtresi, fallback (thin) | Hayır |
| 3b | Katalog verisi | **ADOPT** | models.dev snapshot | faturalama fiyat tablosu | Hayır |
| 3c | Key vault, ledger, budget | **BUILD** | — | tamamı | Hayır |
| 4 | Typed AI query | **BUILD THIN** (ZenStack PoC'de rakip) | Kysely | küçük AST + predicate | Hayır |
| 5 | Authorization | **WRAP** | CASL | scope ağacı, Kysely çevirici, "neden" | Hayır |
| 6 | Action registry | **BUILD THIN** | Fastify, Zod, swagger, MCP v2, AI SDK tool | `defineAction` + adapter'lar | Hayır |
| 7 | Authentication | **WRAP** | Better Auth | service identity, port | Hayır |
| 8 | OAuth/token | **WRAP** + thin | openid-client | connection lifecycle | Hayır |
| 9 | Outbox/events | **ADOPT** | pg-boss | event zarfı, inbox | Hayır |
| 10 | Config/pack | **BUILD** (validation ADOPT) | Zod, Ajv | pack apply/upgrade | Hayır |
| 11 | Metering/entitlement | **BUILD THIN**; ödeme **BUY/DEFER** | — | ledger, entitlement | Hayır |
| 12 | Audit | **BUILD THIN** | (pgaudit opsiyonel) | audit_event + maskeleme | Hayır |
| 13 | Evals | **ADOPT** + thin | Vitest | seed, assertion | Hayır |
| 14 | AI UI | **WRAP** + thin | AI SDK UI | UIBlock, ProposedAction | Hayır |
| 15 | Encryption | **WRAP** | AWS Encryption SDK (raw keyring) | key hiyerarşisi, rotation | Hayır |
| 16 | Notif/upload/search/i18n/PDF | **ADOPT** | yukarıda | — | Hayır |

## (b) Gerçekten "bizim" kalanlar

Bunlar framework değil, ürünün kendisi:
1. **Action/query tanımları ve Module Manifest** — domain bilgisi (registry kodu incedir; değer tanımlarda).
2. **Yetki modeli**: org tree, data scope, action sınıfı, otonomi kademesi, taint ve "neden erişebiliyor".
3. **`ProposedAction` yaşam döngüsü ve onay güvenliği**; tool execution idempotency/`unknown` reconcile.
4. **Usage ledger, budget, BYOK anahtar izolasyonu** — para ve tenant güvenliği.
5. **Pack/konfigürasyon semantiği** — tenant düzenlemesini koruyan yükseltme.
6. **Audit anlamı** (aktör, adına, maskeleme) ve **iki tenant'lı sızıntı/eval paketi**.

## (c) Kapsamı en çok azaltan benimsemeler (ilk taslağa göre, nitel)

| Benimseme | Ne kalkıyor | Büyüklük [Y] |
|---|---|---|
| AI SDK 7 loop + MCP client + UI stream | Kendi döngü/state machine, streaming protokolü, tool-call parsing, MCP client | **Büyük** |
| pg-boss'un tx adapter + pub/sub | Outbox tablosu, relay, dispatcher | **Orta** (bileşen tamamen kalkar) |
| Better Auth | Oturum, SSO, SCIM, organization | **Büyük** (taslak da build etmiyordu; teyit) |
| Journal'ı "agent run durumu" ile sınırlamak | Mini workflow engine (replay, versioning, timer) | **Büyük** (kapsam disiplini, library değil) |
| CASL | Kural motoru ve koşul değerlendirici | **Orta** |
| AI SDK registry + models.dev | Provider adapter'ları, elle capability/fiyat listesi | **Orta–büyük** |
| Fastify/Zod/MCP v2 ekosistemi | Schema converter, OpenAPI üreteci, client | **Orta** |
| AWS Encryption SDK | Ciphertext formatı/key-wrapping tasarımı | **Küçük**, risk azaltıcı |
| (PoC başarılıysa) ZenStack | Query AST + predicate enjeksiyonu + kısmen authz | **Büyük, koşullu** |

## (d) Yeni riskler ve sınırlama

| Risk | Sınırlama |
|---|---|
| Major churn: AI SDK (yılda ~2 major), Hono 5, oRPC 2 beta, MCP SDK v2 | Exact pin, lockfile, port'lar; major upgrade ayrı PR + conformance testleri |
| `experimental_` API (tool approval HMAC) güvenlik sınırı olarak | Onayın **asıl kaynağı DB kaydı**; executor çalıştırmadan önce DB'de onayı doğrular. HMAC yalnız ek katman |
| Sessizce yutulan callback hataları (AI SDK) | Checkpoint `prepareStep` + executor içinde; fault-injection testi |
| Sahiplik değişimi: Better Auth→Vercel (AI SDK de Vercel: **tek tedarikçide yoğunlaşma**), Portkey→PANW, promptfoo→OpenAI, OpenMeter→Kong, Unleash lisans değişimi | MIT/Apache sürümde kalabilme; port; CI lisans taraması (lisans değişimi alarmı) |
| Bus factor: pg-boss, CASL, openid-client, Kysely, Zod | Port; MIT olduğu için fork planı; kritik yollar için kendi contract testimiz |
| Supply chain (2026'da npm worm'ları, AI SDK taklidi/typosquat paketler [V2] https://security.snyk.io/vuln/SNYK-JS-AISDKOLLAMA-17146454) | `minimumReleaseAge` 3–7 gün (güvenlik yaması için bilinçli istisna), `ignore-scripts` varsayılan, resmî scope dışı AI wrapper paketi yok, SBOM, hazır image ile on-prem |
| Güvenlik yaması temposu (Better Auth) × on-prem eski sürümler | Desteklenen sürüm penceresi + acil yama kanalı |
| Telemetri varsayılanları (Mastra `posthog-node`, OpenAI tracing) | Egress allow-list; benimsemeden önce telemetry incelemesi |

## Doğrulanamayanlar / açık kalanlar
- Hiçbir davranış çalıştırılarak test edilmedi (AI SDK resume, ZenStack policy sızıntı sınırları ve RLS uyumu, pg-boss Kysely adapter'ı transaction pooler altında, Encryption SDK offline).
- LOC ve "büyüklük" değerleri tahmin.
- LiteLLM/Bifrost CVE ayrıntıları, Portkey/OpenMeter satın almaları, Unleash duyurusu, Cerbos embedded–Hub bağı: ikincil kaynak.
- Stripe'ın Türkiye erişilebilirliği; Autumn sunucu lisansı; supa_audit bakım durumu; Keycloak güncel sürümü (bakılmadı); ID-bazlı three-way merge library taraması sınırlı.
- OpenAI Agents/LangGraph dağıtık lease davranışı incelenmedi.
- Inngest/Restate/Temporal/Hatchet bulguları N04'ten; bugün yalnız SDK sürümleri yeniden kontrol edildi.

## Önerilen karar güncellemeleri (DECISION_REVIEW değiştirilmedi)
- **D-040**: "döngü bizimdir" → "`AgentRuntime` + tool executor + run durumu bizimdir; döngü AI SDK'dan (WRAP)".
- **D-011**: outbox bileşeni → pg-boss transaction adapter'ı.
- **D-046 / PoC-2**: ZenStack rakip aday olarak eklensin (D-029 ile birlikte karar).
- **D-060**: CASL (WRAP) açıkça yazılsın.
- **D-092**: envelope encryption için AWS Encryption SDK adayı.
