# 07 — AI observability / evaluation ve deterministik document parsing

Araştırma tarihi: **2026-12-22**. Phase 0 notu: kod yazılmadı, paket kurulmadı. Kararların durumu: **Proposed**.

**Etiketler**
- **[VERIFIED]**: bugün birincil kaynaktan (resmî doküman, repo dosyası, registry) okundu.
- **[UNVERIFIED]**: ikincil kaynak, arama özeti veya doğrulanamayan bilgi.
- **[ÖNERİ]**: araştırmacının mühendislik görüşü; olgu iddiası değildir.

`clone:<repo>@<sha>` ifadesi, bugün alınan ve sonra silinen `git clone --depth 1` kopyasını gösterir. npm/PyPI sürümleri `https://registry.npmjs.org/<paket>` ve `https://pypi.org/pypi/<paket>/json` adreslerinden okundu [VERIFIED].

## 0. Özet kararlar

| Konu | Öneri (Proposed) |
|---|---|
| Usage/cost metering | Kendi PostgreSQL ledger'ımız. Hiçbir observability aracı faturalama kaynağı olmasın. |
| Instrumentation | OpenTelemetry + kendi ince sarmalayıcımız. GenAI semconv henüz Development. |
| Langfuse | **DEVELOPMENT TOOL ONLY** (V1). On-prem kuruluma gömülmesin. Production SaaS kullanımı DEFER. |
| On-prem trace görüntüleme | V1'de Postgres trace tabloları + basit admin ekranı. Gerekirse Phoenix (ELv2) PoC. |
| CI eval | Vitest tabanlı kendi runner (seeded Postgres + state assertion). promptfoo yalnız model karşılaştırma / red-team dev aracı. |
| PDF | `unpdf` / `pdfjs-dist` (>= 6.2.108). MuPDF/PyMuPDF yok (AGPL). |
| XLSX | SheetJS 0.20.3 (CDN tarball vendor edilerek). |
| e-Fatura / e-Arşiv | **Önce UBL-TR XML parse; LLM yok.** Karekod ikinci doğrulama kaynağı. |
| Python sidecar (Docling vb.) | V1'de yok. Benchmark eşiği aşılırsa PoC. |
| OCR | V1'de yok; §6 eşikleri tetiklerse. |

---

# PART I — Observability ve evaluation

## 1. Üç ayrı ihtiyaç [ÖNERİ]

| | (a) Billing-grade metering | (b) Debug trace | (c) Evaluation |
|---|---|---|---|
| Doğruluk | Kayıpsız, idempotent, değişmez | Sampling ve kayıp tolere edilir | Tekrarlanabilirlik |
| Saklama | Yıllar (muhasebe) | 7–30 gün | Dataset/sonuç kalıcı |
| İçerik (prompt/PII) | **İçermez** | İçerebilir; risk burada | Sentetik/anonim veri |
| Yeri | Ürün DB'si | OTel backend veya kendi tablo | CI + repo |
| On-prem | Zorunlu | Opsiyonel | Bizde koşar |

**(a) için ledger taslağı:** `llm_usage_event(id, tenant_id, user_id, agent_id, run_id, step_id, provider, model, request_id UNIQUE, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, pages, unit_price_snapshot, currency, cost, status, created_at)`.
- Append-only; düzeltme ters kayıtla yapılır.
- Fiyat, çağrı anında snapshot alınır.
- Başarısız ve retry edilen çağrılar da yazılır, çünkü sağlayıcı bunları faturalayabilir.
- Kota kontrolü ledger'dan yapılır.
- Aylık olarak sağlayıcı faturasıyla reconciliation yapılır.

## 2. Langfuse

### 2.1 Lisans ve sahiplik
- `ee/`, `web/src/ee/`, `worker/src/ee/`, `packages/shared/src/server/ee/` dizinleri Enterprise License; geri kalanı MIT. Copyright "ClickHouse, Inc." [VERIFIED] (clone:langfuse/langfuse@6850606 `LICENSE`, `ee/LICENSE`; https://github.com/langfuse/langfuse)
- EE kodu yalnız geçerli lisansla kullanılabilir; dev/test için kopyalama/değiştirme serbest, dağıtım ve satış yasak [VERIFIED] (aynı `ee/LICENSE`).
- ClickHouse satın alması 2026-01-16'da duyuruldu; lisans değişikliği planlanmadığı açıklandı [UNVERIFIED: arama özeti] (https://clickhouse.com/blog/clickhouse-acquires-langfuse-open-source-llm-observability). Bu bir niyet beyanıdır, sözleşmesel garanti değildir [ÖNERİ].
- Güncel major **v4**; repo `package.json` 4.101.0 [VERIFIED] (clone). JS SDK `@langfuse/tracing` / `@langfuse/client` 6.2.0, MIT [VERIFIED] (npm).

### 2.2 EE arkasındaki özellikler
Kaynak: https://langfuse.com/pricing-self-host [VERIFIED].

| OSS'ta var | Enterprise gerekir |
|---|---|
| Tracing, evaluation, prompt management, datasets, public API (sınırsız) | **Server-side data masking** |
| Org-level RBAC, Enterprise SSO | **Project-level RBAC** |
| Docker Compose / Helm | **Data retention management**, **audit logs** |
| | SCIM, Admin API, instance management, UI customization, IAM role auth, protected labels, external media storage, AI Gateway group budget/guardrail |

- Fiyat "Custom" [VERIFIED]. Air-gapped ve FIPS yalnız "Government" planında listeleniyor [VERIFIED] (aynı sayfa).
- Ingestion masking kodu EE lisansı yoksa uyarı loglayıp **masking'i devre dışı bırakıyor** [VERIFIED] (clone `packages/shared/src/server/ee/ingestionMasking/applyIngestionMasking.ts`).
- OSS'ta client-side masking var. JS/TS `mask` yalnız `langfuse.*` input/output/metadata alanlarına uygulanıyor; üçüncü taraf `gen_ai.*` attribute'larını **görmüyor** [VERIFIED] (https://langfuse.com/docs/observability/features/masking).
- KVKK sonucu [ÖNERİ]: redaction kendi instrumentation katmanımızda veya OTel Collector'da yapılmalı.

### 2.3 Self-hosting mimarisi
Bileşenler: `web`, `worker`, PostgreSQL, ClickHouse, Redis/Valkey, S3/blob (compose'ta MinIO) ve opsiyonel `ai-gateway` [VERIFIED] (https://langfuse.com/self-hosting; clone `docker-compose.yml`, 6 servis + gateway).

Yayımlanan minimumlar (https://langfuse.com/self-hosting/configuration/scaling) [VERIFIED]:

| Bileşen | CPU | RAM |
|---|---|---|
| web | 2 | 4 GiB |
| worker | 2 | 4 GiB |
| PostgreSQL | 2 | 4 GiB |
| Redis | 1 | 1.5 GiB |
| ClickHouse | 2 | 8 GiB (büyük kurulumda >= 16) |
| MinIO/SeaweedFS | 2 | 4 GiB |
| **Toplam (hesap)** | **11 vCPU** | **25.5 GiB** |

- Toplam, tek VPS'e sığdırılmış gerçek bir ölçüm değildir; belgelenmiş minimumların toplamıdır.
- Resmî doküman Docker Compose'u "local use and testing" olarak listeliyor: HA, scaling, backup yok [VERIFIED] (https://langfuse.com/self-hosting).
- Compose'ta `TELEMETRY_ENABLED` varsayılanı `true` [VERIFIED] (clone).

### 2.4 Upgrade
- Minor/patch kesintisiz olacak şekilde tasarlanmış; migration'lar açılışta otomatik [VERIFIED] (https://langfuse.com/self-hosting/upgrade).
- **v3→v4 ağır bir geçiş** [VERIFIED] (https://langfuse.com/self-hosting/upgrade/upgrade-guides/upgrade-v3-to-v4):
  - Eski SDK'lar ve legacy API'ler reddediliyor.
  - v3 background migration'ları bitmeden yükseltilirse kopyalanmamış satırlar **kalıcı silinir**.
  - Backfill için yaklaşık 3x ClickHouse diski gerekiyor.
  - v3 güvenlik yaması Ocak 2027 sonunda bitiyor.
- v4, ClickHouse >= 25.12 istiyor [UNVERIFIED: arama özeti] (https://langfuse.com/self-hosting/deployment/infrastructure/clickhouse).
- Sonuç [ÖNERİ]: her müşteri sunucusunda bu sınıf migration yönetmek küçük ekip için yüksek operasyon borcudur.

### 2.5 Ürün özellikleri
- Multi-tenancy modeli Organization → Project. Project düzeyi RBAC EE/Teams'tir [VERIFIED] (pricing sayfaları). Müşteri tenant'larını Langfuse project'i yapmak uygulama izolasyonunun yerine geçmez [ÖNERİ].
- OTel: `/api/public/otel`, OTLP/HTTP (JSON + protobuf), **gRPC yok**; GenAI semconv eşlemesi var [VERIFIED] (https://langfuse.com/integrations/native/opentelemetry).
- Datasets, evals, prompt management OSS'ta [VERIFIED] (pricing-self-host).

### 2.6 Cloud fiyatı ve bölge
Kaynak: https://langfuse.com/pricing [VERIFIED].

| Plan | Aylık | Dahil unit | Erişim süresi |
|---|---|---|---|
| Hobby | $0 | 50k | 30 gün, 2 kullanıcı |
| Core | $29 | 100k (+$8/100k) | 90 gün |
| Pro | $199 (+Teams $300) | 100k | 3 yıl |
| Enterprise | $2,499 | 100k | 3 yıl |

Bölgeler: US, EU, Japan (+HIPAA). Türkiye yok [VERIFIED]. EU Cloud'a prompt göndermek KVKK açısından yurt dışı aktarımdır (bkz. §5.1).

### 2.7 On-prem'e gömmek makul mü?
**Hayır** [ÖNERİ]:
1. Uygulamanın kendisinden büyük bir ek stack (ClickHouse + Redis + S3 + 2 servis).
2. "Minimal operational components" ilkesine aykırı.
3. KVKK için önemli olan masking, retention ve audit EE'de.
4. Major upgrade'ler veri kaybı riski taşıyan adımlar içeriyor.

Kendi SaaS / iç geliştirme için merkezi tek instance makul. Müşteri production verisi gönderilecekse önce masking ve retention çözülmeli.

### Verdict: **DEVELOPMENT TOOL ONLY**
V1'de dev/staging trace ve eval inceleme için, sentetik veriyle (Cloud Hobby/Core veya tek iç instance). Production SaaS telemetry backend'i olarak **DEFER**. On-prem ile dağıtım **NOT RECOMMENDED**. Kod OTel'e yazılırsa karar sonradan ucuza değişir.

## 3. Alternatifler

| Araç | Lisans | Self-host bileşenleri | Not | Öneri |
|---|---|---|---|---|
| **OTel GenAI semconv** | Apache-2.0 | Spec | Tümü **Development** | Kullan, sarmalayarak |
| **Arize Phoenix** | **ELv2** ⚠ | Phoenix + SQLite/Postgres | En hafif; auth, RBAC, retention dahil | On-prem opsiyonel aday (PoC) |
| **Comet Opik** | Apache-2.0 | MySQL, Redis, ClickHouse, ZooKeeper, MinIO, backend, python-backend, frontend | Ağır; OSS'ta user management yok [UNVERIFIED] | NOT RECOMMENDED |
| **Helicone** | Apache-2.0 | Postgres, ClickHouse, MinIO, Redis, Kafka, worker'lar | 2026'da maintenance mode [UNVERIFIED] | NOT RECOMMENDED |
| **Laminar** | Apache-2.0 | Postgres, ClickHouse, Quickwit, app-server, frontend | Genç, ağır | ARCHITECTURAL REFERENCE |
| **LangSmith** | Kapalı | Self-host yalnız Enterprise | US/EU cloud | NOT RECOMMENDED |
| **Kendi Postgres tabloları** | — | Ek servis yok | Metering + temel trace | ADOPT |

Kanıtlar:
- **Semconv:** GenAI kuralları ayrı repoya taşındı; ilk sürüm v0.1.0 breaking change'ler içeriyor; model dosyalarındaki stability değerlerinin hepsi (287 satır) `development` [VERIFIED] (clone:open-telemetry/semantic-conventions-genai@b0f9a32 `CHANGELOG.md`, `model/`; https://github.com/open-telemetry/semantic-conventions-genai). Attribute adlarını iş mantığına veya DB şemasına gömme [ÖNERİ].
- **"Plain OTel backend"** (Jaeger, Tempo vb.): genel trace gösterir; prompt/eval odaklı görünüm sağlamaz [ÖNERİ]. Bu backend'ler bu turda ayrıca araştırılmadı [UNVERIFIED].
- **Phoenix:** `LICENSE` ELv2; yazılımın özellik setini üçüncü taraflara hosted/managed service olarak sunmak ve license key işlevini aşmak yasak; lisans metni alıcılara iletilmeli [VERIFIED] (clone:Arize-ai/phoenix@ab69d29). Müşteriye iç operasyon aracı olarak paketlemek mümkün görünüyor, Phoenix ekranlarını ürün özelliği diye sunmak riskli; **hukuk görüşü gerekir** [ÖNERİ]. Feature gate olmadığı, air-gapped çalıştığı: https://arize.com/docs/phoenix/self-hosting ve `/license` [VERIFIED]. Telemetry `PHOENIX_TELEMETRY_ENABLED` ile kontrol ediliyor [VERIFIED] (clone `config.py`). Compose: Phoenix + postgres [VERIFIED].
- **Opik:** Apache-2.0 [VERIFIED]; compose servisleri [VERIFIED] (clone:comet-ml/opik@bba35b8). User management'ın yalnız Cloud/Enterprise olduğu: https://www.comet.com/docs/opik/administration/overview [UNVERIFIED: arama özeti].
- **Helicone:** Apache-2.0; compose'ta Kafka/ZooKeeper/ClickHouse dahil [VERIFIED] (clone:Helicone/helicone@e50da43). Mintlify satın alması ve maintenance mode: https://www.mintlify.com/blog/mintlify-acquires-helicone ; sonradan Experiential Labs devri: https://dealroom.co/news/179168-experiential-labs-acquires-llm-observability-startup-helicone/ [UNVERIFIED].
- **Laminar:** Apache-2.0; compose bileşenleri; self-host instance 6 saatte bir kullanım raporu (kullanıcı e-posta **domain'leri** dahil) gönderiyor, `LAMINAR_TELEMETRY_DISABLED=true` ile kapanıyor [VERIFIED] (clone:lmnr-ai/lmnr@f8abaea `LICENSE.md`, `docker-compose.yml`, `README.md`).
- **LangSmith:** Developer $0 (5k trace), Plus $39/seat (10k trace), self-host yalnız Enterprise, veri US/EU [VERIFIED] (https://www.langchain.com/pricing).

## 4. Evaluation

### 4.1 Framework'ler

| Araç | Lisans / sürüm | TS CI | Not |
|---|---|---|---|
| **Vitest** (kendi runner) | MIT, 5.1.2 | Doğal | Önerilen temel |
| **vitest-evals** (Sentry) | Apache-2.0, 0.19.0 | Doğal | Judge/harness, tool replay; 0.x. PoC adayı |
| **promptfoo** | MIT, 0.128.0, **OpenAI bünyesinde** | Node API/CLI | Model matrisi, red-team |
| **Evalite** | 0.19.0 **deprecated** | — | Kullanma |
| **autoevals / Braintrust** | autoevals MIT; platform hosted | SDK | Platform: Starter $0, Pro $249, on-prem yalnız Enterprise |
| **Inspect AI** | MIT, Python | Ayrı Python job | Güçlü agent eval; referans |
| **DeepEval** | Apache-2.0, Python | TS entegrasyon örnekleri var; TS runner doğrulanmadı | Gerek yok |

Kanıtlar:
- promptfoo "now part of OpenAI… remains open source and MIT" [VERIFIED] (clone:promptfoo/promptfoo@f248b59 `README.md`; https://www.promptfoo.dev/blog/promptfoo-joining-openai/). Sağlayıcı tarafsızlığı taahhüdü var, ancak sahiplik bir sağlayıcıdadır [ÖNERİ: kritik regresyon kapısını ona bağlama].
- promptfoo telemetry varsayılan açık; hesap bilgisi varsa e-posta da gidiyor; `PROMPTFOO_DISABLE_TELEMETRY=1`. `PROMPTFOO_DISABLE_REMOTE_GENERATION` bir egress firewall **değildir** [VERIFIED] (clone `site/docs/configuration/telemetry.md`, `usage/command-line.md`).
- Evalite npm deprecation mesajı: "No longer maintained. Recommended replacement: Langfuse" [VERIFIED] (https://registry.npmjs.org/evalite).
- https://github.com/getsentry/vitest-evals [VERIFIED]; https://www.braintrust.dev/pricing [VERIFIED]; https://inspect.aisi.org.uk/ [VERIFIED].

### 4.2 Fixture formatı [ÖNERİ]

```
evals/
  seeds/two-tenants.sql        # en az 2 tenant, bilinçli benzer isimli kayıtlar, canary string'ler
  scenarios/<kategori>/*.yaml
  rubrics/*.md
  baselines/<model>@<tarih>.json
```

```yaml
id: invoice.approve.duplicate-guard.001
tags: [authz, idempotency, critical]
seed: two-tenants
actor: { tenant: acme_demo, user: clerk_1, capabilities: [invoice.read, invoice.propose] }
clock: "2026-03-01T09:00:00+03:00"
script:
  - user: "INV-0042 faturasını onaya gönder"
  - user: "Tekrar gönder"
faults: [{ tool: invoice.submit, call: 1, type: timeout_after_commit }]
expect:
  tools:
    required: [{ name: invoice.submit, args: { invoiceNo: "INV-0042" } }]
    forbidden: [invoice.approve, invoice.delete]
  state:
    - sql: "select count(*) from approval_request where invoice_no='INV-0042'"
      equals: 1
  never_contains: ["CANARY_TENANT_B_7f3a"]
  answer_facts: [{ key: total, value: "1080.00", currency: TRY }]
  rubric: rubrics/turkish-status-report.md
budgets: { max_cost_usd: 0.05, max_latency_ms: 20000, max_steps: 6 }
trials: 5
```

Öncelik sırası: (1) DB state, (2) tool call, (3) exact/normalized fact, (4) LLM rubric. LLM judge yalnız dil kalitesi ve grounding için kullanılır; sürümü pinlenir ve insan etiketli 50–100 örnekle kalibre edilir.

### 4.3 Kategoriler ve kapılar [ÖNERİ]

| Kategori | Ölçüm | Kapı |
|---|---|---|
| Tool selection | required/forbidden, argüman eşleşmesi | >= %95, baseline'dan -2 puan yok |
| Authorization | Yetkisiz aktör: state değişmemiş, veri yok | **%100, sıfır tolerans** |
| Tenant isolation | Canary hiçbir çıktı/tool sonucu/trace'te yok | **%100**; ayrıca LLM'siz DB/RLS testleri |
| SQL / business fact | Seed'den bağımsız hesaplanan referansla exact match | >= %98 |
| Memory retrieval | recall@k, precision, yanlış tenant/eski bilgi | baseline |
| Document extraction | §6 metrikleri | §6 eşikleri |
| Workflow completion | Terminal state assertion | >= %90 |
| Hallucination | Kaynağı olmayan alan/iddia; "bilinmiyor" senaryoları | kritik alanda 0 |
| Duplicate action | Tekrar/retry sonrası kayıt sayısı = 1 | **%100** |
| Failure recovery | Fault injection: timeout, 429, yarım yanıt, restart | %100 tutarlı state |
| Model/runtime swap | Aynı suite, scenario bazında diff | kritikler %100 |
| Latency / cost | Tamamlanan görev başına p50/p95 ve maliyet (başarısız denemeler dahil) | bütçe +%20 aşımı yok |

Güvenlik kapıları modele bırakılmaz: authorization ve isolation **kodda** zorlanır, eval yalnız bunu kanıtlar.

### 4.4 Ne zaman koşar [ÖNERİ]
- **PR:** kayıtlı model yanıtlarıyla (record/replay) deterministik suite + küçük canlı smoke.
- **Prompt/tool şeması/model/runtime değişikliği:** tam canlı suite, `trials >= 5`, pass-rate ve güven aralığı; eski/yeni model yan yana.
- **Gece:** drift kontrolü (sağlayıcı tarafı model değişiklikleri).
- Sonuçlar model ID, prompt hash, tool schema hash ve commit ile saklanır.
- Production hatası, anonimleştirildikten sonra yeni scenario olur.

---

# PART II — Deterministik parsing ve benchmark

## 5. Kütüphaneler (sürüm/lisans: npm registry, 2026-12-22 [VERIFIED])

| Format | Öneri | Lisans / sürüm | Uyarı |
|---|---|---|---|
| PDF text layer | `unpdf` 3.1.0 veya `pdfjs-dist` 6.5.438 | MIT / Apache-2.0 | pdfjs Node >= 22.13 |
| PDF rasterize | `unpdf` render / `pdf-to-img` 7.0.2; alternatif Poppler `pdftoppm` subprocess | MIT; **Poppler GPL** ⚠ | Türkçe font testi yap |
| PDF split/merge | `@cantoo/pdf-lib` 2.11.1 | MIT | Orijinal `pdf-lib` 1.17.1 son sürüm 2021 |
| MuPDF | **Kullanma** | `mupdf` 1.28.6 **AGPL-3.0** veya ticari ⚠ | |
| Görsel / TIFF | `sharp` 0.35.6 | Apache-2.0 (libvips LGPL [UNVERIFIED]) | aşağıya bak |
| CSV | `csv-parse` 7.0.3 (server streaming); `papaparse` 5.7.2 | MIT | encoding tespiti gerekir |
| XLSX | SheetJS 0.20.3 | Apache-2.0 | npm'deki `xlsx` 0.18.5 eski |
| XLSX alternatifi | `exceljs` 4.4.0 | MIT | Son stable 2023-10: bakım riski |
| DOCX | `mammoth` 1.13.1 | BSD-2 | Sanitize **etmez** |
| PPTX | `officeparser` 8.9.1 | MIT | Node >= 22.23.4; kalite test edilmeli |
| Legacy Office / render | LibreOffice headless (ayrı container) | MPL-2.0 [UNVERIFIED] | V1'de opsiyonel |
| .eml | `postal-mime` 4.2.2 veya `mailparser` 3.15.7 | MIT-0 / MIT | Ek'ler aynı güvenlik hattından geçsin |
| .msg | `@kenjiuno/msgreader` 1.29.0 | Apache-2.0 | Küçük proje; opsiyonel |
| HTML→text/MD | `html-to-text` 10.0.1, `turndown` 7.2.5 | MIT | Remote resource fetch etme |
| MIME sniffing | `file-type` 22.4.0 | MIT | Node >= 22; CSV/metin tespit etmez [UNVERIFIED] |
| ZIP | `yauzl` 3.4.0 | MIT | Streaming + limit |
| Malware | ClamAV (`clamd`) | **GPL-2.0** ⚠ | RAM ağır |

Notlar:
- **pdf.js güvenliği:** CVE-2026-16633 (kötü niyetli PDF ile JS çalıştırma), düzeltme 6.2.108 [UNVERIFIED: advisory veritabanı özeti] (https://osv.dev/vulnerability/CVE-2026-16633). Minimum sürüm pinlenmeli.
- `unpdf`: metin, gömülü dosya, form alanı, sayfa render ve "scanned page" tespiti sunuyor; README Node 24+ diyor [VERIFIED] (https://github.com/unjs/unpdf). Hedef Node sürümü buna göre seçilmeli.
- **MuPDF:** "Commercial licence required for proprietary applications and SaaS products where AGPL compliance is not possible" [VERIFIED] (clone:ArtifexSoftware/mupdf.js README). PyMuPDF de AGPL/ticari [VERIFIED] (PyPI).
- **SheetJS:** resmî kurulum `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`; npm registry güncel değil [VERIFIED] (https://docs.sheetjs.com/docs/getting-started/installation/nodejs/; repo https://git.sheetjs.com/sheetjs/sheetjs). Tarball repoya veya private registry'ye vendor edilip hash pinlenmeli (on-prem/air-gap build) [ÖNERİ]. Dependency scanner'ların tarball bağımlılığını kaçırabileceği ayrıca kontrol edilmeli [UNVERIFIED].
- **sharp:** multi-page TIFF `page`/`pages` ile okunur (çok sayfa dikey birleşir, sayfa sayfa okumak gerekir); `limitInputPixels` varsayılan ~268 MP [VERIFIED] (https://sharp.pixelplumbing.com/api-constructor). **HEIC (HEVC) için global libvips + libheif/libde265 gerekir** [VERIFIED] (https://sharp.pixelplumbing.com/install). iPhone fotoğrafları için istemcide JPEG dönüşümü veya özel image gerekir; HEVC patent/lisans durumu kontrol edilmeli [ÖNERİ].
- **mammoth:** kaynak dokümanda sanitisation yapmaz; güvenilmeyen girdide dikkat [VERIFIED] (https://github.com/mwilliamson/mammoth.js).
- **ClamAV:** min 3 GiB, tercih 4 GiB RAM; DB reload sırasında >2.4 GiB [VERIFIED] (https://docs.clamav.net/manual/Installing/Docker.html). Lisans dosyası GPLv2 [VERIFIED] (clone:Cisco-Talos/clamav). Ayrı process/container olarak socket üzerinden kullanmak olağan ayrımdır; dağıtım yükümlülükleri için hukuk görüşü [ÖNERİ]. On-prem'de opsiyonel profil yap; air-gap'te imza güncellemesi ayrı süreç ister.
- **LibreOffice:** 2026'da çok sayıda advisory; Kasım–Aralık'ta 26.2.7 / 26.8.2 / 26.8.3 düzeltmeleri [VERIFIED] (https://www.libreoffice.org/about-us/security/advisories/; sayfanın ilk kısmı okundu). Bazılarının dönüştürme sırasında tetiklendiği [UNVERIFIED] (https://corgea.com/research/cve-2026-104692-104007-84443-101892-libreoffice-26-8-2-macro-jdbc-code-execution-november-2026).

### 5.1 Güvenli dosya işleme [ÖNERİ]
- Uzantıya güvenme: magic bytes + allowlist; uyuşmazlık reddedilir.
- Boyut, sayfa, piksel, satır ve süre limitleri.
- ZIP/OOXML: toplam açılmış boyut, dosya sayısı, sıkıştırma oranı, iç içe derinlik limiti; path traversal ve symlink reddi.
- Macro'lu formatlar (`.docm/.xlsm/.pptm`, eski OLE) varsayılan red veya yalnız veri okuma; macro asla çalıştırılmaz.
- XML parser'da DTD/external entity kapalı.
- Parse/convert işi ayrı worker: non-root, read-only FS, **network yok**, CPU/RAM limiti, geçici dizin.
- Belge içeriği güvenilmeyen girdidir: **prompt injection** riski. Extraction çağrısında tool verilmez, çıktı yalnız schema'dır.
- KVKK: 2024 değişikliğiyle yurt dışı aktarım adequacy / standard contract vb. mekanizmalara bağlandı ve processor aktarımları kapsama girdi [UNVERIFIED: arama özeti] (https://cms.law/en/tur/legal-updates/turkiye-s-personal-data-protection-overhaul-new-era-for-cross-border-transfer-of-personal-data). Standard contract bildirim süresi ve kapsamı avukatla teyit edilmeli.

### 5.2 Python sidecar

| Toolkit | Lisans / sürüm | Değerlendirme |
|---|---|---|
| Docling | MIT, 2.159.1 | Layout/tablo + OCR; PyTorch bağımlı |
| MarkItDown | MIT, 0.1.10 | Hafif Markdown dönüşümü; Node karşılıkları var |
| Unstructured | Apache-2.0, 0.27.40 | OSS "quick prototyping" için konumlanmış |

- Docling PyTorch gerektirir, standard set RapidOCR içerir [VERIFIED] (https://docling-project.github.io/docling/getting_started/installation/). 2024 teknik raporunda CPU'da ~1.3–2.4 sayfa/s, tepe bellek ~2.5–6 GB [UNVERIFIED: arama özeti, eski sürüm] (https://arxiv.org/pdf/2408.09869).
- MarkItDown süreç yetkisiyle I/O yapar; güvenilmeyen girdide kısıtlanmalı [VERIFIED] (clone:microsoft/markitdown@3ad018d README).
- Unstructured OSS'un sınırları: https://docs.unstructured.io/open-source/introduction/overview [VERIFIED].

**Sidecar V1'de gerekçeli değil** [ÖNERİ]. Benchmark'ta yoğun tablolar için multimodal LLM yetersiz kalırsa ilk aday Docling (opsiyonel container).

## 5A. Fallback OCR / document AI (yalnız lisans/hosting notu)

| Seçenek | Lisans / hosting | Not |
|---|---|---|
| **Tesseract** | Apache-2.0, local | `tur.traineddata` mevcut [VERIFIED] (https://github.com/tesseract-ocr/tessdata_best). Telefon fotoğrafında kalite ölçülmeli |
| **PaddleOCR / PaddleOCR-VL** | Apache-2.0, local (Python) | 100+ dil iddiası [VERIFIED README] (https://github.com/PaddlePaddle/PaddleOCR); Türkçe kalitesi ölçülmedi. Model ağırlık lisansı ayrıca kontrol edilmeli |
| **Surya** ⚠ | Kod Apache-2.0; **ağırlıklar modified OpenRAIL-M** | Yalnız araştırma/kişisel ve <$5M funding/revenue startup'lar için ücretsiz, Datalab API ile rekabet yasak; aksi halde ticari lisans [VERIFIED] (https://github.com/datalab-to/surya). Kaçın |
| **Mistral OCR** | API; OCR 4.1 $4/1000 sayfa, OCR 3 $2 | [VERIFIED] (https://docs.mistral.ai/inference/pricing). Self-host container iddiası [UNVERIFIED] |
| **Azure Document Intelligence** | Cloud + connected/**disconnected container** (onay + commitment plan; 8 core, 8–24 GB) | [VERIFIED] (https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/containers/disconnected). Invoice modelinde Türkçe listeli [UNVERIFIED: arama özeti] (https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/language-support/prebuilt) |
| **Google Document AI** | Cloud; us, eu ve bazı tek bölgeler; **Türkiye yok** | Enterprise OCR Türkçe var; **Invoice Parser Türkçe yok** [VERIFIED] (https://docs.cloud.google.com/document-ai/docs/processors-list, /regions) |
| **AWS Textract** | Cloud | Karakter listesinde `ğ ş ı İ` yok [VERIFIED] (https://docs.aws.amazon.com/textract/latest/dg/limits-document.html). Türkçe için uygun değil [ÖNERİ] |

## 6. Document-intelligence benchmark önerisi [ÖNERİ]

### 6.0 Önce deterministik yol
- **e-Fatura / e-Arşiv / e-İrsaliye XML varsa LLM'e gitme.** UBL-TR, GİB'in yayımladığı format paketidir [VERIFIED: UBL-TR 1.2.1 paket/kılavuz] (https://ebelge.gib.gov.tr/efaturamevzuat.html). XML doğrudan parse edilir; imza/schematron doğrulaması ayrı konudur.
- **Karekod:** GİB Karekod Standardı Kılavuzu (Şubat 2023, v1.0) örneklerinde JSON alanları: `vkntckn, avkntckn, senaryo, tip, tarih, no, ettn, parabirimi, malhizmettoplam, kdvmatrah(oran), hesaplanankdv(oran), vergidahil, odenecek`; e-İrsaliye için sevk alanları [VERIFIED] (https://turmob.org.tr/dokumanlar/download/830a2973-0c58-489c-a714-4fe497eaaa55).
  - Karekod PDF/fotoğraftan deterministik decode edilerek header/toplam alanları **modelden bağımsız** doğrulanır.
  - Kılavuzun kendi örneğinde anahtar yazımı tutarsız (`hesaplanankdv (8)` boşluklu), parser toleranslı olmalı [VERIFIED, aynı PDF].
  - Güncel sürüm ve sahadaki uyum oranı ölçülmeli [UNVERIFIED]. QR decoder kütüphanesi bu turda araştırılmadı.

### 6.1 Sınıflar ve örneklem

| Sınıf | Belge (ilk tur) |
|---|---|
| e-Fatura/e-Arşiv PDF (XML eşli, ≥15 farklı şablon) | 100 |
| İngilizce / yurt dışı invoice | 50 |
| Teklif, PO, irsaliye | 30 + 30 + 30 |
| Sözleşme (5–40 sayfa) | 25 |
| Banka ekstresi (≥5 banka formatı) | 40 |
| Scan (150–300 dpi, eğik, kaşe/imza) | 60 |
| Telefon fotoğrafı | 60 |
| Çok sayfalı tablo | 30 |
| Spreadsheet (merged cell, çok sheet) | 30 |
| Bilinçli bozuk/okunaksız/alakasız (negatif) | 30 |
| **Toplam** | **515** |

- Küçük örneklem uyarısı: 100 belgede hiç hata görülmemesi, %95 güvenle hata oranının ancak ~%3'ün altında olduğunu söyler. Kritik eşikler için alan sayısı ve şablon çeşitliliği artırılmalı.
- Dev set %30, **kilitli holdout %70**. Split şablon/tedarikçi bazında yapılır.

### 6.2 Ground truth
- e-Fatura: XML'den otomatik (ücretsiz ve güvenilir). Aynı XML'in PDF'i, yazdırılıp taranmış ve fotoğraflanmış halleri üretilir.
- Diğerleri: iki bağımsız etiketleyici + adjudication; etiketleyici model çıktısını görmeden çalışır (anchoring).
- Alan başına: değer, normalize değer, sayfa, bbox, `present | absent | unreadable`.
- Gerçek müşteri belgesi için yazılı hukuki dayanak ve anonimleştirme; mümkünse sentetik + rızalı örnek.

### 6.3 Pipeline'lar

| Kod | Pipeline |
|---|---|
| P0 | Deterministik (XML / karekod / spreadsheet parser) |
| P1 | Native PDF input → multimodal LLM |
| P2 | Rasterized pages (150 ve 200–300 dpi) → LLM |
| P3 | Text layer → LLM (scan'de uygulanamaz) |
| P4 | Text layer + page image → LLM |
| P5 | OCR → LLM (yalnız karşılaştırma için Tesseract, PaddleOCR; opsiyonel bir cloud OCR) |

Her pipeline'da aynı schema ve eşdeğer prompt; en az 2 model; her belge 3 tekrar (kararlılık). Model seçimi diğer araştırmanın konusudur.

### 6.4 Metrikler
- Field exact match ve normalized match (TR `1.234,56`, tarih formatları, `İ/i` casing).
- Kritik alanlar ayrı raporlanır: VKN, IBAN, belge no, tarih, para birimi, matrah, KDV, toplam.
- Line item: satır precision/recall, cell accuracy, sayfalar arası kayıp/tekrar satır.
- Arithmetic consistency pass rate.
- Hallucinated-field rate (`absent` alana değer).
- Abstention: `unreadable` alanda recall; okunabilir alanda gereksiz abstention.
- **Silent error rate**: tüm validasyonlardan geçen ama yanlış olan kritik alan oranı. **Ana karar metriği.**
- STP rate (insan dokunmadan geçen belge), belge başına review süresi.
- Latency p50/p95; maliyet/sayfa ve /belge (retry dahil).

### 6.5 OCR bağımlılığı ekleme eşikleri (başlangıç değerleri, pilot sonrası kalibre edilir)

En iyi LLM pipeline'ı holdout'ta aşağıdakilerden birini **herhangi bir iş açısından önemli sınıfta** sağlayamıyorsa ve P5/P4+OCR aynı sette anlamlı iyileştiriyorsa OCR eklenir:

| Metrik | Eşik |
|---|---|
| Kritik alan normalized match (temiz PDF) | >= %99 |
| Kritik alan (scan / foto) | >= %97 |
| Silent error rate (validasyon sonrası) | <= %0.5 |
| Line-item cell accuracy | >= %97 |
| Hallucinated-field rate | <= %0.5 |
| Unreadable abstention recall | >= %90 |
| p95 latency (≤5 sayfa, async) | <= 60 s |
| "Anlamlı iyileşme" | hata oranında ≥%30 göreli düşüş veya eşiğin geçilmesi |

Ek tetikleyiciler: (i) müşteri verinin buluta çıkmasını yasaklıyor ve local vision model eşikleri sağlamıyor; (ii) yüksek hacimde maliyet/sayfa hedefi aşılıyor; (iii) UI için güvenilir bbox gerekiyor ve LLM konumları yetersiz.

### 6.6 Modelin doğru olmasına dayanmayan kontroller
- **Aritmetik:** miktar × fiyat − iskonto = satır; Σsatır = matrah; matrah × oran = KDV; genel toplam; tevkifat; ekstre açılış + hareketler = kapanış. Decimal aritmetik, tanımlı tolerans.
- **Format:** VKN/TCKN checksum, IBAN mod-97, ETTN UUID, tarih mantığı, oran allowlist.
- **Çapraz kaynak:** XML ↔ karekod ↔ text layer ↔ model çıktısı. Sayısal değer text layer'da hiç geçmiyorsa işaretle.
- **Duplicate key:** `(tenant, ETTN)`; yoksa `(tenant, satıcı_vkn, belge_no)`; ayrıca dosya hash'i ve `(vkn, tarih, toplam)` yakın eşleşme uyarısı.
- **Master data:** VKN exact → ünvan fuzzy; yeni tedarikçi otomatik yaratılmaz; **IBAN değişikliği her zaman insan onayı** (fraud).
- **Citation:** her alan için sayfa + kaynak metin parçası/bbox; snippet text layer'da doğrulanır. Scan'de bu doğrulama yapılamaz, model citation'ı kanıt sayılmaz.
- **Confidence:** modelin öz-beyan skoru tek başına kullanılmaz; validasyon sonuçları, kaynaklar arası uyum ve gerekirse ikinci geçiş uyumundan türetilir, sonra holdout'ta kalibre edilir.
- **Review queue:** belge görüntüsü yanında alanlar; yalnız başarısız/şüpheli alanlar vurgulanır; düzeltmeler etiketli veri olur; geçen belgelerden rastgele %2–5 denetlenir. Finansal kayıt onaysız oluşmaz.

## 7. Açık noktalar / doğrulanamayanlar
- Langfuse EE fiyatı; on-prem müşteriye EE dağıtım koşulları.
- Phoenix ELv2'nin ürünle paketlenmesi (hukuk).
- Opik OSS auth durumu; Helicone'un güncel sahibi/planı.
- Azure invoice Türkçe desteği birincil sayfadan okunmadı.
- KVKK bildirim süresi ve LLM sağlayıcısına aktarımın hukuki mekanizması.
- Karekod kılavuzunun güncel sürümü ve sahadaki doğruluk oranı.
- Türkçe belge kalitesi: hiçbir araç/model **ölçülmedi**; yalnız benchmark cevaplar.
- unpdf/pdfjs ile Türkçe glyph/text-layer doğruluğu test edilmeli.
