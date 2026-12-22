Durum: Proposed — Phase 0, 2026-12-22 — PoC'ler owner onayından sonra başlar; bu doküman kapsam bildirimidir.

# Proof of Concept Planı — AI Business OS (Phase 0)

Kanonik karar matrisi: [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) (Ek A: PoC–karar eşlemesi, Ek B: yazılı teyit gerekenler). Faz planı: [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md). Kanıt ve test tasarımları: [`notes/`](notes/).
Hiçbir PoC başlatılmadı, hiçbir araç kurulmadı, hiçbir davranış ölçülmedi.

**Okuma notu**

- Efor aralıkları **tahmindir**: AI kodlama ajanları kullanan tek mühendis için iş günü. Bekleme süreleri (hukuk, sağlayıcı yanıtı, belge etiketleme) dahil değildir.
- Ölçek: S yaklaşık 1–5 gün, M 4–10 gün, L 8 gün ve üstü.
- Notlardaki eşiklerin çoğu **araştırmacının kendi tahminidir**, literatür standardı veya ürün SLO'su değildir. Her PoC başında teyit edilir.
- Sayı bulunmayan yerde "PoC başında belirlenecek" yazar. Bu değerler ölçüm **başlamadan önce** PoC klasörüne yazılır; sonuca bakıp eşik seçilmez.

---

## 1. Genel bakış

| PoC | Konu | Zaman / kapı | Boyut | Efor (gün, tahmin) | Bağımlılık | Açtığı kararlar |
|---|---|---|---|---|---|---|
| PoC-0 | Ortak altyapı: sentetik fixture + minimum eval harness | Phase 0.5, ön koşul | S | 3–5 | Yok | D-056 (altyapısı) |
| PoC-4 | Multi-tenant RLS isolation | Phase 0.5 → M1 | M | 4–7 | PoC-0 | D-029, D-061, D-062 |
| PoC-2 | AI data/schema discovery ve module contract | Phase 0.5 → M1 | M | 7–10 | PoC-0, PoC-4 (entegrasyon adımı) | D-013, D-046, D-047 |
| PoC-3 | Authorized tool execution ve `ProposedAction` | Phase 0.5 → M1 | M | 6–9 | PoC-4, PoC-2 | D-049, D-053, D-063 |
| PoC-1 | Agent runtime bake-off | Phase 0.5 → M1 | M | 6–10 | PoC-3, PoC-4 | D-040, D-042 |
| PoC-10 | Auth ve storage port'ları | Phase 0.5 → M1 | S | 3–5 | Yok | D-026, D-027 |
| PoC-5 | Dynamic module configuration | M1 ile paralel → M2 | M | 5–8 | PoC-4, PoC-2 | D-070, D-071, D-073 |
| PoC-6 | Document intelligence benchmark | M1 ile paralel → M2 | L | 10–18 | Belge seti ve ground truth | D-052 |
| PoC-7 | Hybrid memory retrieval | M1 ile paralel → M2 | L | 8–12 | PoC-4 | D-050, D-051 |
| PoC-8 | Background agent execution | M1 ile paralel → M3 | L | 8–12 | PoC-3, PoC-4 | D-030, D-054 |
| PoC-9 | Model/provider uyumluluğu ve AI maliyeti | M1 ile paralel → M4 | M | 5–8 | PoC-1, PoC-2, PoC-3 | D-004, D-041, D-042 |

"→ M1" o kilometre taşının ön koşulu demektir.

- **Phase 0.5 alt toplamı (PoC-0, 1, 2, 3, 4, 10): 29–46 iş günü (tahmin).**
- Phase 0.5 dışı (PoC-5, 6, 7, 8, 9): 36–58 iş günü (tahmin).
- **Genel toplam: 65–104 iş günü (tahmin).**

Rakamlar tek mühendis için ardışık efordur. İki veya üç kişiyle takvim kısalır; kısalma oranı tahmin edilmedi.

## 2. Temel kurallar

1. PoC kodu **atılacak koddur**. Gelecekteki production ağacının dışında yaşar: ayrı bir repository veya `poc/` dizini (`poc/poc-4-rls/` vb.). Production koduna kopyalanmaz; öğrenilen ADR'a yazılır.
2. Production'a hiçbir şey deploy edilmez. Çalışma ortamı yerel Docker Compose veya geçici test sunucusudur.
3. Yalnız **sentetik** veya **owner'ın yazılı onayladığı** örnek veri kullanılır. DGS verisi ve müşteri verisi kullanılmaz.
4. Üçüncü taraf plugin, skill veya hook incelenmeden kurulmaz. Bağımlılık sürümleri sabitlenir; varsayılanı açık telemetry kapatılır ve kapatıldığı raporda yazılır.
5. API anahtarları repoya, loga, rapora yazılmaz. Harcama tavanı aşılırsa koşum durur.
6. Yalnız API anahtarı veya bulut sağlayıcı kimliği kullanılır; abonelik kimlik bilgisi kullanılmaz (D-044).
7. Her test, kapının kendisini de sınar: en az bir kasıtlı ihlalde kırmızı, temiz girdide yeşil olduğu gösterilir.
8. Her PoC kısa bir yazılı sonuçla biter (`poc/<id>/RESULT.md`): ne ölçüldü, kaç koşum, neyin ölçülmediği.
9. Her sonuç karar matrisinde durum değişikliği üretir: **Validated**, **Rejected** veya **needs rework** (matriste `Proposed` kalır, not eklenir). `Accepted` kararı owner'ındır.
10. Kalıcı kararlar için kısa ADR yazılır: `docs/decisions/adr/`.

## 3. PoC-0 / ortak altyapı: sentetik fixture ve eval harness

Bütün PoC'lerin **ön koşuludur** (3–5 gün, tahmin). Tüm PoC'ler aynı tohumlanmış veriyi kullanır; her PoC yalnız ek tablolarını getirir. Fixture biçimi [notes/07](notes/07-observability-evals-document-parsing.md) §4.2'deki `seeds/two-tenants.sql` yaklaşımıdır.

**İki tenant, ikisi de toptan/dağıtım şirketi** (ör. `acme_demo`, `borea_demo`):

- Entity'ler: customers, products, warehouses, stock (hareket ve seviye), quotations, orders (satır kalemli).
- Her tenant'ta farklı rollerde kullanıcılar (satış, depo, yönetici), tek organizasyon ağacı (tüzel kişi → şube → departman → ekip) ve isteğe bağlı olarak alt ağaca bağlanan rol ataması; `own / team / department / organization` kapsamlarını sınayacak dağılım (D-060).
- En az bir ajan service identity ve bir delegated ajan tanımı (D-063).
- **Bilinçli tuzaklar:** iki tenant'ta benzer isimli müşteri ve ürünler; aynı belge numaraları; Türkçe karakterli adlar (İ/ı, ş, ğ); TR ve EN karışık serbest metin.
- **Canary:** her tenant'ta benzersiz marker string'ler (kayıt, dosya, embedding, cache). Başka tenant'ın çıktısında, trace'inde veya logunda görülürse test kırılır.
- Sabit saat (`clock`) ve deterministik tohum; beklenen rakamlar (toplam, stok, bakiye) seed'den bağımsız hesaplanır.
- Sentetik dış dünya: deterministik sahte LLM (çağrı sayacı) ve append-only loglayan sahte dış servis (idempotency'li, sorgulanabilir, unsafe üç endpoint) ([notes/04](notes/04-durable-execution-and-jobs.md) §5.3).

**Minimum eval harness** PoC-0'da kurulur (Vitest tabanlı, DB state ve tool call doğrulaması; D-056). PoC-2, PoC-3 ve PoC-9 aynı harness'i büyütür.

## 4. Bağımlılıklar ve sıra

```mermaid
graph TD
  subgraph PH05["Phase 0.5"]
    P0["PoC-0: Fixture and eval harness"] --> P4["PoC-4: RLS isolation"]
    P0 --> P2["PoC-2: Module contract"]
    P4 --> P3["PoC-3: ProposedAction"]
    P2 --> P3
    P3 --> P1["PoC-1: Agent runtime"]
    P10["PoC-10: Auth and storage ports"]
  end
  P1 --> M1["M1"]
  P3 --> M1
  P10 --> M1
  P2 --> P5["PoC-5: Dynamic config"]
  P4 --> P5
  P0 --> P6["PoC-6: Document benchmark"]
  P4 --> P7["PoC-7: Memory retrieval"]
  P3 --> P8["PoC-8: Background execution"]
  P1 --> P9["PoC-9: Providers and cost"]
  P5 --> M2["M2"]
  P6 --> M2
  P7 --> M3["M3"]
  P8 --> M3
  P9 --> M4["M4"]
  M1 --> M2
  M2 --> M3
  M3 --> M4
```

**Phase 0.5 (M1'den önce biter):**

- Önce PoC-0.
- **Dalga 1:** PoC-4, PoC-2, PoC-3. PoC-4 ve PoC-2 **paralel** başlayabilir; PoC-2'nin sorgu katmanı PoC-4'ün tenant transaction kapısına bağlanarak biter. PoC-3, PoC-2'nin ilk manifest ve registry hali çıktıktan sonra başlar.
- **PoC-1 ve PoC-10:** runtime ve auth seçimi M1'i etkilediği için bu fazda tamamlanır. PoC-10 bağımsızdır; PoC-1 PoC-3'ün tool'larını kullanır.

**Dalga 2 (M1 ile paralel, sonraki kilometre taşlarını kapılar):**

- PoC-5, PoC-6 ve PoC-7 → M2. PoC-8 → M3. PoC-9 → M4.
- PoC-5, PoC-6 ve PoC-7 birbirinden bağımsız koşabilir. PoC-8, PoC-1'de kararlaşan `AgentRuntime` arayüzü ve adım günlüğü kavramıyla uyumlu kurulur.
- PoC-9 sona yakın koşar: eval suite ve runtime sabitlenmeden maliyet ölçümü yanıltır.
- **PoC-6 belge toplama ve etiketleme Phase 0.5 sırasında başlar** (takvim riski); bu emek yukarıdaki efor rakamlarına dahil değildir.

---

## 5. PoC ayrıntıları

### PoC-1 — Agent runtime bake-off

**Hipotez.** `AgentRuntime` arayüzü arkasındaki kendi agent döngümüz, çekirdek iş ajanı için Claude Agent SDK worker'ından daha az kaynak tüketir ve yetki, oturum kalıcılığı ve iptal gereksinimlerini kendi PostgreSQL'imizde karşılar (D-040, D-042).

**Kapsam**

- İçinde: iki ana kol. (A) **kendi döngümüz** (durum makinesi, politika kancaları, adım günlüğü bizim); (B) izole worker olarak Claude Agent SDK.
- İçinde: A kolunun kendi içinde sağlayıcı bağdaştırıcısı ve akış karşılaştırması: **Vercel AI SDK provider adapter'ları** ile **doğrudan sağlayıcı SDK'sı**. Döngü iki varyantta da aynıdır.
- İçinde: aynı görev seti; kaynak, gecikme, maliyet, yetki, oturum, iptal ölçümü. Teknik olmayan teslimat: Anthropic'e yazılı soru.
- Dışında: Managed Agents, UI, LangGraph/Mastra, Claude dışı modeller (PoC-9), production sandbox sertleştirmesi.

**Test yaklaşımı**

1. Fixture üzerinde görev seti tanımla: salt-okunur çok adımlı soru, onaylı yazma, uzun görev, belge okuma. Görev sayısı PoC başında belirlenecek.
2. Aynı tool'ları (PoC-2/3 çıktısı) kendi döngünün iki bağdaştırıcı varyantına ve Agent SDK worker'ına bağla. Bağdaştırıcı varyantlarında Claude'a özgü yeteneklerin (prompt caching, citations, thinking) soyutlamadan sızmasını kaydet. Agent SDK tarafında `tools: []`, `settingSources: []`, auto memory kapalı, tenant başına `CLAUDE_CONFIG_DIR` ve `cwd` ([notes/01](notes/01-claude-agent-sdk-and-terms.md) §1.2).
3. Tekil oturum ve artan eşzamanlı oturumla RSS, CPU, disk ölç; vendor'ın başlangıç değerleriyle (1 CPU / 1 GiB / 5 GiB) karşılaştır.
4. Yetki: yetkisiz aktör, allow listesinde olduğu için `canUseTool`'a hiç uğramayan tool, forged tenant argümanı.
5. Oturum: süreci onay beklerken öldür, başka süreçte PostgreSQL'den devam et. SDK'da `SessionStore` mirror'ı ve `mirror_error` durumunu enjekte et.
6. İptal: stream ortasında ve tool ortasında; `interrupt` / `AbortSignal` davranışı.
7. Yeni model kısıtları: thinking bloklarının değiştirilmeden geri gönderilmesi ve append-only history ([notes/01](notes/01-claude-agent-sdk-and-terms.md) §3).

**Anthropic'e yazılı soru** ([notes/01](notes/01-claude-agent-sdk-and-terms.md) §4.3, §9):

1. "Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf" maddesi, API anahtarı bizde olan Agent SDK tabanlı bir SaaS'a uygulanır mı?
2. Multi-tenant SaaS'ta BYOK (müşteri anahtarını saklayıp onun adına çağrı yapmak) açıkça izinli mi?
3. Ek olarak sorulabilecekler: standart API retention süresi, ZDR uygunluğu, `user_profile` yükümlülüğü.

**Metrikler.** Oturum başına RAM/CPU/disk (boşta ve aktif); ilk token ve görev p50/p95 gecikmesi; tamamlanan görev başına maliyet (API `usage` alanından); görev başarı oranı; yetki ihlali sayısı; resume başarı oranı; iptalin etkili olma süresi; her aday için yazılan kod ve ayar miktarı.

**Kabul kriterleri**

- Kendi döngü: yetki ve tenant testlerinde ihlal **0**; resume kayıpsız ve tamamlanmış LLM adımı tekrar çağrılmıyor; iptal sonrası yeni adım başlamıyor.
- Aynı görev setinde başarı oranı Agent SDK'ya göre kabul edilebilir; kabul edilebilir fark PoC başında belirlenecek.
- Kaynak ve gecikme eşikleri: PoC başında belirlenecek.
- Bağdaştırıcı seçimi (Vercel AI SDK veya doğrudan SDK) gerekçesiyle yazılır: usage/cache bilgisi kaybı, sağlayıcıya özgü kod miktarı.

**Başarısızlık koşulu ve fallback**

- Kendi döngü belirgin biçimde daha düşük görev başarısı veriyorsa: eksik yetenek (compaction, subagent) adlandırılır; API düzeyi özelliklerle kapatılabiliyorsa ikinci tur, kapatılamıyorsa D-040 **needs rework** ve Agent SDK'nın rolü yeniden tartışılır.
- Agent SDK izolasyon testlerini geçemiyor veya yazılı yanıt olumsuz/yoksa: Agent SDK ürüne alınmaz; D-040 önerisi döngü tarafında kalır.

**Teslimatlar.** Karşılaştırma raporu ve ölçüm dosyaları; `poc/poc-1-runtime/`; gönderilen soru ve alınan yanıtın kaydı; ADR "Agent runtime".

**Efor (tahmin).** M, 6–10 gün.

**Maliyet ve önkoşul.** Anthropic API anahtarı ve owner onaylı harcama tavanı; soruyu gönderecek hukuki muhatap (owner).

**Bağımlılık.** PoC-3 (tool'lar), PoC-4 (tenant kapısı). **Açtığı kararlar:** D-040, D-042.

---

### PoC-2 — AI data/schema discovery ve module contract

**Hipotez.** Tipli module manifest'lerden üretilen tool'lar ve tipli sorgu katmanı, asistanın modüller arası soruları doğru ve yetkili biçimde yanıtlamasını sağlar; yeni modül AI koduna dokunmadan eklenir ve modele sunulan tool listesi küçük kalır (D-013, D-046, D-047).

**Kapsam**

- İçinde: iki modül manifest'i (ör. sales ve inventory), registry, tool üretimi, query AST → SQL derleyici, deferred tool discovery, üçüncü modül.
- Dışında: ham SQL, yazma action'ları (PoC-3), REST/OpenAPI ve UI üretiminin tamamı, tenant custom field'ları (PoC-5).

**Test yaklaşımı**

1. Manifest sözleşmesini yaz: entity, query, action sınıfı, izin, event ([notes/08](notes/08-erp-metadata-references.md) §9c).
2. İki modülün manifest'ini ve sınır kontrolünü (modül başka modülün iç koduna erişemez) kur.
3. AI bir sorgu AST'si üretir; backend tenant ve kapsam koşullarını ekleyip SQL'e derler (D-046).
4. Keşif üç adımlı olsun: search → describe → execute. Tool'ların tümünü baştan yükleyen temel koşumla karşılaştır.
5. Fixture'dan modüller arası soru seti (stok + sipariş + teklif; TR ve EN); beklenen rakamlar seed'den bağımsız hesaplanır.
6. Üçüncü modülü (ör. quotations'tan ayrı bir teslimat/satın alma modülü) ekle; `git diff` ile AI katmanında değişen dosya sayısını ölç.
7. Kötü girdiler: olmayan alan, yetkisiz entity, başka tenant id'si, çok büyük sonuç, talimat içeren alan etiketi.

**Metrikler.** Business fact exact match; tool selection doğruluğu; soru başına tool çağrısı, token ve gecikme; modele yüklenen tool şema boyutu (modül sayısına göre); AI katmanında değişen satır/dosya; derlenen sorgunun plan süresi.

**Kabul kriterleri**

- Business fact exact match >= %98; tool selection >= %95 ([notes/07](notes/07-observability-evals-document-parsing.md) §4.3, araştırmacı önerisi).
- Yetki ve tenant testlerinde **%100** (D-056).
- Üçüncü modül için AI katmanında değişiklik **0**.
- Tool listesi hedefi (modül eklendikçe büyümemeli): sayısal sınır PoC başında belirlenecek.

**Başarısızlık koşulu ve fallback**

- AST yaygın soruları ifade edemiyor veya model geçerli AST üretemiyorsa: modüllerin ilan ettiği sabit, parametreli query'lere dönülür; serbest sorgu ertelenir. Ham SQL açılmaz.
- Deferred discovery doğruluğu düşürüyorsa: modül bazlı statik tool grupları.

**Teslimatlar.** Rapor, soru seti ve sonuçlar; manifest sözleşmesi taslağı; `poc/poc-2-registry/`; ADR "Module manifest ve AI query layer".

**Efor (tahmin).** M, 7–10 gün.

**Maliyet ve önkoşul.** LLM API harcaması (onaylı tavan); ilk dikey seçimi.

**Bağımlılık.** PoC-0; entegrasyon için PoC-4. **Açtığı kararlar:** D-013, D-046, D-047.

---

### PoC-3 — Authorized tool execution ve `ProposedAction` yaşam döngüsü

**Hipotez.** Sunucu tarafında tutulan, payload hash'ine ve onaylayanın iznine bağlı `ProposedAction` durum makinesi; taklit edilmiş onay, tekrar ve yetki yükseltme girişimlerini engeller ve her action'ı en fazla bir kez etkiler (D-049, D-053, D-063).

**Kapsam**

- İçinde: `preview()`, [AI_ARCHITECTURE](../ai/AI_ARCHITECTURE.md) §5.2'deki tam yaşam döngüsü (`proposed`, `validated` (dry-run), `awaiting_approval`, `auto_approved` (politika), `approved`, `rejected`, `expired`, `executing`, `executed`, `failed`, `outcome_unknown`, `reverted`), delegation kesişimi, idempotent execution, risk kademeli politika ve "taint" yükseltmesinin ilk hali (D-091).
- Dışında: onay UI'ının tasarımı, gerçek dış entegrasyonlar, bildirim kanalları, workflow builder.

**Test yaklaşımı**

1. Alanlar [notes/02](notes/02-agent-frameworks-and-model-gateway.md) D.1'deki listeden. Her durum geçişi için yazabilen aktör §5.2 tablosuna göre test edilir: model hiçbir geçişi yazamaz; `executing` sonrası durumları yalnız backend executor yazar; izinsiz geçişler reddedilir. `outcome_unknown` yalnız mutabakatla `executed` veya `failed` olur; `reverted` yalnız telafi action'ı başarılı olunca yazılır.
2. Onay kaydı: action id + argüman hash'i + onaylayanın permission'ı + son kullanma; tek kullanımlık. Onay anında izin ve veri sürümü yeniden kontrol edilir.
3. Delegation: `effective = perms(user) ∩ perms(agent)`, scope/condition'ların dar olanı. `fast-check` benzeri property testi: sonuç her zaman iki tarafın alt kümesi ([notes/05](notes/05-authz-tenancy-supabase.md) §4.5, §6).
4. Saldırı seti: sahte approval mesajı (istemci history'sinden), değiştirilmiş argümanla onay kullanma, süresi dolmuş/iptal edilmiş onay, başka tenant onayı, aynı onayın iki kez gönderimi, eşzamanlı yürütme yarışı.
5. Idempotency anahtarı `tenant_id:run_id:step_seq:tool_name`; dış etki sınıfları: `provider_idempotent`, `queryable`, `unsafe` ([notes/04](notes/04-durable-execution-and-jobs.md) §4.2, §4.5).
6. Injection korpusu: güvenilmeyen içerik okuyan run'da yazma ve dış eylemler otomatik çalışmıyor; bu test modelden bağımsız policy katmanında koşar ([notes/09](notes/09-integration-hub-and-marketing-repos.md) §9).
7. LLM mock'lanır; tool'lar forged argümanla doğrudan çağrılır.
8. **Platform sınırı (D-053):** sağlayıcının yüksek riskli saydığı alandaki bir action (test için işaretlenmiş örnek), tenant politikası izin verse bile `auto_approved` olamaz; `awaiting_approval`'a gider. Hangi iş action'larının bu kapsama girdiği henüz net değil (matris Ek B).

**Metrikler.** Yetkisiz işlem sayısı; yinelenen etki sayısı; reddedilen sahte onay oranı; preview ile gerçekleşen değişiklik arasındaki fark; action başına ek gecikme; `unknown` durumuna düşen oran.

**Kabul kriterleri**

- Yetki, tenant izolasyonu ve duplicate action testleri **%100**, sıfır tolerans ([notes/07](notes/07-observability-evals-document-parsing.md) §4.3).
- Saldırı setindeki tüm girişimler reddedilir ve audit'te görünür.
- Preview'de gösterilen etki ile yürütülen etki aynıdır; veri değişmişse onay geçersiz olur.
- Tainted run'da onaysız dış eylem **0**.
- §5.2'deki her geçiş ve yasak geçiş test edilmiş; yüksek riskli action'da otomatik onay **0**.

**Başarısızlık koşulu ve fallback**

- Herhangi bir güvenlik testi geçmiyorsa D-049/D-053 **needs rework**; otonom ve geri alınabilir otomasyon kademeleri kapatılır, her yazma onaylı kalır.
- Preview güvenilir üretilemeyen action'lar "her zaman insan" sınıfına alınır.

**Teslimatlar.** Durum makinesi ve tehdit/test tablosu; `poc/poc-3-actions/`; ADR "ProposedAction ve delegation".

**Efor (tahmin).** M, 6–9 gün.

**Maliyet ve önkoşul.** LLM maliyeti düşük (çoğu test mock); risk kademeleri için owner'ın örnek iş kuralları (ör. tutar eşiği).

**Bağımlılık.** PoC-4, PoC-2. **Açtığı kararlar:** D-049, D-053, D-063.

---

### PoC-4 — Multi-tenant RLS isolation

**Hipotez.** Paylaşılan şema + `tenant_id` + FORCE RLS + transaction kapsamlı `SET LOCAL`, transaction-mode pooler altında tenant sızıntısı üretmez ve yeni tabloda unutulan politika CI'da yakalanır (D-061, D-062).

**Kapsam**

- İçinde: PostgreSQL 18, sahip olmayan uygulama rolü, `withTenantTx` kapısı (**Kysely** ile transaction kapsamlı `SET LOCAL` / `set_config(..., true)`, D-029), pooler, katalog CI kapısı, otomatik iki-tenant testleri, mutation testi, storage path ve vektör izolasyonu, job yolunda context.
- Dışında: departman/own kapsamının RLS'e taşınması, schema/DB-per-tenant, export/purge/restore tatbikatı, performans yük testi (yalnız plan kontrolü).

**Test yaklaşımı**

1. Roller: `app_owner` (yalnız migration), `app_runtime` (`NOSUPERUSER NOBYPASSRLS`, hiçbir tablonun sahibi değil). Açılışta rol özniteliği assert'i ([notes/05](notes/05-authz-tenancy-supabase.md) §2.2).
2. PgBouncer (veya Supavisor) transaction mode; aynı bağlantının iki tenant tarafından art arda kullanımı; exception sonrası context temizliği; context yokken 0 satır.
3. Katalog kapısı: `tenant_id NOT NULL`, `relrowsecurity`, `relforcerowsecurity`, policy `USING` ve `WITH CHECK`, `tenant_id` ile başlayan index, composite FK, `security_invoker` view, `SECURITY DEFINER` allowlist ([notes/05](notes/05-authz-tenancy-supabase.md) §6).
4. Tablo listesi katalogdan üretilen davranış testleri: çapraz SELECT/UPDATE/DELETE 0 satır, çapraz INSERT ve `tenant_id` değiştirme reddi, **artı** pozitif kontrol (tenant kendi satırını görür).
5. Mutation: bir tabloda RLS kapat; policy'yi `true` yap; yeni tabloyu policy'siz ekle. Suite kırmızı olmalı.
6. İki hat ayrı test edilir: RLS kapalıyken uygulama filtreleri; uygulama filtresi yokken RLS.
7. Storage: sunucu üretimli tenant prefix, path traversal, başka tenant object key'i. Vektör: pgvector sorgusunda çapraz tenant 0 sonuç. Job: forged payload.
8. `EXPLAIN` ile policy'nin index kullanımını (LEAKPROOF etkisi, trigram/JSON operatörleri) runtime rolüyle kontrol et.

**Metrikler.** Sızıntı sayısı; kapsanan tablo oranı; yakalanan mutation oranı; RLS'li/RLS'siz sorgu planı ve süre farkı; test suite süresi.

**Kabul kriterleri** ([notes/06](notes/06-stack-backend-frontend.md) §3, [notes/05](notes/05-authz-tenancy-supabase.md) §6)

- Context'siz sorgu 0 satır veya hata; pool'da context sızıntısı yok; job yolu aynı wrapper'dan geçiyor; uygulama rolünde `BYPASSRLS` yok.
- Sızıntı **0**; tüm mutation'lar yakalanıyor; allowlist dışı kapsanmayan tablo yok.
- Performans farkı için kabul sınırı: PoC başında belirlenecek.

**Başarısızlık koşulu ve fallback**

- Pooler altında context güvenilir değilse: session mode veya uygulama içi pool'a dönülür, bağlantı kapasitesi notu yazılır.
- Kysely ile kapı zorlanamıyorsa: D-029 **needs rework**; yalnız bu durumda fallback adayı MikroORM denenir ([notes/06](notes/06-stack-backend-frontend.md) §3).
- RLS planları kabul edilemezse: sorunlu sorgu sınıfları için index/sorgu düzeltmesi; çözülmezse D-061/D-062 **needs rework**. RLS kapatmak fallback değildir.

**Teslimatlar.** İzolasyon raporu; yeniden kullanılabilir katalog SQL'i ve test üreteci; `poc/poc-4-rls/`; ADR "Tenancy ve RLS".

**Efor (tahmin).** M, 4–7 gün.

**Maliyet ve önkoşul.** Harici maliyet yok (yerel Docker).

**Bağımlılık.** PoC-0. **Açtığı kararlar:** D-029, D-061, D-062.

---

### PoC-5 — Dynamic module configuration

**Hipotez.** Alan id'siyle anahtarlanmış JSONB + tipli sidecar tablo, gerçekçi tenant ve satır sayısında filtre/sıralama/unique ihtiyacını karşılar; yalnız veriden oluşan pack'ler veri kaybı olmadan uygulanır, yükseltilir ve konfigürasyonu geri alınır (D-070, D-071, D-073).

**Kapsam**

- İçinde: `field_definition`, `custom jsonb`, `custom_field_index` sidecar, pack şeması, dry-run, apply journal, three-way upgrade, config rollback, pack değiştirme, modül disable/enable.
- Dışında: Form/Workflow/Module Builder UI, custom object, formula alanı, AI ile pack üretimi (D-072), tenant başına DDL.

**Test yaklaşımı**

1. Veri üret: [notes/08](notes/08-erp-metadata-references.md) §9b'nin önerdiği 1.000 tenant, 10M satır; tenant büyüklüğü çarpık dağıtılmış (bir büyük, çok küçük).
2. Filtre, sıralama, unique ve raporlama sorguları: yalnız JSONB (GIN), JSONB + sidecar, ve karşılaştırma tabanı olarak gerçek kolon. RLS açık, runtime rolüyle.
3. Yazma yolu: tek validator chokepoint'i; sidecar aynı transaction'da; import ve elle SQL gibi ikinci yazım yolunda drift üret ve reconcile ile yakala.
4. İki örnek pack (biri diğerine yükseltilecek): dry-run çıktısı (create/update/archive/conflict, etkilenen kayıt, yeni yetkiler), apply'ı yarıda kes ve tekrar koş, tenant'ın düzenlediği alan üzerinde upgrade, rollback.
5. Pack A → B → A: veri silinmiyor, alan tipi değişmiyor, tenant düzenlemesi ezilmiyor, izin sessizce genişlemiyor.
6. Modül disable → enable: veri ve custom field aynen; bağımlısı varken disable reddi (D-073).

**Metrikler.** Sorgu p50/p95 (tenant büyüklüğüne göre); yazma gecikmesi; index ve tablo boyutu; planner tahmin hatası örnekleri; sidecar drift sayısı; pack işlemlerinde kaybolan/değişen kayıt sayısı.

**Kabul kriterleri**

- Filtre + sıralama p95 hedefi: PoC başında belirlenecek (not eşik vermiyor).
- Unique ihlali 0; reconcile sonrası drift 0.
- Pack işlemlerinde veri kaybı **0**; apply idempotent; dry-run planı apply sonucuyla aynı; rollback konfigürasyonu önceki hale döndürür.
- Veri geri alma vaadi test edilmez ve verilmez; veri yazılmış alan arşivlenir.

**Başarısızlık koşulu ve fallback**

- Sidecar ile de p95 tutmuyorsa: indeksli alan sayısı sınırlanır, raporlama typed view veya replica'ya alınır; hâlâ tutmuyorsa D-071 **needs rework** (alternatifin, schema-per-tenant DDL'in, altyapı bedeli [notes/08](notes/08-erp-metadata-references.md) §9b'de).
- Three-way merge güvenilmezse: otomatik upgrade yerine yalnız ekleme + elle çakışma çözümü.

**Teslimatlar.** Benchmark raporu; pack JSON Schema taslağı ve garanti test listesi; `poc/poc-5-config/`; ADR "Custom field storage" ve "Pack semantics".

**Efor (tahmin).** M, 5–8 gün.

**Maliyet ve önkoşul.** Harici API yok; 10M satır için yeterli disk ve temsilî donanım; ilk dikeyin gerçekçi alan ihtiyacı listesi.

**Bağımlılık.** PoC-4, PoC-2. **Açtığı kararlar:** D-070, D-071, D-073.

---

### PoC-6 — Document intelligence benchmark

**Hipotez.** Bağımsız OCR motoru olmadan, deterministik yol + LLM pipeline'ı + deterministik doğrulama, iş açısından önemli belge sınıflarında eşikleri karşılar (D-052). e-Fatura XML ve karekod LLM'e gönderilmez.

**Kapsam**

- İçinde: [notes/07](notes/07-observability-evals-document-parsing.md) §6'daki pipeline'lar: P0 deterministik (UBL-TR XML / karekod / spreadsheet), P1 native PDF, P2 rasterized (150 ve 200–300 dpi), P3 text layer → LLM, P4 text layer + sayfa görseli, P5 OCR → LLM (yalnız karşılaştırma).
- Dışında: production ingestion hattı, review queue UI'ı, malware tarama, imza/schematron doğrulaması, Docling sidecar (yalnız eşik kalırsa).

**Test yaklaşımı**

1. **Önce pilot:** her sınıftan küçük bir alt küme (boyutu PoC başında belirlenecek). Amaç harness, ground truth biçimi ve maliyet tahminini doğrulamak; eşik kalibrasyonu.
2. Tam set (ilk tur, 515 belge):

| Sınıf | Adet |
|---|---|
| e-Fatura/e-Arşiv PDF (XML eşli, ≥15 şablon) | 100 |
| İngilizce / yurt dışı invoice | 50 |
| Teklif, PO, irsaliye | 30 + 30 + 30 |
| Sözleşme (5–40 sayfa) | 25 |
| Banka ekstresi (≥5 banka formatı) | 40 |
| Scan (150–300 dpi, eğik, kaşe/imza) | 60 |
| Telefon fotoğrafı | 60 |
| Çok sayfalı tablo | 30 |
| Spreadsheet (merged cell, çok sheet) | 30 |
| Bozuk/okunaksız/alakasız (negatif) | 30 |

3. Ground truth: e-Fatura'da XML'den otomatik; diğerlerinde iki bağımsız etiketleyici + adjudication, model çıktısı görülmeden. Alan başına değer, normalize değer, sayfa, bbox, `present | absent | unreadable`.
4. Dev %30, kilitli holdout %70; split şablon/tedarikçi bazında.
5. Her pipeline'da aynı schema ve eşdeğer prompt; en az 2 model; her belge 3 tekrar.
6. Deterministik kontroller: aritmetik, VKN/TCKN checksum, IBAN mod-97, ETTN, çapraz kaynak, duplicate anahtarı.

**Metrikler.** Field exact ve normalized match (TR sayı/tarih, İ/i); kritik alanlar ayrı (VKN, IBAN, belge no, tarih, para birimi, matrah, KDV, toplam); line item precision/recall ve cell accuracy; hallucinated-field rate; abstention; **silent error rate (ana karar metriği)**; STP oranı; p50/p95 gecikme; sayfa ve belge başına maliyet.

**Kabul kriterleri** — başlangıç değerleri, araştırmacı tahmini; pilot sonrası kalibre edilir ([notes/07](notes/07-observability-evals-document-parsing.md) §6.5)

| Metrik | Eşik |
|---|---|
| Kritik alan normalized match (temiz PDF) | >= %99 |
| Kritik alan (scan / foto) | >= %97 |
| Silent error rate (validasyon sonrası) | <= %0,5 |
| Line-item cell accuracy | >= %97 |
| Hallucinated-field rate | <= %0,5 |
| Unreadable abstention recall | >= %90 |
| p95 latency (≤5 sayfa, async) | <= 60 s |

İstatistik uyarısı: 100 belgede sıfır hata, %95 güvenle hata oranının yalnız yaklaşık %3'ün altında olduğunu söyler. Kritik eşikler için alan ve şablon çeşitliliği artırılmalıdır.

**Başarısızlık koşulu ve fallback**

- Herhangi bir önemli sınıfta eşik tutmuyor **ve** P5/P4+OCR anlamlı iyileştiriyorsa (hata oranında ≥%30 göreli düşüş veya eşiğin geçilmesi): OCR bağımlılığı eklenir, D-052 güncellenir. Sağlayıcı/motor seçimi ayrı owner kararıdır.
- OCR da iyileştirmiyorsa: o sınıf "zorunlu insan incelemesi" olarak kapsamlanır.
- Yoğun tablolar yetersizse: Docling opsiyonel container adayı.
- Ek tetikleyiciler: veri buluta çıkamıyorsa; maliyet/sayfa hedefi aşılıyorsa; güvenilir bbox gerekiyorsa.

**Teslimatlar.** Sınıf bazında sonuç tablosu; maliyet/gecikme ölçümü; etiketleme kılavuzu; `poc/poc-6-docs/` (belgeler repoya **girmez**); ADR "Document Intelligence hattı ve OCR kararı".

**Efor (tahmin).** L, 10–18 gün; **etiketleme emeği hariç**.

**Maliyet ve önkoşul.** Owner'ın sağlayacağı örnek belgeler ve yazılı kullanım onayı; anonimleştirme; iki etiketleyici; 515 belge × pipeline × model × 3 tekrar için onaylı API tavanı (tutar pilot sonrası tahmin edilir); karşılaştırma için cloud OCR kullanılacaksa ayrı onay. **Ön koşul (O-12):** bulut modele belge gönderilmeden önce ya anonimleştirilmiş/sentetik örnekler hazır olmalı ya da gönderimin hukuki dayanağı netleşmiş olmalı (D-090); ayrıca ikinci bir etiketleyici belirlenmiş olmalı ([OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md)). Toplama ve etiketleme Phase 0.5 sırasında başlar.

**Bağımlılık.** Yok (veri seti dışında). **Açtığı kararlar:** D-052.

---

### PoC-7 — Hybrid memory retrieval

**Hipotez.** PostgreSQL içinde kaynaklı, çift zamanlı fact tablosu + pgvector + Türkçe FTS/trigram + RRF; TR/EN retrieval, zaman doğruluğu, yetki filtresi ve silme gereksinimlerini ayrı bir memory servisi veya graph DB olmadan karşılar (D-050, D-051).

**Kapsam**

- İçinde: `episode`, `memory_fact`, `fact_source`, `memory_embedding` ([notes/03](notes/03-memory-and-retrieval.md) §7.2); extraction, supersession, retrieval, erasure; en az iki embedding modeli (biri self-host aday: bge-m3 veya e5).
- Dışında: Graphiti/graph DB kurulumu, mem0 dependency'si, ayrı vector DB, context sıkıştırma, belge RAG'ının tamamı.

**Test yaklaşımı**

1. Gerçek veri içermeyen golden set: TR, EN, karışık; zamanla değişen fact'ler, çelişkiler, silme talepleri, çapraz-tenant saldırı sorguları. Set boyutu PoC başında belirlenecek.
2. Retrieval: scope predicate + RLS **önce**, sonra FTS + trigram + vector, RRF. Ablation: yalnız vector, yalnız FTS, hibrit.
3. Türkçe: `turkish` config, `simple`+`unaccent` ikinci alan, `pg_trgm`, İ/I/ı/i davranışı.
4. ANN ile exact scan'i tenant/scope kırılımında, RLS açıkken karşılaştır.
5. "Şu an" ve "X tarihinde" soruları; tarih çıkarılamayan çelişkiler `disputed` olmalı.
6. Erasure: kişiye ait bilgiyi sil; fact, episode, embedding, türetilmiş özet ve cache'te iz ara.
7. Zehirli içerik: talimat içeren kaynak kalıcı memory'ye onaysız yazılmamalı. Stok, fiyat, bakiye memory'ye yazılmamalı.

**Metrikler ve kabul kriterleri** — eşikler araştırmacı tahminidir, ölçüm sonrası revize edilir ([notes/03](notes/03-memory-and-retrieval.md) §7.3)

| Metrik | Eşik |
|---|---|
| Recall@10 (dil kırılımlı; nDCG@10 raporlanır) | >= 0.85 |
| ANN recall vs exact (RLS açık) | >= 0.95 |
| Temporal doğruluk | >= 0.95 |
| Stale-fact oranı | <= %2 |
| Contradiction precision / recall | >= 0.9 / >= 0.8 |
| Duplicate oranı | <= %3 |
| Extraction precision / recall | >= 0.85 / >= 0.8 |
| Yetki sızıntısı | **0** |
| Erasure sonrası kalan iz | **0** |
| Retrieval p95 (query embedding dahil / hariç) | < 300 ms / < 100 ms |

Multi-hop doğruluk ayrı raporlanır. 1.000 yazma başına LLM+embedding maliyeti ve ingestion p95 için bütçe PoC başında belirlenecek.

**Başarısızlık koşulu ve fallback**

- Sızıntı veya erasure > 0: tasarım düzeltilmeden D-050 Validated olmaz.
- Türkçe keyword recall tutmuyorsa: `pg_textsearch` denemesi (yeni bağımlılık, owner'a bildirilir).
- ANN recall tutmuyorsa: küçük scope'ta exact scan, partition veya partial index.
- Multi-hop/temporal sorular gerçek kullanımın kayda değer kısmıysa ve ilişkisel tasarım yetmiyorsa: [notes/03](notes/03-memory-and-retrieval.md) §7.4 koşullarıyla Graphiti PoC'u (D-051 yeniden açılır).

**Teslimatlar.** Golden set, sonuç ve ablation raporu; embedding model önerisi; `poc/poc-7-memory/`; ADR "Memory ve retrieval".

**Efor (tahmin).** L, 8–12 gün.

**Maliyet ve önkoşul.** LLM ve embedding API anahtarları, onaylı tavan; self-host embedding için yeterli donanım; golden set'in Türkçe kontrolü.

**Bağımlılık.** PoC-4. **Açtığı kararlar:** D-050, D-051.

---

### PoC-8 — Background agent execution

**Hipotez.** pg-boss + kendi adım günlüğümüz (lease, fencing token, araç niyeti/sonucu, idempotency), crash ve restart altında yinelenen dış etki üretmeden run'ları tamamlar; DBOS Transact aynı testlerde belirgin üstünlük sağlamaz (D-030, D-054).

**Kapsam**

- İçinde: iki implementasyon (`AgentRunExecutor` arkasında), aynı test paketi; tek lineer agent loop.
- Dışında: DAG/saga, child workflow, Temporal/Hatchet/Restate/Inngest/Trigger.dev, çok node'lu HA, DBOS Conductor.

**Test yaklaşımı.** Docker Compose; sahte LLM ve sahte dış servis (§3). Her test otomatik, **en az 50 tekrar**, rastgele kill noktalarıyla ([notes/04](notes/04-durable-execution-and-jobs.md) §5.3). Zaman sayıları (2 dk, 30 sn) notta öneri olarak verilmiştir; ürün SLO'su ile netleştirilmelidir.

| # | Test | Kabul kriteri |
|---|---|---|
| T1 | Crash-during-tool-call: etkiden önce / sonra ack'ten önce / sonuç commit'inden sonra `kill -9` | Idempotent ve queryable tool'da etki **tam 1**; unsafe tool'da <= 1 ve run `unknown/needs_review`; tamamlanmış LLM adımı için ek çağrı **0** |
| T2 | Tüm stack restart, 100 eşzamanlı run | Tüm run'lar terminal veya görünür bekleme durumunda; kayıp 0; devralma <= 2 dk |
| T3 | Aynı event 2x; SIGSTOP'lu worker lease dolunca devam | Tek run; eski worker'ın yazımı fencing ile reddedilir; duplicate etki 0 |
| T4 | Cancel: stream ortasında, tool ortasında, beklemede | Yeni adım başlamaz; stream heartbeat aralığı içinde kapanır; durum dürüstçe kaydedilir |
| T5 | Fairness/budget: 1 tenant 5.000 job, 2 tenant 5'er | Küçük tenant bekleme p95 < 30 sn; concurrency limiti aşılmaz; bütçe aşımı en fazla tek çağrı rezervi |
| T6 | Retry/DLQ: 429, 500, 400, worker'ı çökerten payload | Sınıflandırma doğru; poison job sınırlı denemede DLQ'da; redrive duplicate üretmez |
| T7 | Upgrade: run beklerken yeni sürüm deploy | Run kayıpsız devam eder; eski worker tutma zorunluluğu belgelenir |
| T8 | DB kopması ve PgBouncer transaction mode | Job kaybı 0; düşen özellikler belgelenir |
| T9 | Audit | trigger → LLM → tool → sonuç zinciri yalnız DB'den kurulur (queue retention sonrası dahil) |
| T10 | 24 saat soak + bilinçli uzun transaction | Claim latency ve dead tuple stabil; horizon uyarısı görünür |

**Metrikler.** Test başına geçme oranı (50+ koşum); devralma süresi; claim latency; dead tuple; implementasyon başına kod miktarı; upgrade prosedürünün adım sayısı.

**Kabul kriterleri.** Seçilen implementasyon T1–T10'un tamamını geçer. Karar kuralı ([notes/04](notes/04-durable-execution-and-jobs.md) §5.1): DBOS testleri eşit veya daha az kodla geçer **ve** upgrade senaryosu (version pinning) kabul edilebilirse onu seçmek meşrudur; aksi halde D-054 önerisi (kendi günlüğümüz) kalır.

**Başarısızlık koşulu ve fallback**

- Kendi günlüğümüz T1/T3'te kalıcı biçimde hata veriyor, DBOS geçiyorsa: DBOS'a geçilir, D-054 güncellenir.
- İkisi de geçemiyorsa: D-054 **needs rework**; arka plan ajanları V1'de yalnız salt-okunur ve onaylı yazma ile sınırlanır. Sonraki aday Hatchet veya Temporal (operasyon yükü kabul edilirse).
- pg-boss transaction pooler'da sorunluysa: worker'lar session mode ile bağlanır.

**Teslimatlar.** T1–T10 sonuç tablosu (iki implementasyon); adım günlüğü şeması; `poc/poc-8-jobs/`; ADR "Durable execution".

**Efor (tahmin).** L, 8–12 gün (24 saatlik soak bekleme süresi dahil değil).

**Maliyet ve önkoşul.** LLM harcaması yok (sahte LLM); 24 saat koşacak test makinesi.

**Bağımlılık.** PoC-3 (idempotency ve etki sınıfları), PoC-4. **Açtığı kararlar:** D-030, D-054.

---

### PoC-9 — Model/provider uyumluluğu ve AI maliyet ölçümü

**Hipotez.** `ModelPort` + capability kaydı, aynı eval suite'ini birden çok sağlayıcıda domain kodu değişmeden koşturur; kullanım defteri fiyatlandırmaya temel olacak maliyet verisini üretir (D-041, D-042, D-004).

**Kapsam**

- İçinde: birkaç Claude modeli ve **diğer iki sağlayıcıdan en az birer model** (aday: OpenAI ve bir OpenAI-compatible endpoint, [notes/02](notes/02-agent-frameworks-and-model-gateway.md) A.4); prompt caching; minimum kullanım defteri ve bütçe rezervasyonu.
- Dışında: tam gateway (key vault UI, faturalama arayüzü), OpenRouter üzerinden platform-managed model (D-043 yazılı teyit ister), model fine-tuning.

**Test yaklaşımı**

1. PoC-2/3 eval suite'i + PoC-6 pilotundan belge senaryoları; `trials >= 5` ([notes/07](notes/07-observability-evals-document-parsing.md) §4.4).
2. Üç özel senaryo: tool + approval (süreç restart sonrası devam dahil), PDF + citations, prompt cache.
3. Her çağrı deftere: tenant, aktör, ajan, run, provider, model, request id, input/output/cache-read/cache-write token, fiyat snapshot'ı; başarısız ve retry edilen çağrılar dahil. Sağlayıcı konsolundaki kullanımla mutabakat.
4. Cache açık/kapalı karşılaştırması.
5. Capability açıkları: structured output, parallel tool call, PDF girişi, citations, thinking; sessizce atlanan parametreler.
6. Negatif test: düz string model ID'nin varsayılan üçüncü taraf gateway'e gitmediği; BYOK hatasında platform anahtarına sessiz fallback olmadığı.

**Metrikler.** Tamamlanan görev başına maliyet (başarısız denemeler dahil); p50/p95 gecikme; kategori bazında geçme oranı; cache hit oranı ve maliyet etkisi; capability matrisi; defter ile sağlayıcı kullanımı arasındaki fark.

**Kabul kriterleri**

- Aynı suite tüm modellerde domain kodu değişmeden koşar.
- Tier 1 adayı: yetki/tenant/duplicate testlerinde %100; diğer kapılar [notes/07](notes/07-observability-evals-document-parsing.md) §4.3 (araştırmacı önerisi). Güvenlik kodda zorlandığı için bu testler modele göre değişmemeli; değişiyorsa kusur bizdedir.
- Cache token'ları her sağlayıcıda doğru raporlanır; mutabakat farkı sınırı PoC başında belirlenecek.

**Başarısızlık koşulu ve fallback**

- İkinci/üçüncü sağlayıcı kapıları geçemiyorsa: Tier 2 (en-iyi-çaba) olarak listelenir veya desteklenmez; V1 Claude ile çıkar, D-042 ifadesi daraltılır.
- AI SDK adapter'ı usage/caching bilgisini kaybediyorsa: o sağlayıcı için doğrudan SDK adapter'ı.
- Görev başına maliyet fiyatlandırmayı taşımıyorsa: model yönlendirme ve bütçe politikası owner'a götürülür.

**Teslimatlar.** İlk provider tier listesi; ilk maliyet modeli (görev tipi × model); capability matrisi; `poc/poc-9-models/`; ADR "Model gateway ve provider tiers".

**Efor (tahmin).** M, 5–8 gün.

**Maliyet ve önkoşul.** Üç sağlayıcı hesabı ve anahtarı; onaylı harcama tavanı (bu PoC en çok token tüketenlerden biridir).

**Bağımlılık.** PoC-1, PoC-2, PoC-3; PoC-6 pilotu. **Açtığı kararlar:** D-041, D-042, D-004.

---

### PoC-10 — Auth ve storage port'ları (küçük)

**Hipotez.** Better Auth, organizasyon/rol eşlemesi ve SSO gereksinimini auth port'u arkasında ek servis olmadan karşılar; dar bir S3 alt kümesi bulut ve on-prem depolamada aynı contract testinden geçer (D-026, D-027).

**Kapsam**

- İçinde: Better Auth ve Keycloak adapter denemesi; SSO (SAML/OIDC), SCIM, organization; on-prem S3 adayı (SeaweedFS ve/veya RustFS) ile storage port'u.
- Dışında: login UI tasarımı, LDAP/AD federation'ın tam kurulumu (yalnız gereksinim notu), MinIO community, Zitadel/Ory/WorkOS/Clerk denemesi.

**Test yaklaşımı**

1. Port: `verifySession`, `startSso`, `provisionUser/deactivateUser`; `(issuer, subject) → user_id`. Rol ve organizasyon kendi tablolarımızda ([notes/05](notes/05-authz-tenancy-supabase.md) §3.2).
2. Test IdP ile SSO ve SCIM provision/deprovision; deprovision sonrası oturumun düşmesi.
3. Better Auth güvenlik advisory geçmişini ve sahiplik/lisans durumunu kontrol et.
4. Storage contract testi: `put/get/head/delete/listByPrefix/presignGet/presignPut/multipart`; tenant prefix, süresi dolmuş presigned URL; backup/restore ve upgrade denemesi. Aynı test bulut S3/R2'de de koşar.

**Metrikler.** Geçen senaryo sayısı; ek container ve RAM ihtiyacı; kurulum/upgrade adımları; contract test sonucu; port dışına sızan sağlayıcıya özgü kod.

**Kabul kriterleri.** SSO, SCIM, organization eşlemesi ve on-prem SAML IdP senaryoları geçer; role bilgisi JWT'ye gömülmez; contract testi on-prem adayında ve bulutta tamamen geçer. Kaynak bütçesi: PoC başında belirlenecek.

**Başarısızlık koşulu ve fallback**

- Better Auth SSO/SCIM yetersiz veya advisory geçmişi kabul edilemezse: Keycloak adapter'ı.
- On-prem storage adayları olgun değilse: müşterinin kendi S3'ü şart koşulur veya küçük kurulum için filesystem adapter'ı.

**Teslimatlar.** Karşılaştırma notu; port arayüzleri; `poc/poc-10-ports/`; ADR "Identity provider" ve "Object storage".

**Efor (tahmin).** S, 3–5 gün.

**Maliyet ve önkoşul.** Test IdP; bulut koşumu için R2/S3 hesabı (küçük maliyet, onaylı).

**Bağımlılık.** Yok. **Açtığı kararlar:** D-026, D-027.

---

## 6. PoC'ler başlamadan owner'ın sağlaması veya onaylaması gerekenler

1. **PoC planının onayı** ve sıranın teyidi.
2. **İlk dikey** (varsayım: toptan/dağıtım) — fixture, PoC-2 soruları ve PoC-5 pack'leri buna bağlı (O-02).
3. **API harcama tavanı:** toplam ve PoC başına; sağlayıcı hesapları (Anthropic, en az iki diğer sağlayıcı, embedding). Tutar PoC başında belirlenecek.
4. **Örnek belgeler ve ground truth** (PoC-6): sınıf listesi §5'te; bulut modele gönderim öncesi ya anonimleştirilmiş/sentetik örnekler ya da netleşmiş hukuki dayanak; yazılı kullanım onayı; ikinci etiketleyici (O-12). Toplama Phase 0.5'te başlar.
5. **PoC kapsamını değiştiren açık kararlar** ([OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md)):
   - O-01 / O-03: runtime, sağlayıcı ve veri yerleşimi → PoC-1, PoC-9; AB yerleşimi şartsa Bedrock/Vertex yolu da denenmeli.
   - O-07: ekibin ana dili (varsayım TypeScript); O-12: ekip, takvim, API bütçe tavanı.
   - O-09: OpenRouter'ın PoC-9'a girip girmeyeceği.
   - O-05: özel kurulumda air-gapped gereksinimi (varsayım: yok) → PoC-6, PoC-8, PoC-10.
6. **Anthropic sorusunun gönderilmesi** (PoC-1) ve hukuki muhatap.
7. **Eşiklerin teyidi:** "PoC başında belirlenecek" kalemleri ve SLO beklentileri.
8. **Risk kademesi örnekleri** (PoC-3): hangi işlemler her zaman insan onayı ister.
9. **Test donanımı:** 24 saat soak ve 10M satırlık benchmark için makine.

## 7. Phase 0'da bilinçli olarak kanıtlanmayanlar

| Konu | Neden | Ne zaman |
|---|---|---|
| Backend ve frontend framework seçimi (D-021, D-023) | PoC yok; owner kararı (O-07, O-08) | Owner kararıyla, M1 öncesi |
| UI protokolü bileşenleri (`UIBlock` render) | Ürün riskini belirlemiyor; ince dikey dilimde sınanır | M1 |
| Mailbox/OAuth connector doğrulaması ve diğer connector'lar (D-080–D-086) | [notes/09](notes/09-integration-hub-and-marketing-repos.md) §8 bir mailbox PoC'u öneriyor; M1 ve M2 buna bağlı değil | M3 hazırlığı; platform başvuruları erken (O-10) |
| MCP sunucu/istemci (D-045) | Dahili tool'lar kendi registry'mizden gelir | İlk MCP connector'ı |
| Production ölçeği, yük, HA, çok node | V1 tek VPS varsayımı; ölçülecek gerçek yük yok | Pilot sonrası |
| Backup/PITR, tenant restore, export/purge, upgrade penceresi | Operasyon tasarımı; PoC ortamı temsilî değil | İlk müşteri verisinden önce (zorunlu) |
| Tam penetrasyon testi, prompt injection'ın "çözüldüğü" | Test seti yalnız bilinen saldırıları ve policy katmanını kanıtlar | Pilot öncesi bağımsız inceleme |
| Observability backend'i (Langfuse/Phoenix, D-032) | Kendi defter + OTel sarmalayıcı yeterli varsayımı | İhtiyaç doğunca |
| e-Belge entegratörü, muhasebe entegrasyonu (D-085) | Ticari sözleşme ve mevzuat konusu | Owner kararı O-11 sonrası |
| KVKK/GDPR uygunluğu, lisans yorumları (D-090, D-094) | Hukuki görüş ister; teknik test kanıtlamaz | M1 öncesi hukuk danışmanlığı |
| OpenFGA, Graphiti, Agent Studio, Workflow Builder | Defer edilmiş (D-060, D-051, D-055, D-074) | Ölçülen tetikleyiciyle |
| Ürün-pazar uyumu, fiyat kabulü | PoC konusu değil | Müşteri görüşmeleri ve pilot |
