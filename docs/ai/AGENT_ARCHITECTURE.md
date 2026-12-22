# Agent Architecture — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

**Özet.** Ajan, versiyonlu konfigürasyon olarak tanımlanan ve kendi service identity'siyle ya da bir kullanıcı adına çalışan bir "dijital personel"dir. Yetkisi hiçbir zaman delege eden kullanıcıyı aşmaz. Ajanlar manuel, zamanlı veya olay tetiklidir; ne kadar otonom davranacakları model dışındaki risk kademeli politika motoruyla belirlenir. Yüksek riskli alanlardaki action'lar her zaman insan onayı ister. Güvenilmeyen içerik bir run'ı yapışkan biçimde "kirletir" ve yazma ile dış eylemleri onaya yükseltir. Model ↔ araç döngüsü, PoC-1 ile seçilen bir `AgentRuntime` bağdaştırıcısından gelir; kendi döngümüzü yazmayız ([RUNTIME_BOUNDARIES](RUNTIME_BOUNDARIES.md)). Uzun süren işler pg-boss üstünde, yalnız ajan çalışma durumunu tutan ince bir adım günlüğüyle dayanıklı yürür; bu genel amaçlı bir workflow motoru değildir. V1'de çoklu ajan orkestrasyonu yoktur.

İlgili: [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) · [RUNTIME_BOUNDARIES](RUNTIME_BOUNDARIES.md) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md) · [MEMORY_ARCHITECTURE](MEMORY_ARCHITECTURE.md)

---

## 1. Ajan tanım modeli (D-055, D-070)

Tanım **veridir**, kod değildir; industry pack'in parçası olabilir. Her değişiklik yeni bir sürümdür; run başladığı sürüme bağlı kalır.

| Alan | İçerik | Kural |
|---|---|---|
| name | Görünen ad | Tenant içinde benzersiz |
| role | Örn. eksik belge takip asistanı | Yetki vermez, açıklamadır |
| responsibilities | Yaptığı ve **yapmadığı** işler | Context'e girer; güvenlik sınırı değildir |
| model / provider | Görev sınıfı → route tercihi | Gateway capability ve veri politikasıyla doğrulanır |
| tools | Action/query allowlist'i | Açık liste; bilinmeyen araç yok |
| modules | Erişilebilen modüller | Devre dışı modül otomatik düşer |
| data scopes | own / team / department / organization | D-060; rol ataması organizasyon alt ağacına bağlanabilir; delegasyonda kesişim |
| communication identities | Hangi posta kutusu, bot, kanal | Ayrı connection kaydı (D-086) |
| memory access | Okunabilen ve yazılabilen scope'lar | Yazma varsayılan kapalı veya `proposed` |
| triggers | §3 | Her trigger ayrı etkinleştirilir |
| schedules | Cron, saat dilimi, kaçırılan koşum davranışı | Varsayılan: kaçırılanı atla |
| budget | Run, gün, ay; token ve para; alıcı/kayıt adedi | Aşımda `paused_budget` |
| concurrency | Eşzamanlı run, aynı kayıtta tekil run | |
| escalation rules | Koşul → kime, hangi kanal, süre | Cevapsız kalırsa ikinci hedef |

```ts
type AgentDefinition = {
  id: string; version: number; tenantId: string; name: string;
  role: string; responsibilities: string[];
  model: { task: "chat" | "extract" | "classify"; prefer?: string };
  tools: string[]; modules: string[];
  dataScope: ScopeSpec; identities: ConnectionRef[]; memory: MemoryAccess;
  triggers: TriggerSpec[]; budget: BudgetSpec; concurrency: number;
  autonomy: AutonomyPolicyRef; escalation: EscalationRule[];
};
```

İlk dikeyin (D-107) tipik ajanları, pack şablonu olarak (öneri):

| Ajan | İşi |
|---|---|
| Eksik belge takip ajanı | İstenmiş ama gelmemiş belge taleplerini kontrol eder, ilgili firmaya hatırlatma taslağı hazırlar |
| Son tarih ajanı | Yaklaşan ve geçen görevleri sorumlularına bildirir |
| Haftalık durum ajanı | Firma, proje ve dönem bazında kaynak gösteren özet çıkarır |

Yayın akışı: taslak → doğrulama (izin, araç, bütçe tutarlılığı) → dry-run/eval → onay → etkin. Ajan **kendi tanımını, izinlerini veya politikasını değiştiremez**.

---

## 2. Kimlik ve delegasyon (D-063)

İki aktör biçimi vardır:

| Biçim | Aktör | Etkin yetki | Örnek |
|---|---|---|---|
| Kullanıcı adına | `user + agent` | kullanıcı yetkisi ∩ ajan kapsamı ∩ connection scope | Sohbette görev atama |
| Otonom | `service identity` (ajan) | Ajana açıkça atanan izin ve veri kapsamı | Sabah eksik belge kontrolü |

Kurallar:

- Otonom ajanın izinleri onu oluşturandan miras **alınmaz**; açıkça atanır ve atayanın kendi yetkisini aşamaz (öneri).
- Yetki kontrolü, politika portumuzun arkasında sarmalanmış CASL ile ToolExecutor içinde yapılır; runtime'ın izin sistemi en fazla ikinci hattır (D-060).
- `tenant_id` ve aktör run başında sunucuda sabitlenir; model argümanında kimlik kabul edilmez.
- Her arka plan işi zarfında `tenant_id` + aktör zorunludur; yoksa iş reddedilir. Bağlamın göreve taşınmaması mevcut iç sistemde bir özelliği canlıda sessizce işlevsiz bıraktı (N12 §3.4).
- Delegasyon yetkisi her adımda **yeniden değerlendirilir**; kullanıcı pasifleşirse veya yetkisi daralırsa bekleyen run durur.
- Delegated posta kutusu içeriği yalnız sahibinin bağlamında okunur; tenant geneli index'e akmaz ([N09](../research/notes/09-integration-hub-and-marketing-repos.md) §7).
- Audit her satırda `initiatedBy` (kullanıcı/trigger), `actingAs` (ajan), `approvedBy` ayrımını taşır.

---

## 3. Trigger'lar (D-011)

| Trigger | Kaynak | Dedupe anahtarı | Not |
|---|---|---|---|
| Manual | UI, sohbet, API | İstek idempotency key | Kullanıcı adına |
| Schedule | pg-boss schedule | `agentId + planlanan zaman` | |
| Business event | pg-boss publish/subscribe | `eventId + triggerId` | |
| Inbound email | Connector | `connectionId + messageId` | İçerik taint'li |
| Webhook | Connector veya genel uç | `source + deliveryId` | Önce imza, inbox'a yaz, sonra 2xx |
| Record change | Domain event | `eventId` | Alan filtresi |
| Threshold | Domain event veya periyodik sorgu | Kural + kayıt + durum | **Edge-triggered**; koşul sürdükçe yeniden açmaz |
| Workflow event | Workflow motoru | `workflowRun + node` | |

```mermaid
flowchart LR
  TX["Domain transaction"] --> OB["pg-boss publish, aynı transaction"]
  EM["Email, webhook"] --> IN["inbox tablosu"]
  CR["Schedule"] --> MX["Trigger matcher"]
  OB --> MX
  IN --> MX
  MX -->|"tekil anahtar"| RUN["agent_run"]
  RUN --> QU["pg-boss wake-up"]
  QU --> EX["AgentRunExecutor"]
```

- Olay, iş verisiyle aynı transaction'da pg-boss'un transaction bağdaştırıcısıyla yazılır; ayrı bir outbox bileşeni kurulmaz (D-011).
- Teslim at-least-once'tır. Bizde kalan olay zarfı ve tüketicide yineleme korumasıdır ([N04](../research/notes/04-durable-execution-and-jobs.md) §4.1).
- Kalıcı iz audit tablosudur; queue kayıtları audit sayılmaz.
- **Döngü koruması:** her olay `causationId` ve derinlik taşır; ajanın kendi yazdığı kayıttan kendini tetiklemesi derinlik limitine takılır.
- Toplu olaylar (ör. içe aktarma) birleştirilir (coalescing); trigger başına hız limiti vardır (öneri).

---

## 4. Risk kademeli otonomi (D-053)

### 4.1 Kademeler

| Kademe | Davranış | Örnek |
|---|---|---|
| L0 Taslak | Yalnız okur, taslak ve öneri üretir | Eksik belge hatırlatma taslağı |
| L1 Inline onay | `ProposedAction`; onay işin yapıldığı ekranda | Görevleri uzmana atama |
| L2 Geri alınabilir otomasyon | Otomatik yürütür, geri alma ve bildirim vardır | Belge etiketleme, takip görevi açma |
| L3 Bütçeli otonom | Tanımlı limit içinde dış etkili işler de otomatik | Tenant'ın açıkça gevşettiği standart belge hatırlatmasını limit içinde gönderme |

İki kavram ayrıdır: action sınıfı (READ / SEARCH / WRITE / DESTRUCTIVE) manifest'te ilan edilen **sabit** özelliktir; otonomi kademesi **tenant politikasıdır** ve gereken onayı sınıf, geri alınabilirlik, dış etki, tutar ve taint'ten hesaplar (D-053). Connector üzerinden dış sisteme yazma varsayılan olarak onaylıdır; tenant yalnız belirli action'lar için gevşetebilir. Yüksek riskli alandaki action'lar L2 veya L3'e alınamaz; en fazla L1'dir.

Karar girdileri: action'ın `effect`, `egress`, `reversible`, `idempotency`, `highRiskArea` beyanı ([AI_ARCHITECTURE](AI_ARCHITECTURE.md) §4.1) · tutar/adet · alıcının güven durumu · run'ın taint durumu · ajan bütçesi · tenant politikası · geçmiş geri alma/red oranı (öneri).

```ts
type Decision =
  | { outcome: "auto"; reason: string; notify: boolean }
  | { outcome: "approval"; approverRule: string; reason: string }
  | { outcome: "deny"; reason: string };
function decide(a: ActionSpec, ctx: RunContext, p: TenantPolicy): Decision;
// kural: sonuç = en kısıtlayıcı(platform limiti, tenant politikası, ajan tanımı)
```

Model bu fonksiyonun ne girdisini değiştirebilir ne sonucunu. Yüksek riskli alanda `auto` sonucu üretilemez.

### 4.2 Değişmez platform limitleri ve tenant politikası

| Platform limiti (tenant değiştiremez) | Tenant iş politikası (ayarlanabilir) |
|---|---|
| Aktör yetkisi ve tenant sınırı aşılamaz | Tutar, adet, günlük limitler |
| İzin, rol, kullanıcı, ajan tanımı AI ile değiştirilemez | Hangi action hangi kademede |
| Kalıcı silme / purge otonom olamaz | Kim onaylar, görev ayrılığı |
| Kirlenmiş run'da dış eylem ve yazma otomatik yürümez | Onay süresi ve yükseltme hedefi |
| Idempotency'siz, sorgulanamaz dış etkide otomatik retry yok | Güvenilen alıcı ve domain listesi |
| Yüksek riskli alanda (kişilerin finansı, geçimi, istihdamı, hukuki hakları gibi) nitelikli insan onayı ve AI kullanımının açıklanması (D-053) | Connector dış yazmasında belirli action'lar için onayı gevşetme; çalışma saatleri |
| Her run ve action audit'lidir; kill switch kapatılamaz | Bütçe |

Kanal kuralları ayrıca connector politikasından gelir: ör. LinkedIn'de API verisiyle AI yanıtı yasak, TikTok'ta her gönderide kullanıcı onayı, WhatsApp'ta insana devir yolu zorunlu ([N10](../research/notes/10-platform-api-access-constraints.md)). Bunlar tenant ayarıyla gevşetilemez.

Güvenlik ayarı, sürüm bayrağı ve tenant entitlement'ı ayrı kavramlardır (D-103).

---

## 5. Taint takibi (D-091)

- Her içerik parçası `provenance { source, connectionId, trust }` taşır.
- Güvenilmeyen: e-posta, yüklenen/gelen belge, web, MCP sonucu, webhook payload'u, dış kullanıcının yazdığı serbest metin alanı.
- Güvenilmeyen içerik context'e girince run `tainted` olur. **Yapışkandır:** çıktıya, özete, memory adayına, türetilmiş kayda ve alt işlere geçer; model temizleyemez.
- Taint etkisi: `write`, `destructive`, `external` action'lar onaya yükselir; bazıları tamamen kapanır (izin/kullanıcı değişikliği, silme, ödeme); kalıcı memory yazımı `proposed` kalır.
- Sink argümanları (alıcı, URL, IBAN) yalnız güvenilir kaynaktan (kullanıcı girdisi, ana veri, allowlist) gelirse temiz sayılır; aksi onay ekranında vurgulanır.
- Okuma-ağırlıklı izolasyon (öneri): güvenilmeyen belgeyi tool'suz bir extraction çağrısı okur ve yalnız şemalı çıktı verir.
- Dayanak: untrusted input + hassas veri + dış iletişim üçlüsü aynı run'da insan onayı olmadan bulunmamalı ([N09](../research/notes/09-integration-hub-and-marketing-repos.md) §9).
- Risk: her şey taint'lenirse onay yorgunluğu oluşur. Ölçülür (onaysız tamamlanan görev oranı); temizleme yalnız **deterministik doğrulamayla** tanımlanan alanlarda düşünülür (ör. firma kaydıyla exact eşleşen VKN). Bu bir öneridir ve varsayılan kapalıdır.

---

## 6. Durable execution (D-054, D-030, PoC-8)

Kuyruk tek başına yetmez: pg-boss adım hafızası vermez, heartbeat varsayılan kapalıdır, job tablosu audit değildir ([N04](../research/notes/04-durable-execution-and-jobs.md) §1). Bunun üstüne yalnız ajan çalışmasının durumunu tutan ince bir katman yazılır (birkaç tablo, lease, fencing token, araç niyeti/sonucu, idempotency). Yeniden oynatma, sürümleme veya DAG içeren genel amaçlı bir workflow motoru **yazılmaz** (D-054, D-106).

### 6.1 `AgentRunExecutor`

```ts
interface AgentRunExecutor {
  enqueue(runId: string, opts?: { at?: Date }): Promise<void>;
  claim(runId: string, workerId: string): Promise<Lease | null>; // fencingToken
  heartbeat(lease: Lease): Promise<"ok" | "lost" | "cancel_requested">;
  journal(lease: Lease, step: StepRecord): Promise<void>;        // token kontrollü
  suspend(lease: Lease, wait: WaitSpec): Promise<void>;          // onay, timer, event
  signal(runId: string, s: ResumeSignal): Promise<void>;
  finish(lease: Lease, outcome: RunOutcome): Promise<void>;
}
```

- Temel: pg-boss (uyandırma, schedule) + ince adım günlüğü.
- DBOS Transact elendi: yönetim konsolu çevrimiçi lisans kontrolü istiyor ([BUILD_VS_ADOPT](../architecture/BUILD_VS_ADOPT.md) §6).
- PoC-1'de seçilen runtime kendi kalıcılığını getirirse günlük daha da incelir; doğruluk kaynağı yine bizim kayıtlarımızdır.
- Domain kodu queue veya executor API'sini doğrudan çağırmaz.

### 6.2 Günlük modeli (kavramsal)

| Kayıt | Alanlar (özet) | Kural |
|---|---|---|
| `agent_run` | tenant, actor, agentVersion, status, version, leaseOwner, leaseToken, leaseUntil, taint, budget, deadline, cancelRequested | Tek doğruluk kaynağı |
| `agent_step` | runId, seq, kind (llm/tool/wait), inputHash, output, status, usage | `UNIQUE(run_id, seq)` |
| `tool_effect` | idempotencyKey, status (intent/succeeded/failed/unknown), externalRef, requestHash | `UNIQUE(idempotency_key)` |

- Döngü süreç içindeyse LLM yanıtı tool çalışmadan **önce** commit edilir ve resume modeli yeniden çağırmaz. Harici runtime'da model çağrısı runtime içindedir; garanti araç intent/sonucu ve bizim kaydımızdan devam düzeyindedir (PoC-1 S12'de ölçülür).
- Tool: (1) intent commit, (2) çağrı, (3) sonuç commit.
- Idempotency key: `tenant:run:stepSeq:tool` (deneme numarası dahil değil; modelin tool call id'sine güvenilmez).
- Yarım stream "completed" yazılmaz; adım baştan çağrılır.
- LLM çağrısı açık DB transaction'ı içinde yapılmaz.

### 6.3 Run durumları

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: claim
  running --> waiting_approval
  running --> waiting_timer
  running --> waiting_event
  running --> paused_budget
  running --> paused_operator
  waiting_approval --> queued
  waiting_timer --> queued
  waiting_event --> queued
  paused_budget --> queued
  paused_operator --> queued
  running --> queued: lease süresi doldu
  running --> needs_review: sonuç bilinmiyor
  running --> succeeded
  running --> failed
  running --> cancelled
  failed --> dead_letter: deneme limiti
  needs_review --> queued: operatör kararı
```

Bekleyen run process, job veya concurrency slot'u tutmaz.

### 6.4 Lease, heartbeat, fencing

- Claim artan bir `fencing token` verir; her journal yazımı `lease_token = güncel` koşuluyla yapılır. Duraklayan eski worker'ın yazımı reddedilir.
- Heartbeat açık olur; aralık PoC ile belirlenir.
- Fencing dış sistemdeki etkiyi engellemez; orada idempotency gerekir.
- Sweeper süresi dolan lease'leri yeniden kuyruğa alır.

### 6.5 "Etki oldu, ack kayboldu"

```mermaid
sequenceDiagram
  participant E as Executor
  participant J as Journal
  participant X as Dış sistem
  E->>J: tool_effect intent
  E->>X: çağrı, idempotency key ile
  Note over E,X: worker çöker veya timeout
  E->>J: resume, intent var, sonuç yok
  alt provider_idempotent
    E->>X: aynı key ile tekrar
  else queryable
    E->>X: iş referansıyla sorgula, yoksa gönder
  else unsafe
    E->>J: unknown, run needs_review
  end
```

Her tool registry'de üç sınıftan birindedir. `unsafe` sınıfında (ör. klasik SMTP) otomatik retry yoktur. Sağlayıcının idempotency key saklama süresi resume penceresinden kısaysa sınıf `queryable` veya `unsafe` sayılır. Hedef "exactly-once" değil, at-least-once yürütme + idempotent etki ve gerektiğinde dürüst `unknown`'dur.

### 6.6 Retry, DLQ, timeout, iptal

| Hata sınıfı | Örnek | Davranış |
|---|---|---|
| transient | ağ, 429, 5xx, timeout | Capped exponential backoff + jitter, `Retry-After` |
| permanent | doğrulama, auth, politika, bütçe | Retry yok; nedeni kullanıcıya |
| unknown | yazma sonrası belirsizlik | §6.5 |
| poison | worker'ı çökerten payload | Deneme claim anında sayılır; limitte dead-letter + alarm |

- Retry **tek katmanda** yapılır; SDK × queue × agent loop çarpımı engellenir.
- Dead-letter'dan yeniden sürme açık operatör eylemidir; idempotency anahtarları korunur.
- Ayrı timeout'lar: stream idle, tek model çağrısı, tool, run toplam deadline, onay süresi.
- İptal: DB'de `cancelRequested`; adım sınırında ve heartbeat'te kontrol; `AbortSignal` ile stream kapatma. Tool ortasında iptal sonucu `unknown` olabilir. İptal edilen çağrı için kullanım tahmini rezerve edilir [UNVERIFIED faturalama davranışı].

### 6.7 Crash ve VPS yeniden başlatma

- Tüm durum PostgreSQL'dedir; açılışta sweeper yarım run'ları devralır.
- Yeni sürüm bekleyen run'ı devam ettirebilmelidir: günlük şeması geriye uyumlu, ajan ve action sürümleri kayıtlı. Kaldırılan action'a denk gelen run `needs_review` olur.
- V1'de worker DB'ye doğrudan/session mode bağlanır; transaction pooler uyumu [UNVERIFIED].

### 6.8 PoC-8 kabul testleri (M3 kapısı)

PoC-8 bir karşılaştırma değil, ince günlük yaklaşımının doğrulamasıdır ([N04](../research/notes/04-durable-execution-and-jobs.md) §5.3); seçilen runtime kalıcılık getiriyorsa aynı testler ona da uygulanır. Sahte LLM ve sahte dış servis, her test en az 50 tekrar, rastgele kill noktaları.

| Test | Özet kabul |
|---|---|
| T1 tool sırasında crash | Idempotent/queryable etki tam 1; unsafe ≤ 1 ve `needs_review`; ek LLM çağrısı 0 |
| T2 tüm stack restart, 100 run | Kayıp 0; devralma ≤ 2 dk |
| T3 duplicate event, duraklatılmış worker | Tek run; eski token reddedilir |
| T4 iptal (stream, tool, bekleme) | Yeni adım yok |
| T5 fairness/bütçe | Küçük tenant p95 bekleme < 30 sn; limit aşılmaz |
| T6 retry/DLQ | Sınıflandırma doğru; redrive duplicate üretmez |
| T7 upgrade sırasında bekleyen run | Kayıpsız devam |
| T8 DB kopması, transaction pooler | İş kaybı 0; düşen özellikler belgelenir |
| T9 audit | Zincir yalnız DB'den kurulabilir |
| T10 24 saat soak | Claim latency ve dead tuple stabil |

Süre hedefleri öneridir. Testler geçilemezse D-054 yeniden açılır ve V1'de arka plan ajanları salt-okunur ve onaylı yazma ile sınırlanır. Dallı/paralel adım, child workflow veya saga ihtiyacı doğarsa kendi katmanımız büyütülmez; hazır bir motor (ör. Hatchet, Temporal) değerlendirilir.

---

## 7. Concurrency ve maliyet kontrolü

| Düzey | Mekanizma |
|---|---|
| Platform | Sağlayıcı bazında rate limit, global worker sayısı |
| Tenant | Atomik slot satırı veya koşullu `UPDATE`; adil sıralama |
| Ajan | `concurrency` alanı; aynı kayıtta tekil run |
| Run | Adım sayısı, deadline, token/para tavanı |
| Model çağrısı | Süreç içinde gateway'de reserve → settle; harici runtime'da harcama sınırlı `EndpointGrant` + mutabakat |

- pg-boss `groupConcurrency` yalnız **kuyruk bazlıdır**; kuyruklar arası tenant sınırı yoktur. Kuyruklar arası tenant adaleti ve sert limit bizim sorumluluğumuzdur ve PostgreSQL'de uygulanır (D-030) ([N04](../research/notes/04-durable-execution-and-jobs.md) §4.10).
- Tenant başına queue açılmaz.
- Bütçe aşımı `paused_budget`'tır, hata değil; limit artınca devam eder.
- Anomali durdurma (öneri): kısa sürede aşırı yazma, alıcı sayısı veya tekrar eden aynı çağrı run'ı durdurur.

---

## 8. Observability, pause/stop/kill ve audit

| Kontrol | Kapsam | Etki |
|---|---|---|
| Pause | Run veya ajan | Adım sınırında durur; devam edilebilir |
| Stop | Run | İptal; durum dürüstçe kaydedilir |
| Disable | Ajan | Yeni trigger kabul etmez; bekleyenler askıda |
| Kill switch (güvenli kip dahil) | Ajan, tool, connector, tenant, platform | ToolExecutor her araç, gateway her süreç içi model çağrısından önce okur; harici runtime'da süreç iptal edilir ve uç nokta izni geri alınır |

**Güvenli kip (D-109).** Tek komutla ve belirli alarmlarda kendiliğinden devreye girer: bütün ajanlar durur, yazma kapanır, okuma sürer. ToolExecutor yazma ve dış eylemleri reddeder, yeni run açılmaz, bekleyen onaylar yürütülmez; kullanıcı nedenini görür. Güvenli kipten çıkış yalnız owner'ın işlemidir; ajan veya otomasyon çıkaramaz. Hangi alarmların kipi tetiklediği açıktır.

- Her run için görünür: tetikleyen, aktör, sürüm, adımlar, tool argüman ve sonuç referansları (kimlikle), karar ve gerekçesi, onaylayan, taint, maliyet, sonuç.
- Kullanıcıya "ne yapıyor, neden bekliyor, neden durdu" neden koduyla gösterilir.
- Prompt, model yanıtı, belge ve memory içeriği log, trace ve audit'e kopyalanmaz; kimlikle referans verilir (D-065). İçerik run günlüğünde tenant verisi olarak aynı izolasyon ve yetkiyle durur.
- Audit append-only'dir ve queue retention'ından bağımsızdır. Trace (debug) ayrı ve kısa ömürlüdür ([AI_ARCHITECTURE](AI_ARCHITECTURE.md) §9).
- Metrikler: tamamlanma oranı, `needs_review` ve dead-letter sayısı, onay bekleme süresi, red/geri alma oranı, görev başına maliyet.

---

## 9. Çoklu ajan orkestrasyonu

V1'de çoklu ajan orkestrasyonu için ayrı port veya motor yoktur. Ajanlar birbiriyle yalnız iş kayıtları, domain event'leri ve kuyruğa yazılan işler üzerinden etkileşir (A bir talep kaydı açar, B'nin trigger'ı çalışır). Bu yol mevcut yetki, audit ve döngü korumasını kullanır.

**Bilinçli olarak V1'de yok:**

- Ajandan ajana serbest sohbet, swarm, supervisor/planner hiyerarşisi
- İş düzeyinde alt ajan hiyerarşisi ve paralel dallar (runtime'ın kendi alt ajan yeteneği bir bağdaştırıcı özelliğidir; V1 ona bağımlı olmaz, öneri)
- Paylaşılan scratchpad belleği
- DAG/saga motoru
- Üçüncü taraf ajanlarla agent-to-agent protokolü, AG-UI
- Ajanın kendi araç, prompt veya politika üretmesi
- Ajanın ürettiği kodun çalıştırılması (harici runtime'da yerleşik kod/kabuk araçları kapalıdır)

Sınırlı bir istisna adayı (M5 sonrası): salt-okur "alt görev" çağrısı (ör. belge özetleme); aynı run bütçesi ve taint'i ile.

Yeniden değerlendirme tetikleyicisi: eval'de tek ajan döngüsünün context veya uzmanlaşma nedeniyle ölçülür biçimde yetersiz kalması.

---

## 10. Agent Studio kapsamı (D-055)

Studio arayüzü M5'tir (D-055). Kilometre taşları [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) ile hizalıdır; Studio ayrıntıları öneridir.

| Aşama (yol haritası artımı) | Kapsam |
|---|---|
| M1: A5, A6 | PoC-1 ile seçilen `AgentRuntime` bağdaştırıcısıyla asistan (okuma, sonra `ProposedAction` ile yazma); ajan tanımı arayüzü yok |
| M2: B5 | Industry Pack v0 "profesyonel hizmetler": terminoloji etiketleri, roller, proje ve belge talebi şablonları; ajan tanım şeması taslağı (öneri) |
| M3: C1, C2 | Zamanlanmış ve olay tetiklemeli ajanlar, ince adım günlüğü, durdurma, iptal, bütçe; risk kademeleri ve taint |
| M3: C3 | E-posta kimlikleri; gelen e-posta tetiği ve hatırlatma gönderimi |
| M4 | Kullanım, bütçe ve plan görünümü (D-004); BYOK |
| M5 | Agent Studio arayüzü: form tabanlı tanım, sürüm diff'i, dry-run/eval, yayın onayı; ek tetikleyiciler; kısıtlı workflow builder |
| M5 sonrası | Geniş L3 kullanımı ve gelişmiş yükseltme kuralları (öneri) |

Agent Studio kod veya serbest script alanı sunmaz (D-003, D-070).

---

## Açık noktalar

- Güvenli kipi kendiliğinden tetikleyen alarmlar ve eşikleri (D-109).
- Yüksek riskli alan tanımına hangi iş action'ları girer (D-053, DECISION_REVIEW Ek B)? Netleşene kadar şüpheli action onaylı sayılır (öneri).
- Hangi `AgentRuntime` bağdaştırıcısı (veya iş türüne göre hangi ikisi) seçilecek (PoC-1, D-040)?
- V1 için tek worker process yeterli mi, HA ne zaman?
- Hangi ilk tool'lar `unsafe` sınıfında (e-posta sağlayıcısı seçimi belirler)?
- Eşzamanlı run hedefi ve run başına süre (kapasite planı).
- Onay cevapsız kalırsa varsayılan: süre dolumu mu yükseltme mi (öneri: yükselt, sonra `expired`; asla otomatik onay).
