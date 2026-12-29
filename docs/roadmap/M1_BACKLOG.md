Durum: Onaylandı (owner, 2026-12-22; koşullar D-112). Geliştirme otonom yürür; kritik değişiklikler artım sonunda owner'a sunulur.

# M1 Backlog — İnce dikey dilim

Kaynaklar: [DELIVERY_ROADMAP](DELIVERY_ROADMAP.md) · [PRD](../product/PRD.md) · [DOMAIN_MODEL](../data/DOMAIN_MODEL.md) · [RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md) · [BUILD_VS_ADOPT](../architecture/BUILD_VS_ADOPT.md) · [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md) · [DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md) · [DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md) · [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) · [RUNTIME_POC_BUDGET](../research/RUNTIME_POC_BUDGET.md) · [OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md) · [DECISION_REVIEW](../architecture/DECISION_REVIEW.md)

**Nasıl okunur**

- Kaynak dokümanlar bağlayıcıdır. `[Öneri]` bu backlog'un kendi yapılandırma tercihidir.
- Bir satır bir ajanın tek oturumda, tek PR ile bitireceği iştir. Büyük çıkarsa bölünür, ID'ye harf eklenir [Öneri].
- **Risk:** `Yüksek` = insan incelemesi zorunlu (yetki, tenancy, migration, CI kapı dosyaları, sır; ayrıca audit ve harcama kuralı [Öneri]). `Orta` ve `Düşük` kapılar ve ajan incelemesiyle birleşir.
- **Boy:** S / M / L göreli büyüklüktür, süre değildir.
- **Paralel:** bağımlılıkları birleştikten sonra aynı anda yürüyebilecek işler. `tek başına` = aynı anda başka PR açılmaz (paylaşılan çekirdek).
- Test adları: T1–T9 [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md) §5.
- M1 boyunca yalnız sentetik veri kullanılır.

## Owner'ın yapması gerekenler

| ☐ | İş | Neden | Ne zaman | Varsayımla ilerlenebilir mi |
|---|---|---|---|---|
| ☑ | Bu backlog'u onaylamak (D-112 koşullarıyla onaylandı) | Yön ve sorumluluk | H-01 öncesi | Hayır |
| ☑ | M1'in dayandığı kararların onayı: D-020, D-026, D-029, D-046, D-047, D-049, D-053, D-060 – D-063 kabul edildi (owner, 2026-12-22); ADR'leri yazıldı (0013 – 0022) | Kod bu kararların üstüne kurulur | — | — |
| ☑ | Depo görünürlüğü: şimdilik herkese açık (D-113). Dal koruması ücretsiz; GitHub Pro gerekmez. Tren M1'de kurulmaz | Actions dakika sınırı | — | — |
| ☐ | GitHub ayarlarında `main` ve `next` dal korumasını kurmak ve "Automatically delete head branches" seçeneğini açmak | İnsan onayının yolu karara bağlandı: görev PR'ları `next`'e birleşir; `main`'e terfi PR'ı kritik yola dokunuyorsa `promotion-guard`, owner'ın `owner-approved` etiketi olmadan geçmez ([DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md) §0.1, [ADR-0023](../decisions/adr/0023-autonomous-development-rules.md)). Ajan oturumu depo ayarlarını yazamaz; bunları owner yapar | H-03 | Evet: geliştirme sürer; ayar yapılana kadar koruma GitHub tarafında zorlanmaz |
| ☐ | Anthropic Console: PoC için **ayrı workspace** ve ayrı API anahtarı; **$60** harcama sınırı; mevcut bakiye ve sınır koşumdan önce doğrulanır (D-112, D-111) | Ölçüm abonelik girişiyle yapılmaz; bütçe aşılmaz | P-08 öncesi | Evet: o ana kadar sahte model |
| ☐ | Anthropic'e yazılı soru (SaaS içinde Agent SDK; saklama koşulu; yüksek riskli alan tanımı) ([not 16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §6) | Ticari netlik PoC karar kuralının ikinci ölçütü | Hemen; yanıt beklenir | Evet: teknik iş sürer, A kolu "ticari olarak doğrulanmadı" kalır |
| ☐ | Hetzner ve Cloudflare hesapları: yalnız gerçekten deployment gerektiğinde (D-112). Yerel geliştirme bunlara bağlı değildir | Staging ve Tunnel arkasında akış denemesi | H-11, H-12 ve A5-08 zamanı gelince | Evet: M1'in büyük kısmı yerel Compose ile yürür |
| ☐ | PoC ölçümü için referans sunucu | PoC-1 kaynak ölçümü (S15) | P-07 öncesi | Evet: staging sunucusu kullanılır [Öneri] |
| ☐ | PoC-1 eşiklerini ve N'i (eşzamanlı oturum) ücretli PoC ölçümünden **önce** onaylamak: ana eşikler onaylandı (owner, 2026-12-29), N ve öteki değerler bekliyor ([POC1_THRESHOLDS](../research/POC1_THRESHOLDS.md)) | Sonuca bakıp eşik seçilmez; harcama bu onaya bağlıdır | P-04 | Hayır (harcamayı bekletir, kodlamayı değil) |
| ☐ | RLS performans sınırını onaylamak | Sonuca bakıp eşik seçilmez | Artım sonu | Evet: iş beklemez (D-112); artım sonu kanıt paketinde sunulur `[Koordinatör kararı]` |
| ☐ | O-13 otonomi varsayılanı | A6'nın davranışı | A6-01 öncesi | Evet: A (tüm yazmalar onaylı) |
| ☐ | Hangi işlemlerin her zaman insan onayı istediğine örnek iş kuralları | PoC-3 risk kademeleri | A6-01 öncesi | Evet: M1'de üç action da onaylı |
| ☐ | Erişilebilirlik hedefi WCAG 2.1 AA teyidi (PRD §6) | Arayüz kabul ölçütü | A1-08 öncesi | Evet: AA hedeflenir |
| ☐ | Açık modelleme soruları: sahiplik değişince `owning_node_id` taşınır mı (A2); giriş öncesi `app_user` sorguları hangi DB rolüyle (A1) | [DOMAIN_MODEL](../data/DOMAIN_MODEL.md) §8 | A1-02 ve A2-03 öncesi | Evet: ADR taslağındaki öneriyle, onay PR'da |
| ☐ | Bağımsız inceleme (ChatGPT): M1 ADR'leri; yetki modeli, tenant izolasyonu, `ProposedAction`, veri modeli tasarımı. Sır ve gerçek veri gönderilmez | Roadmap §7 | Artım sonu (A1-01, A2-03, A6-01 bunu beklemez) | Evet: iş beklemez (D-112); artım sonu kanıt paketinde sunulur, owner o noktada tenancy ve yetki paketini dış incelemeye gönderebilir `[Koordinatör kararı]` |
| ☐ | Yüksek riskli PR incelemeleri (sıra: [Sıra ve paralellik](#sıra-ve-paralellik)) | Ajan incelemesi insan onayı sayılmaz | Artım sonu | Evet: iş beklemez (D-112); artım sonu kanıt paketinde sunulur `[Koordinatör kararı]` |
| ☐ | M1 senaryosunu kendisi denemek; mümkünse pilot şirketten bir kullanıcıya denetmek (D-110) | Geç geri bildirim riski | A6-07 | Hayır (pilot kullanıcısı isteğe bağlı) |
| ☐ | Aylık API harcamasını ve hız ölçümünü artım sonlarında gözden geçirmek | D-111, roadmap §8 | Her artım sonu | — |

M1'i bloke etmeyen, paralel yürüyen owner işi: KVKK danışmanlığı (pilot testinden önce tamamlanır).

## Önerilen paket haritası [Öneri]

H-02 ile sabitlenir. Stack dışında araç eklenmez.

| Yol | Sorumluluk |
|---|---|
| `apps/server` | Fastify composition root; aynı image, `api`, `worker`, `migrate` kipleri |
| `apps/web` | Vite SPA + React |
| `packages/contracts` | Ortak Zod şemaları ve tipler: context, hata kodları, olay zarfı, `UIBlock`, `ProposedAction` görünümü |
| `packages/config` | Ortam ve sır okuma, fail-closed başlangıç |
| `packages/db` | Kysely, `withTenantTx`, migration koşucusu, rol assert'i |
| `packages/registry` | `defineAction`, `defineQuery`, module manifest, komut hattı (idempotency, version), REST/OpenAPI bağdaştırıcısı |
| `packages/events` | pg-boss sarmalayıcısı, transaction bağdaştırıcısı, `processed_event` |
| `packages/audit` | `audit_event`, maskeleme |
| `packages/platform` | Tenant, entitlement, module_state |
| `packages/identity` | Auth portu (Better Auth bağdaştırıcısı), app_user, membership, service_identity, delegation |
| `packages/organization` | Organizasyon ağacı |
| `packages/authz` | Politika portu (CASL), kapsam çözümü, `scopeFilter`, explain |
| `packages/query` | Tipli sorgu AST'si ve derleyici |
| `packages/ai-ports` | `AgentRuntime` ve `ModelPort` arayüzleri |
| `packages/ai-core` | Tool kataloğu, `ToolExecutor`, `ProposedAction`, konuşma ve çalışma kayıtları |
| `packages/model-gateway` | Yönlendirme, anahtarlar, kullanım defteri, bütçe |
| `packages/runtime-<ad>` | PoC-1'in seçtiği bağdaştırıcı |
| `packages/testing` | Sentetik fixture, leak test üreteçleri, sahte model ve sahte dış servis, eval harness |
| `modules/crm`, `modules/work` | İş modülleri (paket başına modül) |
| `modules/sample` | Üçüncü örnek modül (M1 kapısı) |
| `poc/` | Atılacak PoC kodu; production ağacına kopyalanmaz |
| `infra/`, `scripts/ci/` | OpenTofu, Compose, CI betikleri |

İzinli bağımlılık yönleri (CI'da dependency-cruiser ile zorlanır, D-010):

| Kaynak | Bağımlı olabilir | Olamaz |
|---|---|---|
| `apps/server` | Bütün `packages/*`, `modules/*` | `poc/` |
| `apps/web` | `contracts` | Sunucu paketleri |
| `modules/*` | `contracts`, `registry`, `db`, `authz`, `events`, `audit` | `ai-*`, `model-gateway`, `runtime-*`, başka modülün iç kodu veya tablosu |
| `ai-core` | `ai-ports`, `contracts`, `registry`, `query`, `authz`, `db`, `audit` | `runtime-*`, `modules/*` |
| `runtime-<ad>` | `ai-ports`, `contracts` | `db`, `modules/*`, `ai-core` iç kodu |
| `model-gateway` | `ai-ports`, `contracts`, `db`, `config` | `modules/*`, `runtime-*` |
| Platform paketleri | `contracts`, `db`, `config`, birbirinin public API'si (döngüsüz) | `modules/*`, `ai-*` |

`packages/testing` yalnız test bağımlılığıdır.

## Görev tabloları

Model: `Sonnet` varsayılan; `Opus` yalnız gerekçesi yazılan gerçekten zor tasarım işlerinde.

### a) Hazırlık

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| H-01 | ADR'ler | Kabul edilen ve M1'in dayandığı kararlar için karar başına kısa ADR taslağı; açık modelleme sorularına öneri | Listedeki her karar için bir dosya; owner onayı veya reddi kayıtlı | Orta | M | — | H-08 | `docs/decisions/adr/` | Sonnet |
| H-02 | Monorepo iskeleti | pnpm + Turborepo, TypeScript, paket haritası, boş paketler, sınır denetimi; sürümler yeniden doğrulanıp sabitlenir | Temiz klonda install, typecheck, lint yeşil; yasak yönde import eklenince sınır denetimi kırmızı | Orta | M | H-01 | tek başına | kök | Sonnet |
| H-03 | PR kapısı ve `gate` | Tip, lint, sınır, birim test işleri; tek toplayıcı zorunlu check; action'lar commit SHA ile sabit; CI'da production sırrı yok | Kasıtlı ihlalde kırmızı, temizde yeşil; atlanan güvenlik işi `gate`'i yeşil yapamaz | Yüksek | M | H-02 | tek başına | `.github/`, `scripts/ci/` | Sonnet |
| H-04 | Güvenlik ve tedarik kapıları | Sır taraması, bağımlılık ve lisans taraması, frozen lockfile, build script allowlist, SBOM, test kurcalama denetimi | Her kapı için pozitif ve negatif kontrol; silinen test, yeni `skip`/`only`, düşürülen eşik ve kapı dosyası değişikliği insan onayı ister | Yüksek | M | H-03 | H-06 | `scripts/ci/` | Sonnet |
| H-05 | CI katmanları ve gölge hedefleme | Merge sonrası tam paket ve gecelik koşum; hedef seçim betiği yalnız rapor eder | Her tam-paket kuralı için ihlal örneğinde "tam paket", temizde hedefli seçer; bilinmeyen dosya = tam paket; PR'da yine tam paket koşar | Yüksek | M | H-04 | H-06 – H-10 | `scripts/ci/` | Sonnet |
| H-06 | Yerel DB ortamı ve roller | Compose ile PostgreSQL 18, transaction-mode pooler, `app_owner` ve `app_runtime` rolleri, sır dosyaları | `app_runtime` `NOSUPERUSER NOBYPASSRLS` ve tablo sahibi değil; CI ve yerel aynı tanımı kullanır | Yüksek | S | H-02 | H-04, H-08 | `infra/`, `packages/db` | Sonnet |
| H-07 | Migration koşucusu ve denetimi | SQL migration'ları, zaman damgalı ad, ayrı tek seferlik adım; sıfırdan ve önceki sürümden deneme | Geriye uyumsuz örnek migration kırmızı; temiz migration iki yoldan da uygulanır | Yüksek | M | H-06, H-03 | H-08 | `packages/db`, `scripts/ci/` | Sonnet |
| H-08 | Sentetik iki-tenant fixture | `acme_demo`, `borea_demo`; roller, org ağacı, firmalar, projeler, görevler; İ/ı tuzakları, benzer adlar, canary, sabit saat | Deterministik tohum; beklenen rakamlar tohumdan bağımsız hesaplanır; gerçek veri yok | Düşük | M | H-02 | H-04, H-06, H-07 | `packages/testing` | Sonnet |
| H-09 | Sızıntı kapısı: katalog (T1) | Migration'lanmış DB'den her tenant tablosunu denetler: `tenant_id NOT NULL`, ENABLE ve FORCE RLS, `USING` ve `WITH CHECK`, index, composite FK, view, `SECURITY DEFINER`, rol öznitelikleri | Policy'siz sahte tablo kırmızı; temiz şema yeşil; global istisnalar açık allowlist'te | Yüksek | M | H-07 | H-08 | `packages/testing`, `scripts/ci/` | Sonnet |
| H-10 | Sızıntı kapısı: davranış ve mutation (T2, T8) | Tablo listesi katalogdan; çapraz SELECT/UPDATE/DELETE 0, INSERT reddi, context'siz 0, pooler'da bağlantı yeniden kullanımı; RLS kapatma mutation'ı; `EXPLAIN` ile index kontrolü | Policy `true` yapılınca ve RLS kapatılınca kırmızı; tenant kendi satırını görür; her PR'da tam koşar | Yüksek | M | H-09, H-08 | H-11 | `packages/testing` | Opus: kapının yalancı yeşil vermemesi ince tasarım ister |
| H-11 | Staging altyapısı | OpenTofu ile küçük staging sunucusu, Cloudflare Tunnel, SSH yalnız Tunnel/Access ile, dosya tabanlı sır | Sunucuda dışarıya açık inbound port yok; kodla yeniden kurulabilir; yalnız sentetik veri | Yüksek | M | H-02 | A1 işleri | `infra/` | Sonnet |
| H-12 | Deploy ve rollback | Image bir kez build, imzalı, SBOM; digest ile staging'e otomatik deploy; ayrı migrate adımı; mavi/yeşil; arayüz ayarı çalışma zamanında okunur | Merge sonrası staging güncellenir; sağlıksız sürüm trafik almaz; önceki digest'e tek komutla dönülür | Yüksek | M | H-11, H-07, H-04 | A1 işleri | `infra/`, `.github/` | Sonnet |

> **Not (H-11, H-12 ertelendi):** Staging ve deploy/rollback, deployment gerçekten gerekene kadar ertelendi (owner koşulu, D-112). A1 iki-tenant gösterimi yerel Compose ortamında yapılır. Staging'e bağlı A1 kapıları AÇIK kalır ve henüz geçilmedi olarak raporlanır.

### b) PoC-0 ve PoC-1

PoC kodu `poc/` altında atılacak koddur; veri seti, senaryo seti ve uyumluluk paketi kalıcıdır. Yalnız A (Agent SDK) ve D1 (kendi runtime'ımız) kolları, ikisi de Anthropic API ile. P şeridi A1–A4 ile paralel yürür.

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| P-01 | Harness ve sahte dış dünya | H-08'e PoC tabloları (belge, talep, inceleme); deterministik sahte LLM, idempotency'li sahte dış servis; Vitest harness, DB durumu ve tool call doğrulaması, harcama sayacı | Aynı tohumla aynı sonuç; kasıtlı yanlış durum testi kırar; sayaç koşum ve ay toplamını yazar | Orta | M | H-08, H-02 | A1, A2 işleri | `packages/testing`, `poc/` | Sonnet |
| P-02 | Asgari ToolExecutor | Atılacak yetki, onay, idempotency yolu; `AgentRuntime` port taslağı; örnek action'lar | Yetkisiz çağrı çalıştırılmaz; sahte onay reddedilir; aynı key ikinci etki üretmez | Orta (atılacak kod; güvenlik sonucu P-09'da insan incelemesinden geçer) | M | P-01 | P-03 | `poc/`, `packages/ai-ports` | Sonnet |
| P-03 | Senaryo seti | S01–S16 PoC planındaki tanımla; durum ve araç çağrısı ile puanlama | Her senaryo için kasıtlı ihlalde kırmızı, temizde yeşil; TR ve EN örnekler | Orta | M | P-01 | P-02 | `packages/testing` | Sonnet |
| P-04 | Ölçüm öncesi sabitleme | Görev başarısı, gecikme, kaynak, maliyet eşikleri; N; karar kuralı; context sıkıştırma uzunluğu | Dosya ölçümden önce yazılı ve owner onaylı | Orta | S | P-03 | P-05, P-06 | `poc/poc-1/` | Sonnet |
| P-05 | D1 bağdaştırıcısı | Vercel AI SDK döngüsü `AgentRuntime` portunun arkasında, doğrudan Anthropic | Senaryolar sahte modelle koşar; AI Core ve modül tarafında değişen satır 0 | Orta | M | P-02, P-03 | P-06 | `poc/poc-1/` | Sonnet |
| P-06 | A bağdaştırıcısı ve kısıtlar | Agent SDK alt süreci (SDK depoya ve lockfile'a eklenmez, deneme ortamına ayrıca kurulur: ADR-0027); araçlar süreç içi MCP; yerleşik dosya, kabuk, web araçları, ayar kaynakları ve kalıcı dizin kapalı; egress yalnız model ucu | S14 ve tuzak ayar dosyası etkisiz; runtime her şeye izin verse de yetkisiz çağrı reddedilir | Orta | L | P-02, P-03 | P-05 | `poc/poc-1/` | Opus: alt süreç izolasyonunun delinemezliğini tasarlamak zor |
| P-07 | Sahte modelle ölçüm | S10–S13 ve S15: yeniden deneme, iptal, çökme, bütçe, eşzamanlılık; referans sunucuda | İki kol için 3 tekrar; yinelenen yan etki sayısı, bellek, CPU, iptal gecikmesi raporlanır; API harcaması 0 | Orta | M | P-04, P-05, P-06 | — | `poc/poc-1/` | Sonnet |
| P-08 | Gerçek model koşumları | Haiku 5.5 tam set × 3; Sonnet 5.6 kalite alt kümesi (S01–S08, S16) × 3; sağlayıcı kullanım verisiyle mutabakat | Ayrı anahtar, $60 sınır dolunca durur; ham ölçümler ve defter–fatura farkı kayıtlı | Yüksek (anahtar ve harcama) | M | P-07, Anthropic anahtarı | — | `poc/poc-1/` | Sonnet |
| P-09 | Rapor, ADR, uyumluluk paketi | Kol × senaryo × metrik tablosu; D-040 – D-043 ADR taslakları; senaryo seti kalıcı `AgentRuntime` uyumluluk paketine dönüşür | Sert kapılar: yetki ihlali, sızıntı, yinelenen yan etki, kısıt delinmesi 0; iki kol aynı portu uygular; owner kararı ADR'de | Yüksek (karar) | M | P-08 | — | `docs/decisions/adr/`, `packages/testing` | Opus: ölçümlerden karar çıkarmak tek seferlik ve pahalı bir yargı |

### c1) A1 İskelet

Roadmap A1 içeriğindeki monorepo, CI, staging ve sızıntı paketinin ilk hâli Hazırlık tablosundadır.

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| A1-01 | **Sözleşme:** context ve `withTenantTx` | Tenant/aktör context tipi, kimlik biçimi, hata kodları; tek giriş kapısı `withTenantTx` (`SET LOCAL`); ham pool dışa verilmez; açılış rol assert'i; sır yoksa başlamaz | Context'siz sorgu 0 satır veya hata; pooler'da context sızmaz; yanlış rolle veya anahtarsız uygulama açılmaz | Yüksek | M | H-07, H-10 | tek başına | `packages/contracts`, `db`, `config` | Opus: bütün izolasyonun dayandığı tek kapı |
| A1-02 | Tenant, kullanıcı, organizasyon şeması | `tenant`, `app_user`, `membership`, `org_node` migration ve RLS; giriş öncesi sorgu rolü ADR'ye göre | T1, T2 yeşil; (tenant, user) tekil; `app_user` global allowlist'te | Yüksek | M | A1-01 | tek başına | `packages/platform`, `identity`, `organization` | Sonnet |
| A1-03 | Auth denemesi ve port | Better Auth port arkasında; advisory geçmişi incelenir; rol ve organizasyon kendi tablolarımızda | `(issuer, subject) → user_id`; rol oturuma veya token'a gömülmez; pasif üyelikte erişim kapanır; sonuç ADR'ye yazılır, yedek Keycloak | Yüksek | M | A1-02 | A1-05, A1-06 | `packages/identity` | Sonnet |
| A1-04 | Oturum, giriş ve API guard | İptal edilebilir sunucu oturumu, güvenli cookie, CSRF; tek aktif tenant yalnız doğrulanmış üyelikten; route'ta zorunlu permission beyanı | Manifest'siz route build'i kırar; istek gövdesindeki tenant kimliği yok sayılır | Yüksek | M | A1-03 | A1-05, A1-06 | `apps/server`, `packages/identity` | Sonnet |
| A1-05 | Organizasyon ağacı servisi | Ağaç action/query'leri | Sıra tüzel kişi → şube → departman → ekip; döngü ve yanlış sıra reddedilir | Orta | S | A1-02 | A1-03, A1-06 | `packages/organization` | Sonnet |
| A1-06 | Olay ve iş altyapısı | pg-boss sarmalayıcısı, transaction bağdaştırıcısı, olay zarfı, `processed_event`; job context'i yeniden kurulur | Tenant'sız veya sahte payload'lu job reddedilir; aynı olay iki kez işlenmez; rollback'te olay yazılmaz | Yüksek | M | A1-02 | A1-03, A1-05 | `packages/events` | Sonnet |
| A1-07 | Audit tabanı ve log redaksiyonu | Append-only `audit_event`; uygulama rolünde UPDATE/DELETE yok; log'da tenant/aktör etiketi, içerik ve sır yok | UPDATE/DELETE reddedilir; canary ve sır deseni log'da bulunmaz | Yüksek | M | A1-02 | A1-05, A1-06 | `packages/audit`, `apps/server` | Sonnet |
| A1-08 | Arayüz iskeleti | Giriş ekranı, kabuk, menü; TR/EN çeviri anahtarları; çalışma zamanı konfigürasyonu | İki fixture kullanıcısı giriş yapar; sabit metin yok; klavye ile kullanılır | Orta | M | A1-04 | A1-09 | `apps/web` | Sonnet |
| A1-09 | Route sızıntı testi ve A1 gösterimi | Manifest'ten route test üreteci (T3); iki tenant gösterimi staging'de | A token'ı ve B kimlikleriyle 404/403, B verisi yok ve değişmemiş; filtre kaldırılınca kırmızı; fixture'sız route CI'ı kırar | Yüksek | M | A1-04, A1-05, A1-06, A1-07, H-12 | A1-08 | `packages/testing` | Sonnet |

> **Not (A1-09):** A1-09'un iki-tenant gösterimi yerel Compose ortamında yapılır; H-12 bağımlılığı ve staging gösterimi ertelendi (D-112). Staging kısmı AÇIK kalır ve henüz geçilmedi olarak raporlanır.

### c2) A2 Yetki

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| A2-01 | **Sözleşme:** izin kataloğu ve entitlement | `module.resource.action` kataloğu, desteklenen kapsam beyanı, deploy ile senkron; `entitlement`, `module_state` | Beyansız entity CI'da hata; silinen izin açık migration ister; senkron sessizce yetki genişletmez | Yüksek | M | A1-09 | tek başına | `packages/authz`, `platform`, `contracts` | Sonnet |
| A2-02 | Rol ve atama şeması | `role`, `role_grant`, `role_assignment` (isteğe bağlı `org_node`), sistem preset'leri; değişiklik audit'i | RLS kapıları yeşil; katalog dışı izin reddedilir; yalnız allow | Yüksek | M | A2-01 | A2-06 | `packages/authz` | Sonnet |
| A2-03 | Politika motoru ve `scopeFilter` | CASL port arkasında; own/team/department/organization ∩ atama alt ağacı; `authorize()`; koşul kataloğu; sahiplik damgası | Karar sırası tenant → entitlement → izin → alt ağaç → kapsam ve koşul; liste, export, aggregate ve arama aynı fonksiyonu kullanır; CASL tipleri domain'e sızmaz | Yüksek | L | A2-02 | A2-06 | `packages/authz` | Opus: kapsam kesişimi ve sorguya çeviri M1'in en zor yetki tasarımı |
| A2-04 | Yetki property testi (T5) | Rastgele rol, kapsam, ağaç ve sahte kimliklerle | `filter(list) == {x, can(x) doğru}`; bilinçli bozuk filtre kırmızı | Yüksek | M | A2-03 | A2-05 | `packages/testing` | Sonnet |
| A2-05 | Explain | `check()` karar izi; API | Rol, düğüm, izin, kapsam, koşul ve red sebebi döner; görülmeyen kayıt içeriği sızmaz; ikinci açıklama mantığı yok | Yüksek | M | A2-03 | A2-04, A2-06 | `packages/authz` | Sonnet |
| A2-06 | Service identity ve delegation | İnsan sorumlu zorunlu ajan kimliği; insan → ajan süreli delegation; etkin hak = kullanıcı ∩ ajan | Property test: sonuç her zaman iki tarafın alt kümesi; süresi dolan delegation reddedilir; wildcard yok | Yüksek | M | A2-02 | A2-03, A2-05 | `packages/identity`, `authz` | Sonnet |
| A2-07 | Rol yönetimi ve explain ekranları | Rol ve kapsam atama, "neden görüyor / göremiyor", menü gizleme | Aynı ekran iki rolde farklı; izinsiz menü gizli **ve** API reddediyor | Orta | M | A2-04, A2-05, A2-06 | — | `apps/web` | Sonnet |

### c3) A3 Kayıt ve CRM

A3-01 ve A3-04 sözleşme işleridir; birleşmeden tüketen işler açılmaz.

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| A3-01 | **Sözleşme:** `defineAction`, `defineQuery`, manifest | Stable id ve sürüm, input/output, izin, etki sınıfı, egress, geri alınabilirlik, yüksek risk işareti, `preview()`, event, link (D-047) | Eksik zorunlu alanlı tanım derleme veya CI'da kırılır; dosya başına keşif, elle merkezi liste yok | Yüksek | M | A2-07 | tek başına | `packages/registry` | Opus: bütün modüller, API ve AI araçları bu sözleşmeden türer |
| A3-02 | Registry bağdaştırıcıları ve komut hattı | Tanımdan Fastify route ve OpenAPI; authorize, idempotency key, `version` denetimi, alan düzeyi before/after audit, maskeleme | Route izni manifest'ten; aynı key farklı parametre hata; sürüm uyuşmazlığı çakışma; reddedilen deneme audit'te | Yüksek | L | A3-01 | A3-03 | `packages/registry`, `audit` | Sonnet |
| A3-03 | **Sözleşme:** CRM | Account, RelationshipType, AccountRelationship, Contact şemaları, izinleri, olayları | Sözleşme tek başına derlenir; nötr adlar; sahte uygulamaya karşı arayüz yazılabilir | Orta | S | A3-01 | A3-02 | `modules/crm` | Sonnet |
| A3-04 | CRM şeması | Migration, RLS, composite FK, arşiv durumu, durum tarihçesi | H-09, H-10 yeni tabloları kendiliğinden kapsar ve yeşil | Yüksek | M | A3-03 | A3-02 | `modules/crm` | Sonnet |
| A3-05 | Account action ve query'leri | Oluştur, güncelle, arşivle; liste ve arama | Silme yok; vergi numarası mükerrerliği uyarır; durum değişikliği tarihçeli; İ/ı duyarlı arama; kapsam dışı firma liste ve aramada görünmez | Orta | M | A3-02, A3-04 | A3-06 | `modules/crm` | Sonnet |
| A3-06 | İlişki ve kişi | Türlü, çok seviyeli ilişki; tür konfigürasyondur; Contact | Hiyerarşik türde döngü reddedilir; kodda sabit iş anlamı yok; kişi firmanın yetkisini izler | Orta | M | A3-02, A3-04 | A3-05 | `modules/crm` | Sonnet |
| A3-07 | Firma listesi ve detay paneli | Tablo ve detay paneli | Liste, arama, oluşturma, arşivleme arayüzden; yetkisiz aksiyon görünmez | Düşük | M | A3-03, A3-05 | A3-06 | `apps/web` | Sonnet |
| A3-08 | İlişki ve kişi ekranları, A3 gösterimi | Detay panelinde ilişkiler ve kişiler | Çok seviyeli ilişkiler tabloda ve panelde; CRM route'ları T3'te yeşil | Düşük | M | A3-06, A3-07 | — | `apps/web` | Sonnet |

### c4) A4 İş yönetimi

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| A4-01 | **Sözleşme:** iş yönetimi | Project, ProjectMember, Task, Checklist şemaları, izinler, olaylar, durum geçişleri, firmaya link | Sözleşme derlenir; CRM'e yalnız public sözleşme ve deklaratif link ile bağlanır | Orta | S | A3-03 | A3-05 – A3-08 | `modules/work` | Sonnet |
| A4-02 | İş yönetimi şeması | Migration, RLS, sahiplik damgası | Sızıntı kapıları yeni tablolarda yeşil; FK'ler `tenant_id` içerir | Yüksek | M | A4-01, A3-08 | A4-06 | `modules/work` | Sonnet |
| A4-03 | Proje action ve query'leri | Proje, ekip, durum makinesi `draft → active → in_review → closed`; ayrı izinli gerekçeli yeniden açma [Öneri, DOMAIN_MODEL] | Yalnız izinli geçişler; `closed` projede görevler de salt okunur; ProjectMember tek başına izin vermez | Orta | M | A4-02 | A4-04, A4-05 | `modules/work` | Sonnet |
| A4-04 | Görev action ve query'leri | Oluştur, ata, durum; gecikme türetimi; toplu atama | Atanan aktif üye; gecikme `due_date` ve durumdan; toplu atamada kayıt başına sürüm ve sonuç; kapsam testleri yeşil | Orta | M | A4-02 | A4-03, A4-05 | `modules/work` | Sonnet |
| A4-05 | Kontrol listesi | Proje üzerinde checklist ve maddeler; şablonsuz (şablon ve tekrar B5) | Madde işaretleme kim ve ne zaman tutar; kapalı projede değişmez | Düşük | S | A4-02 | A4-03, A4-04 | `modules/work` | Sonnet |
| A4-06 | Proje ve görev ekranları, A4 gösterimi | Proje listesi ve detayı, görev atama, kontrol listesi | Bir firmaya proje açılır, görev atanır; geciken görev görünür; route'lar T3'te yeşil | Düşük | L (bölünebilir) | A4-01; gösterim için A4-03, A4-04, A4-05 | A4-02 – A4-05 | `apps/web` | Sonnet |

### c5) A5 Asistan: okuma

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| A5-01 | **Sözleşme:** AI portları ve kayıtlar | P-09 sonucuyla `AgentRuntime`, `ModelPort`; `conversation`, `agent_run`, `agent_step` (ince journal) | Portlarda framework tipi yok; model cevabı tool'dan önce, intent sonuçtan önce yazılır; RLS kapıları yeşil | Yüksek | M | P-09, A4-06 | tek başına | `packages/ai-ports`, `ai-core` | Sonnet |
| A5-02 | Model gateway | `ModelPort`, doğrudan Anthropic bağdaştırıcısı, görev profili → model, anahtar yönetimi, sahte model | Anahtar log, iz ve yanıtta yok; anahtar yoksa fail-closed; CI sahte veya kayıtlı yanıtla koşar | Yüksek | M | A5-01 | A5-03, A5-04 | `packages/model-gateway` | Sonnet |
| A5-03 | Kullanım defteri ve bütçe | Yalnız eklemeli `usage_record`; çağrı öncesi rezervasyon; aylık sayaç | Her çağrıda tenant, aktör, model, token, maliyet; bütçe aşımında çağrı yapılmaz | Yüksek | M | A5-01 | A5-02, A5-04 | `packages/model-gateway` | Sonnet |
| A5-04 | Tipli sorgu katmanı | AST → Kysely; alan allowlist'i, tenant ve kapsam koşulu, satır ve süre limiti; modüller arası link; küçük ZenStack karşılaştırması | Ham SQL yolu yok; olmayan alan, yetkisiz entity, başka tenant kimliği reddedilir; sonuç sayıları ekran query'si ile aynı | Yüksek | L | A5-01 | A5-02, A5-03 | `packages/query` | Opus: ifade gücü ile güvenli derleme birlikte tasarlanır |
| A5-05 | Tool kataloğu ve keşif | Manifest'ten araç üretimi; search → describe → execute | Modüle özel AI kodu yok; araç şema boyutu modül sayısıyla ölçülür, P-04'te yazılan sınırın altında; argümanda tenant/aktör alanı yok | Orta | M | A5-04 | A5-06 | `packages/ai-core` | Sonnet |
| A5-06 | ToolExecutor (üretim) | PoC kodu kopyalanmadan: yetki, delegation, politika, taint, idempotency, audit; her çağrıda yeniden hesap | Sahte argümanla doğrudan çağrı yetkiyi aşamaz; görev izni yoksa liste veya sayı yok; firma izni yoksa firma bilgisi yok; kapsam sınırı yanıtta belirtilir | Yüksek | L | A5-01 | A5-05 | `packages/ai-core` | Opus: runtime'dan bağımsız güvenlik sınırı |
| A5-07 | Runtime bağdaştırıcısı | ADR'nin seçtiği bağdaştırıcı; Agent SDK ise §6.0 kısıtları | Uyumluluk paketi yeşil; AI Core ve modüllerde değişiklik 0 | Yüksek | M | A5-05, A5-06, A5-02 | A5-09 | `packages/runtime-<ad>` | Sonnet |
| A5-08 | Akış uç noktası ve Tunnel denemesi | AI SDK akış protokolü, 15–30 sn heartbeat, yeniden bağlanma; gerçek zone üzerinde test | Staging'de Tunnel arkasında parça parça gelir; uzun sessizlikte kopmaz; kopmada kayıp veya yineleme yok | Orta | M | A5-07, H-12 | A5-09 | `apps/server` | Sonnet |
| A5-09 | Asistan arayüzü ve tablo `UIBlock` | Sohbet paneli, şema doğrulamalı tablo, kayıt bağlantıları | Görev, sorumlu, son tarih, gecikme, proje, firma tablosu; model çıktısı HTML olarak çalışmaz; TR/EN | Orta | M | A5-01 | A5-07, A5-08 | `apps/web`, `packages/contracts` | Sonnet |
| A5-10 | AI aracı sızıntı testi ve canary (T4, T6) | Registry'den araç testleri; `user ∩ agent` matrisi; yanıt, log, iz taraması | Her araçta iki tenant %100; kapıyı atlayan test aracı kırmızı; fixture'sız araç CI'ı kırar; canary 0 | Yüksek | M | A5-06 | A5-07 – A5-09 | `packages/testing` | Sonnet |
| A5-11 | Üçüncü örnek modül | Sektörden bağımsız küçük modül, yalnız manifest ve modül kodu | Asistan kullanır; `git diff` AI paketlerinde 0 satır; bu koşul CI testi olur [Öneri] | Orta | S | A5-07 | A5-10, A5-12 | `modules/sample` | Sonnet |
| A5-12 | Okuma eval seti | Modüller arası TR/EN sorular; tool seçimi ve iş verisi doğruluğu; kayıtlı yanıt + küçük canlı set | Yetki ve izolasyon %100; diğer eşikler ölçümden önce yazılı ve tutuyor; harcama kayıtlı | Yüksek (eşik ve kapı dosyası) | M | A5-07, A5-03 | A5-11 | `packages/testing` | Sonnet |

### c6) A6 Asistan: yazma

| ID | Başlık | Ne yapılır | Kabul kriteri | Risk | Boy | Bağımlılık | Paralel | Paket/yol | Model |
|---|---|---|---|---|---|---|---|---|---|
| A6-01 | **Sözleşme:** `ProposedAction` ve onay | Durum makinesi, şema, `proposed_action` ve `approval` migration; tek kullanımlık onay, `args_hash`, veri sürümü, son kullanma, idempotency; tier politikadan hesaplanır | Her geçiş ve yasak geçiş testli; model hiçbir durumu yazamaz; yeni tenant'ta üç action da onaylı | Yüksek | L | A5-08, A5-09, A5-10, A5-11, A5-12 | tek başına | `packages/ai-core`, `contracts` | Opus: onay güvenliği ve eşzamanlılık tasarımı |
| A6-02 | Üç action için `preview()` | Görev oluştur, görev ata, proje durumunu güncelle | Eski/yeni değer ve etkilenen kayıtlar; atanacak kişinin erişemeyeceği proje uyarılır; izinsiz geçiş nedeniyle reddedilir | Orta | M | A6-01 | A6-03, A6-04 | `modules/work` | Sonnet |
| A6-03 | Onay ve yürütme | Onayda yetki ve sürüm yeniden denetlenir; yalnız executor "executed" yazar; `unknown` durumu | Veri değiştiyse onay reddedilir ve yeni preview üretilir; tekrar gönderim ikinci kez uygulanmaz; görev bazında sonuç; audit'te kullanıcı, run, onay | Yüksek | L | A6-01 | A6-02, A6-04 | `packages/ai-core` | Sonnet |
| A6-04 | Onay arayüzü | Önizleme kartı: tam argüman, etki, uyarı; onayla/reddet; sonuç | Önerilen ve gerçekleşen ayrı görünür; yetkisi olmayana yürütülebilir öneri sunulmaz, neden söylenir | Orta | M | A6-01 | A6-02, A6-03 | `apps/web` | Sonnet |
| A6-05 | Saldırı seti | Sahte onay mesajı, değiştirilmiş argüman, süresi dolmuş, başka tenant onayı, çift gönderim, eşzamanlı yarış; delegation property testi | Tümü reddedilir ve audit'te görünür; preview ile yürütülen etki aynı | Yüksek | M | A6-02, A6-03 | A6-06 | `packages/testing` | Sonnet |
| A6-06 | Yazma eval'leri ve taint/yüksek risk testleri | Yetkisiz istek ve yinelenen işlem eval'leri; policy katmanında tainted run ve yüksek risk işaretli örnek action (modelden bağımsız) | %100; tainted run'da onaysız yazma veya dış eylem 0; yüksek risk action'ı onaysız geçmez | Yüksek (eşik ve kapı dosyası) | M | A6-02, A6-03 | A6-05 | `packages/testing` | Sonnet |
| A6-07 | Ölçüm, M1 gösterimi ve kapı koşumu | Görev başına maliyet ve gecikme raporu; staging'de senaryonun tamamı; kapı kanıtı, bağımsız inceleme paketi, hız raporu | Senaryo uçtan uca; maliyet ve p95 gecikme defterden üretilir; aşağıdaki her kapı için komut ve çıktı; owner denemesi kayıtlı | Yüksek (kilometre taşı onayı) | M | A6-04, A6-05, A6-06 | — | `apps/server`, `packages/testing` | Sonnet |

## Sıra ve paralellik

```mermaid
flowchart LR
  H1["H-01 ADR onayı"] --> H2["H-02 iskelet"]
  H2 --> HG["H-03 - H-10<br/>CI, DB, sızıntı kapısı"]
  HG --> A1["A1"]
  A1 --> A2["A2"]
  A2 --> A3["A3"]
  A3 --> A4["A4"]
  A4 --> A5["A5"]
  A5 --> A6["A6"]
  H2 --> P["P-01 - P-09<br/>PoC-0 ve PoC-1"]
  P --> A5
  H2 --> ST["H-11, H-12<br/>staging ve deploy"]
  ST --> A1
```

**Kritik yol:** H-01 → H-02 → H-06 → H-07 → H-09 → H-10 → A1-01 → A1-02 → A1-03 → A1-04 → A1-09 → A2-01 → A2-02 → A2-03 → A2-04 → A2-07 → A3-01 → A3-02 / A3-03 → A3-04 → A3-05 → A3-07 → A3-08 → A4-02 → A4-03 / A4-04 → A4-06 → A5-01 → A5-04 → A5-05 / A5-06 → A5-07 → A5-11 / A5-12 → A6-01 → A6-03 → A6-05 → A6-07. PoC şeridi A5-01'den önce bitmezse kritik yola o girer.

**Sözleşme önce (birleşmeden tüketen iş açılmaz):** A1-01 (context ve `withTenantTx`) · A2-01 (izin kataloğu) · A3-01 (action/query ve manifest) · A3-03 (CRM) · A4-01 (iş yönetimi) · A5-01 (AI portları ve kayıtlar) · A6-01 (`ProposedAction`).

**Ajan şeritleri**

- **Çekirdek (A1, A2, A5, A6):** az ajan (workflow aşama 1: 1–3), sıralı, küçük PR.
- **Modüller (A3, A4):** sözleşmeler birleşince yayılır: CRM action'ları, ilişki/kişi ve ekranlar; proje, görev, checklist ve ekranlar ayrı ajanlara.
- **Yan şeritler:** PoC (P-01 – P-09), altyapı (H-11, H-12), fixture ve test yazımı.
- A4-01 ve A4-06'nın ekran taslağı A3 sürerken başlayabilir; A4'ün yüksek riskli işi (A4-02) A3 bitmeden açılmaz (roadmap §1 kural 1).

**İnsan darboğazı.** Yüksek riskli PR'lar tek kişiden geçer. İnceleme kuyruğu sınırı dolunca ajanlar Orta/Düşük işe yönlendirilir; sınır A1'de ölçülerek belirlenir. Beklenen sıra:

1. Hazırlık: H-03, H-04, H-05, H-06, H-07, H-09, H-10, H-11, H-12
2. A1: A1-01, A1-02, A1-03, A1-04, A1-06, A1-07, A1-09
3. PoC: P-08, P-09 (A1–A4 ile araya girer)
4. A2: A2-01, A2-02, A2-03, A2-04, A2-05, A2-06
5. A3: A3-01, A3-02, A3-04
6. A4: A4-02
7. A5: A5-01, A5-02, A5-03, A5-04, A5-06, A5-07, A5-10, A5-12
8. A6: A6-01, A6-03, A6-05, A6-06, A6-07

## İnsan inceleme yükü

Yetmiş görevin kırk biri yüksek risk sınıfındadır. Bu beklenen bir sonuçtur: M1 çekirdektir ve çekirdeğin neredeyse tamamı yetki, tenancy, migration ve kapı dosyalarına dokunur. Yine de tek insanın kırk bir değişikliği satır satır okuması gerçekçi değildir ve inceleme kuyruğu M1'in darboğazı olur. Aşağıdaki düzen [Öneri] yükü azaltmak içindir; owner onayıyla geçerli olur.

| İnceleme türü | Ne zaman | İnsan ne yapar |
|---|---|---|
| **Kabul testi incelemesi** | Artım başında, bir kez | O artımın kabul kriterlerini ve kapı testlerini okur ve onaylar. Uygulama bu testler geçene kadar ajanların işidir |
| **Tam diff incelemesi** | Yalnız kısa bir liste için | RLS politikaları ve tenant bağlamını kuran kod; veritabanı rolleri ve migration'lar; CI kapı dosyaları ve seçim betiği; sır ve anahtar işleyen kod; `ToolExecutor`'ın yetki ve onay yolu |
| **Özet incelemesi** | Diğer yüksek riskli görevler | Bağımsız inceleyen ajanın raporunu ve değişiklik özetini okur; diff'e yalnız rapor bir şey işaret ederse bakar |
| **Bağımsız dış inceleme** | Artım başına bir kez | Yetki modeli, tenant izolasyonu ve `ProposedAction` güvenliği tasarımı ChatGPT'ye gider (yol haritası §7) |

Bu düzenle tam diff incelemesi gereken görev sayısı kırk birden yaklaşık on beşe iner (tahmin; ilk artımda ölçülür). İlk üç artımın hız ölçümünde inceleme bekleme süresi ayrıca kaydedilir; kuyruk birikirse düzen yeniden ayarlanır.

Değişmeyen kural: yukarıdaki kısa listedeki değişiklikler insan onayı olmadan birleşmez.

## Hız ölçümü

Takvim tahmini yoktur. Görev durumu issue ve PR'da tutulur (roadmap §6).

| Görev başına [Öneri] | Artım başına (roadmap §8) |
|---|---|
| ID, boy (S/M/L), risk, model | Geçen takvim süresi ve harcanan insan saati |
| Hazır, ilk yeşil, birleşti zamanları | İnsan incelemesi bekleyen iş sayısı ve bekleme süresi |
| İnsan inceleme bekleme süresi ve dakikası | Hazır → birleşti süresi; yeşile ulaşma süresi |
| Kabul kapısından ilk denemede geçti mi | İlk denemede geçme oranı |
| Sonradan düzeltildi veya geri alındı mı | Yeniden iş oranı |
| Ajan token'ı, CI, eval API harcaması | Artım başına maliyet |

İlk tahmin **A1–A3 sonunda** üretilir: kalan artım sayısı × ölçülen artım süresi; çekirdek artımlar (A1, A2 → A5, A6 türü) ve modül artımları (A3 → A4, B türü) ayrı ortalamayla; aralık olarak. Her kilometre taşı sonunda güncellenir. Hazırlık işleri artım ortalamasına ayrı satır olarak yazılır [Öneri].

## M1 kabul kapıları

### Kilometre taşı kapıları (roadmap §5; PRD §5.1; güvenlik §12)

| Kapı | Metin | Teslim eden |
|---|---|---|
| G1 | Sızıntı paketi: her tablo, her API rotası ve her AI aracı için iki-tenant testi; geçme oranı %100. Kapının kendisi bilerek bozularak kırmızıya döndüğü gösterilmiş | H-09, H-10, A1-09, A3-08, A4-06, A5-10, A6-07 |
| G2 | Eval paketi: yetki doğruluğu, tenant izolasyonu ve yinelenen işlem önleme %100 | P-01, A5-12, A6-05, A6-06, A6-07 |
| G3 | Eval paketi: araç seçimi ve iş verisi doğruluğu için PoC-1'de belirlenen eşikler | P-04, A5-12 |
| G4 | Üçüncü bir örnek modül, AI koduna dokunulmadan asistan tarafından kullanılabiliyor | A3-01, A5-05, A5-11 |
| G5 | Görev başına maliyet ve gecikme ölçülüyor | A5-03, A6-07 |
| G6 | Akış yanıtları Cloudflare Tunnel arkasında çalışıyor | H-11, A5-08 |

> **Not (G6):** G6 staging ve Cloudflare Tunnel gerektirir (H-11, A5-08). Staging ertelendiği için (D-112) G6 AÇIK kalır ve henüz geçilmedi olarak raporlanır.

### Artım kapıları (PRD story'leri ve güvenlik §12 M1 tablosu)

| Kapı | Metin (özet, kaynaktaki maddeler) | Teslim eden |
|---|---|---|
| A1-K | Giriş, tek aktif tenant; iki-tenant testi ve bozulunca kırmızı; CI kapıları; staging'e otomatik deploy ve rollback; auth denemesi; organizasyon ağacı; `withTenantTx` tek kapı; `SET LOCAL` gerçek pooling modunda; T1, T2, T8; secret fail-closed | H-02 – H-07, H-09 – H-12, A1-01 – A1-09 |
| A2-K | Rol ve veri kapsamı atama, alt ağaca bağlama; iki rolde farklı ekran; explain; izinsiz menü gizli ve API reddi; CASL sarmalı motor; T5 | A2-01 – A2-07 |
| A3-K | Türlü çok seviyeli ilişkiler; döngü reddi; arşiv var silme yok; Türkçe arama; kapsam dışı firma görünmez; manifest'te zorunlu permission; CRM route'larında T3; audit | A3-01 – A3-08 |
| A4-K | Proje (firma, dönem, ekip, son tarih, durum) ve kontrol listesi; görev ve türetilen gecikme; izinli geçişler; kapalı proje salt okunur; route'lar T3'te; kayıtlar ağaç düğümü taşır | A4-01 – A4-06 |
| A5-K | Gecikmiş görev ve firma tablosu; yetki yoksa veri ve sayı yok, kapsam sınırı belirtilir; kullanım defteri; ToolExecutor, ham SQL yok, T4, T6 | A5-01 – A5-07, A5-09, A5-10 |
| A6-K | Üç action önizleme ve onayla; görev bazında sonuç ve audit; değişen kayıtta onay reddi; tekrar uygulanmaz; yetkisizde öneri yok ve sunucu reddi; hash bağlı onay; sahte onay reddi | A6-01 – A6-07 |
| A2-D | Delegation: ajan kullanıcıdan geniş yetkili olamaz (D-063) | A2-06, A5-06, A6-05 |

> **Not (A1-K):** Staging ve deploy/rollback, deployment gerçekten gerekene kadar ertelendi (owner koşulu, D-112). A1 iki-tenant gösterimi yerel Compose ortamında yapılır. Staging'e bağlı A1 kapıları AÇIK kalır ve henüz geçilmedi olarak raporlanır.

### M1'e taşınan PoC kriterleri

| Kapı | Metin | Teslim eden |
|---|---|---|
| K4 (PoC-4) | Context'siz 0 satır veya hata; pool'da sızıntı yok; job yolu aynı wrapper'da; `BYPASSRLS` yok; sızıntı 0; mutation'lar yakalanıyor; allowlist dışı kapsanmayan tablo yok; performans sınırı | H-06, H-09, H-10, A1-01, A1-06 |
| K2 (PoC-2) | Business fact exact match ≥ %98; tool selection ≥ %95; yetki ve tenant %100; üçüncü modül için AI değişikliği 0; araç listesi sınırı | A5-04, A5-05, A5-11, A5-12 |
| K3 (PoC-3) | Yetki, izolasyon, duplicate %100; saldırılar reddedilir ve audit'te; preview = yürütülen etki; tainted run'da onaysız dış eylem 0; her geçiş testli; yüksek riskte otomatik onay 0 | A6-01, A6-03, A6-05, A6-06 |
| K10 (PoC-10, auth yarısı) | Better Auth port arkasında; rol JWT'ye gömülmez | A1-03 |
| K1 (PoC-0, PoC-1; A5 ön koşulu) | Sert kapılar 0 ihlal; en az iki kol aynı portu sıfır değişiklikle uygular; eşikler ölçümden önce yazılı | P-01 – P-09 |

### Görevi olmayan kapı veya kapı parçaları

| Parça | Neden M1'de görev yok |
|---|---|
| PoC-10: SSO, SCIM, organization eşlemesi, on-prem SAML IdP | Güvenlik §2 SSO/SCIM'i sonraya bırakıyor (bkz. Açık noktalar) |
| PoC-4: storage yolu ve vektör izolasyonu | M1'de dosya ve vektör yok; B1 ve B6/PoC-7 |
| PoC-4: Document, DocumentRequest, inceleme tabloları | M2 modülleri; H-09/H-10 tablo geldiğinde kendiliğinden kapsar |
| PoC-3: `auto_approved`, `validated`, `reverted`, `outcome_unknown` mutabakatı | Alan modeli ve güvenlik dokümanı daha dar yaşam döngüsü veriyor; M1'de otomatik onay ve telafi action'ı yok |

### Kapısı olmayan görevler

H-01 (roadmap §4 hazırlık koşulu; kilometre taşı kapısı değil) ve H-08 (bütün testlerin verisi). Diğer her görev en az bir kapıya bağlıdır.

## Bütçe

Ürün API harcaması yatırıma kadar **ayda en fazla $150** (D-111). Claude Code aboneliği bundan ayrıdır.

| Görev | Harcama | Sınır veya tahmin |
|---|---|---|
| P-05, P-06 (geliştirme ve hata ayıklama) | Haiku, az sayıda | Bütçe dokümanında yaklaşık $5 |
| P-08 (ölçüm koşumları) | Haiku tam set; Sonnet kalite alt kümesi | Yaklaşık $15 (A: $1 + $8; D1: $1 + $5) |
| **PoC toplamı** | A ve D1 | Beklenen yaklaşık $20; **sınır $60**, ayrı anahtar; dolunca durur, kendiliğinden yükseltilmez |
| A5-02, A5-07 | Küçük canlı duman testi [Öneri] | Tahmin yok; aylık sınıra dahil |
| A5-12, A6-06 | Eval: kayıtlı yanıt, küçük canlı set | Tahmin yok; aylık sınıra dahil |
| A6-07 | Gösterim ve kapı koşumu | Tahmin yok; aylık sınıra dahil |

Diğer görevler sahte modelle veya modelsiz çalışır. Kademe: modelin zekâsını ölçmeyen test **sahte model**; tam set **Haiku**; **Sonnet** yalnız küçük doğrulama alt kümesi. PR'da AI eval'leri kayıtlı yanıtlarla koşar; canlı küçük set yalnız AI yüzeyi değişince (tren M1'de yokken istek üzerine [Öneri]). Eval altyapısı koşum ve ay başına harcamayı kaydeder, sınıra yaklaşınca canlı koşumları durdurur.

## Açık noktalar

### Varsayımlar

- O-13 = A, O-17 = A (M1'de tren yok), O-03 = A.
- Paket haritası ve görev bölümü [Öneri].
- A4 kontrol listesi şablonsuzdur; `ChecklistTemplate` ve tekrar B5'e kalır.
- A3'te `Activity` ve `Tag` yapılmaz (roadmap ve PRD A3 yalnız firma, ilişki, kişi der; domain modeli context tablosu ikisini A3 CRM'de sayar).
- PRD A3'teki "export" için M1'de export özelliği yok; `scopeFilter` aynı fonksiyon kuralıyla hazır tutulur.
- M1 doğrudan Anthropic API ile başlar; OpenRouter bağdaştırıcısı M1 işi değildir (D-043 kabul edilmiş, doğrulanmamış).

### Araç kararları

`[Koordinatör kararı]`

- Sır taraması için gitleaks (MIT): sürümü sabit, checksum'ı doğrulanan binary olarak.
- A1-08 uçtan uca duman testi için Playwright (D-033'te anılır).
- Lisans allowlist'i: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, BlueOak-1.0.0, CC0-1.0. MPL-2.0 yalnız dağıtılmayan geliştirme araçlarında.

### Kaynaklar arasındaki tutarsızlıklar ve çözümleri

Taslak yazılırken on üç tutarsızlık bulundu. Aşağıdaki çözümler kaynak dokümanlara işlendi; [Öneri] işaretli olanlar owner kararı değil, koordinatör çözümüdür ve ilgili görevdeki ADR ile kesinleşir.

| # | Konu | Çözüm |
|---|---|---|
| 1 | Eval eşikleri iki yerde farklı tarif ediliyordu | Eşikler ölçümden önce PoC-0'da yazılır; PoC planındaki %98 ve %95 başlangıç önerisidir |
| 2 | `ProposedAction` durum listeleri farklıydı | Kanonik liste [AI_ARCHITECTURE](../ai/AI_ARCHITECTURE.md) §5; domain modeli ve güvenlik dokümanı ona bağlandı; ad `outcome_unknown` |
| 3 | Auth denemesi SSO, SCIM ve SAML istiyordu | M1 denemesi oturum, üyelik eşlemesi, service identity ve port sarmalamasıyla sınırlı; SSO, SCIM ve SAML M4 |
| 4 | Tenant izolasyonu kriterleri M2 tablolarını, depolamayı ve vektörü kapsıyordu | M1 yalnız kendi tablolarını, rotalarını ve AI araçlarını kapsar; depolama ve vektör testleri B1 ve B6 ile gelir |
| 5 | İkinci erişim sahibi | Dağıtım planı D-109'a göre güncellendi: pilotta güvenli kip, ikinci kişi yok |
| 6 | Güvenli kip, sürekli yedek ve izleme "ilk günden" görünüyordu | Geliştirme boyunca yalnız sentetik veri olduğu için bunlar pilot testinden önceki dönemin işidir (C6); M1'de görevleri yoktur |
| 7 | Sunucu sayısı | Geliştirme döneminde tek küçük sunucu vardır ve o staging'dir; üretim sunucusu pilot testinden önce kurulur |
| 8 | Bütçe onayı açık görünüyordu | D-111 ile karara bağlandı; ilgili dokümanlar güncellendi |
| 9 | PoC kol sayısı | Dört aday tasarlandı; ilk koşumda iki Anthropic kolu (A ve D1). OpenRouter hesabı gerekmez |
| 10 | Üçüncü örnek modülün adı çekirdek bir kayıtla çakışıyordu | Örnek modül "Announcements" |
| 11 | Havuzlayıcı testte var, topolojide yok [Öneri] | V1'de ayrı havuzlayıcı yok; tenant bağlamı yine transaction kapsamında kurulur ve CI'da havuzlayıcı arkasında test edilir. Kesin karar H-01'deki ADR ile |
| 12 | Modül sınırı ile modüller arası sorgu [Öneri] | Birleştirme, manifestte ilan edilen ilişkiler üzerinden platformun sorgu derleyicisinde yapılır; modül kodu başka modülün tablosuna erişmez (D-046). Ayrıntı A5-04'teki ADR ile |
| 13 | A3 ve A4'te paralellik beklentisi | Sınırlı yayılma: sözleşme görevleri birleştikten sonra |

Açık kalan: PR'ı açan kimlik kendi PR'ını onaylayamadığı için, tek hesaplı bir depoda "zorunlu onay" kuralı kullanılamaz (doğrulanmadı). Öneri: zorunlu durum kontrolü `gate` ve birleştirmeyi owner'ın yapması; yüksek riskli PR'lar bir etiketle işaretlenir ve o etiket varken otomatik birleştirme kapalıdır.
