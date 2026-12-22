Durum: Proposed — Phase 0, 2026-12-22

# Technology Comparison — AI Business OS

Her bölüm bir teknoloji seçimini karşılaştırır: tablo, öneri (karar kimliğiyle), yeniden değerlendirme koşulları ve kanıt notları. Kanonik karar matrisi [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) dosyasıdır.

- Hiçbir seçenek kurulmadı veya ölçülmedi. "Puan" ve "güçlü/zayıf" ifadeleri araştırma notlarının yargısıdır, benchmark değildir.
- `[UNVERIFIED]` = ikincil kaynak, çıkarım veya bakılmamış.
- Varsayımlar (D matrisi): ekip 1–3 kişi + AI kodlama ajanları, ana dil TypeScript, V1'de bulut LLM, özel kurulumda dışa çıkış izinli.

**İçindekiler:** [1 Backend](#1-backend) · [2 Agent runtime](#2-agent-runtime) · [3 Multi-tenancy](#3-multi-tenancy) · [4 Authorization](#4-authorization) · [5 Jobs / durable execution](#5-jobs-ve-durable-execution) · [6 Memory](#6-memory) · [7 Entegrasyon](#7-entegrasyon) · [8 Document intelligence](#8-document-intelligence) · [9 Frontend](#9-frontend) · [10 Model gateway](#10-model-gateway-ve-provider-matrisi) · [11 Sürümler](#11-stack-sürüm-tablosu)

## 1. Backend

**NestJS vs ASP.NET Core vs hafif TypeScript stack (Fastify).** Puanlar 1–5 (5 en iyi), yargıdır.

| Kriter | NestJS 12 | ASP.NET Core 10/11 | Fastify + Zod |
|---|---|---|---|
| Claude Agent SDK / AI / MCP | 5 | 3 | 5 |
| Geliştirici verimliliği | 4 | 4 | 4 |
| Uçtan uca type safety | 3,5 | 3 | 5 |
| Sürdürülebilirlik | 3,5 | 5 | 3,5 |
| Modül sınırı zorlama | 4 | 5 | 4 |
| Ekip büyütme / hiring | 3,5 | 4,5 | 4 |
| Runtime performans / bellek `[UNVERIFIED]` | 3 | 5 | 3,5 |
| Deployment footprint `[UNVERIFIED]` | 3,5 | 4,5 | 4 |
| Test | 4 | 5 | 4 |
| Ekosistem (ORM, queue, OpenAPI) | 4,5 | 4,5 | 4 |
| Uzun vadeli enterprise uygunluk | 4 | 5 | 3,5 |
| AI coding agent uyumu | 3,5 | 4 | 4,5 |

Toplam puan verilmedi; ağırlıklar ürün sahibine aittir.

**Öneri (D-021, D-022):** Fastify 5 + Zod 4 + OpenAPI + açık bağımlılık kurulumu; modül sınırı paket `exports` + dependency-cruiser ile. NestJS 12 kabul edilebilir ikinci seçenektir. ASP.NET Core teknik olarak güçlüdür (sınır zorlama, performans, LTS, `decimal`) ama iki dil, iki toolchain ve codegen'li contract demektir.

**Yeniden değerlendirme koşulları**

- Ekip esasen C# biliyorsa .NET yeniden açılır (D-022; owner sorusu O-07).
- Ortak konvansiyon (error model, auth guard, tenant transaction, OpenAPI, event) disiplini kurulamayacaksa NestJS 12 seçilir.
- .NET 10 LTS desteği 2028-11-14'te biter; .NET seçilirse erken major upgrade planlanır.

Kanıt: [N06](notes/06-stack-backend-frontend.md)

## 2. Agent runtime

| Seçenek | Loop nerede | Olgunluk / lisans | State | Provider | Onay / yetki | Ana sorun | Sonuç |
|---|---|---|---|---|---|---|---|
| Claude Agent SDK | Bizim container'da CLI subprocess | 0.x, günlük release; proprietary (TS) | Yerel disk + best-effort DB mirror | Yalnız Claude | hooks + `canUseTool` (allow edilen tool oraya gelmez) | Session başına process (1 CPU / 1 GiB / 5 GiB başlangıç); multi-tenant için çok opt-out | Yalnız izole worker PoC'si |
| Claude Managed Agents (hosted) | Anthropic | Beta; servis | Anthropic | Claude | Tool confirmation | ZDR/HIPAA uygun değil; $0,08/session-hour + token | Core olmaz |
| Managed Agents self-hosted | `cma-server` + Postgres | Talebe bağlı erişim; binary-only lisans | Bizim Postgres | Lisansla kısıtlı | — | Deployment başına tek tenant; binary müşteriye dağıtılamaz | Core olmaz |
| Kendi döngümüz + doğrudan sağlayıcı SDK'sı (Claude: Messages API) | Bizim process | Messages GA; Tool Runner beta; SDK Apache-2.0 | Tamamen bizim | Kendi abstraction'ımızla | Tamamen bizim | Persistence, retry, metering'i biz yazarız | PoC-1 adayı (a) |
| Vercel AI SDK Core 7 | Bizim process | Apache-2.0; 19 ayda 3 major | Core'da yok | Çok sayıda adapter | `toolApproval` (HMAC imzası experimental) | String model ID hosted gateway'e gider; client onayı taklit edilebilir | PoC-1 adayı (b): döngümüzün altında adapter + akış |
| LangGraph JS | Bizim process | MIT; 1.8.1 | `PostgresSaver` checkpoint | LangChain paketleri | `interrupt()` | Lock-in; resume'da node baştan çalışır | Başlangıçta alınmaz |
| Mastra | Bizim process | Apache-2.0 + `ee/`; 1.91.0 | Storage + snapshot | Model router + AI SDK | `requireApproval` | RBAC/FGA EE'de; EE dağıtım koşulu | Alınmaz |
| OpenAI Agents SDK | Bizim process | MIT; 0.x | `Session` arayüzü | OpenAI native; diğerleri beta adapter | `needsApproval` | Tracing varsayılan OpenAI'a export | Alınmaz |

**Döngü bizim; adapter katmanını PoC-1 seçer**

| | (a) Doğrudan sağlayıcı SDK'ları | (b) Vercel AI SDK bileşenleri |
|---|---|---|
| Döngü (durum makinesi, politika kancaları, adım günlüğü) | Bizim | Bizim |
| Adapter ve akış | Sağlayıcı başına biz yazarız | Hazır adapter ve stream |
| Güçlü yan | Claude'a özgü yetenekler kayıpsız | Çok sağlayıcıda daha az bakım |
| Risk | N sağlayıcı × parse/format/usage bakımı | Özellikler `providerOptions`'a sızar; major churn |
| Dayanak | [N01](notes/01-claude-agent-sdk-and-terms.md) | [N02](notes/02-agent-frameworks-and-model-gateway.md) |

**Öneri (D-040, D-042, D-049):** Kendi agent döngümüz `AgentRuntime` arayüzü arkasında; oturum durumu PostgreSQL'de. Model çağrıları `ModelPort` + capability registry üzerinden; adapter ve akış için (a) mı (b) mi kullanılacağına PoC-1 karar verir. Onay, bütçe, audit ve `ProposedAction` yaşam döngüsü bizimdir; "executed" durumunu yalnız backend yazar. Claude Agent SDK yalnız izole belge/araştırma worker'ı olarak, PoC-1 ve Anthropic'ten yazılı teyit sonrası; MCP SDK v1 istediği için kendi bağımlılığıyla kalır (D-045).

**Onay politikası (D-053):** risk kademeli (taslak → satır içi onay → geri alınabilir otomasyon → bütçeli otonom), motor modelin dışında; connector ile dış sisteme yazma varsayılan olarak onaylı. Kullanım politikasındaki yüksek riskli alanlarda insan onayı tenant tarafından kapatılamaz; kapsam netleşmeli (Ek B).

**Yeniden değerlendirme koşulları**

- Çok günlük, paralel dallı, crash-resume zorunlu akışlar ortaya çıkarsa LangGraph veya Workflow DevKit.
- AG-UI / A2UI / MCP Apps: üçüncü taraf agent/istemci bağlama veya dinamik cross-platform UI ihtiyacı doğarsa.
- Anthropic "Customers may not ... intermediate Claude usage" maddesini netleştirince Agent SDK rolü (owner sorusu O-01).
- Uzun, hassas veri içermeyen async işler için Managed Agents ileride opsiyon.

**Implementasyon uyarıları:** yeni Claude modellerinde thinking blokları geri gönderilirken history değiştirilmemeli; forced `tool_choice` 400 döner. SDK maliyet alanları faturalamada kullanılamaz.

Kanıt: [N01](notes/01-claude-agent-sdk-and-terms.md), [N02](notes/02-agent-frameworks-and-model-gateway.md)

## 3. Multi-tenancy

| Kriter | Pool: shared schema + `tenant_id` + RLS | Bridge: schema per tenant | Silo: DB veya stack per tenant |
|---|---|---|---|
| İzolasyon | Mantıksal (kod + RLS) | Orta | En güçlü |
| Maliyet / tenant | En düşük | Düşük-orta | En yüksek |
| Onboarding | Anında (INSERT) | DDL gerekir | Provisioning otomasyonu |
| Migration | 1 kez | N şema; drift | N DB/stack |
| Noisy neighbour | Var | Var | Yok (stack) / kısmi (DB) |
| Tenant restore | Zor | Orta | Kolay (PITR) |
| Export / delete | Sorgu bazlı kod | `pg_dump -n` / DROP SCHEMA | Dump / DROP DATABASE |
| Pooling | Tek pool | `search_path` tuzağı | Tenant başına pool |

**Tek kod tabanı, iki dağıtım**

| | Cloud SaaS | Özel / dedicated kurulum |
|---|---|---|
| Image ve migration | Aynı | Aynı |
| Veri modeli | Paylaşılan şema, çok tenant | Aynı şema, tek tenant satırı; RLS açık kalır |
| Fark | Yalnız config/adapter | signup, IdP, storage, AI provider, billing/lisans, telemetry |
| Zorunlu veri deposu | PostgreSQL + S3-uyumlu storage | Aynı |

**Öneri (D-061, D-002, D-003):** Pool modeli + FORCE RLS; runtime rolü RLS'i atlamaz; transaction başına `SET LOCAL` / `set_config(..., true)`; tenant context yalnız doğrulanmış session'dan. Müşteriye özel fork yok. Desteklenen sürüm penceresi: güncel ve bir önceki (D-002; owner sorusu O-05).

Dikkat: hosted Supabase'in `postgres` rolü `bypassrls` taşır; GUC tabanlı RLS, SQL injection'a veya ham SQL çalıştıran AI aracına karşı koruma değildir (D-046, D-062). İzolasyon storage yolu, vektör, cache, job, agent session, log, arama ve rapor için de tanımlanır; CI'da sızıntı paketi koşar.

**Yeniden değerlendirme koşulları**

- Büyük veya regüle bir müşteri ayrı DB isterse `tenant → database` routing katmanıyla silo'ya alınır (UUIDv7 taşımayı mümkün kılar).
- PoC-4'te pooler altında context sızıntısı veya LEAKPROOF/index kaynaklı performans sorunu çıkarsa.

Kanıt: [N05](notes/05-authz-tenancy-supabase.md), [N08](notes/08-erp-metadata-references.md)

## 4. Authorization

| Model | Güçlü | Zayıf | Ek servis | Sonuç |
|---|---|---|---|---|
| Uygulama içi RBAC + data scope + az condition | Tek DB, anında revocation, SQL ile filtreleme | Motoru biz yazarız | Yok | **Öneri** |
| PostgreSQL RLS | Tenant sınırını DB zorlar | İş yetkisini taşımaz; SQL injection'da GUC değiştirilebilir | Yok | İkinci savunma hattı |
| OpenFGA (ReBAC) | Paylaşım, hiyerarşi | Tuple senkronu; ~1.000 nesne üstünde list filtering pratik değil | Server + datastore | Defer |
| SpiceDB (ReBAC) | ZedToken ile consistency | Ayrı servis, senkron | Var | OpenFGA'nın en güçlü alternatifi |
| Cerbos (stateless PDP) | PlanResources → sorgu filtresi; veri senkronu yok | 1.0 öncesi | PDP | Seçilmedi |
| CASL (in-process) | Hafif TS; Prisma where üretimi | ORM'e bağlı | Yok | Day one için kullanılabilir |
| Hybrid (ileride) | Kaba scope SQL'de, paylaşım ReBAC'ta | Dual-write (outbox) | Var | Geçiş yolu |

**Öneri (D-060, D-062, D-063, D-064):** `permission = module.resource.action`; scope = own / team / department / organization; tek organizasyon ağacı (tüzel kişi → şube → departman → ekip), rol ataması isteğe bağlı olarak bir alt ağaca bağlanır; kodda tanımlı küçük condition kataloğu; tek politika motoru; "neden erişebiliyor" ekranı; deploy ile senkron izin kataloğu. Katmanlar: API guard → domain service `authorize()` → repository scope filtresi → RLS (yalnız tenant). Agent "kullanıcı adına" = kullanıcı ∩ ajan; otonom ajan = açıkça atanmış service identity. Destek erişimi süreli, gerekçeli, tenant onaylı; break-glass ayrı yol (iki kişi onayı, otomatik bildirim, sonradan inceleme) (D-064). Audit: alan düzeyinde değişiklik kaydı; prompt, model yanıtı, belge ve hafıza içeriği log/audit'e kopyalanmaz (D-065).

**Yeniden değerlendirme koşulları (OpenFGA/SpiceDB)**

- Kayıt bazında ad-hoc paylaşım ana özellik olursa.
- External collaborator'lar çok sayıda tekil objeye erişecekse.
- Çok seviyeli organizasyon/iş ortağı grafı SQL ile bakılamaz hale gelirse.
- Birden çok bağımsız servis aynı authz'ye ihtiyaç duyarsa.

Kanıt: [N05](notes/05-authz-tenancy-supabase.md)

## 5. Jobs ve durable execution

| Araç | Lisans | PostgreSQL dışında bileşen | Model | Tenant fairness | On-prem (yargı) | Sonuç |
|---|---|---|---|---|---|---|
| pg-boss | MIT (Pro console ücretli) | Yok | Queue | `groupConcurrency` (queue bazlı) | Çok iyi | **Kuyruk için öneri** |
| Kendi step journal (pg-boss üstünde) | Bizim | Yok | Persisted state machine | Postgres'te slot/bütçe | Çok iyi | **V1 durable execution** |
| DBOS Transact | MIT (Conductor proprietary) | Yok | Step journal library | Partitioned queue, rate limit | İyi (Conductor'sız) | PoC rakibi |
| Graphile Worker | MIT (Pro proprietary) | Yok | Queue | Sınırlı `[UNVERIFIED]` | İyi (4 saat lock) | Seçilmedi |
| BullMQ | MIT (groups Pro) | Redis (veya yeni PG backend) | Queue + flows | Yalnız Pro | Orta | Seçilmedi |
| Trigger.dev v4 | Apache-2.0 | 8+ servis | Task run | Çok güçlü | Zayıf | Mimari referans |
| Temporal | MIT | Temporal service + UI | Replay | `[UNVERIFIED]` | Orta-zayıf | Upgrade adayı |
| Hatchet | MIT | Engine (+ops. RabbitMQ) | Durable tasks | Çok güçlü | Orta | Upgrade adayı |
| Inngest | SSPL | 1 binary | Step journal | `[UNVERIFIED]` | Lisans engeli | Onaysız listeye alınmaz |
| Restate | BSL 1.1 | Restate server | Journal | `[UNVERIFIED]` | Orta | Onaysız listeye alınmaz |
| Vercel Workflow SDK + PG world | Apache-2.0 | Yok (compiler transform) | Replay journal | Yok | Zayıf-orta | "Reference implementation" |
| Absurd / OpenWorkflow | Apache-2.0 | Yok | Step checkpoint | `[UNVERIFIED]` | İyi ama pre-1.0 | Tasarım referansı |

**Öneri (D-030, D-031, D-054, D-011):** pg-boss olağan iş, zamanlama ve agent run uyandırma için (`JobQueue` arayüzü arkasında, pin'li). Agent run'lar için kendi adım günlüğü (lease, fencing token, araç niyeti/sonucu, idempotency key) `AgentRunExecutor` arkasında; kapsam tek lineer agent loop. Olaylar PostgreSQL içinde transactional outbox. DBOS aynı testlerle PoC-8'de yarışır; eşit veya daha az kodla geçer ve upgrade senaryosu kabul edilirse seçmek meşrudur.

Hiçbir araç dış side effect için exactly-once vermez: at-least-once + idempotent effect; olmuyorsa `unknown` durumu ve insan onayı.

**Yeniden değerlendirme koşulları** (biri yeterli)

- Dallanan/paralel adım, child workflow veya saga ihtiyacı.
- Journal/lease kodunda tekrarlayan production hataları.
- Kuyruk yükü OLTP ile birlikte Postgres'i zorluyor (claim latency, dead tuples).
- Çok node'lu HA ve ölçekte fairness.

Aday sırası: DBOS → Hatchet → Temporal.

Kanıt: [N04](notes/04-durable-execution-and-jobs.md)

## 6. Memory

| Mimari | Supersession / temporal | Tenant/ACL, erasure | Ek bileşen | Lisans | Sonuç |
|---|---|---|---|---|---|
| PostgreSQL fact store (bitemporal + provenance) + pgvector + FTS/trigram + RRF | Kendi şemamızda | Kendi şemamız + RLS; hard delete cascade | Yok | — | **V1 öneri** |
| mem0 OSS | Yok (ADD-only; platformda ücretli) | Yalnız user/agent/run; delete sonrası metin kalır | SQLite history + vector store | Apache-2.0 | Referans |
| Graphiti + graph DB | Bi-temporal + provenance | `group_id` partition; ACL yok | Python servis + graph DB | Apache-2.0; başlıca backend'ler GPL/SSPL (Neo4j Community, FalkorDB); Apache lisanslı seçenek (Relate) olgunluğu kanıtsız; Neptune AWS'ye bağlı | Defer |
| Zep Cloud | Vendor servisi | BYOC yalnız Enterprise | SaaS | Ticari (CE sonlandırıldı) | Ayrı verdict yok; SaaS |
| cognee | — | — | Production Postgres graph lisanslı | Apache-2.0 | Referans |
| Letta / LangMem | — | — | Agent runtime / LangGraph | Apache-2.0 / MIT | Alınmaz |
| Anthropic memory tool | Yok | Depolama bizde | Yok | API özelliği | Pattern olarak benimsenebilir |
| Apache AGE (graph extension) | — | RLS uyumu zayıf alternatif | Extension (PG19 listede yok) | Apache-2.0 | Yerine edge tablosu + recursive CTE |

**Öneri (D-050, D-051, D-028, D-057):** `episode`, `memory_fact` (scope, type, confidence, `valid_from/to`, `recorded_at/superseded_at`, status, dil), `fact_source`, `memory_embedding` (provider, model, sürüm, boyut). Önce scope predicate + RLS, sonra hibrit arama. Stok, fiyat, bakiye memory'ye yazılmaz; SQL tool ile okunur. Görünürlük kapsamı yetki modelindeki organizasyon ağacını kullanır (organizasyon, departman, ekip, kullanıcı, ajan). Context sıkıştırma aracı kullanılmaz. Kalite henüz ölçülmemiş bir hipotezdir (PoC-7).

**Embedding:** seçim kendi TR/EN golden set'imizle yapılır. TR-MTEB retrieval skoru (sınırlı kanıt): `text-embedding-3-small` 64,99; `multilingual-e5-large` 60,62; BGE-M3, Voyage, Cohere, Gemini tabloda yok. On-prem için lokal embedding yolu (bge-m3 / e5) desteklenmeli.

**Yeniden değerlendirme koşulları**

- **Graphiti PoC** (hepsi birlikte): multi-hop/temporal sorular kullanımın kayda değer kısmı (ör. >%10); Postgres edge tabloları eşiği tutturamıyor; lisansı kabul edilebilir backend var; ingestion maliyeti bütçede.
- **mem0:** aynı golden set'te anlamlı fark (ör. ≥10 puan recall) ve erasure/scope/Türkçe açıkları kapanabiliyorsa.
- **`pg_textsearch`:** Türkçe keyword recall native FTS + trigram ile tutmazsa.
- **Ayrı vector DB:** pgvector partition + tuning sonrası p95/recall tutmazsa (bu kapsamda değerlendirilmedi).

Kanıt: [N03](notes/03-memory-and-retrieval.md)

## 7. Entegrasyon

| Yaklaşım | Lisans / model | On-prem | Kapsam | Ana risk | Sonuç |
|---|---|---|---|---|---|
| Kendi ince OAuth/token modülü (`openid-client` / `oauth4webapi`) | MIT kütüphane | Tam | İlk 3–5 connector | Provider app review ve edge-case yükü | **Öneri** |
| Nango | ELv2; self-host'ta ücretsiz yalnız Auth+Proxy | Ticari lisans | ~1.800 `auth_mode` girişi | Sync/webhook/RBAC/audit Enterprise | Alınmaz |
| Activepieces | MIT + ticari `ee` | Embedding ticari | ~750 piece | Ek servisler, üçüncü taraf kod yürütme | Mimari referans |
| n8n | Sustainable Use | Gömme ticari anlaşma `[UNVERIFIED]` | Workflow | Dağıtım kısıtı | Alınmaz |
| Unified API: Merge, Apideck | Kapalı SaaS | Kanıt yok / bilinmiyor `[UNVERIFIED]` | Kategori API'leri | Credential üçüncü tarafta; hesap başı ücret | Alınmaz |
| Embedded iPaaS: Composio, Paragon, Pipedream | Kapalı platform (Composio SDK MIT) | Yalnız Enterprise veya belirsiz | Geniş | Composio Mayıs 2026 ihlali; Pipedream Workday'e satıldı | Alınmaz |
| Airbyte | ELv2 | Embedded ticari `[UNVERIFIED]` | ELT | Action/tool katmanı değil | Alınmaz |

**MCP'nin rolü (D-045):** MCP, birinci sınıf bir connector türü ve dışa sunum biçimlerinden biridir; dahili araçlar kendi action kaydımızdan gelir (D-013). SDK v2; spec 2026-07-28 stateless ve kırıcı. Multi-tenant kullanım için bizim eklememiz gerekenler: tenant başına server kaydı ve admin onayı, tool allowlist + hash pinning, kendi risk sınıflandırmamız (annotation'a güvenilmez), token passthrough yasağı, SSRF/egress filtresi, SaaS'ta stdio yasağı, audit ve kill switch. Google, AI ajanları için 2027-02-01'den itibaren Google MCP'yi zorunlu kılıyor.

**Öneri (D-080, D-081, D-082, D-083):** Build. Connector sözleşmesine connector başına veri politikası eklenir (LLM'e girebilir mi, saklama süresi, türetilmiş veri TTL'i, provenance). Credential AES-256-GCM; tenant başına sarılı veri anahtarı (envelope encryption), tenant silmede anahtar imhası, rotasyon (D-092); anahtar yoksa sistem başlamaz. İki e-posta kimliği (şirket/agent ve kullanıcı delegated) ayrı bağlantıdır. Aşamalar (D-083): M3'te Microsoft 365 (delegated), IMAP/SMTP, bir e-belge entegratörü; M5'te Gmail yalnız gönderim + `drive.file`, Telegram, Trendyol/WooCommerce, bir ödeme sağlayıcısı; uzun onay başvuruları erken başlar.

**Platform kısıtları sözleşmeyi belirler:** Google türetilmiş veriyi 30 günle sınırlar; LinkedIn API verisi varsayılan olarak AI girdisi olamaz; Slack kalıcı index yasaklar; Meta/LinkedIn/Google restricted onayları uzun sürer.

**Yeniden değerlendirme koşulları:** 20+ long-tail SaaS connector talebi doğarsa yalnız SaaS tarafında, opsiyonel bir `ConnectorProvider` adaptörü olarak.

Kanıt: [N09](notes/09-integration-hub-and-marketing-repos.md), [N10](notes/10-platform-api-access-constraints.md)

## 8. Document intelligence

| Kod | Pipeline | Güçlü | Sınır | Rol |
|---|---|---|---|---|
| P0 | Deterministik parser (UBL-TR XML, karekod, spreadsheet) | LLM yok, ground truth kalitesi | Yalnız yapılandırılmış kaynak | **Her zaman ilk adım** |
| P1 | Native PDF → multimodal LLM | Text + sayfa görüntüsü birlikte işlenir | Scan alıntılanamaz; citations + structured outputs birlikte 400 | Benchmark adayı |
| P2 | Rasterized sayfa (150 / 200–300 dpi) → LLM | Her provider'ın vision'ıyla çalışır | Render maliyeti, font testi | Benchmark adayı |
| P3 | Text layer → LLM | Ucuz | Scan'de uygulanamaz | Benchmark adayı |
| P4 | Text layer + sayfa görüntüsü → LLM | Çapraz kontrol | Daha çok token | Benchmark adayı |
| P5 | OCR → LLM | bbox ve local seçenek | Ek bağımlılık | Yalnız eşik tetiklerse |

**Deterministik parser'lar:** `unpdf`/`pdfjs-dist` (PDF), SheetJS (XLSX), `mammoth` (DOCX), `sharp` (görsel/TIFF), `csv-parse`, `postal-mime`/`mailparser` (e-posta), `file-type` (MIME). MuPDF/PyMuPDF kullanılmaz (AGPL veya ticari). TIFF, XLSX, DOCX, PPTX Claude API'ye doğrudan girmez. Python sidecar (Docling vb.) V1'de yok.

**Fallback OCR seçenekleri**

| Seçenek | Lisans / hosting | Türkçe notu |
|---|---|---|
| Tesseract | Apache-2.0, local | `tur.traineddata` var; fotoğraf kalitesi ölçülmeli |
| PaddleOCR / VL | Apache-2.0, local (Python) | Kalite ölçülmedi; ağırlık lisansı kontrol |
| Surya | Kod Apache-2.0; ağırlık modified OpenRAIL-M | Ticari kısıt: kaçın |
| Mistral OCR | API, $4 / 1.000 sayfa (OCR 4.1) | Self-host iddiası `[UNVERIFIED]` |
| Azure Document Intelligence | Cloud + disconnected container (onaylı) | Invoice Türkçe `[UNVERIFIED]` |
| Google Document AI | Cloud; Türkiye bölgesi yok | OCR Türkçe var; Invoice Parser Türkçe yok |
| AWS Textract | Cloud | `ğ ş ı İ` yok: uygun değil |

**Öneri (D-052):** Tek hat: deterministik parser → LLM çıkarım → deterministik doğrulama (aritmetik, VKN/IBAN checksum, çapraz kaynak, duplicate) → inceleme kuyruğu. Extraction çağrısına tool verilmez. Finansal kayıt onaysız oluşmaz. "V1'de OCR yok" bir hipotezdir; PoC-6 benchmark'ı (515 belge, %70 kilitli holdout) karar verir.

**Yeniden değerlendirme koşulları (OCR eklenir):** en iyi LLM pipeline'ı aşağıdaki başlangıç eşiklerinden birini tutturamaz **ve** OCR'lı pipeline aynı sette anlamlı iyileştirirse (hata ≥%30 düşer veya eşik geçilir).

| Metrik | Eşik |
|---|---|
| Kritik alan normalized match (temiz PDF / scan-foto) | ≥ %99 / ≥ %97 |
| Silent error rate | ≤ %0,5 |
| Line-item cell accuracy | ≥ %97 |
| Hallucinated-field rate | ≤ %0,5 |
| Unreadable abstention recall | ≥ %90 |
| p95 latency (≤5 sayfa, async) | ≤ 60 s |

Ek tetikleyiciler: müşteri buluta çıkışı yasaklar ve local vision yetmez; maliyet/sayfa hedefi aşılır; güvenilir bbox gerekir.

Kanıt: [N07](notes/07-observability-evals-document-parsing.md), [N01](notes/01-claude-agent-sdk-and-terms.md)

## 9. Frontend

| Seçenek | On-prem | Data-heavy UI | Server yüzeyi | Olgunluk | Sonuç |
|---|---|---|---|---|---|
| Next.js 16 App Router | Node server gerekir | RSC az fayda | Yüksek (RSC açıkları) | Çok yüksek | Yalnız public/marketing site |
| Next.js static export / SPA | Static | Mümkün, framework atıl | Düşük | Yüksek | İkinci tercih |
| Vite SPA + TanStack Router | Static dosya | Typed search params (yargı) | Yok | Stable; 2026-05 supply chain olayı | **Öneri** |
| Vite + React Router 8 (`ssr:false`) | Static | İyi | Yok | Yaygın; hızlı major | Eşdeğer alternatif |
| TanStack Start 1.0 | Vite/Nitro | SSR gereksiz | Orta | Yeni | Defer |

| UI kütüphanesi | Lisans | Rol | Dikkat | Sonuç |
|---|---|---|---|---|
| Tailwind CSS 4 | MIT [VERIFIED]¹ | Stil | Chrome 111 / Safari 16.4 minimum | Adopt |
| shadcn/ui (Base UI) | MIT | Bileşen kodu | Güncelleme bizim | Adopt |
| TanStack Table 9 | MIT | Headless tablo | a11y/virtualization bizde | Adopt |
| React Hook Form 7 | MIT | Form | 8.0 beta'ya girme | Adopt |
| i18next + ICU / Lingui | MIT [VERIFIED]¹ | TR + EN | Tenant terminoloji override | Küçük PoC |
| assistant-ui / AI SDK `useChat` | MIT / Apache-2.0 | Chat UI | assistant-ui 0.x | PoC ile seçilir |

¹ Kaynak: `registry.npmjs.org/<paket>/latest`, 2026-12-22. Paketler: fastify 5.12.10, kysely 0.29.10, drizzle-orm 0.45.4, @mikro-orm/core 7.2.16, dependency-cruiser 18.9.1, tailwindcss 4.3.5, i18next 27.2.16, @lingui/core 6.13.0, zod 4.6.7, @tanstack/react-router 1.171.0. pgvector için kaynak: `raw.githubusercontent.com/pgvector/pgvector/master/LICENSE`. TanStack Router (MIT) ve Zod (MIT) lisansları da aynı kaynaktan.

**Öneri (D-023, D-024):** Vite SPA + TanStack Router; Tailwind, shadcn/ui, TanStack Table, React Hook Form. Bağımlılıklarda bekleme süreli sürüm politikası; on-prem'e hazır image; runtime config `/config.json`; authorization tamamen API'de. Owner sorusu O-08.

**Yeniden değerlendirme koşulları:** notlar açık bir tetikleyici tanımlamıyor. Öneri "login arkasında, SEO/SSR ihtiyacı yok, backend ayrı API" varsayımına dayanır; bu değişirse yeniden bakılır. Excel benzeri inline edit/fill istenirse ayrı data grid değerlendirilir.

Kanıt: [N06](notes/06-stack-backend-frontend.md), [N02](notes/02-agent-frameworks-and-model-gateway.md)

## 10. Model gateway ve provider matrisi

| Seçenek | Lisans / tür | Özel kurulum | Virtual key / budget | Ana risk | Sonuç |
|---|---|---|---|---|---|
| Kendi `model-gateway` modülü + sağlayıcı adapter'ları (AI SDK veya doğrudan SDK; PoC-1) | Bizim | Evet | Bizim | Fiyat tablosu bakımı | **Öneri** |
| OpenRouter | SaaS | Yok | Var | API erişimi "reselling" yasağı; BYOK hatasında krediye düşme | Opsiyonel adapter / müşteri BYOK |
| LiteLLM proxy | MIT + enterprise; Python | Sidecar | Var (Postgres zorunlu) | Ele geçirilmiş yayın, güvenlik geçmişi | Gömülmez |
| Portkey gateway | MIT | Evet | OSS'te routing; governance hosted | Yayın temposu düşük | Gömülmez |
| Bifrost | Apache-2.0, Go | Evet | Var | Bazı özellikler enterprise | Gömülmez (müşteri gateway'i olabilir) |
| Vercel AI Gateway | SaaS | Yok | Var | BYOK hatasında Vercel key'ine fallback | Varsayılan yapılmaz |
| Cloudflare AI Gateway | SaaS | Yok | Spend limit `[UNVERIFIED]` | Dış bağımlılık | Seçilmedi |
| Helicone ai-gateway | GPL-3.0, beta | Evet | — | Bakım durmuş görünüyor `[UNVERIFIED]` | Seçilmedi |

**Öneri (D-041, D-042, D-043, D-044):** Monolith içinde `model-gateway`: anahtar kasası, yönlendirme, ölçüm, bütçe rezervasyonu, capability registry. "Claude-first, sözleşmeyle taşınabilir": Tier 1 tam test, Tier 2 en-iyi-çaba. BYOK'tan platform key'ine sessiz fallback yasak. Abonelik (Pro/Max) kimlik bilgisiyle üçüncü taraf hizmet verilmez (Validated). OpenRouter üstüne platform-managed model kurulmadan önce yazılı teyit (O-09).

**Yeniden değerlendirme koşulları:** müşteri kendi gateway'ini isterse OpenAI-compatible base URL ile bağlanır; OpenRouter yazılı teyidi gelirse rolü yeniden bakılır.

Kanıt: [N02](notes/02-agent-frameworks-and-model-gateway.md), [N01](notes/01-claude-agent-sdk-and-terms.md)

### Claude ticari/veri notları (provider seçimini etkiler)

- First-party API'de AB bölgesi yok (`inference_geo`: `global`/`us`); AB yerleşimi Bedrock veya Vertex ile, bazı özellikler kaybedilerek.
- En güçlü bazı modeller ZDR ile kullanılamaz (30 gün retention).
- KVKK: sürekli yurt dışı aktarım açık rızaya dayandırılamaz; standart sözleşme + bildirim gerekir (hukuki görüş değil).

### Provider capability matrix

[N02](notes/02-agent-frameworks-and-model-gateway.md) §C'den aynen taşınmıştır. `[VERIFIED Sxx]` = o gün birincil kaynaktan okundu (Sxx kaynak listesi notun §6'sında); `[UNVERIFIED]` = doğrulanmadı; "—" = bakılmadı. Model'e göre değişen özelliklerde amiral modeller esastır.

#### C.1 Tool / output / girdi

| Provider | Tool calling | Parallel tools | Strict / structured | Vision | Native PDF |
|---|---|---|---|---|---|
| Anthropic | Evet [VERIFIED S20] | Evet [VERIFIED S20] | Evet (strict tool use + structured outputs) [VERIFIED S20] | Evet [VERIFIED S38] | Evet [VERIFIED S20] |
| OpenAI | Evet [VERIFIED S39] | Evet, kapatılabilir [VERIFIED S40] | `strict:true` + şema kuralları [VERIFIED S40] | Evet [VERIFIED S39] | Evet (50 MB) [VERIFIED S41] |
| Google Gemini | Evet [VERIFIED S42] | Evet [VERIFIED S42] | `validated` modu [VERIFIED S42]; JSON Schema **alt kümesi**, bazı kısıtlar sessizce atlanır [VERIFIED S43] | Evet [VERIFIED S44] | Evet (PDF + Office) [VERIFIED S44] |
| DeepSeek | Evet [VERIFIED S45] | [UNVERIFIED] (çoklu `tool_calls` ima ediliyor) | strict **beta**, ayrı base URL [VERIFIED S46] | yalnız `deepseek-flash` [VERIFIED S45] | [UNVERIFIED] |
| Azure / Foundry | [UNVERIFIED] (OpenAI ile aynı request yapıları [VERIFIED S57]) | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] | `input_file` breakpoint'i var [VERIFIED S57] |
| AWS Bedrock | Evet [VERIFIED S59] | [UNVERIFIED] | Structured + strict tool; model'e göre limitler [VERIFIED S59] | [UNVERIFIED] | [UNVERIFIED] |
| NVIDIA NIM | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] |
| HF Inference Providers | Evet [VERIFIED S62] | [UNVERIFIED] | [UNVERIFIED] (model bazlı "supported parameters") | [UNVERIFIED] | [UNVERIFIED] |
| Ollama (OpenAI-compat) | Evet; **`tool_choice` yok** [VERIFIED S63] | [UNVERIFIED] | `response_format`/JSON [VERIFIED S63] | yalnız base64 [VERIFIED S63] | dokümanda yok [UNVERIFIED] |
| Generic OpenAI-compatible | **Garanti yok** [UNVERIFIED] — her endpoint için probe gerekir | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] |
| OpenRouter | [UNVERIFIED] (model bazlı) | [UNVERIFIED] | JSON Schema, model bazlı [UNVERIFIED S65]; `require_parameters` [VERIFIED S23] | [UNVERIFIED] (model bazlı) | **Her modelde** (native değilse parser; `mistral-ocr` $2/1000 sayfa) [VERIFIED S64] |

#### C.2 Context / stream / embeddings / reasoning

| Provider | Max context (amiral) | Streaming | Embeddings | Reasoning/thinking kontrolü |
|---|---|---|---|---|
| Anthropic | 1M (out 128K): Fable 5.2 / Opus 5.6 / Sonnet 5.6 / Haiku 5.5 [VERIFIED S38] | Evet [VERIFIED S20] | yok [UNVERIFIED] | adaptive thinking + `effort` [VERIFIED S38] |
| OpenAI | 1,05M (out 128K): GPT-6.3 Astra, GPT-6.2 Sol, 6.1 Terra, 6 Luna [VERIFIED S39] | [UNVERIFIED] | Evet (`/v1/embeddings`) [VERIFIED S49] | effort none/low…max [VERIFIED S39] |
| Google | 1M: Gemini 4 Carbon / Neon / Helium [VERIFIED S44] | [UNVERIFIED] | `gemini-embedding-2`, `-001` [VERIFIED S47] | [UNVERIFIED] |
| DeepSeek | 1M (out ≤384K): `deepseek-v4-pro`, `deepseek-flash` [VERIFIED S45] | [UNVERIFIED] (keep-alive'lı stream var [VERIFIED S51]) | [UNVERIFIED] | thinking / non-thinking [VERIFIED S45] |
| Azure / Foundry | [UNVERIFIED] | [UNVERIFIED] | Evet [VERIFIED S52] | [UNVERIFIED] |
| Bedrock | model'e göre (Claude 1M [VERIFIED S38]) | Evet (ConverseStream) [VERIFIED S59] | [UNVERIFIED] | [UNVERIFIED] |
| NIM | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] |
| HF | model bazlı (`/v1/models` döner) [VERIFIED S62] | Evet [VERIFIED S62] | Evet [VERIFIED S62] | model listesinde reasoning seçenekleri [VERIFIED S62] |
| Ollama | [UNVERIFIED] (model + donanım) | Evet [VERIFIED S63] | Evet [VERIFIED S63] | `reasoning_effort` [VERIFIED S63] |
| Generic compat | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] |
| OpenRouter | model bazlı [UNVERIFIED] | [UNVERIFIED] | Evet [UNVERIFIED S65] | [UNVERIFIED] |

#### C.3 Caching / batch / rate limit

| Provider | Prompt caching ve faturalama | Batch API | Rate-limit modeli |
|---|---|---|---|
| Anthropic | explicit/auto; write 1,25x (5m) / 2x (1h); read 0,1x, yeni modellerde 0,05x / 0,025x [VERIFIED S53] | Evet, %50 [VERIFIED S38] | RPM + ITPM + OTPM, tier + aylık spend cap + ramp limit; cache read ITPM'e sayılmaz [VERIFIED S54] |
| OpenAI | implicit + explicit; write 1,25x (30m) / 2,5x (12h); read 0,1x / 0,05x [VERIFIED S55] | Evet, %50, 24h [VERIFIED S56] | RPM/TPM, tier, project hard spend limit [VERIFIED S58] |
| Google | implicit (Gemini 4 read %95 indirim); explicit Gemini 4'te yok; **2027-01-12'den itibaren Gemini 4 cache write 1,25x** [VERIFIED S48] | Evet, %50 [VERIFIED S50] | RPM/TPM/RPD, **project** bazlı; paid tier'da 10 dk spend cap [VERIFIED S61] |
| DeepSeek | otomatik cache-hit fiyatı; peak/off-peak [VERIFIED S45] | [UNVERIFIED] | **concurrency** bazlı (hesap geneli) [VERIFIED S51] |
| Azure / Foundry | OpenAI benzeri; 5.6+ write ücretli [VERIFIED S57] | Global Batch [VERIFIED S52] | [UNVERIFIED] (deployment quota) |
| Bedrock | implicit/explicit, model bazlı; batch'te yok [VERIFIED S60] | Evet; Converse batch'te tool calling yok [VERIFIED S66] (indirim oranı [UNVERIFIED]) | [UNVERIFIED]; cache read token quota'ya sayılmaz [VERIFIED S60] |
| NIM | [UNVERIFIED] | [UNVERIFIED] | trial limitleri yayımlanmıyor [UNVERIFIED S67] |
| HF | fiyat listesinde caching fiyatı [VERIFIED S62] (davranış [UNVERIFIED]) | [UNVERIFIED] | [UNVERIFIED] |
| Ollama | [UNVERIFIED] | dokümanda yok [UNVERIFIED] | self-host kapasitesi [UNVERIFIED] |
| Generic compat | [UNVERIFIED] | [UNVERIFIED] | [UNVERIFIED] |
| OpenRouter | provider cache'leri geçer [UNVERIFIED S65] | Evet, ~%50 [UNVERIFIED S65] | hesap geneli; key sayısı artırmaz [VERIFIED S14] |

#### C.4 Retention / region

| Provider | Default retention / ZDR | Regional / EU |
|---|---|---|
| Anthropic (1st party) | İçerik default saklanmaz; **Fable 5.x ve Opus 5.6 için 30 gün zorunlu** (ZDR uygunluğu yoksa); Batch/Files ZDR dışı [VERIFIED S68] | **EU yok**: `inference_geo` yalnız `us`/`global`; workspace geo yalnız `us` [VERIFIED S69] |
| OpenAI | abuse log ≤30 gün; ZDR **onaya bağlı**; batch/files ZDR dışı [VERIFIED S49] | EU (`eu.api.openai.com`), uygunluk şartlı, yeni modellerde +%10 [VERIFIED S70] |
| Google Gemini API | paid: eğitimde kullanılmaz; 55 gün abuse log; garantili ZDR için Vertex öneriliyor [VERIFIED S71][S72][S73]. **EEA/CH/UK kullanıcılarına sunulan client'lar yalnız paid** [VERIFIED S71] | Developer API'de region seçimi [UNVERIFIED] (Vertex) |
| DeepSeek | veri **Çin'de** işlenir/saklanır; API girdilerinin eğitim/retention durumu politikadan net değil [VERIFIED S74] | EU yok [UNVERIFIED] |
| Azure / Foundry | model provider'a gitmez; abuse monitoring; **2027-01-15'ten sonra çıkan modellerde Modified Abuse Monitoring olmayacak** [VERIFIED S52] | EU Data Zone (işleme AB üyeleri içinde) [VERIFIED S52]. Claude on Foundry için data zone yalnız US [VERIFIED S69] |
| Bedrock | mod: `none`/`default`/`aws_review`; provider ile paylaşım yok; Opus 5.6 / Fable `aws_review` (30 gün) ister [VERIFIED S75] | region / inference profile; Claude regional endpoint [VERIFIED S38] (EU model listesi [UNVERIFIED]) |
| NIM | self-host'ta veri bizde [UNVERIFIED]; **hosted build.nvidia.com yalnız dev/test**; production için AI Enterprise (≈$4.500/GPU/yıl'dan) [VERIFIED S76] | self-host [UNVERIFIED] |
| HF | [UNVERIFIED]. Not: routing **OpenRouter tarafından sağlanıyor** [VERIFIED S62] | [UNVERIFIED] |
| Ollama | self-hosted (lokal) [UNVERIFIED] | bizim sunucumuz |
| Generic compat | operatöre bağlı [UNVERIFIED] | [UNVERIFIED] |
| OpenRouter | default saklamaz; ZDR routing [VERIFIED S21][S22] | EU yalnız Business/Enterprise [VERIFIED S17] |

Türkiye notu: hiçbir satırda Türkiye region'ı doğrulanmadı [UNVERIFIED]; KVKK yurt dışı aktarım değerlendirmesi ayrı iş. "Veri yurtdışına çıkmasın" isteyen müşteri için tek doğrulanabilir yol self-hosted açık model (Ollama / NIM / vLLM); vLLM bu çalışmada incelenmedi.

**Matrix sonucu / riskler:** "OpenAI-compatible" tek başına capability garantisi değildir (Ollama `tool_choice`, DeepSeek strict beta). Registry'de capability'ler **probe testi** ile doğrulanmalı. Yapılandırma ekranı tenant'a yalnız agent'ın gerektirdiği capability'leri sağlayan modelleri göstermeli. JSON Schema için ortak en dar alt küme (flat, az optional, `additionalProperties:false`) hedeflenmeli ve sonuç her zaman sunucuda Zod ile doğrulanmalı.

## 11. Stack sürüm tablosu

**doğrulama tarihi: 2026-12-22.** Aşağıdaki tablo [N06](notes/06-stack-backend-frontend.md) §1'den aynen taşınmıştır. npm satırlarında kaynak registry `latest` etiketidir. Etiket sürüm bilgisini kapsar; davranış test edilmedi.

| Teknoloji | Güncel stable / LTS | Destek penceresi / not | Kaynak | Durum |
|---|---|---|---|---|
| Node.js 26 "Lithium" | 26.15.1 (2026-12-17), LTS 2026-10-28 | EOL 2029-04-30 | https://nodejs.org/dist/index.json , https://raw.githubusercontent.com/nodejs/Release/main/schedule.json | [VERIFIED] |
| Node.js 24 "Krypton" | 24.24.0 | Maintenance 2026-10-20'den beri, EOL 2028-04-30 | aynı | [VERIFIED] |
| Node.js 27 (sıradaki) | Alpha | Current 2027-04-22, LTS 2027-10-20, EOL 2030-04-30. 27'den itibaren yılda bir major, her major LTS olur | https://github.com/nodejs/Release | [VERIFIED] |
| TypeScript | **7.1.2** (2026-12-17); 6.0.3 son 6.x | Geçiş notları: N06 §1.1 | https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/ | [VERIFIED] |
| pnpm | 12.30.1 | 12.0 (2026-08-26) Rust ile yeniden yazım | https://raw.githubusercontent.com/pnpm/pnpm.io/main/blog/releases/12.0.md | [VERIFIED] |
| Turborepo | 2.11.17 | `boundaries` hâlâ experimental | https://registry.npmjs.org/turbo | [VERIFIED] |
| Next.js | 16.5.3 | 16.x Active LTS; 15.x güvenlik yamaları 2027-01-31'e kadar | https://nextjs.org/support-policy | [VERIFIED] |
| React | 19.3.1 | | https://registry.npmjs.org/react | [VERIFIED] |
| NestJS | 12.7.4 (12.0.0: 2026-08-27) | ESM paketler | https://docs.nestjs.com/migration-guide | [VERIFIED] |
| .NET / ASP.NET Core | 11.0.1 (STS), 10.0.16 (LTS) | **Her ikisinin EOL'ü 2028-11-14**; .NET 8 ve 9 2026-11-10'da EOL | https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core | [VERIFIED] |
| Fastify | 5.12.10 (6.0 alpha) | | https://registry.npmjs.org/fastify | [VERIFIED] |
| Hono | 5.0.4 (5.0.0: 2026-12-08, iki haftalık major) | Node >=22.12 | https://registry.npmjs.org/hono | [VERIFIED] |
| tRPC / oRPC / ts-rest | 11.37.2 / 1.17.4 (2.0 beta) / 3.52.1 (2025-03-04) | | https://registry.npmjs.org/@ts-rest/core vb. | [VERIFIED] |
| Tailwind CSS | 4.3.5 | Minimum Chrome 111, Safari 16.4 | https://tailwindcss.com/docs/compatibility | [VERIFIED] |
| shadcn (CLI) | 4.24.1 | Kod kopyalama modeli; 2026-07'den beri default Base UI, Radix destekli, React Aria seçeneği | https://ui.shadcn.com/docs/changelog | [VERIFIED] |
| TanStack Table | 9.3.5 (9.0.0: 2026-08-04) | v8'den API değişiklikleri | https://registry.npmjs.org/@tanstack/react-table | [VERIFIED] |
| TanStack Query | 5.108.9 | | https://registry.npmjs.org/@tanstack/react-query | [VERIFIED] |
| React Hook Form | 7.94.0 (8.0 beta) | | https://registry.npmjs.org/react-hook-form | [VERIFIED] |
| Zod | 4.6.7 | Standard Schema | https://registry.npmjs.org/zod | [VERIFIED] |
| Vite | 8.4.5 | | https://registry.npmjs.org/vite | [VERIFIED] |
| Vitest | 5.1.2 (5.0.0: 2026-09-03) | Node ^22.12 / ^24 / >=26 | https://registry.npmjs.org/vitest | [VERIFIED] |
| Playwright | 1.66.1 | | https://registry.npmjs.org/playwright | [VERIFIED] |
| PostgreSQL | **19.0**; 18.7 | Her major 5 yıl: 19 → 2031-11, 18 → 2030-11. 14 EOL | https://www.postgresql.org/support/versioning/ | [VERIFIED] |
| Expo / React Native | expo 58.1.4 / react-native 0.89.1 | İleri faz. Expo 58'in hangi RN sürümünü pinlediği doğrulanmadı | https://registry.npmjs.org/expo | [VERIFIED] sürüm |
| Docker Compose | v5.8.1 | | https://github.com/docker/compose (git tags) | [VERIFIED] |

PostgreSQL notu: sayfa 19.0 ilk yayınını 2026-11-19 gösteriyor. PG19 yaklaşık bir aylık; ilk sürüm için **PostgreSQL 18** öneririm (yargı). Müşteri altyapısında sunulan sürümü de sınırlar.

**Diğer notlardan stack bileşenleri**

| Bileşen | Sürüm | Not |
|---|---|---|
| pgvector | 1.0.0 (2026-12-08) | [N03](notes/03-memory-and-retrieval.md) |
| pg-boss | 12.43.0 (2026-12-17) | [N04](notes/04-durable-execution-and-jobs.md) |
| Vercel AI SDK (`ai`) | 7.1.17 (2026-12-21) | [N02](notes/02-agent-frameworks-and-model-gateway.md) |
| MCP TypeScript SDK v2 | 2.6.0 (2026-12-17) | [N09](notes/09-integration-hub-and-marketing-repos.md) |

**Öneri (D-020, D-025):** Node 26 LTS, TypeScript 6.0.x (7.x araç zinciriyle henüz uyumsuz), pnpm + Turborepo, PostgreSQL 18 (19 bir aylık). Sürümler proje başlangıcında yeniden doğrulanır.

**Yeniden değerlendirme koşulları:** `typescript-eslint` ve diğer araçlar TS 7'yi destekleyince; PostgreSQL 19 olgunlaşınca (Türkçe stemmer güncellendiği için reindex gerekir); Drizzle 1.0 ve Prisma 8 GA olunca.

## Açık çelişkiler

Yalnız bir madde açık:

- **Claude API veri saklama süresi:** [N01](notes/01-claude-agent-sdk-and-terms.md)'e göre retention sayfası "varsayılan olarak saklanmaz", Claude Code data-usage sayfası "30 gün" diyor; §10'daki matris yalnız ilkini aktarır. Sözleşme ve yazılı teyitle kapanacak: [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) Ek B.
