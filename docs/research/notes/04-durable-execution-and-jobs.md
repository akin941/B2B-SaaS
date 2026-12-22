# 04 — Durable Execution ve Background Jobs (Phase 0 araştırma notu)

- Tarih: 2026-12-22. Tüm sürüm/lisans bilgileri bu tarihte birincil kaynaktan okundu.
- Kapsam: job queue, durable execution, reliability patterns. Agent framework, workflow builder, memory, authorization bu notun dışında.
- Durum: tüm mimari kararlar **Proposed**. Hiçbir araç kurulmadı, hiçbir kod çalıştırılmadı; yalnız doküman ve kaynak okundu. "VERIFIED" = birincil kaynakta yazıyor; **davranışın test edildiği anlamına gelmez**.
- Etiketler: `[VERIFIED]` / `[UNVERIFIED]` / `[ÖNERİ]` (bu araştırma ajanının mühendislik yargısı, kaynaklı olgu değil).

## 0. Kaynak kısaltmaları (okunan commit'ler)

| Kısaltma | Repo / commit (tarih) |
|---|---|
| `PGB:` | https://github.com/timgit/pg-boss @ 6d6e49e (2026-12-21) |
| `TRG:` | https://github.com/triggerdotdev/trigger.dev @ 33ff850 (2026-12-16) |
| `GW:` | https://github.com/graphile/worker @ 14b3146 (2026-12-18) |
| `DBOS:` | https://github.com/dbos-inc/dbos-transact-ts @ 3784f49 (2026-12-17) |

Sürüm tarihleri: `https://registry.npmjs.org/<paket>`.

---

## 1. pg-boss

**Sürüm / lisans / aktivite**
- `pg-boss` 12.43.0 (2026-12-17), MIT. Node >= 22.12, PostgreSQL >= 13. [VERIFIED] (npm registry; `PGB:README.md`, `PGB:LICENSE`)
- Çok aktif: son 12 ayda ~1200 commit; bunların ~870'i tek kişiden (Tim Jones). Yani **bus factor riski** var. [VERIFIED] (git log, `--since=2025-12-22`)
- Release temposu yüksek (13–17 Aralık arasında 12.42.0 → 12.43.0). Sürüm pinlenmeli, her yükseltmede schema migration kontrol edilmeli. [VERIFIED] (https://github.com/timgit/pg-boss/releases ; `PGB:docs/install.md`)
- **Sürpriz:** artık ücretli ve closed-source bir **pg-boss Pro** (console: alerts, roles, audit log, batch ops; subscription) var. Core ve temel dashboard (`packages/dashboard`, `packages/proxy`) MIT. Bizim ihtiyacımız core; Pro'ya bağımlılık kurulmamalı. [VERIFIED] (`PGB:docs/pro/license.md`, `PGB:docs/dashboard.md`, `PGB:packages/dashboard/LICENSE`)

**Mimari**
- Claim `FOR UPDATE ... SKIP LOCKED` ile; polling tabanlı, opsiyonel `LISTEN/NOTIFY` hızlandırıcı. [VERIFIED] (`PGB:docs/api/workers.md`, `PGB:src/plans.ts`)
- Job tablosu `PARTITION BY LIST (name)`; varsayılan olarak tüm queue'lar ortak tabloda, `partition: true` ile queue'ya özel tablo. ~100 partition'a kadar ayar gerekmez; ~1000'de `deleteQueue()` gibi tüm tabloları okuyan sorgular lock table sınırına takılır. **Tenant başına queue açılmamalı**; doküman da "tek queue + `groupConcurrency`" diyor. [VERIFIED] (`PGB:docs/api/queues.md`)

**Özellikler** (hepsi [VERIFIED], `PGB:docs/api/{jobs,queues,workers,scheduling}.md`)
- Cron (5/6 alan) ve RRULE schedule, timezone, `(name, key)` ile aynı queue'da çok schedule; kaçırılan çalışmalar için `missed: 'skip' | 'once'` (varsayılan `skip`).
- Retry limit/delay, exponential backoff + jitter, `retryDelayMax`; dead-letter queue ve `redrive()`.
- Queue policy: `standard, short, singleton, stately, exclusive, key_strict_fifo`; throttle/debounce (`singletonSeconds`, `singletonNextSlot`); priority; delayed jobs; pause/resume.
- Concurrency: `localConcurrency`, `localGroupConcurrency` (process içi), `groupConcurrency` (DB üzerinden global, tier'lı) ve round-robin benzeri fairness.
- `flow()` ile job dependency (DAG), pub/sub.
- `heartbeatSeconds` (varsayılan **kapalı**), `expireInSeconds` (varsayılan **15 dk**, max 14 gün), `job.signal` (AbortSignal).
- `transactional` worker: handler'ın DB yazıları + job completion tek transaction. `send(..., { db: tx })` ile iş verisiyle aynı transaction'da enqueue (outbox için ideal).

**Dikkat edilecek davranışlar**
- Teslimat **at-least-once**; handler idempotent olmalı. "Ölü görünen" ama yaşayan worker aynı işi paralel koşturabilir. [VERIFIED] (`PGB:docs/introduction.md`, `docs/api/queues.md`)
- Ölü worker tespiti = `heartbeatSeconds` + monitor interval (varsayılan 60 sn). Heartbeat açılmazsa 2 saatlik bir job çökünce 2 saat fark edilmez. [VERIFIED] (`docs/api/queues.md` "Heartbeat vs expiration")
- `cancel()` çalışan handler'ı anında durdurmaz: signal, heartbeat açık queue'da bir sonraki heartbeat'te abort olur; signal'i dinlemeyen handler devam eder. [VERIFIED] (`docs/api/workers.md`)
- `groupConcurrency` queue bazlıdır (queue'lar arası tenant limiti vermez); yarışta limit kısa süre aşılıp geri verilir; `fetch({db})` kendi transaction'ında kullanılırsa garanti zayıflar. [VERIFIED] (`docs/api/workers.md`)
- Tamamlanan job'lar retention sonunda silinir: job tablosu **audit trail değildir**. [VERIFIED] (`docs/introduction.md`, `docs/api/queues.md`)

**Connection pooler (PgBouncer / Supavisor transaction mode)**
- `LISTEN/NOTIFY` transaction/statement mode'da **çalışmaz**; pg-boss warning verip polling'e düşer (job kaybı yok, gecikme artar). [VERIFIED] (`docs/api/workers.md`, `docs/api/events.md`)
- Dashboard'un `SET statement_timeout` ayarı transaction pooler'da diğer client'lara sızar; `PGBOSS_DASHBOARD_QUERY_TIMEOUT=0` + role-level timeout. [VERIFIED] (`docs/dashboard.md` "Connection poolers")
- Core claim/complete yolunun (SKIP LOCKED, `pg_advisory_xact_lock`, `SET LOCAL`) transaction mode ile uyumlu olması beklenir; bunu açıkça garanti eden bir ifade bulamadım. [UNVERIFIED] → PoC maddesi. [ÖNERİ] V1'de worker'lar DB'ye **doğrudan/session mode** bağlansın.

**Throughput ve bloat**
- pg-boss için güncel, bağımsız bir benchmark bulamadım. Dokümandaki genel rakamlar (PostgreSQL queue 7–30k jobs/s; >50k sürekli yükte başka çözüm) eski üçüncü taraf benchmark'lara dayanıyor. [UNVERIFIED] (`PGB:docs/database-backends.md`)
- Btree index, gördüğü en büyük backlog boyutunda kalır; pg-boss bloat tespiti + `REINDEX CONCURRENTLY` yapar. Uzun transaction / okunmayan replication slot vacuum horizon'u sabitler; `monitorVacuum` bunu uyarır. [VERIFIED] (`docs/api/constructor.md`)
- Uzun LLM çağrısını `transactional` worker içinde yapmak **yasaklanmalı** (açık transaction tüm DB'de vacuum'u tutar). [VERIFIED davranış] (`docs/api/workers.md`)
- Genel mekanizma: https://planetscale.com/blog/keeping-a-postgres-queue-healthy [UNVERIFIED, yalnız arama özeti]

**Vermedikleri:** step memoization / journal, replay, saga/compensation, "insan onayını günlerce bekle" primitive'i, queue'lar arası tenant concurrency, bütçe/maliyet limiti, LLM stream iptali, kalıcı audit. [VERIFIED: dokümanda böyle bir API yok; `docs/api/*`]

**Verdict: ADOPT** (plain jobs, scheduling, agent run'ların "uyandırma" taşıyıcısı olarak). Koşul: kendi `JobQueue` interface'imizin arkasında, versiyon pinli.

---

## 2. Trigger.dev

- Güncel major **v4**; `@trigger.dev/sdk` 4.9.10 (2026-12-18). Repo Apache-2.0, npm SDK MIT. v3 EOL. [VERIFIED] (npm; `TRG:LICENSE`; `TRG:docs/self-hosting/overview.mdx`)
- Self-host resmi olarak dokümante (Docker Compose ve Helm), version-tagged release'ler var; ancak performans garantisi yok, yalnız son release hattı patch'lenir. [VERIFIED] (`TRG:docs/self-hosting/overview.mdx`, `docker.mdx`)
- Compose servisleri: `webapp`, `postgres`, `redis`, `clickhouse` (>= 25.8), `registry`, `minio` (`bitnamilegacy/minio:latest`), `s2` (+`s2-init`); worker tarafında `supervisor`, `docker-proxy`; task'lar ayrı container olarak koşar. [VERIFIED] (`TRG:hosting/docker/{webapp,worker}/docker-compose.yml`)
- Minimum: webapp 3+ vCPU / 6+ GB, worker 4+ vCPU / 8+ GB (**toplam ~7 vCPU / 14 GB**, biz daha yokken). [VERIFIED] (`TRG:docs/self-hosting/docker.mdx`)
- **Self-host'ta checkpoint YOK** (ayrıca warm start ve auto-scaling yok). [VERIFIED] (`overview.mdx` tablosu, `docker.mdx` "No checkpoint support")
- Checkpoint-resume modeli (Cloud): CRIU ile process snapshot; `wait` >= 60 sn veya child task beklerken. Step journal **değildir**: retry'da `run()` baştan çalışır; idempotency key yalnız task *tetiklemeyi* dedupe eder, `run()` içindeki side effect'i korumaz. [VERIFIED] (`TRG:docs/how-it-works.mdx`, `docs/idempotency.mdx` "Side effects inside run()")
- Concurrency/queue güçlü: `concurrency: { perKey, total }`, `concurrencyKey` ile tenant limiti, paylaşılan named limit, priority. [VERIFIED] (`TRG:docs/concurrency.mdx`, `queues.mdx`)
- **Self-host tek trust domain**; RBAC plugin open-source dağıtımda yok. [VERIFIED] (`TRG:docs/self-hosting/security.mdx`)
- Webapp varsayılan olarak telemetry yollar (`TRIGGER_TELEMETRY_DISABLED` ile kapanır). [VERIFIED] (`docker.mdx`)
- Lisans bayrakları (bundled dependency): MinIO **AGPL-3.0** [VERIFIED] (https://raw.githubusercontent.com/minio/minio/master/LICENSE ; `bitnamilegacy` image'ın içeriği ayrıca incelenmedi). Compose `redis:7` kullanıyor; Redis 7.4 **RSALv2/SSPL**, 8+ RSALv2/SSPL/**AGPL** [VERIFIED] (https://redis.io/legal/licenses/).
- Cloud fiyatı: Free $0 (20 concurrent), Hobby $10 (50), Pro $50 (200+, +50 için $10/ay); compute saniyelik (small-1x $0.0000338/s) + run başına $0.000025. [VERIFIED] (https://trigger.dev/pricing)

**On-prem müşteri kurulumuna uygunluk:** zayıf. 9+ servis, image registry, task deploy pipeline, ayrı ClickHouse; "minimal operational complexity" ve "tek Compose stack + Postgres tek zorunlu datastore" ilkeleriyle çelişiyor. [ÖNERİ]

**Verdict: ARCHITECTURAL REFERENCE** (runtime dependency olarak önerilmiyor). `concurrencyKey/perKey+total`, run/attempt modeli, waitpoint ve dashboard UX'i tasarım için örnek alınmalı.

---

## 3. Alternatifler

### 3.1 Notlar

**Graphile Worker** — 0.18.1 (2026-12-02), MIT, Node >= 22.18. Sade, hızlı, `LISTEN/NOTIFY` (varsayılan açık) + polling; `job_key`, crontab + backfill. At-least-once. Çöken worker'ın job'ları **en az 4 saat** kilitli kalır; otomatik crashed-worker recovery ücretli, source-available **Worker Pro**'da ($100/ay standart; dağıtımı/yayını yasak). Transaction pooler'da notification kaybolur. [VERIFIED] (`GW:LICENSE.md`, `GW:website/docs/{error-handling,faq,connection-string,cron}.md`, https://worker.graphile.org/docs/pro). Recovery'nin Pro'da olması ve dağıtım yasağı on-prem için bayrak.

**BullMQ** — 6.9.0 (2026-12-19), MIT. **Sürpriz:** 6.0.0'dan (2026-07-30) beri Redis yerine opsiyonel **PostgreSQL backend** var (PG >= 13); doküman Redis'i hâlâ "default and most battle-tested" diye tanımlıyor. Per-group (tenant) concurrency/rate limit **BullMQ Pro** (ücretli) özelliği. [VERIFIED] (`taskforcesh/bullmq` @ 2026-12-22: `docs/gitbook/guide/postgresql.md`, `CHANGELOG.md`, `docs/gitbook/SUMMARY.md`; https://github.com/taskforcesh/bullmq). Postgres backend 5 aylık → olgunluk [UNVERIFIED].

**Temporal** — Server MIT (tag v1.33.0), TS SDK `@temporalio/client` 1.28.0 MIT. Küçük kurulumda 4 servis tek process'te çalışabilir, Postgres hem state hem visibility için yeterli; ayrıca UI, schema migration ve shard sayısı kararı gerekir. TS workflow'ları deterministic sandbox'ta (Webpack bundle) koşar; `Date/Math.random` değiştirilir; side effect yalnız Activity'de; kod değişikliğinde replay uyumu (versioning) yönetilmeli. [VERIFIED] (https://github.com/temporalio/temporal ; https://docs.temporal.io/self-hosted-guide/small-deployment (arama özeti) ; https://docs.temporal.io/develop/typescript/workflows/basics). En olgun seçenek; V1 için operasyonel yük fazla [ÖNERİ].

**Inngest** — Server/CLI **SSPL** (3 yıl sonra Apache-2.0 — DOSP); SDK `inngest` 4.28.1 Apache-2.0; `inngest-cli` 1.59.0. Self-host tek binary (SQLite + in-memory Redis varsayılan; Postgres/Redis opsiyonel); eski satırları otomatik silmez. [VERIFIED] (`inngest/inngest/LICENSE.md`; https://www.inngest.com/docs/self-hosting). **SSPL bayrağı**: SaaS + on-prem dağıtımda hukuk onayı olmadan kullanılmamalı.

**DBOS Transact (TS)** — `@dbos-inc/dbos-sdk` 5.9.0 (2026-12-18), MIT, Node >= 20. Sunucu yok, **library + Postgres**. Journal: `dbos.operation_outputs (workflow_uuid, function_id, output, error)`. Step'ler "at least once denenir, tamamlanınca tekrar koşmaz"; DB transaction step'leri "exactly once". Workflow fonksiyonu deterministic olmalı. Step retry varsayılan kapalı. Durable timeout, cancel (sonraki step başında; step içinde `cancelSignal`), workflow ID = idempotency key, partitioned queue (tenant başına concurrency + rate limit), priority, dedup, schedule, `listWorkflows`/`forkWorkflow`. [VERIFIED] (`DBOS:LICENSE`, `DBOS:src/sysdb_migrations/internal/migrations.ts`, https://docs.dbos.dev/typescript/tutorials/{workflow,step,queue}-tutorial)
- Recovery Conductor'sız: tek server açılışta kendi `PENDING` workflow'larını toplar; çok server'da ölen executor için recovery'yi **biz** tetikleriz; yaşayan executor'ı recover etmek step'leri çift koşturur. Recovery aynı application version'ı ister. [VERIFIED] (https://docs.dbos.dev/production/workflow-recovery)
- UI/otomatik recovery = **Conductor, proprietary**; production lisansı ayrı sözleşme, açılışta `cloud.dbos.dev`'e license check yapar, erişemezse kapanır. **Air-gapped / kapalı ağ on-prem için uygun değil.** [VERIFIED] (https://docs.dbos.dev/conductor/self-hosting/hosting-conductor)
- Default `LISTEN/NOTIFY` açık ve prepared statement kullanıyor; transaction pooler ile davranış PoC'de test edilmeli. [VERIFIED kod] (`DBOS:src/config.ts`, `src/system_database.ts`) / uyumluluk [UNVERIFIED]

**Hatchet** — MIT, Go engine + TS SDK 1.52.0, server tag v0.126.1. Postgres zorunlu, RabbitMQ opsiyonel. `hatchet-lite` tek container + Postgres ama doküman bunu "development and low-volume" diye tanımlıyor. Concurrency çok güçlü (CEL key, group round robin, tenant scoped, dinamik limit). [VERIFIED] (https://github.com/hatchet-dev/hatchet ; https://docs.hatchet.run/self-hosting/hatchet-lite ; https://docs.hatchet.run/v1/concurrency). Ayrı bir control plane + UI + auth işletmek demek.

**Restate** — Server **BSL 1.1** (yalnız "Public Restate Platform Service" yasak; her sürüm 4 yıl sonra Apache-2.0); TS SDK 1.19.1 MIT. Rust tek binary, kendi embedded storage'ı; journaled execution; HA consensus. [VERIFIED] (`restatedev/restate/LICENSE`; https://docs.restate.dev/foundations/key-concepts). **BSL bayrağı** (bizim kullanım biçimi izinli görünüyor, hukuk teyidi gerekir [UNVERIFIED]); Postgres dışında ikinci state store.

**Vercel Workflow SDK ("use workflow")** — `workflow` 5.13.2, `@workflow/world-postgres` 5.9.0, Apache-2.0. Self-host Postgres world Graphile Worker üstünde. README bunu **"reference implementation"** olarak tanımlıyor: authentication yok, production için fork/uyarlama öneriliyor; transaction pooler'da run'lar bitmeyebilir; deploy pinning şart (yoksa replay divergence). Compiler transform (build entegrasyonu) gerekir. [VERIFIED] (`vercel/workflow/packages/world-postgres/README.md`; https://workflow-sdk.dev/worlds/postgres-production)

**Diğer Postgres-native library'ler**
- **Absurd** (`absurd-sdk` 0.5.1, Apache-2.0): tek `.sql` dosyası + ince SDK; step checkpoint, events, sleep, cancel, claim token fencing. Pre-1.0. İyi **tasarım referansı**. [VERIFIED] (https://github.com/earendil-works/absurd ; `docs/concepts.md`)
- **OpenWorkflow** (0.12.0, Apache-2.0): TS, Postgres, step.run, dashboard. Pre-1.0. [VERIFIED] (https://github.com/openworkflowdev/openworkflow ; npm)
- **pgflow** (0.18.0, Apache-2.0, pre-1.0) [VERIFIED npm]; Supabase odaklı olduğu bilgisi bugün teyit edilmedi [UNVERIFIED].
- **pg-workflows** (pg-boss üstünde) — yalnız arama sonucunda görüldü, incelenmedi [UNVERIFIED] (https://github.com/SokratisVidros/pg-workflows).

### 3.2 Karşılaştırma tablosu

Satırlardaki olgular yukarıdaki kaynaklardan; "On-prem" ve "TS ergonomi" sütunları [ÖNERİ].

| Araç | Lisans (server/lib) | İşletilecek bileşen (app + PG dışında) | Model | TS ergonomi | Tenant fairness / key | Schedule | Cancel | UI | On-prem |
|---|---|---|---|---|---|---|---|---|---|
| pg-boss | MIT (Pro console ücretli) | yok | queue | sade | `groupConcurrency` (queue bazlı) | cron+RRULE | state + AbortSignal | MIT dashboard | çok iyi |
| Graphile Worker | MIT (Pro: proprietary) | yok | queue | sade | named queue (serial); tenant limiti sınırlı [UNVERIFIED] | crontab | sınırlı [UNVERIFIED] | yerleşik UI yok [UNVERIFIED] | iyi (4 saat lock) |
| BullMQ | MIT (groups: Pro) | Redis (veya yeni PG backend) | queue + flows | iyi | yalnız Pro | var | var [UNVERIFIED detay] | ayrı araçlar [UNVERIFIED] | orta |
| Trigger.dev v4 | Apache-2.0 | 8+ servis (ClickHouse, Redis, registry, MinIO...) | task run + CRIU (Cloud) | çok iyi | çok güçlü | var | var | zengin | zayıf |
| Temporal | MIT | Temporal service + UI | event-sourced replay | öğrenme eğrisi, determinism | task queue fairness [UNVERIFIED] | Schedules | güçlü | var | orta-zayıf |
| Inngest | **SSPL** (SDK Apache) | 1 binary (+Redis/PG) | step journal | çok iyi | concurrency key [UNVERIFIED bugün] | cron | var [UNVERIFIED] | var | lisans engeli |
| DBOS Transact | MIT (Conductor proprietary) | yok | step journal (library) | iyi (determinism kuralı) | partitioned queue, rate limit | var | step sınırında + signal | OSS'ta UI yok sayılır; Conductor ücretli + phone-home | iyi (Conductor'sız) |
| Hatchet | MIT | engine (+opsiyonel RabbitMQ) | durable tasks | iyi | çok güçlü (CEL, round robin) | var | var | var | orta |
| Restate | **BSL 1.1** (SDK MIT) | Restate server | journal | iyi | virtual object key [UNVERIFIED detay] | delayed calls [UNVERIFIED] | var [UNVERIFIED] | var [UNVERIFIED] | orta |
| Workflow SDK + PG world | Apache-2.0 | yok (compiler transform) | replay journal | çok iyi | yerleşik bölüm yok | [UNVERIFIED] | UI'dan | self-host web UI | zayıf-orta (auth yok, reference) |
| Absurd / OpenWorkflow | Apache-2.0 | yok | step checkpoint | iyi | sınırlı/yeni [UNVERIFIED] | var | var | Habitat / dashboard | iyi ama pre-1.0 |

---

## 4. Araçtan bağımsız tasarlanacak reliability patterns

**4.1 Transactional outbox.** Business event, iş verisiyle aynı transaction'da yazılır; relay sonradan yayınlar. Relay aynı mesajı iki kez yayınlayabilir → consumer idempotent (inbox/processed table). [VERIFIED] https://microservices.io/patterns/data/transactional-outbox.html. pg-boss'ta `send(..., { db: tx })` outbox+enqueue'yu birleştirir; yine de [ÖNERİ] ayrı `domain_event` tablosu tutulsun (audit, replay, birden çok subscriber, queue'dan bağımsızlık).

**4.2 Idempotency key.** Caller'ın ürettiği kalıcı ID; key kaydı ile mutation atomik; aynı key + farklı parametre = hata; anlamca aynı cevap döner. [VERIFIED] https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/ . Stripe: key'ler en az 24 saat sonra silinebilir; v1'de 500 cevabı da cache'lenir. [VERIFIED] https://docs.stripe.com/api/idempotent_requests → resume penceresi sağlayıcının key retention'ını aşarsa "tekrar gönder" güvenli **değildir**. [ÖNERİ] key = `tenant_id:run_id:step_seq:tool_name` (attempt numarası **dahil edilmez**, LLM'in ürettiği tool_call id'ye tek başına güvenilmez).

**4.3 Step journal / memoization.** [ÖNERİ] Tablolar: `agent_run(id, tenant_id, status, version, lease_owner, lease_token, lease_until, budget, deadline)`, `agent_step(run_id, seq, kind: llm|tool|wait, input_hash, output, status, usage)` + `UNIQUE(run_id, seq)`, `tool_effect(idempotency_key UNIQUE, status: intent|succeeded|failed|unknown, external_ref, request_hash)`.
- LLM response tool çalıştırılmadan **önce** commit edilir; resume LLM'i tekrar çağırmaz, journal'dan okur (aksi halde model farklı karar verebilir).
- Tool: (1) `intent` commit, (2) external call, (3) sonuç commit. Aynı model DBOS/Absurd'da "step tamamlanınca tekrar koşmaz, tamamlanmadan önce tekrar koşabilir" olarak görülür (bkz. 3.1).

**4.4 Exactly-once yanılsaması.** DB içi etkilerde transaction ile elde edilebilir; dış dünyada edilemez. Gerçek hedef: **at-least-once execution + idempotent effect = effectively-once**, ve bunun mümkün olmadığı yerde dürüst `unknown` durumu. [ÖNERİ; dayanak: 4.1, 4.2 kaynakları]

**4.5 "Side effect oldu, ack kayboldu".** Timeout, etkinin olmadığını kanıtlamaz. [VERIFIED] (AWS "timeouts, retries and backoff with jitter": https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter). [ÖNERİ] Tool registry her tool'u sınıflar:
1. `provider_idempotent` (idempotency key destekli) → aynı key ile retry;
2. `queryable` (business reference ile sorgulanabilir: PO numarası, Message-ID) → önce sorgula, yoksa gönder;
3. `unsafe` (klasik SMTP, idempotency'siz POST) → **otomatik retry yok**; `unknown` işaretle, insana sor.
Purchase order gibi kritik aksiyonlarda 3. sınıfta insan onayı zorunlu.

**4.6 Retry classification.** Transient (network, 429, 5xx, timeout) → capped exponential backoff + jitter, `Retry-After`'a uy; permanent (4xx validation, auth, policy, budget) → retry yok; `unknown` → 4.5. Retry tek katmanda yapılır; SDK retry × queue retry × agent loop çarpımı engellenir. [VERIFIED ilke] (aynı AWS yazısı; üç retry x beş katman = 243x)

**4.7 Poison message / DLQ.** Deneme sayısı claim anında artırılır (worker'ı çökerten job da sayılsın); limit aşılınca DLQ + alert; redrive açık bir operatör aksiyonudur ve idempotency key'leri korur. pg-boss DLQ + `redrive()` sağlar. [VERIFIED özellik] (`PGB:docs/api/queues.md`, `jobs.md`)

**4.8 Cancellation, timeout, LLM stream.** Cancel = DB'de `cancel_requested`; step sınırlarında ve heartbeat'te kontrol + `AbortSignal` ile HTTP stream kapatma. Ayrı timeout'lar: stream idle, tek çağrı, tool, run toplam deadline. Side effect'li tool ortasında iptal edilirse sonuç `unknown` olabilir. Yarım stream'de `tool_use`/thinking blokları kısmen kurtarılamaz; [ÖNERİ] yarım response journal'a "completed" yazılmaz, step baştan çağrılır. [VERIFIED kurtarma sınırı] https://platform.claude.com/docs/en/build-with-claude/streaming . İptal edilen stream'in faturalanması için resmi kaynak bulamadım [UNVERIFIED] → budget muhasebesinde iptal edilen çağrı için tahmini usage rezerve edilsin.

**4.9 Heartbeat / lease / fencing.** Lease tek başına güvenli değil: duraklayan worker süresi dolduktan sonra yazabilir; artan **fencing token** storage tarafında kontrol edilmeli. [VERIFIED] https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html . [ÖNERİ] her journal yazımı `WHERE lease_token = $current`. Dış sistem token'ı kontrol etmediği için fencing external side effect'i engellemez; orada 4.2/4.5 gerekir.

**4.10 Per-tenant concurrency ve budget.** [ÖNERİ] Queue'nun `groupConcurrency`'si yalnız fairness içindir; sert limitler Postgres'te: tenant/agent başına slot satırı veya atomik koşullu `UPDATE`; LLM çağrısından önce **reserve**, sonra gerçek usage ile **settle**; limit aşımında run `paused_budget` (fail değil). Ayrıca global provider rate limit. Bekleyen (onay/timer) run slot tutmaz.

**4.11 Audit ve tetikleyiciler.** Audit kayıtları append-only ve queue retention'ından bağımsız. Inbound email/webhook: `(source, message_id)` unique ile dedupe, hemen persist edip 2xx dön. Record-change/threshold: outbox event'i; threshold için "edge-triggered" durum saklanır (aynı koşul tekrar tekrar run açmasın). Agent'ın kendi yazdığı kayıttan kendini tetiklemesine karşı causation-depth limiti. [ÖNERİ]

---

## 5. Öneri (Proposed)

### 5.1 V1
**pg-boss (plain jobs + scheduling + wake-up) + kendi agent step journal'ımız (Postgres)**, `AgentRunExecutor` interface'i arkasında.

Gerekçe [ÖNERİ]:
- Agent loop'un akışını kod değil LLM belirler; run doğal olarak **persisted state machine**'dir (mesaj geçmişi + step'ler DB'de). Deterministic replay gerekmez; günlerce süren onay beklemesinde process/job açık kalmaz; on-prem'de sürüm yükseltirken yarım run'lar "eski kod sürümü" istemez (DBOS ve Workflow SDK'da bu kısıt var, bkz. 3.1).
- Audit, budget, approval, tool idempotency tablolarını **hangi aracı seçersek seçelim kendimiz yazacağız**; hiçbiri dış side effect için exactly-once vermiyor.
- Ek servis, ek lisans, ek datastore yok.

Dürüst bedeli: lease, fencing, cancel, timer, stuck-run sweeper yazıyoruz; yani küçük bir workflow engine. Kapsam bilinçli olarak dar tutulmalı: **tek lineer agent loop**, DAG/saga yok.

Ciddi alternatif: **DBOS Transact** day one (MIT, library). Kazandırdığı: journal, recovery, timeout, cancel, partitioned queue hazır (ve belki pg-boss'a gerek kalmaz). Riskleri: determinism + version pinning, UI/otomatik failover ticari Conductor'da, tek vendor. Bu yüzden karar **PoC ile** verilmeli: aynı test paketi iki implementasyona (kendi journal'ımız+pg-boss vs DBOS) koşulsun. DBOS testleri eşit veya daha az kodla geçer ve upgrade senaryosu kabul edilebilirse onu seçmek meşrudur.

### 5.2 Upgrade path
Yeniden değerlendirme tetikleyicileri (biri yeterli): (a) agent run'larda dallanan/paralel adım, child workflow, saga ihtiyacı; (b) journal/lease kodunda tekrarlayan production hataları; (c) queue yükü Postgres'i OLTP ile birlikte zorluyor (ölç: claim latency, dead tuples) → önce ayrı queue DB, sonra broker; (d) çok node'lu HA ve ölçekte fairness. Adaylar sırayla: DBOS → Hatchet (control plane kabul edilirse) → Temporal. Inngest (SSPL) ve Restate (BSL) lisans onayı olmadan listeye alınmaz. Geçiş kolaylığı için: domain kodu queue API'sini doğrudan çağırmaz; tool'lar ve journal şeması araçtan bağımsızdır; uçuştaki run'lar eski executor'da bitirilir.

### 5.3 PoC kanıtları ve acceptance criteria

Ortam: Docker Compose; sahte LLM (deterministik, çağrı sayacı) ve sahte dış servis (her isteği append-only loglayan; idempotency'li, sorgulanabilir ve unsafe üç endpoint). Her test otomatik, **en az 50 tekrar**, rastgele kill noktalarıyla.

| # | Test | Kabul kriteri |
|---|---|---|
| T1 | Crash-during-tool-call: etkiden önce / etkiden sonra ack'ten önce / sonuç commit'inden sonra `kill -9` | Idempotent ve queryable tool'larda etki sayısı **tam 1**; unsafe tool'da <= 1 ve run `unknown/needs_review`; tamamlanmış LLM step için ek LLM çağrısı **0** |
| T2 | Tüm stack restart (`docker compose restart`, VPS reboot benzetimi), 100 eşzamanlı run | Tüm run'lar terminal duruma ulaşır veya görünür bekleme durumunda; kayıp 0; devralma <= 2 dk |
| T3 | Duplicate side effect: aynı webhook/event 2x; duraklatılmış (SIGSTOP) worker lease süresi dolunca devam | Tek run; eski worker'ın journal yazımı fencing ile reddedilir; duplicate etki 0 |
| T4 | Cancel: LLM stream ortasında, tool ortasında, beklemede | Yeni step başlamaz; stream <= heartbeat aralığı içinde kapanır; tool ortasında durum dürüstçe kaydedilir |
| T5 | Fairness/budget: 1 tenant 5.000 job, 2 tenant 5'er | Küçük tenant'ların bekleme p95 < 30 sn; tenant concurrency limiti hiç aşılmaz; budget aşımı en fazla tek çağrı rezervi kadar |
| T6 | Retry/DLQ: 429, 500, 400, worker'ı çökerten payload | Sınıflandırma doğru; poison job sınırlı denemede DLQ'da; redrive duplicate etki üretmez |
| T7 | Upgrade: run beklerken yeni sürüm deploy (step eklenmiş kod) | Run kayıpsız devam eder; eski worker tutma zorunluluğu belgelenir |
| T8 | DB bağlantı kopması ve PgBouncer transaction mode | Job kaybı 0; hangi özelliklerin düştüğü belgelenir |
| T9 | Audit | Her run için trigger → LLM → tool → sonuç zinciri yalnız DB'den yeniden kurulabilir (queue retention sonrası dahil) |
| T10 | 24 saat soak + bilinçli uzun transaction | Claim latency ve dead tuple sayısı stabil; horizon uyarısı görünür |

Zaman aşımı sayıları (30 sn, 2 dk) öneridir; ürün SLO'su ile netleştirilmeli.

### 5.4 Açık sorular
- On-prem müşterilerde **air-gapped** kurulum gerekecek mi? (DBOS Conductor ve benzeri phone-home lisansları eler.)
- V1'de tek VPS / tek worker process yeterli mi, HA ne zaman şart?
- Agent run başına hedef süre ve eşzamanlı run sayısı (kapasite planı için).
- Hangi ilk tool'lar "unsafe" sınıfında (email provider seçimi idempotency desteğini belirler).

## 6. Doğrulanmayanlar (özet)
pg-boss'un transaction pooler'da core yolunun tam uyumu; güncel throughput rakamları; DBOS'un transaction pooler davranışı; DBOS Conductor fiyatı; iptal edilen LLM stream faturalaması; tabloda `[UNVERIFIED]` işaretli özellik hücreleri; lisansların hukuki yorumu (hukukçu teyidi gerekir); hiçbir davranış çalıştırılarak test edilmedi.
