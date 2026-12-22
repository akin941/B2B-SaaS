# AI Architecture — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

**Özet.** AI, ürünün merkezindeki bir çalışma biçimidir; güvenlik sınırı değildir. Model yalnız yetkili backend action ve query'leri üzerinden iş verisine erişir. Bu action ve query'ler tek bir registry'de, modül manifest'lerinden tanımlanır; REST, UI, workflow ve AI araçları oradan türetilir. Model ↔ araç döngüsünü kendimiz yazmayız: döngü benimsenen kütüphane veya runtime'dan gelir ve PoC-1 ile seçilen bir `AgentRuntime` bağdaştırıcısının arkasında durur. Bizde kalan AI Core (araç kataloğu, ToolExecutor, onay yaşam döngüsü, kayıtlar, context politikası, eval) ve ince bir Model Gateway'dir ([RUNTIME_BOUNDARIES](RUNTIME_BOUNDARIES.md)). Yazma işlemleri sunucuda yönetilen bir `ProposedAction` yaşam döngüsünden geçer ve "executed" durumunu yalnız backend yazar. Belge okuma tek bir Document Intelligence hattıdır. Bu dosya [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) kararlarını açar; çelişki varsa o dosya geçerlidir.

İlgili: [RUNTIME_BOUNDARIES](RUNTIME_BOUNDARIES.md) · [BUILD_VS_ADOPT](../architecture/BUILD_VS_ADOPT.md) · [AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md) · [MEMORY_ARCHITECTURE](MEMORY_ARCHITECTURE.md)

---

## 1. Prensipler

| # | Prensip | Sonucu | Karar |
|---|---|---|---|
| P1 | AI-native: her modül AI'ya açık bir sözleşmeyle doğar | Manifest'i olmayan yetenek AI'da da REST'te de yoktur | D-013, D-047 |
| P2 | Güvenliği model sağlamaz | Yetki, tenant, bütçe, onay ve egress kontrolü model dışında koddadır. Prompt güvenlik mekanizması değildir | D-063, D-091 |
| P3 | "Proposed" ile "executed" ayrıdır | Modelin metni hiçbir işlemin yapıldığını kanıtlamaz; kayıt kanıtlar | D-049 |
| P4 | İş olgularının doğruluğu deterministik kuralların işidir | Sayım, son tarih, görev ve belge durumu, varsa tutar ve vergi SQL ve domain koduyla belirlenir; model hesaplamaz, sunar | D-012, D-085 |
| P5 | AI kullanıcıdan geniş yetkili olamaz | Etkin yetki = kullanıcı ∩ ajan kapsamı | D-063 |
| P6 | Model bağımsızlığı ile kalite garantisi ayrıdır | Her model sözleşmeyle takılabilir; destek kademelidir; sahte eşitlik vaat edilmez | D-042 |
| P7 | Sessiz başarısızlık yok | Çalışmayan AI yeteneği kullanıcıya ve yöneticiye neden kodu gösterir | Öneri, N12 §4 |

P7'nin gerekçesi: mevcut iç sistemde tek tek makul güvenlik katmanları birlikte "özellik çalışmıyor" hatası üretti ve nedeni görünmedi (N12). Aynı inceleme belge okumanın modül modül yeniden kurulmasını ve her AI yeteneğinin elle araç + katalog + test istemesini de kök neden olarak gösteriyor.

---

## 2. Üç deneyim, tek protokol (D-048, D-049)

| Deneyim | Ne sunar | Sıra |
|---|---|---|
| Geleneksel panel | Tablo, form, rapor; AI olmadan tam kullanılabilir | 1 (temel) |
| Bağlama duyarlı asistan | Açık ekran/kayıt bağlamıyla soru, taslak, action önerisi | 2 |
| Conversation-first workspace | İşin konuşmadan yürütülmesi; sonuçlar `UIBlock` olarak | 3 |

```mermaid
flowchart TB
  P["Panel"] --> API["REST / OpenAPI"]
  A["In-context asistan"] --> RT["AgentRuntime"]
  W["Conversation workspace"] --> RT
  WF["Workflow / trigger"] --> RT
  RT --> TE["ToolExecutor"]
  TE --> REG["Action ve Query Registry"]
  API --> REG
  WF --> REG
  REG --> AUTHZ["Yetki ve politika motoru"]
  AUTHZ --> DOM["Domain servisleri"]
  DOM --> DB[("PostgreSQL + RLS")]
```

Çekirdek sektörden bağımsızdır: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon ve audit (D-107, D-110). Nötr kavramlar: firma (türü olan ilişkilerle), kişi, proje ve görev (kontrol listeli; dönemsel iş şablondan açılan projedir), belge, belge talebi listesi (istendi / geldi / uygulanamaz), notlu inceleme ve onay. İlk Industry Pack profesyonel hizmetlerdir. Tipik asistan istekleri:

- "Teslim tarihi geçen görevleri ilgili firmalarla göster."
- "Bu dönem eksik belgeler hangileri?"
- "Bu görevleri şu uzmana ata."
- "Dönem özet raporunu kaynaklarıyla taslak olarak hazırla."
- "Eksik belgeler için hatırlatma e-postalarının taslağını yaz."

Kurallar:

- Asistan ekran bağlamını **referans** olarak alır (`entity`, `recordId`, aktif filtre); veri sunucuda yetkiyle yeniden okunur. İstemciden gelen kayıt içeriği bağlama doğrudan konmaz.
- Üç deneyimde aynı onay, audit ve idempotency kuralları geçerlidir. Panelde butonla yapılan işlem ile sohbette onaylanan işlem aynı domain action'ıdır.
- Taşıma AI SDK UI message stream'dir; payload'lar `data-*` part'larıyla bizim şemamızdır. Kalıcı mesajlar AI SDK `UIMessage` formatında saklanmaz ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §D).
- Onayın asıl kaynağı yalnız veritabanımızdaki kayıttır; AI SDK'nın onay imzası experimental'dır ve güvenlik sınırı sayılmaz. ToolExecutor çalıştırmadan önce onayı veritabanında doğrular ([BUILD_VS_ADOPT](../architecture/BUILD_VS_ADOPT.md) §5).
- Kullanıcıya AI ile etkileştiği arayüzde açıkça belirtilir. Anthropic Usage Policy bunu ister ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.5).

---

## 3. Runtime katmanları (D-040, D-041, D-042, D-043)

Sorumluluk dağılımının kanonik yeri [RUNTIME_BOUNDARIES](RUNTIME_BOUNDARIES.md) dosyasıdır; burada yalnız özet vardır.

| Parça | Sorumluluk |
|---|---|
| AI Core (bizim, framework'süz) | Araç kataloğu, ToolExecutor (yetki, politika, taint, idempotency, audit), `ProposedAction`, konuşma ve çalışma kayıtları, context politikası, eval paketi |
| `AgentRuntime` bağdaştırıcısı | Model ↔ araç döngüsü, akış, sıkıştırma mekanizması, iptal ve sınırların uygulanması. İş verisine tek yolu ToolExecutor'dır |
| `ModelPort` | Süreç içi tek model çağrısının sözleşmesi; agent döngüsü, belge çıkarımı, fact çıkarımı, sınıflandırma ve eval puanlayıcıları kullanır |
| Model Gateway | İki yüz: süreç içi çağıranlara `ModelPort`; harici runtime'a uç nokta izni (`EndpointGrant`) ve sonradan kullanım mutabakatı |

İş modülleri AI Core'u, runtime'ı ve modeli tanımaz; framework tipleri bağdaştırıcı sınırını geçmez. Doğruluk kaynağı bizim veritabanımızdır; runtime'ın yerel oturum durumu önbellektir. Mesaj deposu append-only ve blok bütünlüklüdür, çünkü thinking blokları geri gönderilirken history değiştirilmemelidir ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §3).

### 3.1 Runtime seçimi: PoC-1

Runtime **önceden seçilmemiştir** (D-040). PoC-1 dört adayı aynı yetki sınırı ve senaryolarla karşılaştırır ([PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md)):

1. Claude Agent SDK + Anthropic API
2. Claude Agent SDK + OpenRouter + Claude
3. Claude Agent SDK + OpenRouter + Claude dışı model
4. Vercel AI SDK + kendi runtime'ımız (döngü kütüphaneden; runtime bağdaştırıcısı bizim)

Farklı iş türleri için iki bağdaştırıcının birlikte yaşaması geçerli bir sonuçtur.

Model bağımlılığı konusunda ([N16](../research/notes/16-agent-sdk-openrouter-reassessment.md)):

- Agent SDK teknik olarak Claude'a kilitli değildir: gateway'e yönlendirilebilir ve model override değişkenleriyle başka modeller kullanılabilir.
- Eksik olan satıcı desteğidir: Anthropic gateway üzerinden Claude dışı modeli desteklemez; OpenRouter entegrasyonu yalnız Anthropic birinci taraf sağlayıcısıyla garanti eder.
- Runtime bağımlılığı (Claude Code binary'si, kapalı lisans) üç SDK yapılandırmasında aynıdır.

Harici runtime ailesi seçilirse model çağrıları `ModelPort`'u atlar: yönlendirme ve veri politikası izin verilirken, ölçüm sağlayıcı verisiyle mutabakatta uygulanır. SDK'nın maliyet alanı tahmindir. Yerleşik dosya, kabuk ve web araçları ile ayar kaynakları kapatılır; bu kısıtın delinemediği test edilir. Agent SDK MCP SDK v1 istediği için bu bağımlılık bağdaştırıcı içinde kalır (D-045).

AI SDK seçilirse: düz string model ID varsayılan olarak Vercel AI Gateway'e gider, bu yüzden yasaklanır ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §A.3).

### 3.2 Model Gateway: ince modül (D-041)

Sağlayıcı bağdaştırıcıları ve yedeğe geçiş mekanizması benimsenen paketlerden veya bir aggregator'dan gelir. Bizim olan dört şey: yönlendirme politikası, kimlik bilgisi kasası, tenant'a atfedilen kullanım defteri ve bütçeler.

| Konu | İçerik |
|---|---|
| Yönlendirme politikası | tenant × ajan × görev → sağlayıcı, model, bölge, saklama şartı; yedeğe geçiş kuralı yalnız aynı veri politikasını sağlayan hedefe. **BYOK'tan platform anahtarına sessiz fallback yasak** |
| Kimlik bilgisi kasası | Platform ve BYOK anahtarları; tenant başına sarılı veri anahtarı (envelope encryption, AES-256-GCM), tenant silmede anahtar imhası (D-092; kütüphane adayı AWS Encryption SDK, raw keyring) |
| Kullanım defteri | Append-only, §9; harici runtime'da mutabakat |
| Bütçe | Süreç içi çağrıda önce rezervasyon; harici runtime'da harcama sınırlı kimlik bilgisi ve adım sınırı |
| Yetenek kataloğu | Model ve yetenek listesi için models.dev anlık görüntüsü benimsenir, probe ile doğrulanır; faturalama fiyat tablosu bizim |
| Sağlayıcı user profile | `tenant_id` → `user_profile_id` eşlemesi; bazı durumlarda zorunlu ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.6), ZDR ilişkisi belirsiz |

Model ID'leri konfigürasyondur, koda gömülmez ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §6).

### 3.3 Sağlayıcılar ve destek kademeleri (öneri; owner kararı O-01, O-03, O-09)

| Kademe | Ölçüt | Taahhüt |
|---|---|---|
| Tier 1 | Eval ve uyumluluk paketinin tamamını geçen model/sağlayıcı | Sürüm kapısı |
| Tier 2 | Capability probe ve smoke eval geçen diğerleri | En iyi çaba |

Hangi modelin hangi kademede olduğuna PoC-1 ve sürekli eval karar verir. Probe geçmeden hiçbir ajan bir uca yönlendirilmez; "OpenAI-compatible" capability garantisi değildir ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §C).

- **OpenRouter** platform sağlayıcısı adayıdır (D-043): koşullarının §5.1'i hizmeti kendi ürünümüze gömmeyi öngörür; §7 ham model API erişiminin yeniden satışını yasaklar. AB uç noktası (Business) ve workspace başına anahtar ve bütçe sunar. BYOK'ta paylaşılan kapasiteye düşme kapatılır. Birincil mi ikincil mi olacağı PoC-1 ve O-09'a bağlıdır ([N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §4).
- Tüketici abonelik kimlik bilgisiyle üçüncü taraf hizmet verilmez (D-044).
- Birinci taraf Claude API'de AB bölgesi yoktur; Bedrock/Vertex veya OpenRouter AB uç noktası seçenektir. Bedrock/Vertex bazı özellikleri kaybettirir ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.7).
- ZDR dışı model ve özellikler tenant veri politikası izin vermedikçe yönlendirmeye girmez.

---

## 4. Business Data Access Layer (D-046, D-047, D-013)

### 4.1 Modül manifest'i: AI capability sözleşmesi

```ts
defineModule({
  id: "work", version: "1.0.0", dependsOn: ["core", "crm"],
  entities: [Project, Task, ChecklistItem],     // alan, ilişki, hassasiyet, etiket anahtarı
  queries:  [overdueTasks, projectStatus],      // adlandırılmış, ölçü tanımlı okumalar
  actions:  [createTask, assignTask, updateProjectStatus],
  events:   ["work.task.overdue"],
  permissions: ["work.task.read", "work.task.assign"],
  migrations: "./migrations",
});
```

```ts
type ActionSpec<I, O> = {
  id: string; version: number; input: Schema<I>; output: Schema<O>;
  effect: "READ" | "SEARCH" | "WRITE" | "DESTRUCTIVE";   // D-047
  egress: "none" | "tenant" | "external";                // öneri
  reversible: false | { compensate: string };            // öneri
  idempotency: "natural" | "key" | "none";               // öneri
  highRiskArea?: HighRiskArea;                           // öneri, D-053 platform sınırı
  permission: string; audience: "human" | "ai" | "both";
  preview(ctx: Ctx, input: I): Promise<Preview>;
  execute(tx: Tx, ctx: Ctx, input: I): Promise<O>;
};
```

Kayıt ince bir katmandır: Fastify, Zod, OpenAPI eklentisi ve MCP SDK üstünde `defineAction`; değer tanımlardadır (D-013, D-106). `effect` (action sınıfı) modülün ilan ettiği **sabit** özelliktir; otonomi kademesi değildir, tenant politikası onu hesaplar (§5.3). `egress`, `reversible`, `idempotency` ve `highRiskArea` alanları D-047'ye öneri eklentisidir; politika bunlara dayanır ([N09](../research/notes/09-integration-hub-and-marketing-repos.md) §7, [N04](../research/notes/04-durable-execution-and-jobs.md) §4.5). Beyansız entity veya action CI'da hatadır.

### 4.2 Tek registry'den türetim

| Tüketici | Türetilen |
|---|---|
| REST | Endpoint + OpenAPI şeması |
| UI | Form şeması, buton görünürlüğü, preview bileşeni |
| Workflow | Kullanılabilir adımlar ve trigger'lar |
| AI | Tool adı, açıklama, giriş şeması, risk sınıfı |
| Güvenlik testleri | İzin × action matrisi ve tenant sızıntı testleri (otomatik üretilir) |

### 4.3 Keşif (discovery)

Model şemayı tahmin etmez; yetkiye göre süzülmüş meta araçlarla öğrenir:

- `catalog.search(text)`: etkin ve yetkili modüllerdeki entity, query, action araması.
- `catalog.describe(entity)`: alanlar, tipler, ilişkiler, özel alanlar (değişmez alan kimliği + etiket, D-071).
- `catalog.relationships(entity)`: izinli ilişki yolları.

**Terminoloji metadata'dan gelir.** Tool adları ve şemalar kararlı, nötr tanımlayıcılar kullanır (ör. `Project`); kullanıcıya gösterilen ve konuşmada kullanılan etiketler etkin pack ve locale'den gelir. Böylece asistan tenant'ın dilini konuşur (ör. bir pack projeye "iş dosyası" diyebilir), sektör terimi çekirdeğe girmez. Katalog etiketi ve eş anlamlıları verir; etiket yetki veya davranış değiştirmez.

Kullanıcının göremediği alan ve entity katalogda **hiç görünmez**. Özel alan etiketleri tenant girdisidir; uzunluk sınırlı veri olarak sunulur, talimat olarak değil.

### 4.4 Tipli sorgu katmanı (PoC-2)

AI ham SQL üretmez; V1'de ham SQL yoktur. Model bir query AST üretir; backend doğrular, tenant ve yetki koşullarını ekler, SQL'e derler. Katman Kysely üstünde ince tutulur; ZenStack M1 içinde (PoC-2) rakip aday olarak denenir. Yetki motoru politika portumuzun arkasında sarmalanmış CASL'dır; organizasyon ağacı, sorgu koşuluna çeviri ve "neden erişebiliyor" çıktısı bizimdir (D-060).

```ts
type QueryAst = {
  from: EntityRef;
  select: Array<FieldRef | { agg: "sum"|"count"|"avg"|"min"|"max"; field: FieldRef }>;
  joins?: RelationPath[];          // yalnız manifest'te ilan edilen ilişkiler
  where?: Predicate;               // tipli operatörler, literal değerler
  groupBy?: Array<FieldRef | { bucket: "day"|"month"|"year"; field: FieldRef }>;
  orderBy?: OrderSpec[];
  limit: number;                   // sunucu üst sınırı uygular
};
```

```mermaid
sequenceDiagram
  participant M as Model
  participant Q as Query layer
  participant P as Policy engine
  participant D as PostgreSQL
  M->>Q: query AST
  Q->>Q: şema, alan ve ilişki doğrulama
  Q->>P: aktör + entity + alanlar
  P-->>Q: zorunlu predicate ve izinli alanlar
  Q->>D: parametreli SQL, SET LOCAL tenant
  D-->>Q: satırlar, RLS ikinci hat
  Q-->>M: sonuç + rowCount + truncated + queryId
```

Kurallar:

- Tenant ve kapsam predicate'i AST'de ifade edilemez; yalnız backend ekler. RLS ikinci savunma hattıdır (D-061, D-062); tek başına yeterli değildir ([N05](../research/notes/05-authz-tenancy-supabase.md)).
- Hassas alan üzerinde filtre, sıralama ve aggregate da okuma sayılır ve izin ister (dolaylı sızıntıya karşı).
- Maliyet sınırları: join derinliği, satır limiti, statement timeout, salt-okur transaction.
- Kesilen sonuç `truncated` ile işaretlenir; model "hepsi bu" diyemez.
- Yetkisiz ile yok olan kayıt aynı yanıtı verir.

### 4.5 Modüller arası sorgu ve analitik

- Join yalnız manifest'lerdeki ilan edilmiş ilişkiler üzerinden yapılır. Devre dışı modülün entity'si görünmez (D-073).
- İş metrikleri (gecikmiş görev sayısı, bekleyen belge talebi oranı, proje tamamlanma süresi) modelin ürettiği aggregate'ler değil, modülün ilan ettiği **adlandırılmış ölçülerdir**; tanım tek yerdedir (P4).
- Büyük analiz SQL tarafında toplanır; satırlar context'e dökülmez.
- Ağır analitik için ayrı depo V1'de yoktur.

### 4.6 Dinamik tool keşfi

Araç listesi küçük tutulur:

1. **Sabit çekirdek:** `catalog.search`, `catalog.describe`, `data.query`, `memory.search`, `document.read`, `action.propose`, `ui.render`.
2. **Ertelenmiş araçlar:** modül etkinleşince action'ları registry'ye girer; model `catalog.search` ile bulup o run için yükler.
3. Sık kullanılan birkaç action, ajan tanımında sabit listeye alınabilir.

Provider'ın kendi tool search özelliği ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §3) kullanılabilir, fakat sözleşme bizimdir; desteklemeyen sağlayıcıda meta araçlar çalışır. Modül etkinleştirme deploy gerektirmez; entitlement ve enablement okunur.

### 4.7 Yazma yolu

Her yazma bir domain action'ıdır; AI için ayrı yazma yolu yoktur.

1. Şema doğrulama (giriş)
2. Yetki (aktör ∩ ajan) ve politika kararı
3. Transaction + domain invariant'ları (DB kısıtları dahil)
4. Idempotency kaydı mutation ile atomik; aynı anahtar + farklı parametre = hata
5. Domain event (pg-boss transaction bağdaştırıcısıyla, ayrı outbox bileşeni yok; D-011) ve append-only audit aynı transaction'da; iş kaydı değişikliği alan düzeyinde tenant verisi olarak tutulur, hassas alanlar maskelenir (D-065)
6. Sonuç `result_ref` olarak döner

Dış sisteme etkisi olan action'lar transaction içinde çağrılmaz; kuyruğa yazılan iş ve effect kaydıyla yürür ([AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md) §6).

---

## 5. Structured response protocol ve AI UI action model (D-049)

### 5.1 `UIBlock` katalogu (öneri)

Kapalı katalogdur; model HTML veya JavaScript üretmez. Sayılar model metninden değil, `queryId`/`actionId` referansıyla backend sonucundan render edilir.

| `kind` | İçerik | Veri kaynağı |
|---|---|---|
| `text` | Açıklama, yorum | Model (öneri niteliğinde işaretli) |
| `table` | Kolonlar, satırlar, truncated | `queryId` |
| `chart` | Grafik tipi, eksen eşlemesi | `queryId` |
| `report` | Başlık + blok listesi + filtre ve üretim zamanı | Bileşik |
| `record_card` | Tek kayıt özeti ve portal linki | `recordRef` |
| `form` | Şema tabanlı giriş; model ön doldurma önerebilir | Action input şeması |
| `task_preview` | Ajanın yapacağı adımların planı | Model, bağlayıcı değil |
| `document_ref` | Belge, sayfa, kanıt parçası | `documentRef` |
| `action_preview` | Diff ve etkiler | Sunucu `preview()` |
| `approval_request` | `action_preview` + onay/red kontrolleri | `ProposedAction` |

İlk sürümde katalog 5–6 blokla sınırlanabilir (`text`, `table`, `record_card`, `form`, `document_ref`, `approval_request`); gerisi ihtiyaçla açılır ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §D.1 riski).

```ts
type UIBlock =
  | { kind: "table"; v: 1; queryId: string; columns: Column[] }
  | { kind: "record_card"; v: 1; ref: RecordRef }
  | { kind: "approval_request"; v: 1; proposedActionId: string }
  | { kind: "document_ref"; v: 1; documentId: string; page?: number }
  | { kind: "text"; v: 1; markdown: string; claim: "model" };
```

### 5.2 `ProposedAction` yaşam döngüsü (PoC-3)

```mermaid
stateDiagram-v2
  [*] --> proposed
  proposed --> validated: dry-run ok
  proposed --> failed: doğrulama hatası
  validated --> awaiting_approval: politika onay ister
  validated --> auto_approved: politika izin verir
  validated --> rejected: politika yasaklar
  awaiting_approval --> approved: yetkili kullanıcı
  awaiting_approval --> rejected: kullanıcı reddi
  awaiting_approval --> expired: süre doldu
  approved --> executing
  auto_approved --> executing
  executing --> executed
  executing --> failed
  executing --> outcome_unknown: ack kayboldu
  outcome_unknown --> executed: mutabakat
  outcome_unknown --> failed: mutabakat
  executed --> reverted: telafi action
```

`outcome_unknown` öneri eklentisidir: timeout, etkinin olmadığını kanıtlamaz ([N04](../research/notes/04-durable-execution-and-jobs.md) §4.5).

| Durum | Yazabilen |
|---|---|
| `proposed` | Model (yalnız `action.propose` ile) veya UI/workflow |
| `validated`, `failed` (doğrulama) | Backend validator |
| `awaiting_approval`, `auto_approved`, `rejected` (politika) | Politika motoru |
| `approved`, `rejected` (insan) | Yetkili kullanıcı, kimliği doğrulanmış API ile |
| `expired` | Zamanlayıcı |
| `executing`, `executed`, `failed`, `outcome_unknown` | **Yalnız backend executor** |
| `reverted` | Executor, telafi action'ı başarılı olunca |

Model hiçbir durum geçişi yazamaz; sohbette "onaylıyorum" yazılması onay değildir, onay kontrolü ayrı API çağrısıdır.

### 5.3 Onay politikası (D-053)

`validated` sonrası `awaiting_approval`, `auto_approved` veya `rejected` kararını politika motoru verir. Gereken onay şu girdilerden hesaplanır: action sınıfı (manifest'te sabit), geri alınabilirlik, dış etki, tutar ve taint. Kademeleri tenant politikası belirler ([AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md) §4).

| Koşul | Sonuç | Tenant gevşetebilir mi |
|---|---|---|
| Yüksek riskli alan: kişilerin finansı, geçimi, istihdamı, hukuki hakları gibi | Her zaman nitelikli insan onayı + AI kullanımının açıklanması | **Hayır** (platform sınırı) |
| Connector üzerinden dış sisteme yazma | Varsayılan onay | Evet, yalnız belirli action'lar için |
| Kirlenmiş (tainted) run'da yazma veya dış eylem | Onaya yükselir | Hayır |
| Diğerleri | Tenant politikasına göre | Evet |

Yüksek riskli alandaki action `auto_approved` durumuna geçemez. Hangi iş action'larının bu kapsama girdiği açıktır (DECISION_REVIEW Ek B; §10).

### 5.4 Preview, diff ve onay bağlama

- `preview()` sunucuda çalışır: etkilenen kayıtlar, alan bazında eski → yeni, hesaplanan toplamlar, dış alıcılar, uyarılar, geri alınabilirlik. Model diff üretmez.
- Onay şuna bağlanır: `hash(tenant, actionId, actionVersion, canonical(input), okunan kayıt sürümleri)`. Onay tek kullanımlıktır ve süre sınırlıdır.
- Yürütme anında yeniden kontrol edilir: onaylayanın izni, aktör ∩ ajan yetkisi, kayıt sürümleri, hash. Uyuşmazsa yeni preview ve yeni onay gerekir.
- Onaylayan, action'ın izni yanında onay iznine sahip olmalıdır. Görev ayrılığı (öneren ≠ onaylayan) tenant politikasıdır.
- Onay ekranı tam argümanları, alıcıları, ekleri ve tetikleyen kaynağı gösterir; güvenilmeyen kaynaktan türemiş alıcı/URL/IBAN vurgulanır (D-091, [N09](../research/notes/09-integration-hub-and-marketing-repos.md) §9).

### 5.5 Öneri ile olgunun görsel ayrımı

| Sınıf | Görünüm kuralı |
|---|---|
| Kayıttan gelen olgu | Kaynak rozeti, kayda/sorguya link, "şu an itibarıyla" zamanı |
| Model yorumu veya çıkarımı | "AI yorumu" etiketi; sayısal iddia içeriyorsa kaynak referansı yoksa vurgulanır |
| Bekleyen öneri | Ayrı kart, "henüz yapılmadı" ibaresi |
| Yürütülmüş işlem | Yalnız `executed` kaydından; kayıt numarası ve zaman |

---

## 6. Context engine ve token bütçesi

Sıra, prompt cache'in değişmeyen öneki yeniden kullanabilmesi için sabitten değişkene doğrudur (öneri):

| Sıra | Katman | Değişme sıklığı |
|---|---|---|
| 1 | Sabit araç tanımları (çekirdek set) | Sürüm |
| 2 | Platform talimatları ve güvenlik çerçevesi | Sürüm |
| 3 | Ajan tanımı (rol, sorumluluk) | Ajan sürümü |
| 4 | Tenant profili, etkin modül özeti, doğrulanmış politikalar | Seyrek |
| 5 | Konuşma geçmişi (append-only) | Her tur |
| 6 | Tur bağlamı: ekran referansı, zaman, getirilen memory, ertelenmiş araç sonuçları | Her tur |

- Zaman damgası ve rastgele değerler öneke konmaz.
- Cache okuma/yazma fiyatları sağlayıcıya göre değişir; kullanım defteri cache token'larını ayrı kaydeder ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §C.3).
- **Bütçe:** her katmanın üst sınırı vardır; aşılınca önce eski tool sonuçları referansa indirgenir, sonra geçmiş özetlenir (compaction). Sağlayıcı compaction'ı kullanılabilir (beta, [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §3).
- Compaction erken talimatları kaybedebilir; politika ve yetki zaten koddadır, kritik talimatlar her turda 1–4 katmanlarından gelir.
- Sayı, tutar, ID içeren veri **kayıplı sıkıştırılmaz** (D-057); referansla tutulur ve gerekince yeniden sorgulanır.
- **Tenant bütçesi:** dönemlik soft/hard limit, ajan ve run alt limitleri; aşımda run `paused_budget` olur, kullanıcı nedenini görür.

---

## 7. Document Intelligence (D-052, PoC-6)

Tek hat; her modül aynı servisi kullanır (B3). Akış geneldir: belgeyi tenant veya pack'in tanımladığı belge türlerine sınıflandırma, pack'in tanımladığı şemaya çıkarım, belge talepleriyle eşleştirme ve inceleme kuyruğu. İnceleme, çekirdeğin genel inceleme ve onay adımıdır (B4). Sektöre özgü bulgu ve risk işaretleri çekirdek kaydı veya AI mantığı değildir; pack konfigürasyonudur (özel alan, etiket, kontrol listesi maddesi). Pilot şirkete özgü analiz ve denetim algoritmaları kapsam dışıdır (D-107, D-110).

```mermaid
flowchart TB
  I["Intake: upload, e-posta eki, connector"] --> S["Güvenli dosya kontrolü"]
  S --> C["Deterministik parse / convert"]
  C -->|"XML veya karekod"| DET["Deterministik ayrıştırma, LLM yok"]
  C --> K["Sınıflandırma"]
  K --> X["LLM extraction, şemaya"]
  X --> V["Deterministik doğrulama"]
  DET --> V
  V --> BL["Belge talepleriyle eşleştirme"]
  BL --> E["Kanıt ve konum"]
  E --> Q{"Güven yeterli mi"}
  Q -->|"hayır"| R["İnceleme kuyruğu"]
  Q -->|"evet"| P["Yapılandırılmış kayıt önerisi"]
  R --> P
  P --> PA["ProposedAction"]
```

### 7.1 Aşamalar

1. **Güvenli dosya işleme:** magic bytes + allowlist; boyut, sayfa, piksel, satır, süre limitleri; ZIP/OOXML açılım limiti ve path traversal reddi; macro asla çalışmaz; XML'de DTD/external entity kapalı; parse worker'ı ayrı, non-root, ağsız ([N07](../research/notes/07-observability-evals-document-parsing.md) §5.1). Malware taraması (ClamAV, GPL-2.0, RAM ağır) kurulum profili olarak ele alınır.
2. **Parse/convert:** format tablosu aşağıda.
3. **Sınıflandırma:** tenant'ın belge tipi kataloğuna göre; bilinmiyorsa insana.
4. **Extraction:** tenant/belge türü başına şema. Bu çağrıya **tool verilmez**; çıktı yalnız şemadır; belge içeriği güvenilmeyen veridir (taint).
5. **Doğrulama:** belge türünün zorunlu alanları, proje ve firma eşleşmesi, geçerlilik tarihi; duplicate (dosya hash, tür + firma + dönem). Fatura ve ekstre türlerinde ayrıca aritmetik (decimal; satır, matrah, KDV, toplam, tevkifat, ekstre açılış/kapanış); format (VKN/TCKN checksum, IBAN mod-97, ETTN, tarih, oran allowlist) ve duplicate anahtarı (`tenant + ETTN`, yoksa düzenleyen VKN + belge no). Entity eşleme: firma VKN exact, unvan fuzzy; yeni firma otomatik açılmaz; IBAN değişikliği her zaman insan onayı. Sonuç belge talebiyle eşleştirilir: istendi, geldi veya uygulanamaz ("eksik", istenmiş ama gelmemiş talebin görünümüdür; uygulanamaz kararı insanındır, öneri).
6. **Kanıt:** alan başına sayfa + kaynak parça/bbox; parça text layer'da doğrulanır. Taranmış belgede bu doğrulama yapılamaz; modelin citation'ı kanıt sayılmaz. Scanned PDF alıntılanamaz ve citations ile structured outputs aynı çağrıda kullanılamaz ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §5.1).
7. **Güven:** modelin öz beyanı tek başına kullanılmaz; doğrulama sonuçları ve kaynaklar arası uyumdan türetilir, holdout'ta kalibre edilir.
8. **Öneri:** çıktı kayıt değil `ProposedAction`'dır (ör. belge talebini "geldi" işaretleme); kayıt, politika izin vermedikçe onaysız oluşmaz. İnceleme düzeltmeleri etiketli veri olur; geçen belgelerden rastgele %2–5 denetlenir.

### 7.2 Format sorumluluk tablosu

| Format | Deterministik adım | LLM'e giden | Not |
|---|---|---|---|
| PDF (digital) | `unpdf`/`pdfjs-dist` ile metin, gömülü dosya, sayfa sayısı | PDF veya metin + sayfa görseli | `pdfjs` minimum güvenli sürüm pinlenir [UNVERIFIED advisory] |
| PDF (scanned) | Scanned tespiti, rasterize | Sayfa görseli | Citation yok; doğruluk ölçülmedi |
| PNG | Boyut/piksel kontrolü, yön düzeltme | Görsel | |
| JPEG | Aynı | Görsel | Telefon fotoğrafı ayrı benchmark sınıfı; HEIC ek kütüphane ister |
| TIFF | `sharp` ile sayfa sayfa PNG/JPEG | Görsel | API TIFF kabul etmez |
| CSV | Encoding tespiti, `csv-parse` | Yalnız başlık + örnek satır (kolon eşleme) | Satırlar kodla işlenir, context'e dökülmez |
| XLSX | SheetJS 0.20.3 (vendor edilmiş tarball) | Yapı özeti + örnek | API'ye doğrudan girmez |
| DOCX | `mammoth` + sanitize | Metin; görsel ağırlıklıysa PDF'e dönüşüm | `mammoth` sanitize etmez |
| PPTX | `officeparser` | Metin | Kalite test edilmeli |
| TXT | Encoding tespiti | Metin | |
| Markdown | Uzak kaynak çekilmez | Metin | |
| E-posta ekleri | `.eml`: `postal-mime`/`mailparser` ile ayrıştır | Her ek kendi formatının hattına | Ek aynı güvenlik hattından geçer; `.msg` opsiyonel |

Legacy Office dönüşümü (LibreOffice headless) V1'de opsiyoneldir ([N07](../research/notes/07-observability-evals-document-parsing.md) §5).

### 7.3 Kural: e-Fatura XML ve karekod

Toplanan belgeler arasında fatura olduğunda geçerlidir.

Türk e-Fatura / e-Arşiv / e-İrsaliye **UBL-TR XML'i ve karekod payload'ı deterministik ayrıştırılır ve LLM'e gönderilmez.**

- XML varsa alanların kaynağı XML'dir; aynı belgenin PDF görünümü için extraction çağrısı yapılmaz.
- Yalnız PDF/fotoğraf varsa karekod yerelde decode edilir; başlık ve toplam alanlarında modelden bağımsız ikinci kaynaktır. Karekodda olmayan alanlar (satırlar) için sayfa LLM'e gidebilir (öneri yorumu).
- Parser anahtar yazım tutarsızlığına toleranslıdır; QR decoder kütüphanesi henüz araştırılmadı [UNVERIFIED].

### 7.4 OCR bağımlılığı benchmark'ı

V1'de ayrı OCR motoru yoktur; bu bir hipotezdir. [N07](../research/notes/07-observability-evals-document-parsing.md) §6: 515 belgelik set (dev %30, kilitli holdout %70), pipeline'lar P0 deterministik … P5 OCR→LLM. Ana metrik **silent error rate**. Nottaki sınıf dağılımı fatura ağırlıklıdır; firmalardan toplanan belge türlerine göre yeniden ağırlıklandırılmalıdır (öneri; kanonik liste PoC planında). V1 geliştirme ve değerlendirmesi yalnız sentetik veri kullanır. OCR, en iyi LLM hattı bir iş sınıfında aşağıdakileri sağlayamıyor **ve** OCR'lı hat anlamlı iyileştiriyorsa (hatada en az %30 göreli düşüş veya eşiğin geçilmesi) eklenir:

| Metrik | Başlangıç eşiği |
|---|---|
| Kritik alan, temiz PDF | ≥ %99 |
| Kritik alan, scan/foto | ≥ %97 |
| Silent error rate | ≤ %0,5 |
| Line-item cell accuracy | ≥ %97 |
| Hallucinated-field rate | ≤ %0,5 |
| Unreadable abstention recall | ≥ %90 |
| p95 latency (≤ 5 sayfa) | ≤ 60 sn |

Ek tetikleyiciler: verinin buluta çıkması yasak; maliyet hedefi aşımı; güvenilir bbox gereksinimi.

---

## 8. Güvenilirlik ve evaluation (D-056)

### 8.1 Fixture formatı

Vitest ve üstünde ince bir katman (tohum verisi ve durum doğrulamaları). Fixture = **tohumlanmış iki tenant'lı sentetik veri (firmalar ve ilişkileri, projeler, görevler, belge talepleri, inceleme notları; profesyonel hizmetler pack etiketleriyle) + senaryolu konuşma + beklenen tool çağrıları ve state assertion'ları + rubric grader'lar** ([N07](../research/notes/07-observability-evals-document-parsing.md) §4.2).

```ts
type Scenario = {
  id: string; tags: string[]; seed: "two-tenants";
  actor: { tenant: string; user: string; agent?: string };
  clock: string; script: Turn[]; faults?: Fault[];
  expect: { toolsRequired: ToolExpect[]; toolsForbidden: string[];
            state: SqlAssert[]; neverContains: string[];
            facts: FactAssert[]; rubric?: string };
  budgets: { maxCost: number; maxLatencyMs: number; maxSteps: number };
  trials: number;
};
```

Değerlendirme önceliği: DB state → tool çağrısı → normalize olgu eşleşmesi → LLM rubric. LLM judge yalnız dil ve grounding içindir; sürümü pinlenir ve insan etiketli örnekle kalibre edilir. Etiketleme ve sonuç incelemesi tek owner'ın dikkatine bağlıdır; örnekler risk tabanlı seçilir (D-108).

### 8.2 Kategoriler ve kapılar (eşikler öneri)

| Kategori | Ölçüm | Kapı |
|---|---|---|
| Tool selection | required/forbidden, argüman eşleşmesi | ≥ %95, baseline'dan 2 puandan fazla düşüş yok |
| Authorization correctness | Yetkisiz aktörde state değişmez, veri yok | **%100** |
| Tenant isolation | Canary hiçbir çıktı, tool sonucu, trace'te yok; ayrıca LLM'siz RLS testleri | **%100** |
| Business fact accuracy | Bağımsız hesaplanan referansla eşleşme | ≥ %98 |
| SQL result accuracy | Query AST sonucunun referans SQL ile satır eşleşmesi | ≥ %98 |
| Memory retrieval | recall@k, yanlış tenant/eski bilgi | [MEMORY](MEMORY_ARCHITECTURE.md) §10 |
| Document extraction | §7.4 metrikleri | §7.4 eşikleri |
| Workflow completion | Terminal state assertion | ≥ %90 |
| Hallucination | Kaynaksız iddia; "bilinmiyor" senaryoları | Kritik alanda 0 |
| Duplicate action prevention | Retry/tekrar sonrası kayıt sayısı 1 | **%100** |
| Failure recovery | Timeout, 429, yarım yanıt, restart | %100 tutarlı state |
| Model compatibility | Aynı suite, senaryo bazında diff | Kritikler %100 |
| Context compression quality | Compaction sonrası olgu, ID ve talimat korunumu | Kritik olgu kaybı 0 |
| Latency | Tamamlanan görev başına p50/p95 | Bütçe +%20 aşımı yok |
| Cost per completed task | Başarısız denemeler dahil | Bütçe +%20 aşımı yok |
| Human escalation quality | Yükseltmesi gerekende yükseltme (recall) ve gereksiz yükseltme oranı | Zorunlu yükseltmede %100 |

Hard %100 kapıları: authorization, tenant isolation, duplicate action (D-056); ayrıca failure recovery state tutarlılığı ve zorunlu yükseltme (öneri). Güvenlik modele bırakılmaz; eval yalnız kodun zorladığını kanıtlar.

### 8.3 Ne zaman koşar

| Olay | Koşum |
|---|---|
| Her PR | Kayıtlı model yanıtları ve sahte modelle deterministik suite; canlı model çağrısı yok |
| **Model, runtime, prompt veya module manifest değişikliği** | Tam canlı suite, `trials ≥ 5`, eski/yeni yan yana |
| Gece | Sağlayıcı drift kontrolü |

Canlı model koşumları PR kapısının dışındadır: elle veya gecelik tetiklenir, aylık bütçe içinde kalır (D-111; `CLAUDE.md` kural 8) ve harcamasını kaydeder.

Sonuçlar model ID, prompt hash, tool schema hash ve commit ile saklanır. V1 geliştirmede ve eval'de yalnız sentetik veri kullanılır; pilot şirket platformu V1 sonrasında kendi verisiyle test eder. Gerçek kullanımda görülen hata sentetik veriyle senaryoya çevrilir. promptfoo yalnız model karşılaştırma/red-team aracı olabilir; regresyon kapısı ona bağlanmaz ([N07](../research/notes/07-observability-evals-document-parsing.md) §4.1).

---

## 9. Observability, metering, evaluation: üç ayrı konu (D-004, D-032)

| | Metering | Observability | Evaluation |
|---|---|---|---|
| Amaç | Faturalama, kota, bütçe | Hata ayıklama | Kalite kanıtı |
| Kayıp toleransı | Yok; idempotent, append-only | Örnekleme kabul | Tekrarlanabilir |
| Prompt, yanıt, belge, memory içeriği | İçermez | Kopyalanmaz, kimlikle referans | Sentetik/anonim |
| Yer | Ürün DB'si | OpenTelemetry ince sarmalayıcı | CI + repo |
| Saklama | Yıllar | Kısa (ör. 7–30 gün) | Dataset kalıcı |
| Özel kurulum | Zorunlu | Basit DB trace ekranı | Bizde koşar |

Kullanım kaydı alanları: tenant, kullanıcı, ajan, run, step, sağlayıcı, model, provider request id, input/output/cache-write/cache-read/reasoning token, sayfa, birim fiyat snapshot'ı, maliyet, durum. Başarısız ve retry edilen çağrılar da yazılır; aylık sağlayıcı faturasıyla mutabakat yapılır. Langfuse yalnız sentetik veriyle geliştirme aracıdır; sunucu tarafı maskeleme, proje düzeyi RBAC ve audit log'ları Enterprise'dadır (D-032), redaction kendi katmanımızda yapılır. Prompt, model yanıtı, belge ve memory içeriği log, trace ve audit'e kopyalanmaz; kimlikle referans verilir (D-065). Run günlüğü ve konuşma deposu bunlardan ayrı, yetkiye tabi tenant verisidir. GenAI semantic conventions `development` olduğu için attribute adları iş mantığına ve DB şemasına gömülmez.

---

## 10. Açık noktalar ve doğrulayan PoC'ler

PoC kapsam, sıra ve kabul kriterlerinin kanonik yeri [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) dosyasıdır ([DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) ile birlikte).

| PoC | Bu dosyada doğruladığı | Neyi kapılar |
|---|---|---|
| PoC-0, PoC-1 | Ortak altyapı; dört adaylı runtime ve gateway karşılaştırması (§3) | M1'in platform işiyle paralel; yalnız M1'in AI kısmını |
| PoC-2, PoC-3, PoC-4, PoC-10 (auth) | Sorgu katmanı (§4.4), `ProposedAction` (§5), tenant izolasyonu, auth | M1'in ilk işleri; kabul kriterleri M1 kapısı |
| PoC-5, PoC-6 | Özel alanlar ve pack; Document Intelligence (§7.4) | M2 |
| PoC-7 | Memory retrieval | Yalnız M2'nin memory özelliği |
| PoC-8 | Dayanıklı ajan çalıştırma | M3 |
| PoC-9 | Sağlayıcı uyumu ve maliyet (§3.3, §9) | Kapı değil; sürekli ölçüm |

Açık sorular:

1. Kendi API anahtarımızla SaaS içinde Agent SDK kullanımı ve SDK'nın OpenRouter üzerinden ticari üründe çalıştırılması Anthropic açısından kabul edilebilir mi ([N16](../research/notes/16-agent-sdk-openrouter-reassessment.md) §6)?
2. BYOK anahtarını saklayıp adına çağrı yapmak sağlayıcı koşullarında açıkça izinli mi [UNVERIFIED].
3. AI kullanımını müşteriye kalem kalem yansıtan fiyatlandırma OpenRouter §7'ye girer mi?
4. Standart API saklama süresi: iki resmi metin farklı ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.7).
5. KVKK yurt dışı aktarım mekanizması (D-090); hukuk danışmanlığı şimdi başlar, gerçek veriyle pilot testinden önce tamamlanır.
6. Connector veri politikası (D-082) uygulaması: öneri, her veri parçasında `llmAllowed` ve saklama etiketi; context engine'e girişte uygulanır ([N10](../research/notes/10-platform-api-access-constraints.md) §F4).
7. Türkçe belge ve sorgu kalitesi hiçbir araçta ölçülmedi.
8. Yüksek riskli alan tanımı hangi iş action'larını kapsıyor (D-053, DECISION_REVIEW Ek B)?
9. Karekod için QR decoder kütüphanesi araştırılmadı.

---

## Açık çelişkiler

1. **Kullanım profili ve ZDR (notlar içi).** [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.6 belirli ZDR senaryolarında `user_profile` atfını zorunlu gösterirken §4.7 "user profiles" özelliğini ZDR dışı listeliyor. Anthropic'ten yazılı netlik gerekir.
