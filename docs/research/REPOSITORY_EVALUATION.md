Durum: Proposed — Phase 0, 2026-12-22

# Repository Evaluation — AI Business OS

Bu doküman, araştırma notlarında (`notes/01`–`notes/16`) incelenen repository'leri tek yerde toplar. Kararların kanonik kaynağı [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) dosyasıdır (`D-xxx` kimlikleri oraya aittir).

**Okuma kuralları**

- Ürün kapalı kaynak ve ticaridir; iki dağıtım vardır: SaaS ve müşteri altyapısına kurulum (on-prem).
- Hiçbir araç kurulmadı veya çalıştırılmadı. Sürüm, lisans ve bakım bilgileri 2026-12-22 tarihli okumalardır.
- `[UNVERIFIED]` = ikincil kaynak, çıkarım veya doğrulanamayan bilgi. Kanıt ve kaynak URL'leri ilgili nottadır (`N01`–`N16` bağlantıları; N16, N01/N02'nin iki tespitini düzeltir).
- **Final recommendation** değerleri: `ADOPT`, `ADOPT SELECTED COMPONENTS`, `PROOF OF CONCEPT`, `ARCHITECTURAL REFERENCE`, `DEVELOPMENT TOOL ONLY`, `NOT RECOMMENDED`, `DEFER`.
- `†` = not bu etiketlerden birini açıkça kullanmıyor; etiket notun önerisinden türetildi.

## A. Proje sahibinin önerdiği repository'ler

| Repository | Purpose | Architecture relevance | License | Maintenance assessment | Integration approach | Risks | Final recommendation |
|---|---|---|---|---|---|---|---|
| [ruvnet/ruflo](https://github.com/ruvnet/ruflo) | Agent orchestration harness (CLI, MCP, skills, plugins) | Fikir kaynağı: tek writer, work claim/lease, topology | MIT | v3.88.1; 30 günde 188 commit; ağırlıkla tek kişi | Kurulmaz; yalnız okunur. Olası PoC yalnız credential'sız, atılabilir container'da ([N11]) | Her tool call'da hook, pin'siz `@latest` fallback, çok büyük context; bildirilen CVE-2026-59726 RCE (3.16.3 öncesi) | ARCHITECTURAL REFERENCE |
| [headroomlabs-ai/headroom](https://github.com/headroomlabs-ai/headroom) | LLM context compression (library/proxy/MCP/hooks) | Ürün context yönetimi için değerlendirildi; D-057 kullanmaz | Apache-2.0 (ayrı "Enterprise" ürünü var) | 0.46.0, pre-1.0; 30 günde 204 commit | Ürüne alınmaz; token bütçesi kendi context motorumuzda. Dev tool: önce gerçek token maliyeti ölçülür, sonra beacon kapalı izole A/B ([N03], [N11]). Notun değerlendirmesi: [N03] DEVELOPMENT TOOL ONLY, [N11] DEFER | Kayıplı: sayı/ID ve satır kaybı; tüm trafik proxy'den geçer; beacon varsayılan açık; ikinci PII kopyası | NOT RECOMMENDED (ürün bağımlılığı); DEFER (geliştirme aracı) |
| [Graphify-Labs/graphify](https://github.com/Graphify-Labs/graphify) | Codebase knowledge graph (CLI, skill, MCP, hooks) | Yalnız geliştirme zamanı; ürünün business memory'si değil (tenancy/ACL/erasure yok) | Apache-2.0 (eski katkılar MIT) | 0.9.132, pre-1.0, çok hızlı değişiyor; 30 günde 432 commit | Kod oluşup arama maliyeti ölçülünce: `--code-only`, hook'suz, always-on bloksuz deneme ([N03], [N11]). Notun değerlendirmesi: [N03] DEVELOPMENT TOOL ONLY, [N11] DEFER | PreToolUse hook'ları, CLAUDE.md/settings/git hook yazımı, docs/PDF'in LLM'e gitmesi | DEVELOPMENT TOOL ONLY (gerçek kod oluşana kadar ertelendi) |
| [obra/superpowers](https://github.com/obra/superpowers) | Metodoloji skill'leri (brainstorm, plan, TDD, review) | Geliştirme sürecinin tek metodolojisi (D-100) | MIT | v7.1.0; 30 günde 1 commit; bus factor yüksek | Plugin, commit `522986d` pin'li; `SUPERPOWERS_DISABLE_TELEMETRY=1` ([N11]) | "Mutlaka çağır" tonu küçük işte ağır süreç; her oturumda ~3,2 KB | ADOPT (geliştirme aracı) |
| [mattpocock/skills](https://github.com/mattpocock/skills) | 27 skill (domain modelling, tasarım, ticket, TDD) | `domain-modeling`, `codebase-design`, elle `improve-codebase-architecture` | MIT | v1.3.2; 30 günde 60 commit; fiilen tek kişi/küçük ekip | Seçilen klasörler SHA kaydıyla `.claude/skills/` altına kopyalanır ([N11]) | `tdd`/`code-review`/`implement` superpowers ile çakışır; `GLOSSARY.md` + `docs/adr/` düzeni varsayar | ADOPT SELECTED COMPONENTS (geliştirme aracı) |
| [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design) | HTML/SVG diyagram skill'i | Dış paydaş sunum diyagramları; repo içi kaynak Mermaid (öneri) | MIT (`THIRD_PARTY_LICENSES.md` var) | Plugin 2.6.279, tag yok; 30 günde 218 commit | Yalnız ihtiyaç anında; kalıcı enable edilmez ([N11]) | `gh` yetkisiyle public issue açabilir (onaylı); `SKILL.md` 39,5 KB | DEVELOPMENT TOOL ONLY |
| [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) | "Az kod" persona + audit/review skill'leri | Faz sonu bağımsız reviewer denetimi | MIT | v5.4.0; 30 günde 24 commit; fiilen tek kişi/küçük ekip | Yalnız `ponytail-audit` ve `ponytail-review` kopyalanır; hook/persona/band yok ([N11]) | Hook'lar her subagent'a persona enjekte eder; band opsiyonel webhook; vendor benchmark'ı `[UNVERIFIED]` | ADOPT SELECTED COMPONENTS (geliştirme aracı) |
| [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) | Landing/portfolio tasarım skill'i + asset kit | Marketing sitesi fazında yeniden bakılır; data-yoğun B2B UI için uygun değil (yargı) `[UNVERIFIED]` | MIT | v2.6.0; 30 günde 1751 commit (her güncelleme yeniden review) | Şimdilik kurulmaz ([N11]) | Stop hook, headless Chrome, `git pull` ile sessiz güncelleme | DEFER |
| [pbakaus/impeccable](https://github.com/pbakaus/impeccable) | Frontend design/audit skill + native detector | `audit`/`critique` (a11y, performans, responsive) | Apache-2.0 (extension'da MPL-2.0 parça) | skill-v4.13.20; 30 günde 2113 commit | İzole ortamda, hook'suz; binary ağ trafiği gözlenir ([N11]) | İndirilen binary denetlenemedi `[UNVERIFIED]`; hook manifestlerini yazabilir; a11y için CI testi yine gerekir | PROOF OF CONCEPT |
| [codecrafters-io/build-your-own-x](https://github.com/codecrafters-io/build-your-own-x) | Tutorial link listesi (~414) | Yok (insan öğrenmesi) | LICENSE dosyası yok; README'de CC0 waiver | 30 günde 3 commit, tag yok | Toolkit'e eklenmez ([N11]) | Linklenen içerikler kendi lisansında | NOT RECOMMENDED |
| [public-apis/public-apis](https://github.com/public-apis/public-apis) | Public API link listesi (APILayer sponsorlu) | Integration keşfinde insan başvurusu | MIT | 30 günde 584 commit, tag yok | Agent'a toplu context olarak verilmez ([N11]) | Listedeki API'lerin ToS/SLA/veri koşulları ayrıca doğrulanmalı | DEFER |

## B. ChatGPT'nin önerdiği repository'ler

| Repository | Purpose | Architecture relevance | License | Maintenance assessment | Integration approach | Risks | Final recommendation |
|---|---|---|---|---|---|---|---|
| [odoo/odoo](https://github.com/odoo/odoo) | ERP/CRM platformu (Python) | Modül graph'ı, XML ID, birleşik `ir.access`, lock date/hash | LGPL-3 (Enterprise ve `odoo/industry` manifestleri proprietary OEEL) | Branch `20.0`, HEAD 2026-12-22 | Clean-room davranış notu; gömülmez; OEEL dosyaları açılmaz ([N08], D-094) | Türev eser riski; uninstall tablo/kolon düşürür (anti-pattern) | ARCHITECTURAL REFERENCE |
| [frappe/erpnext](https://github.com/frappe/erpnext) | ERP uygulaması (Frappe üstünde) | Belge yaşam döngüsü, ledger/stok davranışı ve anti-pattern'ler | GPL-3 | `develop`, HEAD 2026-12-22 | Clean-room; kod alınmaz ([N08]) | GPL: on-prem dağıtımda ürünü GPL'e çekme riski | ARCHITECTURAL REFERENCE |
| [frappe/frappe](https://github.com/frappe/frappe) | Metadata-driven app framework + MCP server | Submit/cancel modeli, custom field overlay, export/dry-run, MCP tasarımı | MIT | `develop` (17.0.0-dev), HEAD 2026-12-22 | Fikir alınır; MIT seçici kopyalamaya izin verir (telif notuyla) ([N08]) | Python/kendi framework'ü; katmanlı permission karmaşası; MCP'de onay adımı yok | ARCHITECTURAL REFERENCE |
| [twentyhq/twenty](https://github.com/twentyhq/twenty) | CRM, metadata + MCP (TypeScript) | Stack'e en yakın referans: manifest, dry-run, progressive tool disclosure | AGPL-3 + Application Exception; Enterprise dosyaları ticari; SDK/shared/ui MIT | Release 2.52.0 (2026-10-27), HEAD 2026-12-22 | Clean-room; fork/embed yapılmaz; bağımlılık kurulmaz ([N08]) | AGPL network clause; MIT pakette de Enterprise dosyaları var (dosya başlığına bakılmalı) | ARCHITECTURAL REFERENCE |
| [gitroomhq/postiz-app](https://github.com/gitroomhq/postiz-app) | Social media scheduling | İki fazlı yayın + idempotency, hata taksonomisi, token refresh | AGPL-3.0 | v2.30.0, HEAD 2026-12-22 | Kod alınmaz; olası "mevcut Postiz'i bağla" düşük öncelik ([N09], D-084) | AGPL; Temporal + Elasticsearch ağır; token şifreleme opsiyonel | ARCHITECTURAL REFERENCE |
| [mautic/mautic](https://github.com/mautic/mautic) | Marketing automation (PHP) | Campaign motoru, gönderim kuyruğu, sync conflict resolution | GPL-3.0-or-later | 7.3.0, aktif | Referans + müşterinin mevcut Mautic'ine connector ([N09]) | On-prem pakete koymak copyleft doğurur `[UNVERIFIED hukuk]` | ARCHITECTURAL REFERENCE |
| [StJudeWasHere/seonaut](https://github.com/StJudeWasHere/seonaut) | SEO crawler/audit (Go) | Growth suite gelince kural/issue modeli | MIT | Semver tag yok; son commit 2026-10-08; düşük tempo `[UNVERIFIED]` | Growth suite'e kadar ertelenir; MIT olduğu için kural fikirleri ileride TypeScript'te yeniden yazılabilir ([N09]). Notun değerlendirmesi: ADOPT SELECTED COMPONENTS | Go + MySQL servisi gereksiz maliyet; kullanıcı URL'si crawl edildiği için SSRF filtresi şart | ARCHITECTURAL REFERENCE (growth suite'e kadar ertelendi) |
| [matomo-org/matomo](https://github.com/matomo-org/matomo) | Web analytics (PHP) | Rollup tabloları, ingestion pipeline | GPL-3.0+; `matomo.js` BSD-3-Clause | 6.0.1 (HEAD 6.2.0-alpha), çok aktif | "Connect your Matomo" (Reporting API); motor yeniden yazılmaz ([N09]) | GPL gömme; marka hakkı lisansta yok | ARCHITECTURAL REFERENCE |
| [knadh/listmonk](https://github.com/knadh/listmonk) | Newsletter/e-posta gönderimi (Go) | Channel arayüzü, sliding window limit, bounce/opt-in modeli | AGPL-3.0 | v6.2.0, aktif | Referans + opsiyonel connector ([N09]) | AGPL | ARCHITECTURAL REFERENCE |
| [chatwoot/chatwoot](https://github.com/chatwoot/chatwoot) | Support inbox (Rails + Vue) | Inbox/channel kimlik modeli, reauthorization, SSRF-safe fetch | MIT + `enterprise/` ticari | v4.21.0, aktif | Ruby kod tabanı: kod yeniden kullanılmaz; ileride "mevcut Chatwoot'unu bağla" ([N09]). Notun değerlendirmesi: ADOPT SELECTED COMPONENTS | `enterprise/` kopyalanamaz | ARCHITECTURAL REFERENCE |
| [anthropics/claude-agent-sdk-typescript](https://github.com/anthropics/claude-agent-sdk-typescript) | Claude Code tabanlı agent SDK | PoC-1'de core runtime için dört adaydan biri (3 yapılandırma); önceden izole worker rolüne sınırlanmaz (D-040). Model kilidi teknik değil: gateway + model override değişkenleri | Proprietary ("All rights reserved", Anthropic koşulları) | 0.3.355, 0.x, neredeyse günlük release; patch'te breaking change olabilir | `AgentRuntime` arkasında; araçlar `ToolExecutor`'a giden süreç içi MCP ile ([N16], [N01]) | Her yapılandırmada runtime = Claude Code binary; gateway üzerinden Claude dışı model Anthropic desteği dışında, OpenRouter garanti etmez; ticari koşul yazılı teyit ister (N16 §3); oturum başına alt süreç, yerel disk, `ModelPort` atlanır; MCP SDK v1 ister | PROOF OF CONCEPT |
| [anthropics/claude-agent-sdk-python](https://github.com/anthropics/claude-agent-sdk-python) | Aynı SDK'nın Python sürümü | Stack TypeScript; ek runtime gerektirir | Repo MIT; kullanım Commercial Terms'e tabi; paketlenen binary MIT sayılmamalı `[UNVERIFIED çıkarım]` | 0.2.202, "Alpha" | Kullanılmaz ([N01]) | TypeScript sürümüyle aynı kısıtlar | NOT RECOMMENDED |
| [mem0ai/mem0](https://github.com/mem0ai/mem0) | Agent memory kütüphanesi | Extraction ve birleşik skor fikirleri (D-051) | Apache-2.0 | PyPI 2.2.1 / npm 3.3.1 (2026-09-25); repo aktif | Dependency değil; `MemoryStore` arayüzü ileride adapter'a izin verir ([N03]) | ADD-only (supersession yok), delete sonrası metin kalır, zayıf tenant scope, Türkçe zayıf, telemetry açık | ARCHITECTURAL REFERENCE |
| [getzep/graphiti](https://github.com/getzep/graphiti) | Temporal knowledge graph (Python) | Bi-temporal + provenance deseni bugün kendi şemamıza alınır | Apache-2.0; başlıca graph DB'leri GPL/SSPL (Neo4j Community, FalkorDB); Apache lisanslı seçenek var, olgunluğu kanıtsız | 1.0.1 (2026-12-17), 1.0 çok yeni | Ölçülen tetikleyiciyle PoC ([N03]) | Python sidecar + graph DB; pahalı write path; yetki modeli yok; telemetry açık | DEFER |
| [vercel/ai](https://github.com/vercel/ai) | TypeScript AI SDK (provider adapter, loop, UI stream) | PoC-1'de döngü/provider/stream adayı; kendi döngümüzü yazmıyoruz (D-040, D-106). UI akış protokolü (D-049) | Apache-2.0 | 7.1.17 (2026-12-21), günlük yayın; yılda ~2 major | `AgentRuntime` ve `ModelPort` arkasında sarmalanır; `ai` tipleri sınırı geçmez; executor, checkpoint ve onay kaydı bizim ([N15], [N02]) | String model ID hosted gateway'e gider; onay HMAC'i experimental (asıl onay kaynağı DB); bazı callback hataları yutulur; Vercel'de yoğunlaşma | ADOPT SELECTED COMPONENTS (hosted gateway varsayılanı ve client'a güvenen onay hariç) |
| [activepieces/activepieces](https://github.com/activepieces/activepieces) | Workflow automation + connector framework | Action sınıflandırması, trigger yaşam döngüsü (D-081) | MIT + `packages/ee/` ve `server/api/src/app/ee/` ticari | 0.95.0, HEAD 2026-12-22 | Sözleşme fikirleri alınır, platform alınmaz; yalnız mimari referans (D-081). [N09]'un MIT piece kopyalama/port PoC fikri Phase 0'da benimsenmedi | Embedding ticari; AES-CBC (auth tag yok); denetlenmemiş community connector kodu | ARCHITECTURAL REFERENCE |
| [triggerdotdev/trigger.dev](https://github.com/triggerdotdev/trigger.dev) | Background job / durable task platformu | Tenant concurrency key, run/attempt modeli, dashboard UX | Apache-2.0 (SDK MIT); yığında AGPL ve SSPL seçenekli bileşenler | SDK 4.9.10 (2026-12-18), aktif | Yalnız tasarım referansı ([N04], D-031) | Self-host'ta checkpoint yok; 9+ servis; ~7 vCPU / 14 GB minimum | ARCHITECTURAL REFERENCE |
| [timgit/pg-boss](https://github.com/timgit/pg-boss) | PostgreSQL job queue | Kuyruk, cron, DLQ (D-030); transaction adapter + pub/sub **outbox bileşeninin yerine** (D-011); ince run journal'ın tabanı (D-054) | MIT (Pro console ücretli, kapalı) | 12.43.0; çok aktif; commit'lerin çoğu tek kişiden | `JobQueue` arayüzü arkasında; hazır Kysely adapter'ı `[VERIFIED]`; olay zarfı ve inbox bizim ([N04], [N15]) | Bus factor; adım hafızası yok; tamamlanan job silinir; heartbeat varsayılan kapalı; pooler uyumu `[UNVERIFIED]` | ADOPT |
| [langfuse/langfuse](https://github.com/langfuse/langfuse) | LLM observability / eval | Geliştirmede trace ve eval inceleme (D-032) | MIT + `ee/` Enterprise | v4 (4.101.0); v3→v4 ağır geçiş | Sentetik veriyle tek iç/Cloud instance; on-prem'e konmaz; kod OTel'e yazılır ([N07]) | ~11 vCPU / 25,5 GiB; sunucu tarafı masking, proje düzeyi RBAC ve audit log (N07'ye göre retention yönetimi de) Enterprise'da; organizasyon düzeyi RBAC OSS'te | DEVELOPMENT TOOL ONLY |
| [openfga/openfga](https://github.com/openfga/openfga) | ReBAC authorization servisi | Record-level paylaşım büyürse aday (D-060) | Apache-2.0 | v1.23.1; CNCF Incubating | Şimdi alınmaz; `AuthorizationService` portu geçişe açık ([N05]) | Ayrı servis + tuple senkronu; ~1.000 nesne üstünde list filtering pratik değil | DEFER |
| [NangoHQ/nango](https://github.com/NangoHQ/nango) | OAuth/integration altyapısı | Token refresh tasarımı referans (D-080) | Elastic License 2.0 | v0.72.10, HEAD 2026-12-22 | Ürüne gömülmez; SaaS'ta ileride ancak ticari sözleşmeyle PoC ([N09]) | Ücretsiz self-host yalnız Auth+Proxy; anahtar yoksa credential düz metin; ELv2 kısıtı | NOT RECOMMENDED |
| [modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk) | Resmi MCP SDK | MCP istemcisi/sunucusu (D-045) | Apache-2.0 + MIT (eski katkılar) | v2 2.6.0 (2026-12-17); v1 bakım penceresi ~2027-01 | Kendi gateway'imizde v2, `McpConnectorAdapter` arkasında; Claude Agent SDK hâlâ v1 ister, kullanılırsa izole worker'da kendi bağımlılığıyla kalır (D-045) ([N09]) | Spec 2026-07-28 kırıcı değişiklik; `expectedResource` ayarlanmazsa audience kontrol edilmez | ADOPT |
| [documenso/documenso](https://github.com/documenso/documenso) | E-signature | İleride e-imza modülü | AGPL-3.0 + `packages/ee` ticari | v2.23.1, aktif | Modül gelince connector veya ticari lisans ([N09]) | Gömmek Enterprise lisans ister; nitelikli e-imza (5070) karşılanmış sayılmaz `[UNVERIFIED]` | DEFER |
| [shadcn-ui/ui](https://github.com/shadcn-ui/ui) | UI bileşen kodu (kopyalama modeli) | Design system tabanı (D-024) | MIT | CLI 4.24.1; son commit 2026-12-18 | Base UI ile, kendi design-system paketimizde ([N06]) | Güncellemeler bizim işimiz | ADOPT |
| [TanStack/table](https://github.com/TanStack/table) | Headless data table | ERP tabloları (D-024) | MIT | 9.3.5; v9 yeni; son commit 2026-12-22 | Server-side pagination/sort/filter; TanStack Virtual ayrıca ([N06]) | a11y/klavye/RTL bizde; agent'lar v8 API üretebilir | ADOPT |
| [react-hook-form/react-hook-form](https://github.com/react-hook-form/react-hook-form) | Form state | Form katmanı (D-024) | MIT | 7.94.0 (8.0 beta); son commit 2026-12-22 | 7.x + Zod; metadata form motorunu biz yazarız ([N06]) | Çok büyük `useFieldArray` performansı `[UNVERIFIED]` | ADOPT |
| [microsoft/playwright](https://github.com/microsoft/playwright) | E2E test | Tenant izolasyon senaryoları (D-033) | Apache-2.0 | 1.66.1; son commit 2026-12-21 | E2E test aracı olarak benimsenir; üretime girmez ([N06]) | Browser indirmesi (mirror desteği var) | DEVELOPMENT TOOL ONLY |

## C. Araştırmanın çıkardığı, somut gereksinime bağlanan adaylar

`[VERIFIED]¹` işaretli lisanslar notlarda yoktu, 2026-12-22'de ayrıca doğrulandı:

¹ Kaynak: `registry.npmjs.org/<paket>/latest`, 2026-12-22. Paketler: fastify 5.12.10, kysely 0.29.10, drizzle-orm 0.45.4, @mikro-orm/core 7.2.16, dependency-cruiser 18.9.1, tailwindcss 4.3.5, i18next 27.2.16, @lingui/core 6.13.0, zod 4.6.7, @tanstack/react-router 1.171.0. pgvector için kaynak: `raw.githubusercontent.com/pgvector/pgvector/master/LICENSE`.

### C.1 Stack ve veri katmanı

| Repository | Purpose | Architecture relevance | License | Maintenance assessment | Integration approach | Risks | Final recommendation |
|---|---|---|---|---|---|---|---|
| [models.dev](https://models.dev) (katalog anlık görüntüsü) | Model ve fiyat verisi | Gateway capability kataloğu (D-041) | MIT | 330 provider `[VERIFIED]`; topluluk verisi | Build'e vendor edilir, diff PR ile ([N15]) | Doğruluk garantisi yok; faturalama fiyatı bizim tablomuz | ADOPT (veri olarak) † |
| [@openrouter/agent](https://registry.npmjs.org/@openrouter/agent/latest) | Agent döngü kütüphanesi | D-040 alternatifi | Apache-2.0 | 1.3.2, "Beta" | Not edildi, derinlemesine incelenmedi ([N15], [N16]) | OpenRouter'a kilitli | DEFER † |
| [fastify/fastify](https://github.com/fastify/fastify) | HTTP framework | Backend (D-021) | MIT [VERIFIED]¹ | 5.12.10 (6.0 alpha); lider payı ~%24 `[UNVERIFIED]` | Zod 4 + OpenAPI, explicit composition ([N06]) | Konvansiyonları biz yazarız | ADOPT † |
| [nestjs/nest](https://github.com/nestjs/nest) | Backend framework | D-021'in ikinci seçeneği | MIT | 12.7.4, aktif; bus factor `[UNVERIFIED]` | Seçilirse domain Nest'ten import etmez ([N06]) | Legacy decorator sürtünmesi | DEFER (ikinci seçenek) † |
| [Kysely](https://kysely.dev) | Tipli query builder | Veri erişimi, RLS, dinamik sorgu (D-029) | MIT [VERIFIED]¹ | 0.29.10, pre-1.0; fiilen tek maintainer `[UNVERIFIED]` | SQL-first migrations ([N06]) | Pre-1.0; transaction/session davranışı `[UNVERIFIED]` | ADOPT † (RLS PoC ile doğrulanır) |
| [Drizzle](https://orm.drizzle.team/docs/rls) | ORM | Kysely alternatifi | Apache-2.0 [VERIFIED]¹ | 0.45.4; 1.0 RC | 1.0 stable olunca yeniden bakılır ([N06]) | Pre-GA | DEFER † |
| [MikroORM](https://mikro-orm.io/docs/row-level-security) | ORM, native RLS | RLS PoC adayı | MIT [VERIFIED]¹ | 7.2.16 stable | PoC ([N06]) | Unit of Work karmaşıklığı | PROOF OF CONCEPT † |
| [pgvector/pgvector](https://github.com/pgvector/pgvector) | Vector search | Memory/retrieval (D-028) | PostgreSQL License [VERIFIED] ([LICENSE](https://raw.githubusercontent.com/pgvector/pgvector/master/LICENSE)) | 1.0.0 (2026-12-08), çok yeni | Sürüm pin'li; model+boyut saklanır ([N03]) | Paylaşılan index'te tenant recall etkisi | ADOPT † |
| [timescale/pg_textsearch](https://github.com/timescale/pg_textsearch) | BM25 extension | Native FTS yetmezse ilk aday | PostgreSQL License | v1.6.1, PG 17–19 | `shared_preload_libraries` ister ([N03]) | Türkçe kalitesi ölçülmedi | DEFER † |
| [sverweij/dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | Import kuralı denetimi | Modül ve runtime sınırları CI (D-010) | MIT [VERIFIED]¹ | 18.9 | CI kapısı ([N06], [N14]) | Kapı pozitif/negatif test edilmeli | ADOPT † (geliştirme aracı) |
| [stalniy/casl](https://registry.npmjs.org/@casl/ability) (`@casl/ability`) | In-process yetki | Politika motoru (D-060) | MIT | 7.1.4; fiilen tek geliştirici `[VERIFIED]` | `AuthorizationService` portu arkasında; Kysely çevirici ve "neden" bizim ([N15]) | Tek bakımcı; operatör alt kümesi kapalı tutulmalı | ADOPT (sarmalanarak) † |
| [ZenStack v3](https://zenstack.dev/docs/orm/access-control/query) | ORM + policy | D-046 ince sorgu katmanına rakip | MIT | 3.10.5; genç major, commit'lerin ~%70'i tek kişi `[VERIFIED]` | M1 içinde 2–3 günlük deneme (PoC-2); geçerse D-029 yeniden açılır ([N15]) | Raw SQL filtrelenmez; RLS/pgvector uyumu `[UNVERIFIED]`; Prisma Migrate bağımlılığı | PROOF OF CONCEPT † |
| [better-auth/better-auth](https://github.com/better-auth/better-auth) | Auth library | `IdentityProvider` portu (D-026) | MIT | 1.7.31 (1.8 beta); Vercel'e katıldı `[VERIFIED]` | Sarmalanarak benimsenir; M1 başında kısa deneme (PoC-10) ([N15]) | Sık güvenlik sürümü; SSO/SCIM kanıtlanmadı; on-prem yama süreci şart | ADOPT (sarmalanarak) † |
| [keycloak/keycloak](https://github.com/keycloak/keycloak) | IdP (ayrı JVM servisi) | Auth yedeği / AD-LDAP federation | Apache-2.0 | 26.8.x | PoC başarısız olursa ([N05]) | Ağır ek servis | DEFER (yedek aday) † |
| [seaweedfs/seaweedfs](https://github.com/seaweedfs/seaweedfs) | S3-uyumlu storage | Özel kurulum paket içi storage adayı (D-027) | Apache-2.0 | Aktif; presigned, multipart, Object Lock | Tercihen müşterinin S3'ü; gerekirse PoC ([N05], [N13]) | Backup/upgrade denenmedi | PROOF OF CONCEPT † |
| [rustfs/rustfs](https://github.com/rustfs/rustfs) | S3-uyumlu storage | On-prem storage adayı | Apache-2.0 | 1.x, genç | PoC ([N05]) | Olgunluk | PROOF OF CONCEPT † |
| [minio/minio](https://github.com/minio/minio) | S3 storage | D-027 | AGPL-3.0 | README: artık bakılmıyor | Kullanılmaz ([N05]) | Bakımsız + AGPL | NOT RECOMMENDED † |

### C.2 Doküman işleme ve entegrasyon

| Repository | Purpose | Architecture relevance | License | Maintenance assessment | Integration approach | Risks | Final recommendation |
|---|---|---|---|---|---|---|---|
| [unjs/unpdf](https://github.com/unjs/unpdf) / pdfjs-dist | PDF text/render | Document hattı (D-052) | MIT / Apache-2.0 | unpdf 3.1.0; pdfjs 6.5.438 | pdfjs ≥ 6.2.108 pin ([N07]) | CVE-2026-16633 `[UNVERIFIED]`; Türkçe glyph testi | ADOPT † |
| [SheetJS](https://git.sheetjs.com/sheetjs/sheetjs) | XLSX parser | Spreadsheet (D-052) | Apache-2.0 | 0.20.3; npm paketi eski | CDN tarball vendor + hash pin ([N07]) | Scanner tarball'ı kaçırabilir `[UNVERIFIED]` | ADOPT † |
| [mwilliamson/mammoth.js](https://github.com/mwilliamson/mammoth.js) | DOCX dönüşümü | Document hattı | BSD-2 | 1.13.1 | İzole worker ([N07]) | Sanitize etmez | ADOPT † |
| [sharp](https://sharp.pixelplumbing.com) | Görsel/TIFF | Document hattı | Apache-2.0 (libvips LGPL `[UNVERIFIED]`) | 0.35.6 | `limitInputPixels` ile ([N07]) | HEIC için ek libvips; HEVC lisansı | ADOPT † |
| [openid-client](https://registry.npmjs.org/openid-client) | OAuth/OIDC protokol | Token modülünün protokol katmanı (D-080) | MIT | 6.9.1, tek bakımcı; `oauth4webapi` 3.8.9 alternatifi | Sarmalanır; bağlantı yaşam döngüsü ince katman ([N15]) | Provider review/edge-case yükü kalır `[UNVERIFIED]` | ADOPT (sarmalanarak) † |
| [AWS Encryption SDK](https://registry.npmjs.org/@aws-crypto/client-node) | Envelope encryption | Credential şifreleme (D-092) | Apache-2.0 | `client-node` 5.0.2 | Raw AES keyring ile `SecretVault` arkasında; yedek Node `crypto` GCM ([N15]) | Çevrimdışı davranış ve ağırlık `[UNVERIFIED]` | ADOPT (sarmalanarak; aday) † |
| [Vitest](https://registry.npmjs.org/vitest) | Test runner | Eval harness tabanı (D-056) | MIT | 5.1.2 | İnce katman: iki tenant seed + durum doğrulaması ([N15], [N07]) | Judge kütüphaneleri sonra | ADOPT (geliştirme aracı) |
| [Arize-ai/phoenix](https://github.com/Arize-ai/phoenix) | Trace görüntüleme | On-prem opsiyonu (D-032) | Elastic License 2.0 | Hafif (Phoenix + SQLite/Postgres) | Gerekirse PoC ([N07]) | Ürünle paketleme hukuk görüşü ister | PROOF OF CONCEPT (koşullu) † |

### C.3 Değerlendirilip alınmayan veya yalnız referans olanlar

| Repository | Purpose | Architecture relevance | License | Maintenance assessment | Integration approach | Risks | Final recommendation |
|---|---|---|---|---|---|---|---|
| [langchain-ai/langgraphjs](https://github.com/langchain-ai/langgraphjs) | Agent graph | D-040/D-042 alternatifi | MIT | 1.8.1, aktif | Graph ihtiyacı kanıtlanırsa ([N02]) | Lock-in; resume'da node baştan çalışır | DEFER † |
| [mastra-ai/mastra](https://github.com/mastra-ai/mastra) | Agent framework | Alternatif | Apache-2.0 + `ee/` | 1.91.0, aktif | Başlangıçta alınmaz ([N02]) | EE dağıtım koşulu: hukuk görüşü olmadan kullanılamaz | NOT RECOMMENDED † |
| [openai/openai-agents-js](https://github.com/openai/openai-agents-js) | Agent SDK | Alternatif | MIT | 0.25.0, 0.x | Alınmaz ([N02]) | Tracing varsayılan OpenAI'a export; non-OpenAI yol beta | NOT RECOMMENDED † |
| [BerriAI/litellm](https://github.com/BerriAI/litellm) | Model proxy (Python) | D-041 | MIT + `enterprise/` | 1.114.2 | Ayrı gateway servisi alınmaz; müşterinin kendi gateway'i bağlanabilir ([N15], [N02]) | Ek servis; tüm anahtarları tutan yüzey; ele geçirilmiş yayınlar | NOT RECOMMENDED (ayrı servis olarak) † |
| [Portkey-AI/gateway](https://github.com/Portkey-AI/gateway) | Model gateway | D-041 | MIT | npm 1.15.2 (2026-01); satın alındı `[UNVERIFIED]` | Ayrı servis olarak alınmaz ([N15]) | Ek servis; sahiplik değişimi | NOT RECOMMENDED (ayrı servis olarak) † |
| [dbos-inc/dbos-transact-ts](https://github.com/dbos-inc/dbos-transact-ts) | Durable execution library | D-054'te elendi | MIT (Conductor proprietary) | 5.9.0 (2026-12-18) | Alınmaz ([N15]) | Konsol production'da çevrimiçi lisans kontrolü ister; on-prem/air-gap uyumsuz | NOT RECOMMENDED |
| [vercel/workflow](https://github.com/vercel/workflow) (Postgres world) | Durable workflow | D-054 alternatifi | Apache-2.0 | 5.13.2 / 5.9.0 | Reddedildi ([N15]) | "Reference implementation", authentication yok; ikinci kuyruk ve ORM | NOT RECOMMENDED † |
| OpenMeter (URL notta yok) | Kullanım ölçümü | Metering | Apache-2.0 | Kong satın aldı `[UNVERIFIED]` | Kendi ince defterimiz; ölçek tetikleyicisine kadar ertelenir ([N15]) | Kafka + ClickHouse + PostgreSQL | DEFER † |
| Lago (URL notta yok) | Billing | Metering | AGPL-3.0 | — | Ürüne gömülmez ([N15]) | AGPL | NOT RECOMMENDED † |
| [temporalio/temporal](https://github.com/temporalio/temporal) | Durable workflow | Upgrade yolu | MIT | v1.33.0 | Tetikleyiciyle ([N04]) | Operasyon yükü, determinism | DEFER † |
| [hatchet-dev/hatchet](https://github.com/hatchet-dev/hatchet) | Durable tasks | Upgrade yolu | MIT | v0.126.1 | Tetikleyiciyle ([N04]) | Ayrı control plane | DEFER † |
| [inngest/inngest](https://github.com/inngest/inngest) | Durable functions | Alternatif | SSPL (SDK Apache-2.0) | SDK 4.28.1 | Lisans onayı olmadan alınmaz ([N04]) | SSPL | NOT RECOMMENDED † |
| [restatedev/restate](https://github.com/restatedev/restate) | Durable execution server | Alternatif | BSL 1.1 (SDK MIT) | TS SDK 1.19.1 | Lisans onayı olmadan alınmaz ([N04]) | BSL; ikinci state store | NOT RECOMMENDED † |
| [graphile/worker](https://github.com/graphile/worker) | Postgres queue | pg-boss alternatifi | MIT (Worker Pro proprietary) | 0.18.1 | Seçilmedi ([N04]) | Çöken worker job'ı ≥4 saat kilitli; recovery ücretli | NOT RECOMMENDED † |
| [taskforcesh/bullmq](https://github.com/taskforcesh/bullmq) | Redis/PG queue | pg-boss alternatifi | MIT (Pro ücretli) | 6.9.0; PG backend yeni | Seçilmedi ([N04]) | Tenant grup limiti Pro'da | NOT RECOMMENDED † |
| [authzed/spicedb](https://github.com/authzed/spicedb) | ReBAC | OpenFGA alternatifi | Apache-2.0 | v1.58.0 | ReBAC gerekirse ([N05]) | Ayrı servis | DEFER † |
| [cerbos/cerbos](https://github.com/cerbos/cerbos) | Stateless PDP | D-060 alternatifi | Apache-2.0 | v0.58.0, 1.0 öncesi | Seçilmedi ([N05]) | Ek servis | DEFER † |
| [letta-ai/letta](https://github.com/letta-ai/letta) | Stateful agent runtime | Memory | Apache-2.0 | V1 API server emekli | Alınmaz ([N03]) | Yön değişikliği | NOT RECOMMENDED |
| [topoteretes/cognee](https://github.com/topoteretes/cognee) | Memory (Python) | Memory referansı | Apache-2.0 | 1.6.17, aktif | Referans ([N03]) | Production Postgres graph lisanslı ürün | ARCHITECTURAL REFERENCE |
| [LangMem](https://pypi.org/pypi/langmem/json) | Memory | Consolidation fikri | MIT | 14 aydır sürüm yok | Alınmaz ([N03]) | Bakım | NOT RECOMMENDED |
| [medusajs/medusa](https://github.com/medusajs/medusa) | Commerce (TypeScript) | `defineLink`: modüller arası deklaratif ilişki | MIT (RBAC/SSO/audit Enterprise) | HEAD 2026-12-22 okundu | Fikir ([N08]) | Enterprise modüller | ARCHITECTURAL REFERENCE † |
| [payloadcms/payload](https://github.com/payloadcms/payload) | Code-first CMS | Typed config → şema/API/UI | MIT | HEAD 2026-12-22 okundu | Fikir ([N08]) | — | ARCHITECTURAL REFERENCE † |
| [nocobase/nocobase](https://github.com/nocobase/nocobase) | No-code platform | Uyarı sinyali (code-first'e dönüş) | NocoBase License (ek şartlı) | v3 yeni hat | Kod alınmaz ([N08]) | AI platform SaaS sunma yasağı | NOT RECOMMENDED † |
| [n8n-io/n8n](https://github.com/n8n-io/n8n) | Workflow automation | Alternatif | Sustainable Use License | 3.8.0 | Gömülmez ([N09]) | Embed ayrı ticari anlaşma `[UNVERIFIED]` | NOT RECOMMENDED † |
| [promptfoo/promptfoo](https://github.com/promptfoo/promptfoo) | Eval / red-team | D-056 | MIT | 0.128.0; OpenAI bünyesinde | Yalnız model karşılaştırma/red-team ([N07]) | Telemetry açık; sahiplik | DEVELOPMENT TOOL ONLY † |
| [getsentry/vitest-evals](https://github.com/getsentry/vitest-evals) | Vitest eval yardımcıları | D-056 | Apache-2.0 | 0.19.0, 0.x | PoC adayı ([N07]) | 0.x | PROOF OF CONCEPT † |

### C.4 Deployment ve CI araçları

| Repository / araç | Purpose | Architecture relevance | License | Maintenance assessment | Integration approach | Risks | Final recommendation |
|---|---|---|---|---|---|---|---|
| [opentofu/opentofu](https://github.com/opentofu/opentofu) | Altyapı kod olarak | AWS taşınabilirliği (D-034) | MPL-2.0 | — | İlk günden; state şifreli ve uzakta ([N13]) | State yönetimi | ADOPT † (geliştirme/operasyon aracı) |
| [caddyserver/caddy](https://github.com/caddyserver/caddy) | Reverse proxy / TLS | SaaS ve özel kurulum | Apache-2.0 | — | Mavi/yeşil upstream değişimi ([N13]) | SSE drain ayarı | ADOPT † |
| [cloudflared / Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) | Outbound-only giriş | SaaS girişi (D-034) | notta yok | — | Yalnız SaaS; özel kurulumda varsayılmaz ([N13]) | Cloudflare bağımlılığı; SSE buffering `[UNVERIFIED]` | ADOPT † |
| [pgBackRest](https://pgbackrest.org/news.html) | PostgreSQL yedek/PITR | Kendi işlettiğimiz DB (D-034) | MIT | 2.60.2; 2026-04'te "bakılmıyor" ilanı, 05'te sponsorlarla devam; Ekim'de zayıf anahtar uyarısı (≥2.59.3) | M3 öncesi alternatiflerle (WAL-G) kesinleşir ([N13]) | Bakım kapasitesi | ADOPT † (aday) |
| [sigstore/cosign](https://github.com/sigstore/cosign) | Image imzalama | İmzalı image, offline paket | Apache-2.0 | — | Key-pair + BuildKit SBOM ([N13]) | Anahtar yönetimi | ADOPT † (geliştirme aracı) |
| squawk (URL notta yok) | Migration lint | CI kapısı (D-104) | Apache-2.0 OR MIT | — | Migration değişen PR ve gecelik ([N14]) | Kapı iki yönde kanıtlanmalı | ADOPT † (geliştirme aracı) |
| [gitleaks](https://github.com/gitleaks/gitleaks-action) (CLI) | Sır taraması | Her PR (D-104) | MIT (`gitleaks-action` farklı lisans) | — | CLI kullanılır ([N14]) | Organization'da action anahtar ister | ADOPT † (geliştirme aracı) |
| knip (URL notta yok) | Kullanılmayan/eksik bağımlılık | Graph doğruluğu (D-104) | ISC | — | CI ([N14]) | Yanlış pozitif ayarı | ADOPT † (geliştirme aracı) |
| [Mergify](https://docs.mergify.com/merge-queue/batches/) (SaaS app) | Merge queue / batch | Merge train seçeneği (D-104) | notta yok | Free ≤5 contributor | 1 günlük deneme (O-17) ([N14]) | Özel depoda yazma yetkisi; kişisel depo desteği `[UNVERIFIED]` | PROOF OF CONCEPT † |

Notlarda ayrıca değerlendirilen ve burada satır açılmayanlar: Bifrost, Helicone, Opik, Laminar, LangSmith, Evalite ([N02], [N07]); Absurd, OpenWorkflow, pgflow ([N04]); Ory, Zitadel, Oso, OPA, Garage ([N05]); TanStack Start, React Router, Hono, tRPC, oRPC, ts-rest, Prisma, TypeORM, Nx ([N06]); ParadeDB, Apache AGE ([N03]); Airbyte, Composio ([N09]); Docling, MarkItDown, Unstructured, ClamAV ve diğer parser/OCR seçenekleri ([N07]).

## Servisler

Repository değil, dış servistir.

| Servis | Amaç | Önemli koşul / kısıt | Öneri |
|---|---|---|---|
| OpenRouter | Model aggregator (D-041, D-043) | §5.1 ürüne gömmeyi öngörür, §7 API erişiminin yeniden satışını yasaklar; AB uç noktası ve SCC'li DPA Business'ta; workspace/management key; BYOK paylaşılan kapasiteye varsayılan düşüş kapatılmalı; kredi ücreti %5,5 ([N16]) | Aday platform sağlayıcısı; birincil/ikincil PoC-1 ve O-09'a bağlı |
| Hetzner Cloud | Başlangıç altyapısı (D-034) | Yönetilen PostgreSQL ve Türkiye lokasyonu yok; CX/CAX satışta değildi; port 25/465 kapalı; DPA panelden imzalanır `[UNVERIFIED]`; SLA %99,9 ([N13]) | Başlangıç için benimsenir; yedeğin biri Hetzner dışında |
| Cloudflare | DNS, WAF, Tunnel, R2 (D-034) | Free/Pro 100 MB gövde, 125 s okuma timeout'u; Data Localization yalnız Enterprise; alt işleyen ([N13]) | SaaS'ta benimsenir (prod için Pro); özel kurulumda varsayılmaz |
| GitHub | Repo, CI (D-103, D-104) | Özel depoda dal koruması için en az Pro; merge queue özel depoda yalnız Enterprise Cloud `[VERIFIED]` ([N14]) | Aşama 1: Pro; queue seçimi O-17 |

## Lisans özeti

> **Hukuki görüş değildir.** Dağıtımdan önce avukat teyidi gerekir. Lisanslar notların okuduğu dosyalar ile §C'deki 2026-12-22 ek doğrulamasıdır; bağımlılıkların bağımlılıkları (transitive) taranmadı.

| Sınıf | Repository'ler | (i) SaaS kullanımı | (ii) On-prem kuruluma dahil edip dağıtma |
|---|---|---|---|
| Permissive (MIT, Apache-2.0, BSD, PostgreSQL License) | ruflo, headroom, graphify, superpowers, mattpocock/skills, diagram-design, ponytail, taste-skill, impeccable (bir parça MPL-2.0), public-apis, frappe, seonaut, mem0, graphiti, vercel/ai, trigger.dev, pg-boss, openfga, MCP typescript-sdk, shadcn/ui, TanStack/table, react-hook-form, playwright, nestjs, pg_textsearch, dbos-transact-ts, better-auth, keycloak, seaweedfs, rustfs, unpdf/pdfjs, SheetJS, mammoth, sharp, openid-client/oauth4webapi, langgraphjs, openai-agents-js, temporal, hatchet, graphile/worker, bullmq, spicedb, cerbos, CASL, letta, cognee, LangMem, payload, promptfoo, vitest-evals, fastify, Kysely, Drizzle, MikroORM, pgvector, dependency-cruiser, ZenStack, @openrouter/agent, AWS Encryption SDK, models.dev, Vitest, vercel/workflow, OpenMeter, Portkey, Caddy, cosign, squawk, gitleaks, knip, pgBackRest (ayrıca Tailwind CSS, i18next, Lingui, Zod, TanStack Router) | Genelde serbest | Genelde serbest; telif/lisans notu korunur. `matomo.js` tracker da BSD-3'tür |
| Permissive çekirdek + ticari dizin/ürün (open-core) | chatwoot (`enterprise/`), activepieces (`ee/`), langfuse (`ee/`), mastra (`ee/`), litellm (`enterprise/`), medusa (Enterprise modüller) | MIT/Apache kısmı serbest; ticari kısım abonelik ister | Ticari kısım kopyalanamaz/dağıtılamaz; Mastra'da EE kodu pakette olduğundan dağıtım öncesi temas gerekir |
| Weak copyleft | odoo (LGPL-3); impeccable extension parçası ve OpenTofu (MPL-2.0) | Kullanım mümkün | LGPL: relink/kaynak yükümlülüğü; TS'e "port" etmek türev eser riski |
| Strong copyleft: GPL | erpnext, mautic, matomo | Dağıtım yoksa kaynak açma tetiklenmez `[UNVERIFIED hukuk]` | Pakete koymak/kodunu almak copyleft doğurur; ayrı servis + API en temiz yol |
| Strong copyleft: AGPL | twenty (+ ticari dosyalar), postiz-app, listmonk, documenso (+ `ee`), minio, Lago | Değiştirilmiş sürümü ağ üzerinden sunmak kaynak açtırır | Pakete konmaz; müşteri kendi kurar, biz connector veririz (öneri) |
| Source-available / restricted | nango (ELv2), phoenix (ELv2), inngest (SSPL), restate (BSL 1.1), n8n (Sustainable Use), nocobase (kendi lisansı) | Managed/hosted sunum ve rekabet kısıtları; her biri ayrı okunmalı | ELv2 dağıtıma izin verir ama key ile korunan işlev açılamaz; diğerleri onaysız dağıtılmaz |
| Proprietary | claude-agent-sdk-typescript; claude-agent-sdk-python'un paketlediği binary `[UNVERIFIED]` (repo kodu MIT, kullanım Commercial Terms) | API key ile ürün içinde kullanım Commercial Terms'e tabi; "ürünlerde Claude Code sunma" koşulunun SaaS'a uygulanışı belirsiz | On-prem image'da yeniden dağıtım koşulları teyit edilmeli `[UNVERIFIED]` |
| Notlarda lisansı kaydedilmemiş | cloudflared, Mergify (servis) | Kullanmadan önce doğrulanır | Aynı |
| Yok veya belirsiz | build-your-own-x (LICENSE dosyası yok, README CC0 beyanı) | Kod/içerik kopyalanmaz | Aynı |

## Production dependency / development tool / reference ayrımı

| Production dependency (ürüne/çalışma ortamına girer) | Development / operasyon aracı | Reference (yalnız okunur) |
|---|---|---|
| pg-boss | superpowers | ruflo |
| MCP typescript-sdk v2 | mattpocock/skills (seçili) | odoo |
| vercel/ai (seçili paketler; PoC-1 adayı) | ponytail (audit/review) | frappe, erpnext |
| shadcn/ui, TanStack/table, react-hook-form | diagram-design | twenty |
| fastify, Kysely, pgvector | graphify (ertelenmiş) | postiz-app, mautic, listmonk |
| CASL, Better Auth, openid-client (sarmalanarak) | playwright, Vitest | seonaut, matomo, chatwoot |
| AWS Encryption SDK (aday), models.dev (veri) | langfuse, promptfoo | mem0, cognee |
| unpdf/pdfjs, SheetJS, mammoth, sharp | dependency-cruiser, knip, squawk, gitleaks | activepieces, trigger.dev |
| Caddy, cloudflared (SaaS), pgBackRest (aday) | OpenTofu, cosign | medusa, payload |

**Üç sütunun dışında kalanlar**

- PoC (henüz kesinleşmedi): claude-agent-sdk-typescript, ZenStack, impeccable, Mergify, SeaweedFS, RustFS, MikroORM, Phoenix, vitest-evals.
- Ertelenen: headroom (geliştirme aracı olarak), taste-skill, public-apis, graphiti, openfga, documenso, keycloak, @openrouter/agent, OpenMeter ve C.3'teki diğer `DEFER` satırları.
- Alınmayan: build-your-own-x, claude-agent-sdk-python, nango, DBOS Transact ve C tablolarındaki diğer `NOT RECOMMENDED` satırları.

## Doğrulanamayanlar

- Hiçbir araç çalıştırılmadı; performans, tasarruf, kalite iddiaları ölçülmedi.
- Lisans yorumları (AGPL/GPL paket dağıtımı, ELv2, Mastra EE, Anthropic "ürünlerde Claude Code sunma" koşulu) hukukçu veya yazılı sağlayıcı teyidi bekliyor.
- impeccable binary'sinin ağ davranışı; headroom beacon payload'ının tamamı; ruflo'nun uzak mesaj çekme varsayılanı ve issue #1375 iddiaları; CVE-2026-59726 CVE veritabanından ayrıca teyit edilmedi.
- graphify'nin `v1.0.0` tag'i incelenmedi.
- Büyük repoların tüm script'leri okunmadı; benimsemeden önce [N11] §B vetting prosedürü uygulanmalı.
- mem0 GitHub issue içerikleri; Better Auth satın alması ve advisory'leri; LiteLLM CVE'leri; Portkey/Helicone sahiplik bilgisi.
- Activepieces Embed ve Nango Enterprise fiyatları; `ee` adlı alt klasörlerin (shared/worker) lisans durumu; n8n Embed şartları.
- Documenso community build'in `ee` olmadan çalışması.
- ERPNext'in PostgreSQL'i resmi production desteği olarak sunup sunmadığı.

## Açık çelişkiler

- **Claude API veri saklama süresi** ("varsayılan olarak saklanmaz" ile "30 gün"): [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) Ek B.
- **Agent SDK'nın yeri:** D-040 ön seçim yapmıyor; D-045 Agent SDK'yı "izole worker'da" anıyor.
- **OpenMeter:** [N15] `DEFER` diyor, [BUILD_VS_ADOPT](../architecture/BUILD_VS_ADOPT.md) "Elenenler" altında listeliyor; tabloda notun değerlendirmesi kullanıldı.

[N01]: notes/01-claude-agent-sdk-and-terms.md
[N02]: notes/02-agent-frameworks-and-model-gateway.md
[N03]: notes/03-memory-and-retrieval.md
[N04]: notes/04-durable-execution-and-jobs.md
[N05]: notes/05-authz-tenancy-supabase.md
[N06]: notes/06-stack-backend-frontend.md
[N07]: notes/07-observability-evals-document-parsing.md
[N08]: notes/08-erp-metadata-references.md
[N09]: notes/09-integration-hub-and-marketing-repos.md
[N10]: notes/10-platform-api-access-constraints.md
[N11]: notes/11-dev-tooling-and-skills.md
[N13]: notes/13-deployment-hetzner-cloudflare-aws.md
[N14]: notes/14-ci-velocity-and-agent-swarm.md
[N15]: notes/15-build-vs-adopt.md
[N16]: notes/16-agent-sdk-openrouter-reassessment.md
