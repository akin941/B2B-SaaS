# Memory Architecture — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

**Özet.** V1 memory, ayrı bir servis veya graph veritabanı olmadan PostgreSQL içinde yaşar: kaynaklı (provenance), çift zamanlı (bitemporal) bir fact tablosu, pgvector, tam metin/trigram araması ve Reciprocal Rank Fusion. Memory bir iş kaydı değildir: stok, fiyat, bakiye ve defter olguları her zaman SQL kayıtlarından okunur. Her retrieval, sorgu anında tenant, görünürlük scope'u ve kaynak belge/kayıt erişim hakkıyla süzülür. Admin düzeltme ve silme ile türetilmiş veriyi de kapsayan erasure ilk günden tasarlanır. mem0, Graphiti ve graph DB ancak ölçülen tetikleyicilerle yeniden değerlendirilir.

İlgili: [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) (D-050, D-051) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md) · [AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md) · kanıt: [N03](../research/notes/03-memory-and-retrieval.md)

---

## 1. Memory tipleri

Brief'teki tipler ayrı depolar değildir; çoğu aynı tabloların `type`/`scope` değeri ya da mevcut iş kayıtlarının görünümüdür.

| Tip | Bu üründe nedir | Nerede | Aşama (öneri) |
|---|---|---|---|
| Organizational | Şirketin kendine özgü bilgisi: politika, terim, çalışma biçimi | `memory_fact` scope=organization + doğrulanmış politika kayıtları + belgeler | M2 (B6) |
| Semantic | Zamana görece dayanıklı olgular ("X firması belgelerini ayın ilk haftasında toplu gönderir") | `memory_fact` type=semantic | M2 (B6) |
| Episodic | Ne oldu: konuşma, e-posta, belge, proje geçmişi | `episode` (kaynak kaydı); run günlüğü ayrı | M2 (B6), sınırlı: konuşma ve belge referansı |
| Procedural | İş nasıl yapılır: adımlar, tercih edilen yöntem | `memory_fact` type=procedural; yürütülen kurallar ise kontrol listesi, workflow ve politika konfigürasyonudur | M3, yalnız insan onaylı |
| Operational | Güncel iş durumu: görev durumu, son tarih, belge talebi durumu, inceleme durumu | **Memory değil**; domain tabloları + query layer | Memory değil; SQL ile M1'den |
| User | Kullanıcı tercihi: dil, rapor biçimi | `memory_fact` scope=user veya yapılandırılmış ayar | M2 (B6) |
| Customer | Firmaya dair nitel bilgi, inceleyenin notu | `memory_fact`, subject = firma veya proje referansı | M2 (B6) |
| Decision | Kim, neyi, neden karar verdi | `memory_fact` type=decision + onay/audit kaydı referansı | M3, basit |
| Temporal | "Şu an" ve "X tarihinde" doğru olan | Ayrı depo değil; fact modelindeki iki zaman ekseni | M2 (B6), fact modeliyle |
| Graph-based | Varlıklar arası çok adımlı ilişki (ör. firma ilişkileri) | İlişkiler zaten tablolarda; fact'te subject/object referansı + recursive CTE | Sonra; graph DB yok |

Aşama sütunu bu belgenin **önerisidir**. [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) B6 artımı "rapor ve hafıza"dır: rapor taslağı proje kayıtlarından üretilir ve hafızaya bağlı değildir; hafıza kısmı (firma ve kullanıcı fact'leri, hybrid retrieval) PoC-7'ye bağlıdır ve gecikirse M3'e kayar. Diğer tiplerin eşlemesi yol haritasında yazılı değildir.

"Operational" ve ilişki bilgisinin büyük kısmı zaten normalize iş verisidir; bunları memory'ye kopyalamak bayat ve çelişkili ikinci kaynak üretir.

---

## 2. Sert kural: iş olguları memory'den okunmaz

**Görev durumu, son tarih, belge talebi durumu, inceleme durumu, proje durumu ve her türlü tutar SQL kayıtlarından okunur; semantic memory'den asla.**

Uygulama (tek bir prompt cümlesine güvenilmez):

1. Extraction şemasında bu sınıflar için alan yoktur.
2. Yazma filtresi: durum, tarih veya tutar içeren ve bir iş kaydına bağlı fact reddedilir veya yalnız kayıt **referansı** tutulur (öneri; yanlış pozitif oranı ölçülür).
3. Context engine memory'yi "arka plan bilgisi" etiketiyle verir; sayısal iddia `data.query` sonucuyla desteklenir.
4. Eval: memory'de bilinçli eski bir son tarih veya belge durumu varken cevap güncel kayıttan gelmelidir.

İstisna: bir **karar** veya **söz** olarak anılan değer ("Ekim toplantısında firmaya ek süre sözü verildi") decision fact olabilir; yürürlükteki son tarih yine görev kaydından gelir.

---

## 3. Fact modeli

```ts
type MemoryFact = {
  id: string; tenantId: string; statement: string; lang: "tr" | "en" | "mixed";
  type: "semantic" | "episodic" | "procedural" | "decision";
  subject?: RecordRef; predicate?: string; object?: RecordRef | string;
  kind: "stated_by_user" | "inferred_by_ai" | "verified_policy";
  sources: EpisodeRef[]; confidence: number; status: FactStatus;
  validFrom?: Date; validTo?: Date; recordedAt: Date; supersededAt?: Date;
  supersededBy?: string; visibility: Visibility; sensitivity: Sensitivity;
  retention: { policyId: string; expiresAt?: Date; sourceTtl?: Date };
};
```

### 3.1 Tür (kind)

| `kind` | Kaynak | Güven ve kullanım |
|---|---|---|
| `verified_policy` | Yetkili kişinin onayladığı kural | En yüksek; AI yazamaz, yalnız önerebilir |
| `stated_by_user` | Kullanıcının açıkça söylediği | Söyleyene atfedilir; kurum gerçeği sayılmaz |
| `inferred_by_ai` | Model çıkarımı | `proposed` başlar; cevapta "çıkarım" olarak gösterilir |

`confidence` modelin öz beyanı değil, kaynak türü, teyit sayısı ve çelişkiden türetilen değerdir (öneri).

### 3.2 Durum ve iki zaman ekseni

- **Valid time** (`validFrom`, `validTo`): olgunun dünyada geçerli olduğu aralık.
- **Transaction time** (`recordedAt`, `supersededAt`): sistemin bunu bildiği aralık.

Böylece hem "1 Ekim'de durum neydi" hem "1 Ekim'de biz ne biliyorduk" yanıtlanır. Eski fact silinmez, kapatılır (silme talebi hariç, §8). Graphiti'nin dört zaman kolonu ve episode-provenance deseni alınır, bağımlılık alınmaz ([N03](../research/notes/03-memory-and-retrieval.md) §2).

```mermaid
stateDiagram-v2
  [*] --> proposed
  [*] --> active: kullanıcı beyanı veya onaylı politika
  proposed --> active: teyit veya onay
  proposed --> retracted: red
  active --> superseded: yeni değer
  active --> disputed: belirsiz çelişki
  disputed --> active: insan kararı
  disputed --> retracted
  active --> expired: TTL veya retention
  active --> retracted: admin
```

`superseded` ve `expired`, [N03](../research/notes/03-memory-and-retrieval.md) §7.2'deki durum listesine öneri eklentisidir.

### 3.3 Görünürlük, hassasiyet, saklama

| Boyut | Değerler | Kural |
|---|---|---|
| Visibility | organization / department / team / user / agent | Varsayılan **en dar** kaynak scope'u; genişletme açık eylemdir |
| Sensitivity | normal / confidential / personal / special (öneri) | `special` varsayılan olarak çıkarılmaz ve saklanmaz |
| Retention | Tenant politikası + kaynak TTL | En kısa olan uygulanır |

Görünürlük, yetki modelindeki organizasyon ağacını kullanır (tüzel kişi → şube → departman → ekip; D-050, D-060); memory için ayrı bir hiyerarşi kurulmaz.

**Kaynak kaynaklı TTL (D-082).** Connector veri politikası fact'e ve embedding'e miras kalır ([N10](../research/notes/10-platform-api-access-constraints.md)):

| Kaynak | Kısıt | Etki |
|---|---|---|
| Google Workspace | Embedding, memory index gibi türetilmiş "Technical Information" en çok 30 gün; bağlantı kesilince silinir | TTL ≤ 30 gün, yeniden üretim veya hiç saklamama |
| Slack | Kalıcı kopya/index yasağı | Memory'ye yazılmaz |
| LinkedIn | API verisi varsayılan olarak AI girdisi olamaz; kısa saklama | Extraction'a girmez |
| Amazon PII | Teslimattan sonra en çok 30 gün | TTL veya yazmama |
| Telegram Business mesajı | Kullanıcı yetkisi olmadan üçüncü taraf API'ye verilemez | Açık yetki yoksa extraction yok |

Google kuralının RAG index'ine pratik uygulanışı açık sorudur ([N10](../research/notes/10-platform-api-access-constraints.md)); netleşene kadar en dar yorum uygulanır. TTL'li bir kaynaktan ve kalıcı kaynaktan birlikte desteklenen fact, TTL'li kaynak referansını kaybeder; yalnız kalıcı kaynak yeterliyse yaşar (öneri; bkz. §8).

---

## 4. Ingestion ve fact extraction

```mermaid
flowchart TB
  SRC["Konuşma, belge, e-posta, olay"] --> POL{"Kaynak politikası izin veriyor mu"}
  POL -->|"hayır"| DROP["Yazılmaz"]
  POL -->|"evet"| EP["episode + provenance"]
  EP --> EX["Tek structured-output LLM çağrısı"]
  EX --> F["Deterministik filtreler"]
  F --> DD["Dedup ve çelişki"]
  DD --> ST{"Kaynak güvenilir mi"}
  ST -->|"tainted veya çıkarım"| PR["status proposed"]
  ST -->|"açık kullanıcı beyanı"| AC["status active"]
  PR --> EMB["Embedding + index"]
  AC --> EMB
```

- Ingestion arka planda, pg-boss üzerinden; sohbet yanıtını bekletmez. Kullanıcı "bunu hatırla" derse senkron onay gösterilir.
- Her şey çıkarılmaz (öneri): başlangıçta (M2) açık "hatırla" isteği ve seçili belge türleri; onaylanan kararlar M3 (öneri). Tüm konuşmaların otomatik madenciliği eval kanıtı olmadan açılmaz (maliyet ve zehirlenme riski).
- Filtreler: §2 sınıfları, sır/kimlik bilgisi desenleri, `special` kategori, scope tutarlılığı (kaynaktan geniş görünürlük verilemez).
- Güvenilmeyen kaynaktan (e-posta, belge, web) gelen fact kalıcı talimat veya procedural kayıt olamaz; `proposed` kalır (D-091). Prompt injection'ın kalıcılaşmasına karşı temel kapıdır.
- Extraction çağrısına tool verilmez; agent runtime gerektirmez, `ModelPort` üzerinden gateway'den geçer ve ölçülür ([RUNTIME_BOUNDARIES](RUNTIME_BOUNDARIES.md) §3).

### Deduplication ve çelişki

Metin hash'i yeterli değildir: mem0 OSS v3 yalnız ekler, yalnız top-10 içinde hash karşılaştırır ve supersession yapmaz ([N03](../research/notes/03-memory-and-retrieval.md) §1.2).

1. Aynı scope içinde exact/normalize eşleşme → kaynak ekle, `lastConfirmedAt` güncelle.
2. Aynı `subject + predicate`, farklı değer, tarih karşılaştırılabilir → eskiyi kapat, yenisi `active`.
3. Tarih yok veya belirsiz → her ikisi `disputed`, insan kararı. Tarih çıkarılamadığında eskiyi otomatik geçersiz saymak da, ikisini sessizce aktif tutmak da yapılmaz.
4. Anlamsal yakınlık (vektör eşiği) yalnız **aday** üretir; birleştirme kararı kural veya insanındır.
5. `verified_policy` AI çıkarımıyla geçersiz kılınamaz; çelişki uyarısı açılır.
6. Farklı görünürlükteki fact'ler birleştirilmez (dar bilginin geniş scope'a sızmaması için).

---

## 5. Retrieval

### 5.1 Yetki, sıralamadan önce gelir

```mermaid
sequenceDiagram
  participant R as Runtime
  participant M as MemoryStore
  participant P as Policy engine
  participant D as PostgreSQL
  R->>M: search text, actor, agent
  M->>P: izinli scope ve kayıt erişim predicate'i
  P-->>M: predicate
  M->>D: tenant RLS + predicate, sonra FTS, trigram, vector
  D-->>M: adaylar
  M->>M: RRF + geçerlilik ve güven ağırlığı
  M-->>R: fact listesi + kaynak + kind + geçerlilik
```

- Tenant: FORCE RLS + `SET LOCAL` (D-061). Department/team/user/agent: açık predicate, organizasyon ağacı üzerinden.
- **Kaynak erişimi her retrieval'da yeniden kontrol edilir:** fact bir belge veya kayıttan türediyse, aktör o kaynağı şu anda okuyabiliyor olmalıdır. Yetki sorgu anında uygulanır; yazma anındaki kopyaya güvenilmez.
- Birden çok kaynaklı fact için kural (öneri): aktörün, fact'in içeriğini tek başına destekleyen en az bir kaynağa erişimi olmalı; bu belirlenemiyorsa tüm kaynaklara erişim aranır.
- Ajan çağrısında görünürlük = kullanıcı ∩ ajan memory access (D-063).
- `proposed`, `disputed`, süresi geçmiş ve superseded fact'ler varsayılan aramaya girmez; geçmiş sorusunda açık tarih parametresiyle istenir.
- Aynı kurallar belge chunk araması için de geçerlidir.

### 5.2 Hybrid arama

- Kanallar: vector (pgvector) + full-text + `pg_trgm`; birleştirme `sum(1/(k + rank))`.
- Yapılandırılmış yol önce: subject bir kayıtsa doğrudan `subject` filtresiyle getir.
- Küçük scope'ta exact scan (HNSW'siz) tam recall verir ve V1'de yeterli olabilir [UNVERIFIED, ölçülecek]. ANN index'te `WHERE` sonradan uygulanır; paylaşılan index'te recall tenant/scope kırılımında ölçülür.
- pgvector 1.0.0 çok yenidir; sürüm pinlenir ve upgrade testi yapılır.

### 5.3 Türkçe

PoC'de doğrulanacaklar [UNVERIFIED]:

- `İ/I/ı/i` küçük harf davranışı seçilen locale/ICU collation'da (D-014).
- Ana `tsvector` diakritikli `turkish` config; ikinci, düşük ağırlıklı `simple` + `unaccent` alanı (yalnız `unaccent` ı/i, ş/s ayrımını siler).
- Eklemeli yapı, firma unvanı, belge türü adı ve özel isim için `pg_trgm`.
- Karışık TR/EN içerik: satır başına `lang` ve config seçimi.
- İlk sürüm PostgreSQL 18'dir (D-025). PG19'da Türkçe stemmer değiştiği için 19'a geçiş reindex ve `tsvector` yeniden hesaplama gerektirir.
- Native FTS yetmezse ilk aday `pg_textsearch` (PostgreSQL License). `pg_search` AGPL olduğu için kullanılmaz.

---

## 6. Embedding provider soyutlaması

```ts
interface EmbeddingProvider {
  describe(): { provider: string; model: string; version: string;
                dim: number; distance: "cosine" | "l2" | "ip"; maxInput: number };
  embed(texts: string[], purpose: "document" | "query"): Promise<number[][]>;
}
```

- `memory_embedding` fact tablosundan ayrıdır: `factId, tenantId, provider, model, modelVersion, dim, distance, contentHash, embedding, createdAt` (D-028: model ve boyut her vektörde).
- Farklı modellerin vektörleri karşılaştırılmaz; index model başına (partial/expression index veya ayrı tablo).
- Boyut 1024–1536 tercih edilir; 3072 yalnız `halfvec` ile indexlenebilir.
- **Re-embedding:** yeni modeli backfill et → golden set ile eval → sorguyu çevir → eskiyi sil. Kademeli ve maliyeti ölçülerek; geçişte iki set birlikte yaşar.
- Çağrılar model gateway'den geçer; tenant veri politikası ve kullanım ölçümü uygulanır.
- Özel kurulumda buluta veri çıkaramayan müşteri için yerel model yolu (ör. `bge-m3`, `multilingual-e5-large`, ikisi MIT) arayüzde baştan desteklenir; V1'de paketlenmesi zorunlu değildir (varsayım: V1'de bulut kabul).
- Model seçimi açık: yayımlanmış Türkçe kanıtı sınırlı ve güncel modellerin çoğunu kapsamıyor; kendi TR/EN golden set'imizle seçilir.

---

## 7. Context ilgililiği ve token bütçesi

| Katman | İçerik | Bütçe davranışı (öneri) |
|---|---|---|
| Sabit | Doğrulanmış kurum politikaları (kısa), kullanıcı tercihleri | Küçük, sert üst sınır; cache dostu öneke yakın |
| Kayıt bağlamı | Açık kayda bağlı fact'ler | Referans varsa önce bunlar |
| Sorguya göre | Hybrid arama top-k | Skor eşiği altı eklenmez |
| İsteğe bağlı | Model `memory.search` ile daha fazlasını ister | Run bütçesinden düşer |

- Her fact kısa biçimde `statement · kind · geçerlilik · kaynak ref` olarak verilir; ham episode yalnız istenirse.
- İlgisiz memory eklemek zarardır: boş sonuç geçerli sonuçtur.
- Sayı ve ID içeren içerik kayıplı sıkıştırılmaz (D-057).
- Kullanılan fact ID'leri run adımına yazılır; kullanıcı "bunu nereden biliyorsun" diye sorabilir.

---

## 8. Admin inceleme, düzeltme, silme ve erasure

### 8.1 Arayüz

- Liste ve filtre: scope, kind, status, kaynak, kişi/firma, tarih.
- Detay: ifade, kaynak bağlantıları, geçmiş sürümler, kullanıldığı run'lar.
- İşlemler: onayla, reddet, düzelt (yeni sürüm, eskisi kapanır), scope daralt, sil, "bunu bir daha çıkarma" kuralı.
- `disputed` ve `proposed` kuyruğu; toplu işlem.
- Kullanıcı kendi `user` scope kayıtlarını görür ve siler.
- Admin erişimi de yetkiye tabidir: platform süper admini tenant memory'sini varsayılan olarak göremez (D-064); delegated içerik tenant adminine otomatik açılmaz.

### 8.2 Erasure garantisi

Silme, yalnız fact satırını değil türetilmiş her şeyi kapsar:

```mermaid
flowchart LR
  REQ["Erasure talebi: kişi, kaynak, bağlantı veya tenant"] --> EP["episode"]
  EP --> FS["fact_source"]
  FS --> F["kaynaksız kalan fact"]
  F --> EMB["embedding ve index"]
  F --> DER["özet, cache, konuşma özetleri"]
  REQ --> LOG["içeriksiz silme kaydı"]
  LOG --> BK["backup restore sonrası yeniden uygula"]
```

- Cascade `fact_source` üzerinden. Başka kaynağı olan fact için silinen kaynağa özgü bilgi kalıp kalmadığı kontrol edilir; emin olunamıyorsa fact silinir veya kalan kaynaklardan yeniden üretilir (öneri).
- Audit'e silinen **içerik yazılmaz**; yalnız kim, ne zaman, kaç kayıt, hangi kapsam. Genel kural olarak memory içeriği log, trace ve audit'e kopyalanmaz; kimlikle referans verilir (D-065).
- Backup'lar belirli retention ile yaşlanır; geri yükleme sonrası silme kayıtları yeniden uygulanır.
- Sağlayıcı tarafı saklama ayrı konudur (tenant veri politikası, DPA; D-090).
- Kabul testi: silme sonrası DB, index, cache ve trace'te canary izi **0**. Gerekçe: mem0 varsayılan haliyle silinen metni history ve mesaj tablolarında bırakıyor ([N03](../research/notes/03-memory-and-retrieval.md) §1.7).

---

## 9. Sonradan graph DB veya harici kütüphane: ölçülen tetikleyiciler

V1'de `MemoryStore` arayüzü vardır; adapter eklenebilir.

```ts
interface MemoryStore {
  ingest(ep: Episode, ctx: ActorContext): Promise<FactDraft[]>;
  search(q: MemoryQuery, ctx: ActorContext): Promise<ScoredFact[]>;
  correct(id: string, change: FactChange, ctx: ActorContext): Promise<MemoryFact>;
  erase(selector: ErasureSelector, ctx: ActorContext): Promise<ErasureReport>;
}
```

| Aday | Bugünkü karar | Yeniden açma koşulu |
|---|---|---|
| Graphiti + graph DB | Defer (D-051): başlıca desteklenen graph DB'ler GPL veya SSPL; Apache lisanslı seçeneğin olgunluğu kanıtsız | **Hepsi birlikte:** çok adımlı/temporal sorular kullanımın > %10'u; Postgres edge + recursive CTE iyileştirmeye rağmen eşik veya p95 tutmuyor; lisansı kabul edilebilir backend; ingestion maliyeti bütçede |
| mem0 | Mimari referans | Aynı golden set'te bizimkini anlamlı geçer (ör. ≥ 10 puan recall veya belirgin maliyet düşüşü) **ve** erasure, scope, Türkçe açıkları kapatılabiliyor |
| `pg_textsearch` | Yok | Türkçe keyword recall FTS + trigram ile tutmuyor |
| Ayrı vector DB | Yok | pgvector p95/recall, partition ve tuning sonrası tutmuyor |
| Apache AGE | Yok | Ayrı gerekçe gerekir; PG19 desteği listede görülmedi |

Cognee, Letta, LangMem V1 bağımlılığı değildir ([N03](../research/notes/03-memory-and-retrieval.md) §5). Graphify yalnız geliştirme aracıdır; ürün memory'si değildir. Anthropic memory tool deseni, ajanın çalışma notları için kendi soyutlamamız arkasında düşünülebilir; kurumsal memory değildir.

---

## 10. Evaluation ve PoC (PoC-7)

Golden set: iki tenant'lı sentetik veri üzerinde TR, EN ve karışık senaryolar (firma olguları, proje geçmişi, inceleme notları); geliştirme ve değerlendirmede gerçek veri kullanılmaz; zamanla değişen olgular, çelişkiler, silme talepleri, çapraz tenant, departman ve ekip saldırı sorguları. Eşikler tahmindir, literatür standardı değildir ([N03](../research/notes/03-memory-and-retrieval.md) §7.3).

| Metrik | Önerilen eşik |
|---|---|
| Recall@10 (dil kırılımlı), nDCG@10 raporlanır | ≥ 0,85 |
| ANN recall / exact (scope kırılımlı, RLS açık) | ≥ 0,95 |
| Temporal doğruluk ("şu an", "X tarihinde") | ≥ 0,95 |
| Stale-fact oranı | ≤ %2 |
| Contradiction detection precision / recall | ≥ 0,9 / ≥ 0,8 |
| Duplicate oranı | ≤ %3 |
| Extraction precision / recall | ≥ 0,85 / ≥ 0,8 |
| Multi-hop doğruluk | Ayrı raporlanır |
| Yetki sızıntısı | **0** |
| Erasure sonrası kalan iz | **0** |
| Retrieval p95 (query embedding dahil / hariç) | < 300 ms / < 100 ms |
| 1.000 yazma başına LLM + embedding maliyeti | Bütçe ile |

PoC-7 yalnız M2'nin memory özelliğini kapılar; gecikirse M2'nin ana akışı etkilenmez ve memory M3'e kayar ([PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md)).

PoC sırası (öneri): (1) Türkçe retrieval — casing, FTS + trigram + vector, en az iki embedding modeli; (2) yetki süzgeci ve sızıntı paketi; (3) supersession ve temporal sorular; (4) erasure cascade; (5) extraction kalitesi ve zehirlenme (injection korpusu).

---

## Açık noktalar

- Google 30 gün kuralının türetilmiş fact (embedding dışı metin) için kapsamı.
- Konuşma ve episode varsayılan saklama süresi (tenant politikası).
- Otomatik extraction'ın hangi kaynaklarda ve ne zaman açılacağı.
- KVKK: kişi bazlı erişim ve silme taleplerinin ürün akışı (hukuki değerlendirme yapılmadı).
- `WITHOUT OVERLAPS` kısıtının PostgreSQL 18'de bulunduğu [UNVERIFIED].
- Türkçe retrieval kalitesi ölçülmedi (PoC-7).
