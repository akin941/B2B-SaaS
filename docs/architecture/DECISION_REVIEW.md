# Decision Review Matrix — AI Business OS (Phase 0)

> **Durum:** Phase 0 çıktısı. Tarih: 2026-12-22. Buradaki her karar **Proposed** durumundadır; owner kararıyla `Accepted` / `Rejected` / `Deferred` olur, PoC sonucuyla `Validated` olur.
> **Bu dosya kanoniktir.** Diğer Phase 0 dokümanları bu kararlara dayanır; çelişki varsa bu dosya geçerlidir ve çelişki düzeltilir.

## Nasıl okunur

- **Kaynak:** `Owner` (proje sahibinin brief'teki kararı), `ChatGPT` (brief'te ChatGPT'ye atfedilen öneri), `Claude` (bu değerlendirmenin kendi önerisi).
- **Görüş:** Katılıyorum / Kısmen / Katılmıyorum / Doğrulama gerekli.
- **Kanıt:** `docs/research/notes/` altındaki araştırma notunun numarası (ör. `N01` = `01-claude-agent-sdk-and-terms.md`). Notlardaki her iddia kaynak URL'si ve `[VERIFIED]` / `[UNVERIFIED]` etiketi taşır.
- **Owner kararı:** `Evet` ise [OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md) içinde ilgili soru vardır.
- Lisans yorumları hukuki görüş değildir.

Varsayımlar (owner cevaplayana kadar geçerli): ekip 1–3 kişi + AI kodlama ajanları; ilk dikey toptan/dağıtım; V1'de bulut LLM kabul; özel kurulumda dışa çıkış izinli (air-gapped değil); ekibin ana dili TypeScript; DGS yalnız gereksinim kaynağı.

---

## 1. Ürün ve ticari model

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-001 | Tüm modül kataloğu (§5) uzun vadeli hedef (Owner) | Kısmen | Vizyon olarak geçerli. Yol haritası olarak en büyük risk: kapsam, ekibin kapasitesinin çok üstünde. Rakipler (Odoo 20, Frappe, Twenty, Dynamics 365) MCP ile kayıt oluşturan ajanları zaten sunuyor; "AI-native" tek başına ayırt edici değil (N08). | Yatay platform önce; tek dikey önce | V1 = **tek dikey, tek uçtan uca akış**. Katalog vizyon haritası olarak kalır; her yeni modül bir müşteri ihtiyacıyla gerekçelendirilir. | Evet (O-02) |
| D-002 | Tek kod tabanı, iki dağıtım: SaaS + özel kurulum (Owner) | Katılıyorum | Doğru; ancak her ek servis her müşteri kurulumunda çoğalır, sürüm kayması destek maliyeti doğurur. | Yalnız SaaS; ayrı ürünler | Özel kurulum = **aynı image, aynı şema, tek tenant**. Desteklenen sürüm penceresi tanımlanır (güncel ve bir önceki). Zorunlu veri deposu yalnız PostgreSQL + S3-uyumlu depolama. | Evet (O-05) |
| D-003 | Müşteriye özel fork yok; konfigürasyon, özel alan, workflow, pack, eklenti (Owner) | Katılıyorum | Fork, iki dağıtım modelini sürdürülemez kılar. | — | Tenant'a özel kod ve `eval` yok. İhtiyaç konfigürasyonla çözülemiyorsa modüle genel özellik olarak eklenir. | Hayır |
| D-004 | Mimari; plan, seat, modül hakkı, kullanım bazlı faturalama, BYOK, bütçe desteklesin (Owner) | Katılıyorum | Faturalama arayüzü geç gelebilir, ama ölçüm sonradan eklenemez. SDK'ların maliyet alanları tahmindir, faturalamada kullanılamaz (N01). | Üçüncü taraf ölçüm aracı | İlk günden: **entitlement tablosu** + **yalnız eklemeli kullanım defteri** (tenant, aktör, ajan, model, token, maliyet). Faturalama arayüzü M4. | Hayır |

## 2. Mimari prensipler

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-010 | Modular monolith first; microservice ve Kubernetes yok (Owner) | Katılıyorum | Küçük ekip ve özel kurulum için doğru. Risk: sınırlar yalnız niyetle kalırsa aşınır. | Microservices | Modül başına paket, `exports` ile açık public API, dependency-cruiser ile CI'da zorlanan sınırlar. Ajan worker'ı ayrı süreç olarak çalışabilir, aynı kod tabanından. (N06) | Hayır |
| D-011 | Event-driven business operations where appropriate (Owner) | Katılıyorum | Mesaj broker'ı V1'de gereksiz bileşen. | Kafka, NATS, Redis streams | **Transactional outbox** PostgreSQL içinde; tüketim pg-boss ile. Broker ancak ölçülen ihtiyaçla. (N04) | Hayır |
| D-012 | Metadata-driven modules, configuration-driven customization (Owner) | Kısmen | Inner-platform riski: kendi migration motoru, üst üste binen override'lar, veritabanında kod. Referans ERP'lerin tarihi bu tuzaklarla dolu (N08). | Tam metadata (Frappe, Twenty); tam code-first | **Code-first çekirdek** (kimlik, izin, defter, vergi, stok, belge yaşam döngüsü, domain action'ları) + **metadata uzantı** (özel alan, görünüm, form, şablon, pack, modülün ilan ettiği action'lardan workflow). | Hayır |
| D-013 | API-first (Owner) | Katılıyorum | DGS'de her AI yeteneği elle araç + katalog + bayrak + politika + test istiyordu (N12). | — | **Tek action/query kaydı (registry)**: REST/OpenAPI, arayüz, workflow ve AI araçları aynı kayıttan türetilir. | Hayır |
| D-014 | Internationalization by design (Owner) | Katılıyorum | Türkçe büyük/küçük harf (İ/ı), sıralama ve tam metin arama özel dikkat ister (N03). | — | İlk günden TR + EN; para birimi, vergi ve tarih yerelleştirmesi domain katmanında; ICU collation. | Hayır |

## 3. Teknoloji stack'i

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-020 | TypeScript monorepo, pnpm workspaces, Turborepo (ChatGPT) | Katılıyorum | Tek dil; AI ekosistemi ve MCP SDK'ları TypeScript'te güçlü. | Nx, Bun workspaces | pnpm + Turborepo. Node 26 LTS, TypeScript 6.0.x (7.x araç zinciriyle henüz uyumsuz). Sürümler proje başlangıcında yeniden doğrulanır. (N06) | Hayır |
| D-021 | Backend: NestJS (ChatGPT) | Kısmen | NestJS savunulabilir; ancak Node'un yerel TypeScript desteği decorator dönüştürmüyor, yapısal sürtünme var. Modül sınırları DI konteyneriyle değil paket sınırlarıyla zorlanabilir. Puanlama yargıdır, ölçüm değil. (N06) | NestJS 12; Hono | **Fastify 5 + Zod 4 + OpenAPI + açık bağımlılık kurulumu.** NestJS ikinci seçenek. | Evet (O-07) |
| D-022 | Alternatif backend: ASP.NET Core (ChatGPT) | Katılmıyorum (koşullu) | .NET teknik olarak güçlü, resmî Anthropic ve MCP SDK'ları var. Ancak iki dil, paylaşılan tip kaybı ve ayrı araç zinciri demek. | — | Yalnız ekip esasen C# biliyorsa yeniden açılır. | Evet (O-07) |
| D-023 | Frontend: Next.js (ChatGPT) | Katılmıyorum (uygulama kabuğu için) | Kimlik doğrulamalı, veri yoğun uygulama; sunucu bileşenlerinden kazanç az. Yavaş güncellenen özel kurulumlarda framework sunucu açıkları risk (N06, ikincil kaynak). | Next.js; React Router 8 SPA mode | **Vite SPA + TanStack Router.** Next.js yalnız herkese açık site için. Bağımlılıklarda bekleme süreli sürüm politikası (TanStack Router ailesi Mayıs 2026'da tedarik zinciri saldırısı yaşadı). | Evet (O-08) |
| D-024 | Tailwind, shadcn/ui, TanStack Table, React Hook Form (ChatGPT) | Katılıyorum | Lisans temiz, bakım aktif (N06). | — | Adopt. | Hayır |
| D-025 | Veri platformu: Supabase (ChatGPT) | Katılmıyorum (bağımlılık olarak) | Self-hosted Supabase 11 container, tek proje, yönetilen yedek/PITR yok; Türkiye bölgesi yok; `postgres` rolü RLS'i atlar (N05). "Vendor independence" ve özel kurulum hedefleriyle çelişir. | Hosted Supabase'e tam bağlanmak | **Sözleşme düz PostgreSQL 18 + pgvector.** Hosted Supabase yalnız yönetilen PostgreSQL seçeneği olabilir. Self-hosted Supabase özel kurulumlara paketlenmez. PostgreSQL 19'a geçiş, Türkçe stemmer değiştiği için reindex gerektirir; ilk sürümde 18. | Evet (O-06) |
| D-026 | Supabase Auth (ChatGPT) | Katılmıyorum | B2B için organizasyon kavramı yok, SCIM deneysel, makine kimliği akışı yok (N05). | Keycloak, Zitadel (AGPL), Ory, WorkOS | **Auth port arkasında.** Better Auth PoC; yedek Keycloak. Organizasyon, rol, ajan kimliği kendi tablolarımızda. | Hayır (PoC-10) |
| D-027 | Supabase Storage (ChatGPT) | Katılmıyorum | Aynı bağımlılık sorunu. MinIO topluluk deposu bakımsız ve AGPL (N05). | — | **Storage port, S3-uyumlu.** Bulutta R2; özel kurulumda müşterinin S3'ü veya PoC ile seçilen sunucu. | Hayır |
| D-028 | pgvector (ChatGPT) | Katılıyorum | 1.0.0 çıktı; iterative scan varsayılan (N03). | Ayrı vektör veritabanı | Adopt. Her vektörde model ve boyut saklanır. | Hayır |
| D-029 | Veri erişim katmanı belirtilmemiş | — | RLS için transaction kapsamlı oturum değişkeni ve ham SQL kaçış yolu gerekir. Prisma 8 ve Drizzle 1.0 hâlâ RC (N06). | Drizzle, MikroORM, Prisma | **Kysely + SQL migration'ları** (Claude). | Hayır |
| D-030 | Background execution: pg-boss (ChatGPT) | Katılıyorum (kuyruk için) | MIT, yalnız PostgreSQL. Ancak adım hafızası vermez; heartbeat varsayılan kapalı; eşzamanlılık sınırı (`groupConcurrency`) yalnız kuyruk bazlı, kuyruklar arası tenant sınırı yok; tek ağırlıklı bakımcı (N04). | BullMQ, Graphile Worker, Temporal | **pg-boss** olağan işler için + D-054. | Hayır |
| D-031 | Alternatif: Trigger.dev (ChatGPT) | Katılmıyorum (bağımlılık olarak) | Self-host'ta checkpoint yok; 9+ servis; yığınında AGPL ve SSPL bileşenler (N04). | — | Yalnız mimari referans. | Hayır |
| D-032 | Observability: OpenTelemetry + Langfuse (ChatGPT) | Kısmen | Langfuse self-host ağır (yaklaşık 11 vCPU / 25,5 GiB); sunucu tarafı maskeleme, proje düzeyi RBAC ve audit log Enterprise'da. GenAI semantic conventions hâlâ `development` (N07). | Phoenix (ELv2), Opik | OpenTelemetry ince sarmalayıcı arkasında. **Langfuse yalnız geliştirme aracı** (sentetik veri). Ölçüm kendi defterimizde (D-004). | Hayır |
| D-033 | Testing: Vitest, Playwright, integration, DB, AI eval, E2E (ChatGPT) | Katılıyorum | Eksik olan: tenant sızıntı ve yetki testlerinin otomatik üretimi. | — | Adopt + D-061 sızıntı paketi + D-056 eval kapıları. | Hayır |
| D-034 | Docker, Compose, VPS, Cloudflare, GitHub Actions (ChatGPT) | Katılıyorum | Asgari operasyon ilkesine uygun. | Kubernetes | Adopt. Otomatik deploy ve rollback ilk günden (N12 dersi). | Hayır |
| D-035 | Mobil: React Native + Expo, ertelenmiş (ChatGPT) | Katılıyorum | — | PWA | Defer. API-first olduğu için sonradan eklenebilir. | Hayır |

## 4. AI çekirdeği

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-040 | Ana AI runtime: Claude Agent SDK (Owner) | Katılmıyorum (çekirdek olarak) | SDK kapalı lisanslı; oturum başına `claude` alt süreci (326 MB binary; resmî başlangıç 1 CPU / 1 GiB / 5 GiB); durum yerel diskte; Claude dışı model yok; izin listesindeki araçlar `canUseTool`'a ulaşmaz. Claude Code yasal sayfasındaki "son kullanıcı adına aracılık" maddesinin SDK tabanlı SaaS'ı kapsayıp kapsamadığı belirsiz (N01). | Managed Agents (beta, ZDR dışı; self-host lisansı binary'nin müşteriye dağıtımını yasaklıyor) | **Kendi agent döngümüz** `AgentRuntime` arayüzü arkasında, oturum durumu PostgreSQL'de. Döngü (durum makinesi, politika kancaları, adım günlüğü) bizimdir; sağlayıcı bağdaştırıcısı ve akış için Vercel AI SDK mı, doğrudan sağlayıcı SDK'ları mı kullanılacağına PoC-1 karar verir. Agent SDK yalnız **izole worker** rolünde (belge/araştırma işleri) ve yalnız PoC-1 + Anthropic'ten yazılı teyit sonrası. | Evet (O-01) |
| D-041 | Custom provider gateway (ChatGPT) | Katılıyorum | Hazır gateway'ler ya ayrı servis ya lisans/tedarik riski taşıyor (LiteLLM ele geçirilmiş sürüm, Helicone GPL) (N02). | LiteLLM, Portkey, OpenRouter'a tam bağlanmak | **Monolith içinde `model-gateway` modülü:** anahtar kasası, yönlendirme, ölçüm, bütçe rezervasyonu, capability kaydı. | Hayır |
| D-042 | Tek sağlayıcıya bağımlı olmamak (Owner) | Kısmen | Sağlayıcılar eşit değil: prompt caching, PDF girişi, citations, thinking soyutlamadan sızar. Tam eşitlik vaadi en düşük ortak paydaya indirir. | Yalnız Claude; tam eşitlik | **"Claude-first, sözleşmeyle taşınabilir":** `ModelPort` + capability kaydı + sağlayıcı uyumluluk eval'leri. Desteklenen sağlayıcılar kademeli (Tier 1 tam test, Tier 2 en-iyi-çaba). Sağlayıcı bağdaştırıcısı adayı Vercel AI SDK'nın (Apache-2.0) seçili bileşenleri; Claude'a özgü yetenekler soyutlamadan sızarsa doğrudan sağlayıcı SDK'sı. Seçim PoC-1 ile. | Evet (O-01, O-03) |
| D-043 | OpenRouter (Owner) | Kısmen | Koşulları (2026-08-31) modellere API erişiminin yeniden satışını yasaklıyor; BYOK hata verince varsayılan olarak platform kredisine düşüyor (N02). | — | Yalnız **isteğe bağlı sağlayıcı bağdaştırıcısı** ve müşteri BYOK yolu. Platform anahtarı modeli üstüne kurulmadan önce yazılı teyit. | Evet (O-09) |
| D-044 | Abonelik kimlik bilgileriyle (Pro/Max) üçüncü taraf hizmet verilmez (Owner) | Katılıyorum — **Validated** | Resmî koşullarla doğrulandı (N01). | — | Yalnız API anahtarı, Bedrock, Vertex, Foundry. Subscription proxy mimarisi yok. | Hayır |
| D-045 | MCP entegrasyonu, MCP Gateway (ChatGPT/Owner) | Katılıyorum | MCP spec 2026-07-28 kırıcı yeniden tasarım (stateless); SDK v2 güncel, v1 bakımı Ocak 2027 sonuna kadar. Google Workspace AI ajanları için MCP'yi zorunlu kılıyor (N09, N10). | — | MCP TypeScript SDK **v2** adopt. MCP istemcisi birinci sınıf connector türü. Dahili araçlar kendi kaydımızdan gelir; MCP dışa sunum biçimlerinden biridir. Agent SDK hâlâ MCP SDK v1 istediği için, kullanılırsa izole worker'da kendi bağımlılığıyla kalır. | Hayır |
| D-046 | AI tüm yetkili veriyi keşfedebilsin; dinamik salt-okunur sorgu (Owner) | Kısmen | Oturum değişkenine dayalı RLS, SQL injection'a ve ham SQL çalıştıran bir AI aracına karşı korumaz (N05). | Ham SQL + salt-okunur rol; yalnız sabit araçlar | **Tipli sorgu katmanı:** AI bir sorgu AST'si üretir; backend tenant ve yetki koşullarını ekleyip SQL'e derler. Şema keşfi modül manifestlerinden. Ham SQL V1'de yok. | Hayır (PoC-2) |
| D-047 | Her modül için AI capability contract / Module Manifest (Owner) | Katılıyorum | Projenin en güçlü fikri. | — | Tipli TypeScript manifest: bağımlılıklar, entity'ler, query'ler, action'lar (READ / SEARCH / WRITE / DESTRUCTIVE sınıfı), event'ler, izinler, migration'lar. (N08, N09) | Hayır |
| D-048 | Üç deneyim: geleneksel panel, her yerde asistan, conversation-first (Owner) | Katılıyorum | Üçü aynı protokol ve aynı action kaydı üzerinde olmazsa üç ayrı ürün olur. | — | Sıra: panel (temel) → bağlama duyarlı asistan → conversation workspace. Tek protokol. | Hayır |
| D-049 | Structured response protocol ve AI UI action model (Owner) | Katılıyorum | Hazır protokollerin hiçbiri "önerilen" ile "gerçekleştirilen" ayrımını güvenlik sınırı olarak vermiyor; AI SDK onayları HMAC olmadan istemciden taklit edilebilir (N02). | AG-UI, A2UI, MCP Apps | Taşıma: AI SDK akış protokolü. **`UIBlock` ve `ProposedAction` yaşam döngüsü bizim.** "Executed" durumunu yalnız backend yazar. | Hayır (PoC-3) |
| D-050 | Hafıza: PostgreSQL, pgvector, hybrid retrieval, structured records, event history (ChatGPT) | Katılıyorum | — | — | V1: **PostgreSQL içinde kaynaklı, çift zamanlı fact tablosu + pgvector + tam metin/trigram + RRF.** Görünürlük kapsamı yetki modelindeki organizasyon ağacını kullanır (organizasyon, departman, ekip, kullanıcı, ajan). Kaynak bazlı saklama süresi (connector politikaları, D-082). | Hayır (PoC-7) |
| D-051 | Knowledge graph; mem0, Graphiti (ChatGPT) | Katılmıyorum (V1 için) | mem0 OSS yalnız ekleme yapıyor, silme sonrası metin kalıyor; Graphiti Python-only; desteklediği başlıca graph veritabanları GPL veya SSPL (Neo4j Community, FalkorDB), Apache lisanslı seçeneğin olgunluğu kanıtsız (N03). | — | mem0: mimari referans. Graphiti: Defer, ölçülen tetikleyiciyle PoC. | Hayır |
| D-052 | V1'de bağımsız OCR motoru yok; LLM vision + hafif parser (Owner) | Katılıyorum (hipotez olarak) | TIFF, XLSX, DOCX, PPTX API'ye doğrudan girmiyor; taranmış PDF alıntılanamıyor; citations ile structured outputs birleşmiyor (N01). Türkçe belgede ölçüm yok. | Baştan OCR | **Tek Document Intelligence hattı:** deterministik parser → LLM çıkarım → deterministik doğrulama → inceleme kuyruğu. e-Fatura XML ve karekod deterministik ayrıştırılır, LLM'e gönderilmez. OCR kararı benchmark'la (N07). | Hayır (PoC-6) |
| D-053 | Otonom ajanlar; yetkili olağan iş sürekli onay istemesin (Owner) | Katılıyorum | DGS'de her şeyin onay kuyruğuna gitmesi AI'ı süreçlerin dışında bıraktı (N12). Tersi de riskli: harici içerikle yönlendirilen ajan. | Her şey onaylı; tam otonom | **Risk kademeli politika:** taslak → satır içi onay → geri alınabilir otomasyon → bütçeli otonom. Güvenilmeyen içerikle "kirlenmiş" çalışmada yazma ve dış eylemler onaya yükselir. Politika motoru modelin dışında. Action sınıfı (D-047) modülün ilan ettiği sabit özelliktir; otonomi kademesi tenant politikasıdır ve sınıf, geri alınabilirlik, dış etki, tutar ve taint bilgisinden gereken onayı hesaplar. Connector üzerinden dış sisteme yazma varsayılan olarak onaylıdır; tenant belirli action'lar için gevşetebilir. **Platform sınırı:** Anthropic kullanım politikası yüksek riskli alanlarda (kişilerin finansı, geçimi, istihdamı, hukuki hakları gibi) nitelikli insan onayı ve AI kullanımının açıklanmasını şart koşuyor (N01); bu alanlara giren action'larda insan onayı tenant tarafından kapatılamaz. Hangi action'ların bu kapsama girdiği netleştirilmelidir. | Hayır |
| D-054 | Durable execution (Owner) | Katılıyorum | Kuyruk bunu çözmez. Kendi günlüğümüz küçük bir workflow motoru yazmaktır (N04). | DBOS Transact (kütüphane MIT; yönetim konsolu kapalı), Temporal | **Kendi adım günlüğü** (lease, fencing token, araç niyeti/sonucu, idempotency anahtarı) `AgentRunExecutor` arayüzü arkasında. DBOS aynı testlerle PoC'de yarışır. | Hayır (PoC-8) |
| D-055 | Agent Studio (Owner) | Kısmen | Arayüz erken; kavram erken gerekli. | — | Ajan tanımı ilk dikeyden itibaren **konfigürasyon** (pack'in parçası). Studio arayüzü M5. | Hayır |
| D-056 | AI evaluation framework (Owner) | Katılıyorum | Evalite kullanımdan kalkmış; promptfoo OpenAI'a ait (N07). | promptfoo, Braintrust | Vitest tabanlı; iki tenant'lı tohumlanmış veritabanı; durum ve araç çağrısı doğrulaması. **Yetki, tenant izolasyonu ve yinelenen işlem testlerinde eşik %100.** Model veya runtime değişikliğinde tam koşum. | Hayır |
| D-057 | Headroom ile context sıkıştırma (Owner) | Katılmıyorum (ürün bağımlılığı olarak) | Kayıplı; sayı ve ID kaybı riski; tüm LLM trafiğini proxy'ler; telemetri varsayılan açık (N03, N11). | Sağlayıcı prompt caching, compaction | Kullanılmaz. Token bütçesi kendi context motorumuzda. | Hayır |

## 5. Yetkilendirme ve tenancy

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-060 | Basit arayüz, güçlü backend; RBAC/ABAC/ReBAC/OpenFGA karşılaştır (Owner/ChatGPT) | — | DGS'de izinler dört kaynaktan birleşiyordu ve "neden erişebiliyor?" sorusunun tek cevap yeri yoktu (N12). OpenFGA liste sorguları yaklaşık 1.000 nesnenin üstünde pratik değil (N05). | OpenFGA, Cerbos, SpiceDB | **Uygulama içi RBAC + veri kapsamı** (own / team / department / organization) + az sayıda koşul. Tek organizasyon ağacı (tüzel kişi → şube → departman → ekip); rol ataması isteğe bağlı olarak bir alt ağaca bağlanır, böylece şirket/şube kısıtı ayrı bir mekanizma gerektirmez. Tek politika motoru, **"neden erişebiliyor" açıklama ekranı**, deploy ile senkron izin kataloğu. **OpenFGA: Defer.** | Hayır |
| D-061 | Multi-tenant by design; tenant isolation her bileşende (Owner) | Katılıyorum | — | Şema veya veritabanı başına tenant | **Paylaşılan şema + `tenant_id` + FORCE RLS**; RLS'i atlamayan ayrı uygulama rolü; transaction başına `SET LOCAL`. İzolasyon depolama yolu, vektör, önbellek, iş, ajan oturumu, log, arama ve rapor için de tanımlanır. CI'da sızıntı paketi. | Hayır (PoC-4) |
| D-062 | Supabase RLS (ChatGPT) | Kısmen | RLS tek başına birincil yetki olamaz (D-046 gerekçesi). | — | Birincil yetki backend'de (API guard + domain servisi + sorgu filtresi). **RLS ikinci savunma hattı.** | Hayır |
| D-063 | AI kullanıcıdan geniş yetkili olmasın; ajanlara ayrı service identity (Owner) | Katılıyorum | — | — | "Kullanıcı adına" = kullanıcı ∩ ajan kapsamı. Otonom ajan = açıkça atanmış service identity. Her arka plan işinde tenant ve aktör zorunlu. | Hayır |
| D-064 | Platform yönetimi ile müşteri verisi erişimi ayrı; destek erişimi yetkili ve kayıtlı (Owner) | Katılıyorum | — | — | Süper admin varsayılan olarak tenant verisini göremez. Destek erişimi süreli, gerekçeli, tenant onaylı ve audit'li. Acil durum (break-glass) erişimi ayrı bir yoldur: iki kişi onayı (ekip buna elvermiyorsa tenant'ın açık onayı), otomatik tenant bildirimi ve sonradan inceleme. | Hayır |
| D-065 | Auditability; ajan eylemleri ve önemli veri değişiklikleri izlenebilir (Owner) | Katılıyorum | Audit'e her şeyi yazmak, silme hakkı ve veri minimizasyonuyla çatışır. | — | İş kaydı değişiklikleri alan düzeyinde, tenant verisi olarak aynı izolasyonla tutulur; hassas alanlar maskelenir. Prompt, model yanıtı, belge ve hafıza içeriği log, iz ve audit'e kopyalanmaz; kimlikle referans verilir. Saklama süresi tenant ayarıdır. | Evet (O-15) |

## 6. Konfigürasyon ve Industry Pack

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-070 | Industry Pack sistemi (Owner) | Katılıyorum | Kötü emsaller: Frappe'de domain kapatılınca özel alan tanımları siliniyor; Odoo paketleri koda kaçıyor (N08). | — | Pack **yalnız veri** (JSON + JSON Schema), kod içermez. Kararlı kimlikler, dry-run, uygulama günlüğü, üç yönlü yükseltme, konfigürasyon rollback'i. Pack değiştirmek veri silmez, alan tipini değiştirmez, tenant düzenlemesinin üzerine yazmaz, izni sessizce genişletmez. | Hayır |
| D-071 | Custom fields (Owner) | — | Tenant başına DDL binlerce tenant'ta sürdürülemez. | Gerçek sütun (Frappe), şema başına tenant (Twenty), EAV | **JSONB (değişmez alan kimliğiyle) + indeksli/benzersiz alanlar için tipli yan tablo.** Riskler: planlayıcı istatistikleri, yan tablo kayması. | Hayır (PoC-5) |
| D-072 | Company Configuration Engine; AI ile otomatik yapılandırma (Owner) | Katılıyorum | AI çıktısı doğrudan uygulanamaz. | — | AI → tipli konfigürasyon (Zod / JSON Schema) → doğrulama → önizleme (diff) → insan onayı → uygulama günlüğü. Çıktı bir pack + tenant override'ıdır. | Hayır |
| D-073 | Modül etkinleştirme / devre dışı bırakma (Owner) | — | — | — | `deployed → entitled → enabled → purged`. Devre dışı: gizler ve durdurur, veriyi korur. Kalıcı silme ayrı, onaylı işlem. | Hayır |
| D-074 | Low-code: Module, Form, Dashboard, Report, Workflow Builder (Owner) | Kısmen | En yüksek inner-platform riski. | — | V1: özel alan + görünüm + pack. Workflow Builder kısıtlı biçimde M5. Module Builder: Defer. | Hayır |

## 7. Entegrasyonlar ve iş alanları

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-080 | Nango (ChatGPT) | Katılmıyorum | ELv2; ücretsiz self-host yalnız auth ve proxy; sync, webhook, MCP, RBAC, audit Enterprise'da (N09). | Composio (Mayıs 2026 ihlali), Paragon, Merge | **Kendi ince OAuth/token modülümüz** (`openid-client` veya `oauth4webapi`, MIT). İlk 3–5 connector için build. | Hayır |
| D-081 | Activepieces (ChatGPT) | Kısmen | Gömme ve özel OAuth uygulamaları ticari `ee` altında (N09). | n8n (gömme ticari anlaşma ister) | Yalnız mimari referans: action sınıflandırması ve trigger yaşam döngüsü. | Hayır |
| D-082 | Reusable connector contract (Owner) | Katılıyorum | Platform koşulları tek tip veri gölüyle çatışıyor: Google türetilmiş veriyi 30 günle sınırlıyor, LinkedIn verisi AI girdisi olamıyor, Slack kalıcı indekslemeyi yasaklıyor (N10). | — | Sözleşmeye **connector başına veri politikası** eklenir: LLM'e girebilir mi, saklama süresi, türetilmiş veri TTL'i, provenance. Şifreleme anahtarı yoksa sistem başlamaz. | Hayır |
| D-083 | İlk entegrasyonlar (Owner listesi) | Kısmen | Onay süreçleri aylar sürebilir (N10). | — | Düşük onay riskli set, aşamalı: **M3** Microsoft 365 (delegated), IMAP/SMTP, bir e-belge özel entegratörü; **M5** Gmail yalnız gönderim + `drive.file`, Telegram, Trendyol/WooCommerce, bir ödeme sağlayıcısı. Meta, Google restricted scope, Google Ads, LinkedIn başvuruları erken başlar. | Evet (O-10) |
| D-084 | Social Media Studio, Marketing & Growth (Owner) | Kısmen | TikTok otonom yayına izin vermiyor; LinkedIn AI yanıtını yasaklıyor; WhatsApp serbest yanıtları ücretli (N10). Postiz, Mautic, listmonk copyleft (N09). | "Mevcut aracını bağla" connector'ları | **Defer (M6).** Önce "mevcut Matomo / Mautic'i bağla". Kod alınmaz. | Hayır |
| D-085 | Kendi finans/muhasebe modülü + Türkiye uyumu (Owner) | Kısmen | e-Fatura bir özel entegratör üzerinden yürür; resmî muhasebe ayrı bir uzmanlık ve mevzuat yükü (N10). | Resmî muhasebeyi baştan yazmak | V1–M3: **ön muhasebe** (cari, fatura, tahsilat/ödeme) + e-belge entegratörü. Resmî muhasebe: M3'te muhasebeciye dışa aktarım dosyası, API entegrasyonu M5 sonrası. Genel muhasebe defteri: Defer. | Evet (O-11) |
| D-086 | E-posta: merkezi ajan hesabı ve kullanıcının kendi hesabı (Owner) | Katılıyorum | Gmail restricted scope yıllık güvenlik denetimi (CASA) gerektirir (N10). | — | İki kimlik türü ayrı bağlantı kaydı ve ayrı kapsam. Microsoft 365 önce. | Hayır |

## 8. Güvenlik ve uyum

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-090 | KVKK ve GDPR ilk günden (Owner) | Katılıyorum | Anthropic birinci taraf API'de AB bölgesi yok; AB yerleşimi Bedrock veya Vertex ile. KVKK'da yurt dışına sürekli aktarım açık rızaya dayandırılamıyor; standart sözleşme ve bildirim gerekir (N01, N10 — hukuki görüş değil). | Yerel/self-hosted model | LLM sağlayıcısı alt işleyen olarak sözleşmeye bağlanır. Veri işleme politikası **tenant ayarıdır** (bölge, sağlayıcı, saklama). Hukuk danışmanlığı Phase 0.5'te başlar, gerçek müşteri verisinden (M3) önce tamamlanır. | Evet (O-03) |
| D-091 | Harici içerik güvenilmeyen veri; prompt güvenlik mekanizması değil (Owner) | Katılıyorum | Araştırma sırasında bir belge sayfasında ajanı yönlendirmeye çalışan gömülü talimat görüldü (N05). | — | Model dışı politika katmanı: yapışkan "taint", kirlenmiş çalışmada yazma/dış eylem onayı, çıkış (egress) izin listesi, ayrıcalık ayrımı. | Hayır |
| D-092 | Credential management, secret rotation, encryption (Owner) | Katılıyorum | Nango ve Postiz anahtar yoksa token'ları düz metin saklayabiliyor (N09). | — | Kimliği doğrulanmış şifreleme (AES-256-GCM); anahtar yoksa başlamayı reddet; tenant başına sarılı veri anahtarı (envelope encryption), tenant silmede anahtar imhası; rotasyon. | Hayır |
| D-093 | Dependency ve supply chain security (Owner) | Katılıyorum | 2026'da TanStack Router, LiteLLM, Composio olayları (N02, N06, N09). | — | Sürüm sabitleme, bekleme süreli güncelleme, lisans taraması, CI'da SBOM. Üçüncü taraf skill/hook için inceleme prosedürü (N11). | Hayır |
| D-094 | Referans repolardan yararlanma (ChatGPT) | Kısmen | Twenty AGPL + ticari dosyalar, ERPNext GPL-3, Odoo sektör paketleri kapalı lisanslı (N08). | — | **Clean-room pratiği:** referans kodu okuyan yalnız davranış notu yazar; kod, tanımlayıcı, şema adı, seed verisi taşınmaz. Referans repolar ürün deposunun ve kodlama ajanı bağlamının dışında tutulur. | Evet (O-04) |

## 9. Süreç ve yol haritası

| ID | Mevcut öneri (kaynak) | Görüş | Gerekçe ve riskler | Alternatifler | Öneri | Owner kararı |
|---|---|---|---|---|---|---|
| D-100 | Önerilen geliştirme araçları ve skill paketleri (Owner/ChatGPT) | Kısmen | Çakışan metodolojiler, sürekli yüklenen context, hook'lar tedarik zinciri riski; Ruflo'da bildirilen RCE açığı (N11). | — | **Superpowers** (sabit commit) tek metodoloji; Matt Pocock'tan seçili domain/tasarım skill'leri; Ponytail yalnız talep üzerine denetim; Impeccable sandbox PoC sonrası; Diagram Design gerektiğinde. Ruflo, Headroom, Graphify, Taste Skill: kullanılmaz veya ertelenir. | Hayır |
| D-101 | Roadmap Phase 1–7 yatay katmanlar (ChatGPT) | Katılmıyorum | Aylarca altyapı, çalışan iş senaryosu yok. En kritik denen Configuration Engine ve pack'ler Phase 6'da. | — | **PoC sprint → ince dikey dilim → ilk satılabilir akış → pilot.** Ayrıntı: [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md). | Evet (O-02) |
| D-102 | Dokümantasyon yapısı (ChatGPT) | Katılıyorum | — | — | Önerilen yapı + `docs/research/notes/` (ham araştırma) + `docs/decisions/adr/` (kısa ADR'ler). | Hayır |
| D-103 | Yöntem: GitHub tabanlı, kabul kriterleri, CI/CD, bağımsız inceleme, ADR, worktree (Owner) | Katılıyorum | DGS'de kural ve karar külliyatı çok büyüdü; süreç yükü ciddi (N12). | — | Hafif yönetişim: kısa ADR, otomatik changelog, otomatik deploy/rollback. Güvenlik ayarı, sürüm bayrağı ve tenant hakkı ayrı kavramlar. | Hayır |

---

## Ek A — Kararları doğrulayan PoC'ler

PoC kapsamları: [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md). Ortak sentetik veri seti ve asgari eval altyapısı (D-056) bütün PoC'lerin ön koşuludur ve dalga 1'in başında kurulur.

| PoC | Doğruladığı kararlar |
|---|---|
| PoC-1 Agent runtime karşılaştırması | D-040, D-042 |
| PoC-2 Veri/şema keşfi ve modül sözleşmesi | D-013, D-046, D-047 |
| PoC-3 Yetkili araç çalıştırma ve `ProposedAction` | D-049, D-053, D-063 |
| PoC-4 Tenant izolasyonu | D-029, D-061, D-062 |
| PoC-5 Dinamik modül konfigürasyonu | D-070, D-071, D-073 |
| PoC-6 Belge zekâsı benchmark'ı | D-052 |
| PoC-7 Hybrid hafıza retrieval | D-050, D-051 |
| PoC-8 Arka plan ajan çalıştırma | D-030, D-054 |
| PoC-9 Sağlayıcı uyumu ve AI maliyeti | D-004, D-041, D-042 |
| PoC-10 Auth ve depolama portları | D-026, D-027 |

PoC'si olmayan ve owner kararıyla kesinleşen başlıca kararlar: D-001, D-002, D-021, D-023, D-025, D-043, D-083, D-085, D-090.

## Ek B — Doğrulanamayan ve yazılı teyit gereken konular

| Konu | Neden önemli | Nasıl kapanır |
|---|---|---|
| Claude Code yasal sayfasındaki "son kullanıcı adına aracılık" maddesinin Agent SDK tabanlı SaaS'ı kapsayıp kapsamadığı | D-040 | Anthropic'e yazılı soru |
| SaaS içinde müşteri BYOK'unun Anthropic koşullarındaki yeri | D-043, O-09 | Anthropic'e yazılı soru |
| Standart API veri saklama süresi (bir sayfa "varsayılan olarak saklanmaz", diğeri "30 gün") | D-090 | Sözleşme ve yazılı teyit |
| OpenRouter'ın yeniden satış maddesinin platform anahtarı modeline uygulanışı | D-043 | OpenRouter'a yazılı soru |
| KVKK yurt dışı aktarım yükümlülükleri ve sağlayıcıların standart sözleşme durumu | D-090 | Hukuk danışmanlığı |
| ELv2, AGPL ve GPL lisanslı servislerin ürünle birlikte dağıtımı | D-094 | Hukuk danışmanlığı; varsayılan: dağıtma |
| Transaction pooler altında `SET LOCAL` davranışı | D-061 | PoC-4 |
| Sağlayıcı kullanım politikasındaki "yüksek riskli alan" tanımının hangi iş action'larını kapsadığı (ör. müşteri kredi limiti, personel kararları) | D-053 | Politika metninin elle okunması; gerekirse yazılı soru |
| Türkçe belgelerde çıkarım doğruluğu; görev başına maliyet; oturum başına kaynak tüketimi | D-052, D-004, D-040 | PoC-6, PoC-9, PoC-1 |
