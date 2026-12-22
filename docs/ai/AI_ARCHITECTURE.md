# AI Architecture — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

**Özet.** AI, ürünün merkezindeki bir çalışma biçimidir; güvenlik sınırı değildir. Model yalnız yetkili backend action ve query'leri üzerinden iş verisine erişir. Bu action ve query'ler tek bir registry'de, modül manifest'lerinden tanımlanır; REST, UI, workflow ve AI araçları oradan türetilir. Agent döngüsü (durum makinesi, politika kancaları, adım günlüğü) bizimdir (`AgentRuntime`); model çağrıları `ModelPort` arkasında monolith içi model gateway'den geçer. Yazma işlemleri sunucuda yönetilen bir `ProposedAction` yaşam döngüsünden geçer ve "executed" durumunu yalnız backend yazar. Belge okuma tek bir Document Intelligence hattıdır. Bu dosya [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) kararlarını açar; çelişki varsa o dosya geçerlidir.

İlgili: [AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md) · [MEMORY_ARCHITECTURE](MEMORY_ARCHITECTURE.md)

---

## 1. Prensipler

| # | Prensip | Sonucu | Karar |
|---|---|---|---|
| P1 | AI-native: her modül AI'ya açık bir sözleşmeyle doğar | Manifest'i olmayan yetenek AI'da da REST'te de yoktur | D-013, D-047 |
| P2 | Güvenliği model sağlamaz | Yetki, tenant, bütçe, onay ve egress kontrolü model dışında koddadır. Prompt güvenlik mekanizması değildir | D-063, D-091 |
| P3 | "Proposed" ile "executed" ayrıdır | Modelin metni hiçbir işlemin yapıldığını kanıtlamaz; kayıt kanıtlar | D-049 |
| P4 | Finansal doğruluk deterministik kuralların işidir | Toplam, vergi, bakiye, stok, fiyat SQL ve domain koduyla hesaplanır; model hesaplamaz, sunar | D-012, D-085 |
| P5 | AI kullanıcıdan geniş yetkili olamaz | Etkin yetki = kullanıcı ∩ ajan kapsamı | D-063 |
| P6 | Claude-first, sözleşmeyle taşınabilir | Sağlayıcı farkları capability kaydında görünür; sahte eşitlik vaat edilmez | D-042 |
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
  RT --> REG["Action ve Query Registry"]
  API --> REG
  WF --> REG
  REG --> AUTHZ["Yetki ve politika motoru"]
  AUTHZ --> DOM["Domain servisleri"]
  DOM --> DB[("PostgreSQL + RLS")]
```

Kurallar:

- Asistan ekran bağlamını **referans** olarak alır (`entity`, `recordId`, aktif filtre); veri sunucuda yetkiyle yeniden okunur. İstemciden gelen kayıt içeriği bağlama doğrudan konmaz.
- Üç deneyimde aynı onay, audit ve idempotency kuralları geçerlidir. Panelde butonla yapılan işlem ile sohbette onaylanan işlem aynı domain action'ıdır.
- Taşıma AI SDK UI message stream'dir; payload'lar `data-*` part'larıyla bizim şemamızdır. Kalıcı mesajlar AI SDK `UIMessage` formatında saklanmaz ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §D).
- Kullanıcıya AI ile etkileştiği arayüzde açıkça belirtilir. Anthropic Usage Policy bunu ister ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.5).

---

## 3. Runtime katmanları (D-040, D-041, D-042)

```mermaid
flowchart TB
  CH["Kanal: web, Telegram, trigger"] --> RT["AgentRuntime: kendi agent loop"]
  RT --> CE["Context engine"]
  RT --> TD["Tool dispatcher"]
  TD --> REG["Registry + politika"]
  RT --> MP["ModelPort"]
  MP --> GW["model-gateway modülü"]
  GW --> AD["Provider adapter: PoC-1 ile seçilir"]
  AD --> PR["Claude API / Bedrock / Vertex / diğer"]
  RT -. "PoC-gated" .-> SB["İzole worker: Claude Agent SDK"]
```

### 3.1 `AgentRuntime` ve agent döngüsü

Döngü bizimdir: durum makinesi, politika kancaları ve adım günlüğü (D-040). Oturum durumu PostgreSQL'dedir. Dayanıklılık ayrıntısı [AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md) §6'dadır.

```ts
interface AgentRuntime {
  start(ctx: RunContext, input: UserInput): RunHandle;
  resume(runId: string, signal: ResumeSignal): RunHandle;  // onay, timer, event
  cancel(runId: string, by: ActorRef): Promise<void>;
  stream(runId: string): AsyncIterable<RunEvent>;
}
// RunContext: tenantId, actor, agentVersionId, locale, budget, taint, deadline
```

Döngü adımı: context derle → model çağır → yanıtı **önce journal'a yaz** → tool çağrılarını dispatcher'a ver → sonucu yaz → tekrar. Stop koşulları (adım sayısı, bütçe, süre, onay bekleme) bizimdir.

Sağlayıcı bağdaştırıcısı ve akış için Vercel AI SDK'nın seçili bileşenleri mi, doğrudan sağlayıcı SDK'ları mı kullanılacağına **PoC-1 karar verir** (D-040, D-042); Claude'a özgü yetenekler soyutlamadan sızarsa doğrudan SDK seçilir. Her iki durumda onay ve kalıcılık kütüphaneye bırakılmaz. AI SDK'nın onayı istemci history'sinden yeniden kurulabildiği ve imzası experimental olduğu için güvenlik sınırı sayılmaz ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §A.3).

Thinking blokları geri gönderilirken history değiştirilmemeli; bu yüzden mesaj deposu append-only ve blok bütünlüklüdür ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §3).

### 3.2 `ModelPort` ve model gateway

```ts
interface ModelPort {
  generate(req: ModelRequest, route: RouteHint): AsyncIterable<ModelChunk>;
  embed(req: EmbedRequest, route: RouteHint): Promise<EmbedResult>;
  countTokens(req: ModelRequest): Promise<number>;
}
// ModelRequest: kendi Message/ToolSpec tiplerimiz + providerPassthrough
// RouteHint: tenantId, agentId, task, dataPolicy, requiredCapabilities
```

Domain kodu bağdaştırıcı kütüphanesinin (`ai` veya sağlayıcı SDK'sı) tiplerini import etmez; bu mimari testle zorlanır. Düz string model ID yasaktır: AI SDK seçilirse bunu varsayılan olarak Vercel AI Gateway'e yönlendirir ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §A.3).

**Tüm** model ve embedding çağrıları gateway'den geçer; belge hattı dahil. İkinci bir çağrı yolu, kapatma düğmesi ve ölçümün atlanmasına yol açar (N12 §3.4).

| Gateway sorumluluğu | İçerik |
|---|---|
| Key vault | Platform anahtarları ve tenant BYOK anahtarları; envelope encryption: tenant başına sarılı veri anahtarı (AES-256-GCM), tenant silmede anahtar imhası (D-092); anahtar istemciye, log'a, modele gitmez; rotate/revoke; son doğrulama durumu |
| Routing policy | tenant × ajan × görev → sağlayıcı, model, bölge, saklama şartı, fallback listesi |
| Fallback | Yalnız aynı veri politikasını sağlayan hedefe. **BYOK'tan platform anahtarına sessiz fallback yasak.** Fallback kullanım defterine yazılır |
| Usage ledger | Append-only; aşağıdaki §9 |
| Budget reservation | Çağrı öncesi rezervasyon, sonrası mutabakat; soft/hard limit; iptal edilen çağrı için tahmini kullanım |
| Capability registry | Model başına tool, parallel, strict, PDF, vision, context, reasoning, cache, ZDR/retention, bölge, emeklilik tarihi; versiyonlu ve probe testli |
| Retry / rate limit | Tek katmanda retry; tenant adil kullanım |
| Provider user profile | `tenant_id` → sağlayıcı tarafı `user_profile_id` eşlemesi; istek hattında baştan yer alır |

`user_profile` eşlemesi: son müşteriye ürün sunanlar için belirli durumlarda zorunludur ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.6). ZDR ile ilişkisi belirsizdir; "Açık çelişkiler"e bakın.

Model ID'leri konfigürasyondur, koda gömülmez; sağlayıcılar modelleri yaklaşık yıllık döndürür ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §6).

### 3.3 Sağlayıcı kademeleri (öneri; owner kararı O-01, O-03)

| Kademe | Kapsam | Taahhüt |
|---|---|---|
| Tier 1 | Claude (birinci taraf API; AB yerleşimi gerekirse Bedrock veya Vertex) + uyumluluk tanığı olarak bir ikinci sağlayıcı (PoC ile seçilir) | Tam eval seti, sürüm kapısı |
| Tier 2 | Diğer doğrudan sağlayıcılar, OpenRouter bağdaştırıcısı, müşteri BYOK | En iyi çaba; probe + smoke eval |
| Tier 3 | Generic OpenAI-compatible, self-hosted (ör. Ollama) | Capability probe geçmeden hiçbir ajan yönlendirilmez |

- "OpenAI-compatible" tek başına capability garantisi değildir ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §C).
- OpenRouter yalnız isteğe bağlı adapter'dır; platform anahtarı modeli üstüne yazılı teyit olmadan kurulmaz (D-043).
- Tüketici abonelik kimlik bilgisiyle üçüncü taraf hizmet verilmez (D-044).
- Birinci taraf Claude API'de AB bölgesi yoktur; Bedrock/Vertex'e geçiş bazı özellikleri (Batch, Files, code execution vb.) kaybettirir. Capability registry bunu yansıtır ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.7).
- ZDR dışı model ve özellikler (Covered Models, Files, Batch, code execution) tenant veri politikası izin vermedikçe yönlendirmeye girmez.

### 3.4 Claude Agent SDK'nın yeri (D-040)

Çekirdek runtime değildir: oturum başına alt süreç, durum yerel diskte, yalnız Claude, kapalı lisans. Yalnız **izole worker** rolünde (dosya/araştırma işleri), PoC-1 **ve** Anthropic'ten yazılı teyit sonrasında kullanılabilir. Kullanılırsa: tenant başına ayrı config ve çalışma dizini, `settingSources: []`, built-in araçlar varsayılan kapalı, egress allowlist, ortam değişkeni sızıntısına karşı temiz env; Agent SDK MCP SDK v1 istediği için bu bağımlılık worker içinde kalır (D-045); authorization `canUseTool`'a değil tool handler'ın içine konur ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §1.2). Maliyet alanları tahmindir; faturalamada kullanılmaz.

---

## 4. Business Data Access Layer (D-046, D-047, D-013)

### 4.1 Modül manifest'i: AI capability sözleşmesi

```ts
defineModule({
  id: "sales", version: "1.0.0", dependsOn: ["core", "inventory"],
  entities: [SalesOrder, SalesOrderLine],   // alan, ilişki, hassasiyet, TR/EN etiket
  queries:  [openOrders, salesByCustomer],  // adlandırılmış, ölçü tanımlı okumalar
  actions:  [createOrderDraft, confirmOrder],
  events:   ["sales.order.confirmed"],
  permissions: ["sales.order.read", "sales.order.confirm"],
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

`effect` (action sınıfı) modülün ilan ettiği **sabit** özelliktir; otonomi kademesi değildir, tenant politikası onu hesaplar (§5.3). `egress`, `reversible`, `idempotency` ve `highRiskArea` alanları D-047'ye öneri eklentisidir; politika bunlara dayanır ([N09](../research/notes/09-integration-hub-and-marketing-repos.md) §7, [N04](../research/notes/04-durable-execution-and-jobs.md) §4.5). Beyansız entity veya action CI'da hatadır.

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

Kullanıcının göremediği alan ve entity katalogda **hiç görünmez**. Özel alan etiketleri tenant girdisidir; uzunluk sınırlı veri olarak sunulur, talimat olarak değil.

### 4.4 Tipli sorgu katmanı (PoC-2)

AI ham SQL üretmez; V1'de ham SQL yoktur. Model bir query AST üretir; backend doğrular, tenant ve yetki koşullarını ekler, SQL'e derler.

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
- İş metrikleri (ciro, brüt kâr, stok devir hızı) modelin ürettiği aggregate'ler değil, modülün ilan ettiği **adlandırılmış ölçülerdir**; tanım tek yerdedir (P4).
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
5. Outbox event (D-011) ve append-only audit aynı transaction'da; iş kaydı değişikliği alan düzeyinde tenant verisi olarak tutulur, hassas alanlar maskelenir (D-065)
6. Sonuç `result_ref` olarak döner

Dış sisteme etkisi olan action'lar transaction içinde çağrılmaz; outbox ve effect kaydıyla yürür ([AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md) §6).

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

Tek hat; her modül aynı servisi kullanır.

```mermaid
flowchart TB
  I["Intake: upload, e-posta eki, connector"] --> S["Güvenli dosya kontrolü"]
  S --> C["Deterministik parse / convert"]
  C -->|"XML veya karekod"| DET["Deterministik ayrıştırma, LLM yok"]
  C --> K["Sınıflandırma"]
  K --> X["LLM extraction, şemaya"]
  X --> V["Deterministik doğrulama"]
  DET --> V
  V --> E["Kanıt ve konum"]
  E --> Q{"Güven yeterli mi"}
  Q -->|"hayır"| R["İnceleme kuyruğu"]
  Q -->|"evet"| P["Yapılandırılmış kayıt önerisi"]
  R --> P
  P --> PA["ProposedAction"]
```

### 7.1 Aşamalar

1. **Güvenli dosya işleme:** magic bytes + allowlist; boyut, sayfa, piksel, satır, süre limitleri; ZIP/OOXML açılım limiti ve path traversal reddi; macro asla çalışmaz; XML'de DTD/external entity kapalı; parse worker'ı ayrı, non-root, ağsız ([N07](../research/notes/07-observability-evals-document-parsing.md) §5.1). Malware taraması (ClamAV, GPL-2.0, RAM ağır) kurulum profili olarak ele alınır.
2. **Parse/convert:** format tablosu aşağıda.
3. **Sınıflandırma:** belge türü; bilinmiyorsa insana.
4. **Extraction:** tenant/belge türü başına şema. Bu çağrıya **tool verilmez**; çıktı yalnız şemadır; belge içeriği güvenilmeyen veridir (taint).
5. **Doğrulama:** aritmetik (decimal; satır, matrah, KDV, toplam, tevkifat, ekstre açılış/kapanış); format (VKN/TCKN checksum, IBAN mod-97, ETTN, tarih, oran allowlist); duplicate (`tenant + ETTN`, yoksa satıcı VKN + belge no, dosya hash); entity eşleme (VKN exact, ünvan fuzzy; yeni tedarikçi otomatik açılmaz; IBAN değişikliği her zaman insan onayı); zorunlu alanlar.
6. **Kanıt:** alan başına sayfa + kaynak parça/bbox; parça text layer'da doğrulanır. Taranmış belgede bu doğrulama yapılamaz; modelin citation'ı kanıt sayılmaz. Scanned PDF alıntılanamaz ve citations ile structured outputs aynı çağrıda kullanılamaz ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §5.1).
7. **Güven:** modelin öz beyanı tek başına kullanılmaz; doğrulama sonuçları ve kaynaklar arası uyumdan türetilir, holdout'ta kalibre edilir.
8. **Öneri:** çıktı kayıt değil `ProposedAction`'dır; finansal kayıt onaysız oluşmaz (V1 önerisi). İnceleme düzeltmeleri etiketli veri olur; geçen belgelerden rastgele %2–5 denetlenir.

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

Türk e-Fatura / e-Arşiv / e-İrsaliye **UBL-TR XML'i ve karekod payload'ı deterministik ayrıştırılır ve LLM'e gönderilmez.**

- XML varsa alanların kaynağı XML'dir; aynı belgenin PDF görünümü için extraction çağrısı yapılmaz.
- Yalnız PDF/fotoğraf varsa karekod yerelde decode edilir; başlık ve toplam alanlarında modelden bağımsız ikinci kaynaktır. Karekodda olmayan alanlar (satırlar) için sayfa LLM'e gidebilir (öneri yorumu).
- Parser anahtar yazım tutarsızlığına toleranslıdır; QR decoder kütüphanesi henüz araştırılmadı [UNVERIFIED].

### 7.4 OCR bağımlılığı benchmark'ı

V1'de ayrı OCR motoru yoktur; bu bir hipotezdir. [N07](../research/notes/07-observability-evals-document-parsing.md) §6: 515 belgelik set (dev %30, kilitli holdout %70), pipeline'lar P0 deterministik … P5 OCR→LLM. Ana metrik **silent error rate**. OCR, en iyi LLM hattı bir iş sınıfında aşağıdakileri sağlayamıyor **ve** OCR'lı hat anlamlı iyileştiriyorsa (hatada en az %30 göreli düşüş veya eşiğin geçilmesi) eklenir:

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

Vitest tabanlı kendi runner'ımız. Fixture = **tohumlanmış iki tenant'lı DB + senaryolu konuşma + beklenen tool çağrıları ve state assertion'ları + rubric grader'lar** ([N07](../research/notes/07-observability-evals-document-parsing.md) §4.2).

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

Değerlendirme önceliği: DB state → tool çağrısı → normalize olgu eşleşmesi → LLM rubric. LLM judge yalnız dil ve grounding içindir; sürümü pinlenir ve insan etiketli örnekle kalibre edilir.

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
| Her PR | Kayıtlı model yanıtlarıyla deterministik suite + küçük canlı smoke |
| **Model, runtime, prompt veya module manifest değişikliği** | Tam canlı suite, `trials ≥ 5`, eski/yeni yan yana |
| Gece | Sağlayıcı drift kontrolü |

Sonuçlar model ID, prompt hash, tool schema hash ve commit ile saklanır. Üretim hatası anonimleştirilip senaryo olur. promptfoo yalnız model karşılaştırma/red-team aracı olabilir; regresyon kapısı ona bağlanmaz ([N07](../research/notes/07-observability-evals-document-parsing.md) §4.1).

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

| PoC | Bu dosyada doğruladığı | Kabul ölçütü (öneri) |
|---|---|---|
| PoC-1 | Kendi döngü, bağdaştırıcı seçimi (§3.1) ve Agent SDK izole worker (§3.4) | Claude'a özgü yeteneklerin korunması, RSS/CPU ölçümü, tenant izolasyonu, yazılı hukuk teyidi |
| PoC-2 | Tipli sorgu katmanı (§4.4) | Referans SQL eşleşmesi, sızıntı 0, kapsam dışı ifade edilemez |
| PoC-3 | `ProposedAction` ve AI UI (§5) | Sahte onay reddi, restart sonrası devam, hash uyuşmazlığında red |
| PoC-6 | Document Intelligence benchmark (§7.4) | Eşik tablosu |
| PoC-9 | Sağlayıcı uyumu ve maliyet (§3.3, §9) | Cache token raporlaması, tool davranışı, görev başına maliyet ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md) §A.4) |
| PoC-4, PoC-7, PoC-8 | Tenant izolasyonu, memory, durable execution | İlgili dokümanlar |

PoC kapsam ve kabul kriterlerinin kanonik yeri [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) dosyasıdır; yukarıdaki sütun özet öneridir.

Açık sorular:

1. BYOK anahtarını saklayıp adına çağrı yapmak sağlayıcı koşullarında açıkça izinli mi [UNVERIFIED].
2. Standart API saklama süresi: iki resmi metin farklı; sözleşmeyle netleşmeli ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.7).
3. KVKK yurt dışı aktarım mekanizması (D-090; hukuk danışmanlığı Phase 0.5'te başlar, M3'ten önce tamamlanır).
4. Connector veri politikası (D-082) LLM'e girişi nasıl engelleyecek: öneri, her veri parçasında `llmAllowed` ve saklama etiketi; gateway'e değil context engine'e girişte uygulanır ([N10](../research/notes/10-platform-api-access-constraints.md) §F4).
5. Türkçe belge ve sorgu kalitesi hiçbir araçta ölçülmedi.
6. Yüksek riskli alan tanımı hangi iş action'larını kapsıyor (ör. müşteri kredi limiti, personel kararları)? Politika metni elle okunmalı, gerekirse yazılı soru (D-053, Ek B).
7. Karekod için QR decoder kütüphanesi araştırılmadı.

---

## Açık çelişkiler

1. **Kullanım profili ve ZDR (notlar içi).** [N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.6 belirli ZDR senaryolarında `user_profile` atfını zorunlu gösterirken §4.7 "user profiles" özelliğini ZDR dışı listeliyor. Anthropic'ten yazılı netlik gerekir.
