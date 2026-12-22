# 03 — Memory & Retrieval: Araştırma Notları

- **Tarih:** 2026-12-22 · **Kapsam:** memory katmanı, temporal knowledge graph, context compression, PostgreSQL retrieval, embedding.
- **Kapsam dışı:** agent framework, job queue, authorization, document parser.
- **Yöntem:** dört repo `git clone --depth 1` ile yalnız okundu (hiçbir şey kurulmadı/çalıştırılmadı); registry ve resmi dokümanlar aynı gün çekildi. Clone'lar iş bitince silindi.
- **Etiketler:** **[VERIFIED]** = birincil kaynak (kod, LICENSE, registry, resmi doküman) bugün okundu. **[UNVERIFIED]** = ikincil kaynak, vendor iddiası, tahmin ya da okunamadı.
- **Karar statüsü:** bu dosyadaki tüm öneriler **Proposed**.

## Clone referansları

| Kısaltma | Repo | Commit |
|---|---|---|
| `mem0@` | https://github.com/mem0ai/mem0 | `01e71093f862b7a76d83384433f7be3a955da06e` (2026-12-16) |
| `graphiti@` | https://github.com/getzep/graphiti | `2019b9229f3a7a32ffe1d760da53235dc66ad4f4` (2026-12-21) |
| `graphify@` | https://github.com/Graphify-Labs/graphify | `2229fd5871a460d383406b889fe3ba1f7108a418` (2026-12-20) |
| `headroom@` | https://github.com/headroomlabs-ai/headroom | `3a9f05c40b597b9e1769a499b3edd3f863aa6041` (2026-12-21) |

Aşağıdaki dosya yolları bu commit'lere görelidir.

## 0. Özet

| Aday | Verdict |
|---|---|
| mem0 | **ARCHITECTURAL REFERENCE** (V1'de dependency değil) |
| Graphiti | **DEFER** (ölçülen tetikleyiciyle PoC) |
| graphify | **DEVELOPMENT TOOL ONLY** |
| headroom | **DEVELOPMENT TOOL ONLY** |

**Ana öneri:** V1 = PostgreSQL içinde relational fact store (provenance + bitemporal kolonlar) + pgvector + FTS/trigram, RRF ile. Ayrı memory servisi ve graph DB yok.

---

## 1. mem0

### 1.1 Lisans ve aktivite
- Apache-2.0. [VERIFIED] `mem0@LICENSE`
- PyPI `mem0ai` 2.2.1 (2026-09-25), 192 release. [VERIFIED] https://pypi.org/pypi/mem0ai/json
- npm `mem0ai` `latest` 3.3.1 (2026-09-25). [VERIFIED] https://registry.npmjs.org/mem0ai
- Repo aktif (son commit 2026-12-16); iki pakette de 2026-09-25'ten beri yeni release görülmedi. [VERIFIED] (aynı kaynaklar)

### 1.2 Yazma mimarisi (kritik bulgu)
OSS v3 pipeline **ADD-only**'dir. [VERIFIED] `mem0@mem0/memory/main.py` (`_add_to_vector_store`), `mem0@mem0/configs/prompts.py` (`ADDITIVE_EXTRACTION_PROMPT`: "Your sole operation is ADD")

`add(infer=True)` adımları:
1. Session'ın son 10 mesajını SQLite'tan okur.
2. Yeni mesajları embed eder, mevcut memory'lerden top-10 getirir.
3. **Tek LLM çağrısı** ile fact extraction (JSON).
4. Fact'leri batch embed eder.
5. **Dedup = metnin MD5 hash'i**, yalnız o top-10 ile batch içi karşılaştırılır.
6. Vector store'a insert, SQLite history'ye ADD kaydı.
7. Entity extraction (LLM değil, NLP/regex), entity'leri embed edip `{collection}_entities` koleksiyonuna bağlar.

Sonuçlar:
- **Update yok, supersession yok, contradiction handling yok.** "Şehir değişti" gibi durumlarda eski ve yeni fact birlikte durur. [VERIFIED] (kod). Aynı şikayet upstream issue'larında: https://github.com/mem0ai/mem0/issues/4956 , https://github.com/mem0ai/mem0/issues/5867 [UNVERIFIED — arama özeti, issue sayfası açılmadı]
- `DEFAULT_UPDATE_MEMORY_PROMPT` dosyada hâlâ duruyor ama v3 add yolu onu kullanmıyor. [VERIFIED] `mem0@mem0/memory/main.py`
- Byte-aynı kayıt, önceki kopya top-10 dışında kalırsa tekrar yazılabilir (koddan çıkarım [VERIFIED]); ilgili rapor https://github.com/mem0ai/mem0/issues/8258 ve concurrency race https://github.com/mem0ai/mem0/issues/6531 [UNVERIFIED]
- Confidence, source/provenance alanı birinci sınıf değil; yalnız serbest `metadata`, `attributed_to`, `actor_id`. [VERIFIED] `main.py`

### 1.3 Yazma maliyeti
- Her `add()`: 1 LLM çağrısı + en az 2-3 embedding çağrısı. Search: LLM yok; query embedding + entity embedding. [VERIFIED] `main.py`
- Statik extraction system prompt'u **33.661 karakter** (kabaca 8-9 bin token; token sayısı karakter/4 tahmini [UNVERIFIED]). Her yazmada gider; prompt caching yoksa maliyetin ana kalemi budur. [VERIFIED — karakter sayısı] `mem0@mem0/configs/prompts.py`

### 1.4 OSS ile hosted Platform farkı
[VERIFIED] `mem0@docs/platform/platform-vs-oss.mdx`, `mem0@docs/migration/oss-v2-to-v3.mdx`

Yalnız Platform'da: Graph Memory, Temporal Reasoning (`timestamp`/`reference_date`), Memory Decay, **Dream** (arka planda consolidation, supersede, merge), `app_id`, org/project/rol, webhooks, export, batch update/delete, project event log. Yani ihtiyaç listemizdeki temporal memory ve fact supersession **OSS'te yok, ücretli SaaS'ta**.

### 1.5 Graph memory
- OSS'ten **tamamen kaldırıldı** (`enable_graph`, `graph_store`, Neo4j/Memgraph/Kuzu/AGE/Neptune sürücüleri; yaklaşık 4000 satır). OSS karşılığı yok. [VERIFIED] `mem0@docs/migration/oss-v2-to-v3.mdx`
- Platform'daki graph da typed relation tutmuyor; yalnız entity co-occurrence ile ranking boost. [VERIFIED] `mem0@docs/platform/features/graph-memory.mdx`

### 1.6 TypeScript SDK ve pgvector
- TS OSS SDK gerçek bir implementasyon (yalnız REST client değil); `pgvector`, `supabase`, `qdrant` vb. ~28 store. [VERIFIED] `mem0@mem0-ts/src/oss/src/vector_stores/`
- TS `pgvector.ts` gözlemleri [VERIFIED] `mem0@mem0-ts/src/oss/src/vector_stores/pgvector.ts`:
  - Şema: `(id UUID, vector vector(N), payload JSONB)`; tenant kolonu yok, filtreler `payload->>'user_id'` üzerinde (index oluşturulmuyor).
  - HNSW yalnız `hnsw: true` ise; keyword search için GIN index yok (Python sürümü oluşturuyor).
  - TS `textLemmatized`, Python `text_lemmatized` anahtarını kullanıyor: aynı tablo iki SDK ile paylaşılamaz.
  - Runtime'da `CREATE EXTENSION` / `CREATE TABLE` / gerekirse `CREATE DATABASE`; tek `pg.Client` (pool değil). Migration disiplinimiz ve RLS ile uyumsuz.
- **Türkçe:** Python NLP yolu `en_core_web_sm` (İngilizce spaCy, ilk kullanımda indirilir); TS tarafı İngilizce stop-word + Porter stemmer (`natural`) ve `compromise`; FTS `'simple'` config. Türkçe entity boost ve keyword sinyali zayıf kalır. [VERIFIED] `mem0@mem0/utils/spacy_models.py`, `mem0-ts/src/oss/src/utils/{lemmatization,entity_extraction}.ts` (kalite etkisi ölçülmedi [UNVERIFIED])

### 1.7 Multi-tenancy, silme, KVKK
- OSS scope yalnız `user_id`, `agent_id`, `run_id`. Tenant ve department yok; izolasyon çağıranın verdiği filtreye bağlı. [VERIFIED] `platform-vs-oss.mdx`, `main.py`
- `get/update/delete(memory_id)` scope parametresi almaz: kendi katmanımız sahiplik kontrolü yapmazsa IDOR riski. [VERIFIED] `main.py`, `mem0-ts/src/oss/src/memory/index.ts`
- `delete`/`delete_all` vector kaydını ve entity linklerini siler, ancak:
  - SQLite `history` tablosuna **silinen metni** `old_memory` olarak yazar. [VERIFIED] `main.py::_delete_memory`, TS `deleteMemory`
  - SQLite `messages` tablosunda session başına son 10 **ham mesaj** tutulur; delete/delete_all bunu temizlemez (yalnız budama ve `reset()`). [VERIFIED] `mem0@mem0/memory/storage.py`, `mem0-ts/src/oss/src/storage/SQLiteManager.ts`
  - Yani varsayılan haliyle **GDPR/KVKK erasure sağlanmaz**.
- `expiration_date` kaydı gizler, silmez. [VERIFIED] `main.py`
- Telemetry **varsayılan açık** (PostHog, `us.i.posthog.com`); kapatmak için `MEM0_TELEMETRY=false`. On-prem/KVKK için kritik. [VERIFIED] `mem0@mem0/memory/telemetry.py`

### 1.8 Verdict: **ARCHITECTURAL REFERENCE**
Alınacak fikirler: tek-çağrılık extraction, ID'leri integer'a map'leyip LLM halüsinasyonunu önleme, semantic + BM25 + entity boost birleşik skor, async batch pipeline. Dependency yapmama gerekçesi: supersession/temporal yok; scope modeli yetersiz; erasure boşluğu; Türkçe zayıf; kendi şema/RLS'imizle çakışıyor; v2→v3'te graph kaldırılacak kadar büyük kırılma yaşandı.

---

## 2. Graphiti (ve Zep)

### 2.1 Lisans, aktivite, dil
- Apache-2.0. [VERIFIED] `graphiti@LICENSE`
- `graphiti-core` **1.0.1 (2026-12-17)**; 1.0 çok yeni (bu nottan günler önce). 200 release. [VERIFIED] https://pypi.org/pypi/graphiti-core/json , `graphiti@MIGRATION.md`
- 1.0 breaking: her read/write/delete için `group_id` zorunlu; `0.32.x` yalnız CVE patch alır. [VERIFIED] `graphiti@MIGRATION.md`
- **Yalnız Python** (>=3.11). TypeScript'ten erişim: repo'daki FastAPI `server/`, `mcp_server/` ya da kendi Python servisimiz. Zep'in TS SDK'sı Zep servisi içindir. [VERIFIED] `graphiti@pyproject.toml`, `README.md`
- MCP server "experimental"; referans REST ve MCP sunucularında **authentication, authorization, prompt-injection koruması yok** ve upstream bunu bilinçli olarak eklemiyor. [VERIFIED] `graphiti@README.md`, `mcp_server/README.md`

### 2.2 Bi-temporal model
[VERIFIED] `graphiti@graphiti_core/edges.py` (`EntityEdge`)
- **Valid time:** `valid_at`, `invalid_at`.
- **Transaction time:** `created_at`, `expired_at`.
- **Provenance:** `episodes[]` (ham kaynak kayıtları), `reference_time`.
- Edge invalidation: LLM çelişki adaylarını seçer, sonra deterministik tarih kuralı uygulanır; eski edge silinmez, `invalid_at = yeni.valid_at`, `expired_at = now`. [VERIFIED] `graphiti@graphiti_core/utils/maintenance/edge_operations.py::resolve_edge_contradictions`
- **Sınır:** bu fonksiyon eskiyi yalnız iki tarafta da `valid_at` varsa ve eski < yeni ise geçersiz kılar. Tarih çıkarılamazsa çelişen iki fact aktif kalabilir. [VERIFIED — kod okuması]; pratikte sıklığı ölçülmedi [UNVERIFIED]
- Ayrı bir confidence skoru `EntityEdge` alanlarında yok. [VERIFIED]

### 2.3 Graph DB seçenekleri ve lisansları
Desteklenen: Neo4j 5.26, FalkorDB, Amazon Neptune (+OpenSearch), Relate (embedded). **Kuzu sürücüsü 0.32.0'da kaldırıldı.** [VERIFIED] `graphiti@README.md`, `MIGRATION.md`. **PostgreSQL backend yok.** [VERIFIED] `graphiti@graphiti_core/driver/`

| Backend | Lisans | Not (proprietary SaaS + on-prem) |
|---|---|---|
| Neo4j Community | **GPLv3** | Enterprise ticari; clustering, role-based auth, hot backup Enterprise'da. [VERIFIED] https://neo4j.com/open-core-and-neo4j/ . On-prem müşteriye dağıtım GPL yükümlülüğü doğurur: hukuk görüşü gerekir. |
| FalkorDB server | **SSPLv1** | [VERIFIED] https://raw.githubusercontent.com/FalkorDB/FalkorDB/master/LICENSE.txt . SaaS ve dağıtım için yüksek risk; ticari lisans gerekebilir. |
| falkordblite | bileşik ifade, **SSPL/AGPL** içeriyor | [VERIFIED] https://pypi.org/pypi/falkordblite/json |
| Relate | Apache-2.0 | 1.7.0 (2026-12-15), embedded, in-process, Python 3.11+. Lisans temiz ama olgunluğu doğrulanmadı [UNVERIFIED]. [VERIFIED — sürüm/lisans] https://pypi.org/pypi/relate-db/json |
| Kuzu | MIT | Proje arşivlendi. [VERIFIED] https://github.com/kuzudb/kuzu (README) |
| Neptune | AWS managed | VPS/on-prem modeline uymaz. |

### 2.4 Ingestion maliyeti ve latency
- Bir episode birden çok LLM çağrısı tetikler: node extraction, node dedup, edge extraction, edge başına dedup/contradiction, timestamp, attribute, summary. Çağrı sayısı entity/edge sayısıyla büyür. [VERIFIED] `graphiti@graphiti_core/utils/maintenance/{node_operations,edge_operations}.py`
- Dokümantasyon: episode'lar sırayla eklenmeli, arka planda kuyrukla çalıştırılmalı. Default concurrency limiti 20 (per-gather); 429 uyarısı var. [VERIFIED] `graphiti@graphiti_core/graphiti.py`, `helpers.py`, `README.md`
- Structured output destekli model ister; küçük modellerde ingestion hataları uyarısı. [VERIFIED] `README.md`
- Sayısal latency/maliyet tarafımızca ölçülmedi. [UNVERIFIED] README'deki "sub-second query" vendor iddiasıdır.

### 2.5 Multi-tenancy ve silme
- `group_id` ile mantıksal partition (FalkorDB'de her group ayrı graph). Kimlik doğrulama/yetki **bizim sorumluluğumuz**; department/user/agent ACL kavramı yok. [VERIFIED] `MIGRATION.md`, `README.md`
- `remove_episode`: yalnız o episode'a dayanan edge/node'ları siler; başka episode'ların da desteklediği edge'ler kalır (episode referansı çıkarılır), node summary'leri yeniden üretilir. `delete_by_group_id` tenant silme için mevcut. [VERIFIED] `graphiti@graphiti_core/graphiti.py`, `namespaces/`
- Erasure için: kişiye ait bilgi birleşmiş fact/summary içinde kalabilir; ayrı doğrulama testi gerekir (değerlendirme).
- Telemetry varsayılan açık; `GRAPHITI_TELEMETRY_ENABLED=false`. [VERIFIED] `graphiti@graphiti_core/telemetry/telemetry.py`

### 2.6 Zep CE ve Zep Cloud
- Zep Community Edition **2025-04-02'de sonlandırıldı**; bakım ve release yok. [VERIFIED] https://www.getzep.com/blog/announcing-a-new-direction-for-zeps-open-source-strategy/
- `getzep/zep` repo'su artık ürün değil, Zep Cloud için örnek/entegrasyon kodu. [VERIFIED] https://raw.githubusercontent.com/getzep/zep/main/README.md
- Zep Cloud: Flex $125/ay, Flex Plus $375/ay, Enterprise özel; **BYOC yalnız Enterprise**. [VERIFIED] https://www.getzep.com/pricing
- Zep artık kendi graph engine'i "Konig"i kullanıyor; OSS Graphiti ile hosted ürün farkı açılıyor. [VERIFIED] `graphiti@README.md`

### 2.7 Verdict: **DEFER** (tetikleyici gerçekleşirse PoC)
Kavramsal olarak en uygun aday (bi-temporal + provenance), fakat: Python sidecar + ayrı graph DB (lisans sorunlu ya da çok yeni) minimal-ops hedefine aykırı; write path pahalı; 1.0 çok taze; yetki modeli yok. **Veri modelindeki dört zaman kolonunu ve episode-provenance desenini bugün kendi şemamıza almak önerilir.**

---

## 3. graphify (Graphify-Labs)

- **Ne olduğu:** AI coding assistant'lar için **codebase knowledge graph** aracı ("Shared codebase context for agents and humans"). Kod tree-sitter AST ile lokal ve deterministik parse edilir; doc/PDF/görsel için isteğe bağlı LLM pass. Embedding/vector store yok; çıktı `graph.json`/`graph.html`, NetworkX. [VERIFIED] `graphify@README.md`, `ARCHITECTURE.md`, `pyproject.toml`
- **Lisans:** Apache-2.0 (eski katkılar MIT). [VERIFIED] `graphify@LICENSE`, `NOTICE`, `LICENSE-MIT`
- **Olgunluk:** `graphifyy` 0.9.132 (2026-12-20), 298 release, pre-1.0, çok hızlı değişiyor; arkasında ticari hosted ürün (YC S26). [VERIFIED] https://pypi.org/pypi/graphifyy/json , `README.md`
- README "no telemetry" diyor. [UNVERIFIED — vendor beyanı, kod denetlenmedi]
- `graphify install` coding assistant ayarlarına hook (ör. PreToolUse) yazar; kurulmadan önce incelenmeli. [VERIFIED] `graphify@graphify/install.py`
- Benchmark rakamları (LOCOMO, LongMemEval) vendor'un kendi ölçümü. [UNVERIFIED]

### İki ayrı şey karıştırılmamalı

| | Development-time codebase graph (graphify) | Production temporal knowledge graph (Graphiti tipi) |
|---|---|---|
| Veri | Kaynak kod, ADR, doc | Müşteri, karar, olay, ilişki |
| Kullanıcı | Geliştirici / coding agent | Ürünün kendisi, tenant kullanıcıları |
| Zaman | Commit/rebuild anlık görüntüsü | valid time + transaction time |
| Tenancy/ACL/erasure | Yok / gerekmez | Zorunlu |
| Runtime | Lokal CLI | Sunucu servisi |

### Verdict: **DEVELOPMENT TOOL ONLY**
Ürüne gömülmez, business memory adayı değildir. Kendi repo'muzda geliştirici aracı olarak opsiyonel.

---

## 4. headroom

- **Ne olduğu:** LLM'e giden context'i (tool output, log, RAG chunk, history) sıkıştıran katman: library, proxy, MCP server, agent wrapper. Bileşenler: SmartCrusher (JSON), CodeCompressor (AST), Kompress-v2-base (HF text modeli), CCR (orijinali lokal saklayıp model isterse geri verir). [VERIFIED] `headroom@README.md`, `headroom/transforms/`
- **Lisans:** Apache-2.0; README "bu repodaki her şey Apache 2.0 kalacak" diyor, ayrıca ayrı bir "Headroom Enterprise" ürünü ve `HEADROOM_LICENSE` mekanizması var. [VERIFIED] `headroom@LICENSE`, `README.md`, `headroom/license_env.py`
- **Olgunluk:** `headroom-ai` 0.46.0 (2026-12-09), 209 release, pre-1.0. [VERIFIED] https://pypi.org/pypi/headroom-ai/json
- **TS:** npm SDK mesajları **Python proxy**'ye gönderir; ayrı süreç gerekir. [VERIFIED] `README.md`
- Anonim beacon **varsayılan açık**; `HEADROOM_TELEMETRY=off` / `HEADROOM_OFFLINE=1`. [VERIFIED] `README.md` §Telemetry
- Dependency ağırlığı: `litellm` vb.; `pyproject.toml` içinde `ast-grep-cli 0.44.1`'in PyPI'da ele geçirilmiş bir build olduğu notu var (supply-chain yüzeyi). [VERIFIED] `headroom@pyproject.toml`
- Vendor ölçümü: %21-57 token azalması, tekrarlı JSON/log'da %90+, ~ms overhead. [UNVERIFIED]

### Business-critical veri riski
- SmartCrusher'da **lossy row-drop** yolu var; atılan satırlar sentinel ile işaretlenir, CCR ile geri alınabilir. [VERIFIED] `headroom@headroom/transforms/smart_crusher.py`
- Risk (değerlendirme): model retrieve çağırmazsa toplam, sayım, bakiye, "hiç yok" türü cevaplar yanlış olur; anomali sayılmayan ama iş açısından kritik satır düşebilir; text modeli sayı/ID bütünlüğünü garanti etmez. CCR orijinalleri ikinci bir PII kopyasıdır (retention/erasure kapsamına girer).
- ERP verisinde doğru çözüm compression değil: **SQL tarafında aggregation, projection, pagination**.

### Verdict: **DEVELOPMENT TOOL ONLY**
Coding agent maliyetini azaltmak için denenebilir (gerçek müşteri verisi olmadan). Ürün dependency'si yapılmaz; ileride yalnız log/prose için, sayı-ID koruma eval'i geçerse PoC.

---

## 5. Diğer adaylar

**Letta.** Apache-2.0; `letta` 0.34.12 (2026-10-12). `letta-ai/letta` içindeki V1 API server **emekli edildi**, geliştirme `letta-ai/letta-code` (agent harness) tarafına taşındı. Ürün bir memory kütüphanesinden çok stateful agent runtime'ı. **NOT RECOMMENDED.** [VERIFIED] https://raw.githubusercontent.com/letta-ai/letta/main/README.md , https://pypi.org/pypi/letta/json

**cognee.** Apache-2.0; 1.6.17 (2026-12-18), çok aktif; Python (npm `@cognee/cognee-ts` 0.2.0). "Tüm memory tek Postgres'te" sunuyor, **ancak Postgres graph store README'ye göre demo; production sürümü lisanslı ürün** (enterprise şartı, dikkat). **ARCHITECTURAL REFERENCE.** [VERIFIED] https://raw.githubusercontent.com/topoteretes/cognee/main/README.md , https://pypi.org/pypi/cognee/json

**LangMem.** MIT; son release 0.0.30 (2025-10-27), yani 14 aydır yeni sürüm yok; Python ve LangGraph merkezli. **NOT RECOMMENDED** (yalnız background consolidation fikri referans). [VERIFIED] https://pypi.org/pypi/langmem/json

**Anthropic memory tool (`memory_20250818`).** Client-side: model `/memories` altında view/create/str_replace/insert/delete/rename ister, depolamayı biz yaparız (Postgres'e map edilebilir); TS helper var; ZDR-eligible; path traversal koruması, boyut limiti ve expiry uygulamanın sorumluluğu. Organizasyonel memory sistemi değildir (provenance/temporal/ACL yok) ve provider'a özgü tool şemasıdır. **Pattern olarak benimsenebilir:** agent'ın procedural/working notları için, kendi provider-abstraction'ımız arkasında. [VERIFIED] https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool

---

## 6. Build-in-Postgres

### 6.1 Sürümler
- PostgreSQL **19** 2026-11-19'da çıktı. [VERIFIED] https://postgresql.org/about/news/postgresql-19-released-3449
- **SQL/PGQ (property graph) ve `FOR PORTION OF` beta sırasında geri alındı**; PG19'da yok. [VERIFIED] https://www.postgresql.org/about/news/postgresql-19-beta-4-released-3386/ , https://www.postgresql.org/docs/19/release-19.html
- Temporal: `PRIMARY KEY/UNIQUE ... WITHOUT OVERLAPS` ve `PERIOD` foreign key var (GiST + `btree_gist`); system time yok; temporal FK yalnız `NO ACTION`. [VERIFIED] https://www.postgresql.org/docs/19/ddl-temporal-tables.html (PG18'de geldiği bilgisi [UNVERIFIED])

### 6.2 pgvector
- **1.0.0 (2026-12-08)**: HNSW iterative index scan **varsayılan açık**, IVFFlat probes default `sqrt(lists)`, async I/O, Postgres 13/14 desteği bitti. 2 hafta önce çıktı; 1.0.1 henüz unreleased (musl aarch64 fix). [VERIFIED] https://raw.githubusercontent.com/pgvector/pgvector/master/CHANGELOG.md
- Index boyut limiti: `vector` 2.000, `halfvec` 4.000, `bit` 64.000 boyut. Depolama: `vector` 4·d+8, `halfvec` 2·d+8 byte. [VERIFIED] https://raw.githubusercontent.com/pgvector/pgvector/master/README.md
- Hesap: 1M vektör × 1024 boyut ham veri ≈ 4,1 GB (`vector`) / 2,1 GB (`halfvec`); HNSW index ek yük. (aritmetik) Pratik ölçek tavanı VPS RAM'ine bağlıdır ve **ölçülmedi** [UNVERIFIED].
- **Filtering:** ANN index'te `WHERE` sonradan uygulanır; paylaşılan index'te bir tenant'ın vektörleri diğerinin recall/hızını etkiler. Seçenekler: filtre kolonunda B-tree ile exact arama (düşük oranlı filtrede), partial index, `PARTITION BY LIST`. Iterative scan sınırı `hnsw.max_scan_tuples` (20.000) ve `scan_mem_multiplier`. Mesafe filtresi için `MATERIALIZED` CTE gerekir. [VERIFIED] (aynı README)
- **RLS:** policy satır bazında sorgu koşullarından önce değerlendirilir (yalnız `LEAKPROOF` fonksiyonlar öne alınabilir); owner RLS'i atlar (`FORCE ROW LEVEL SECURITY` gerekir), superuser/`BYPASSRLS` her durumda atlar; unique/FK kontrolleri RLS'i atlar (covert channel). [VERIFIED] https://www.postgresql.org/docs/19/ddl-rowsecurity.html
- Tasarım çıkarımı: retrieval güvenliği RLS'e (tenant) + açık predicate'e (department/user/agent) dayanmalı; recall tenant başına ölçülmeli. Küçük scope'ta **exact scan** (HNSW'siz) %100 recall verir ve V1 için çoğu zaman yeterlidir (ölçülecek [UNVERIFIED]).

### 6.3 Hybrid retrieval ve Turkish FTS
- FTS + vector sonuçları Reciprocal Rank Fusion ile birleştirilebilir (tek SQL, iki CTE, `sum(1/(k+rank))`). pgvector README RRF örneğine yönlendirir. [VERIFIED] https://raw.githubusercontent.com/pgvector/pgvector/master/README.md#hybrid-search
- `turkish` snowball config ve stop-word listesi core'da. [VERIFIED] https://github.com/postgres/postgres/tree/REL_19_STABLE/src/backend/snowball
- **PG19 Turkish stemmer'ı güncelledi** (bazı kelimelerde farklı stem); FTS ve `pg_trgm` artık database locale provider'ını kullanıyor. `pg_upgrade` sonrası reindex ve `tsvector` yeniden hesaplama gerekir. [VERIFIED] https://www.postgresql.org/docs/19/release-19.html
- PoC'de doğrulanacaklar [UNVERIFIED]: `İ/I/ı/i` lowercasing'in seçilen locale'de davranışı; `unaccent` Türkçe'de anlam ayrımını siler (ör. ı/i, ş/s), bu yüzden öneri: ana `tsvector` diakritikli `turkish` config, ikinci düşük ağırlıklı `simple`+`unaccent` alanı; agglutinative yapı ve ürün kodları/isimler için `pg_trgm`; karışık TR/EN içerik için satır başına `lang` ve config seçimi.
- `ts_rank*` gerçek BM25 değildir (corpus istatistiği kullanmaz) (genel bilgi [UNVERIFIED]).

### 6.4 BM25 extension'ları

| Extension | Lisans | Değerlendirme |
|---|---|---|
| ParadeDB `pg_search` | **AGPL-3.0**; Enterprise ticari | [VERIFIED] https://github.com/paradedb/paradedb (README §License). Proprietary dağıtımda kaçınılmalı ya da ticari lisans. |
| Timescale `pg_textsearch` | PostgreSQL License | BM25, PG text search config'lerini kullanır (dolayısıyla `turkish`), PG 17/18/19, v1.6.1; `shared_preload_libraries` ister. [VERIFIED] https://github.com/timescale/pg_textsearch . Lisans temiz; native FTS yetmezse ilk aday. |

### 6.5 Graph: Apache AGE ve relational edge tabloları
- AGE: Apache-2.0, v1.8.0, README'ye göre PostgreSQL 11-18 (**PG19 listede yok**). [VERIFIED] https://github.com/apache/age
- Öneri: AGE yerine `fact(subject_id, predicate, object_id, valid_from, valid_to, recorded_at, superseded_at, ...)` tablosu + recursive CTE. 1-3 hop sorgu için yeterli, RLS/FK/migration ile uyumlu (değerlendirme).

### 6.6 Embedding modelleri

**Güncel API modelleri** (kalite karşılaştırması değil):

| Model | Boyut (default) | Max input | Kaynak |
|---|---|---|---|
| `voyage-4-large` / `-4` / `-4-lite` | 256-2048 (1024); 4 serisi birbiriyle uyumlu; `voyage-4-nano` open-weight | 32k | [VERIFIED] https://docs.voyageai.com/docs/embeddings |
| OpenAI `text-embedding-3-small` / `-large` | 1536 / 3072, kısaltılabilir | 8192 | [VERIFIED] https://developers.openai.com/api/docs/guides/embeddings |
| Cohere `embed-v5.0-pro` / `-fast`, `embed-v4.0` | 2048 / 2048 / 1536 | 128k | [VERIFIED] https://docs.cohere.com/docs/cohere-embed |
| Google `gemini-embedding-2` | 128-3072 (3072); `-001` ile **uyumsuz** | 8192 | [VERIFIED] https://aistudio.google.com/docs/embeddings |
| `BAAI/bge-m3` (self-host, MIT) | 1024, dense+sparse | 8192 | [VERIFIED] https://huggingface.co/BAAI/bge-m3 |
| `intfloat/multilingual-e5-large` (MIT) | 1024, `query:`/`passage:` prefix şart | 512 | [VERIFIED] https://huggingface.co/intfloat/multilingual-e5-large |

3072 boyut HNSW'de yalnız `halfvec` ile indexlenir; 1024-1536 tercih edilmeli.

**Türkçe kalite kanıtı (sınırlı).** TR-MTEB, Table 2, Retrieval skoru: `text-embedding-3-small` 64.99; `multilingual-e5-large` 60.62; `e5-base` 58.29; `gte-multilingual-base` 57.51; `e5-small` 56.53; `paraphrase-multilingual-mpnet` 49.27; `all-MiniLM-L6` 23.25. Genel ortalamada `e5-large` birinci (66.82). [VERIFIED] https://aclanthology.org/2025.findings-emnlp.471.pdf
- **BGE-M3, Voyage, Cohere, Gemini, `text-embedding-3-large` bu tabloda yok**; setlerin önemli kısmı machine-translated. Seçim kendi TR/EN golden set'imizle yapılmalı.

### 6.7 Neden embedding-provider abstraction model + dimension saklamalı
- Farklı modellerin vektör uzayları karşılaştırılamaz (Google açıkça re-embed istiyor) [VERIFIED, yukarıdaki kaynak]; boyutlar farklı; on-prem müşteri lokal model isteyebilir; model emekliliği kademeli re-embed gerektirir.
- Önerilen: `memory_embedding(fact_id, tenant_id, provider, model, model_version, dim, distance, content_hash, embedding, created_at)`; asıl fact tablosundan ayrı. Boyutsuz `vector` kolonu mümkün, ancak index için model başına expression + partial index (ya da model başına tablo/partition) gerekir. [VERIFIED] pgvector README FAQ
- Geçişte: yeni modeli backfill et, eval, sorguyu çevir, eskisini sil.

---

## 7. Öneri (Proposed)

### 7.1 V1 yeterli mi?
**Evet, koşullu.** İncelenen OSS adayların hiçbiri gereksinim listesini (department/agent ACL, erasure, admin düzeltme, confidence) hazır vermiyor; bunlar her durumda bizim şemamızda yazılacak. mem0 OSS ayrıca supersession/temporal vermiyor; Graphiti veriyor ama graph DB + Python servisi karşılığında. "Yeterlilik" kalite açısından henüz **ölçülmemiş bir hipotezdir**.

### 7.2 Minimum tasarım
- `episode` (ham kaynak: mesaj, doküman, olay; retention sınıfı)
- `memory_fact`: `tenant_id`, `scope` (org/department/user/agent/customer), `type` (semantic/episodic/procedural/decision/user/customer), `subject/predicate/object` (opsiyonel) + `text`, `confidence`, `valid_from/valid_to`, `recorded_at/superseded_at`, `superseded_by`, `status` (proposed/active/disputed/retracted), `last_confirmed_at`, `lang`
- `fact_source(fact_id, episode_id)`: provenance ve erasure cascade
- `memory_embedding` (6.7)
- Yazma: tek structured-output LLM çağrısı, sonra deterministik kurallar (aynı subject+predicate için exclusion/`WITHOUT OVERLAPS`; belirsiz çelişki `disputed` + insan onayı)
- Okuma: scope predicate + RLS **önce**, sonra FTS + trigram + vector, RRF, recency/confidence ağırlığı
- Silme: hard delete cascade (episode, fact, embedding, türetilmiş özet, cache); audit'e içerik yazılmaz; backup retention politikası ayrıca
- **Stok, fiyat, bakiye memory'ye yazılmaz**; SQL tool ile okunur. Extraction prompt'u ve bir yazma filtresi bunu reddetmeli.
- Arayüz: `MemoryStore` abstraction, ileride mem0/Graphiti adapter'ı mümkün kalır.

### 7.3 Karar metrikleri
Golden set: gerçek veri içermeyen TR, EN ve karışık senaryolar; zaman içinde değişen fact'ler, çelişkiler, silme talepleri, çapraz-tenant saldırı sorguları.

| Metrik | Önerilen eşik (ölçüm sonrası revize) |
|---|---|
| Recall@10 / nDCG@10 (dil kırılımlı) | >= 0.85 recall |
| ANN recall vs exact (tenant/scope kırılımlı, RLS açık) | >= 0.95 |
| Temporal doğruluk ("şu an" / "X tarihinde") | >= 0.95 |
| Stale-fact oranı (cevapta geçersiz fact) | <= %2 |
| Contradiction detection precision / recall | >= 0.9 / >= 0.8 |
| Duplicate oranı | <= %3 |
| Extraction precision/recall | >= 0.85 / >= 0.8 |
| Multi-hop (2+ hop) doğruluk | ayrı raporlanır |
| Yetki sızıntısı | **0** |
| Erasure doğrulaması (kalan iz) | **0** |
| Retrieval p95 (query embedding dahil / hariç) | < 300 ms / < 100 ms |
| 1k yazma başına LLM+embedding maliyeti, ingestion p95 | bütçe ile |

Eşikler tahmindir, literatür standardı değildir.

### 7.4 Ne zaman mem0 / Graphiti?
- **mem0:** yalnız aynı golden set'te bizim extraction/retrieval'ımızı anlamlı farkla (ör. >= 10 puan recall ya da belirgin maliyet düşüşü) geçerse **ve** erasure/scope/Türkçe açıkları kapatılabiliyorsa. Mevcut OSS haliyle beklenmiyor.
- **Graphiti + graph DB PoC:** hepsi birlikte: (a) multi-hop/temporal soruları gerçek kullanımın kayda değer kısmı (ör. >%10), (b) Postgres edge tabloları + recursive CTE iyileştirme sonrası eşiği tutturamıyor ya da p95'i aşıyor, (c) lisansı kabul edilebilir backend var (olgunlaşmış Relate, ya da Neo4j/FalkorDB için hukuk onayı/ticari lisans), (d) ingestion maliyeti bütçede.
- **`pg_textsearch`:** Türkçe keyword recall native FTS + trigram ile tutmazsa.
- **Ayrı vector DB:** bu kapsamda değerlendirilmedi; pgvector p95/recall partition + tuning sonrası tutmazsa gündeme gelir.

## 8. Riskler
1. pgvector 1.0.0 ve PG19 çok yeni: pinned versiyon, upgrade testi.
2. Türkçe retrieval kalitesi kanıtsız: en erken PoC bu olmalı.
3. LLM extraction kaynaklı yanlış/zehirli memory (prompt injection ile kalıcı hale gelme): `proposed` statüsü, provenance, admin onayı.
4. RLS + connection pool'da tenant context sızıntısı ve owner bypass.
5. Embedding/LLM API'sine gönderilen içerik KVKK yurt dışı aktarımına girer: on-prem için lokal embedding yolu (bge-m3 / e5) baştan desteklenmeli (hukuki değerlendirme yapılmadı).
6. Üçüncü taraf kütüphanelerde default-on telemetry (mem0, Graphiti, headroom).

## 9. Doğrulanamayanlar / açık sorular
- mem0 GitHub issue'larının içeriği ve güncel durumu (yalnız arama özeti).
- Hiçbir araç çalıştırılmadı: kalite, latency, maliyet ölçümü yok.
- Relate ve Konig olgunluğu; Neo4j GPLv3'ün on-prem dağıtım etkisi (hukuk).
- BGE-M3 / Voyage / Cohere / Gemini için Türkçe retrieval skorları; güncel embedding fiyatları (ikincil kaynaklar çelişkili, bu yüzden yazılmadı).
- PG19'da Türkçe casing/locale davranışı; `pg_textsearch` Türkçe kalitesi; managed/VPS imajlarında pgvector 1.0 bulunabilirliği.
