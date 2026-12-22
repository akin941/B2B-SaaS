# Revised Delivery Roadmap — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

## Özet

Brief'teki ilk öneri (Phase 1 platform → Phase 2 AI çekirdeği → Phase 3 iş modülleri → …) yatay katmanlarla ilerliyordu. Bu sırada çalışan ilk iş senaryosu ancak üçüncü fazın sonunda görülür; "en kritik özellik" denen Configuration Engine ve Industry Pack'ler ise altıncı fazdadır. Önerimiz, her kilometre taşında **uçtan uca çalışan bir iş senaryosu** teslim eden dikey dilimlerdir (D-101).

Süreler varsayıma dayalı tahminlerdir (1–3 kişi + AI kodlama ajanları, O-12). Ekip ve takvim netleşince yeniden hesaplanır.

## İlkeler

1. **Her kilometre taşı gösterilebilir bir iş senaryosuyla biter.** Altyapı yalnız o senaryonun ihtiyaç duyduğu kadar yapılır.
2. **Geri dönüşü pahalı olan şeyler ilk dilimde yer alır:** tenant izolasyonu, yetki modeli, action/query kaydı, audit, kullanım defteri, sızıntı testleri, eval kapıları. Bunlar sonradan eklenemez.
3. **Geri dönüşü ucuz olan şeyler ertelenir:** faturalama arayüzü, Agent Studio arayüzü, workflow builder, ek sağlayıcılar, ek connector'lar.
4. **Kabul kapıları ölçülebilirdir** ve bir sonraki kilometre taşına geçişin koşuludur.
5. **Uzun onay süreçleri erken başlar** (platform API başvuruları, hukuk danışmanlığı), kod yazımını beklemez.

## Fazlar ve bağımlılıklar

```mermaid
flowchart LR
  P0["Phase 0<br/>Araştırma ve kararlar"] --> P05["Phase 0.5<br/>PoC sprint"]
  P05 --> M1["M1<br/>İnce dikey dilim"]
  M1 --> M2["M2<br/>İlk satılabilir akış"]
  M2 --> M3["M3<br/>Pilot"]
  M3 --> M4["M4<br/>Ticari SaaS hazırlığı"]
  M4 --> M5["M5<br/>Otonom operasyonlar"]
  M5 --> M6["M6<br/>Büyüme paketi"]
  M6 --> M7["M7<br/>Genişleme"]
  M2 -.-> APP["Platform API başvuruları"]
  APP -.-> M6
  P05 -.-> LEG["Hukuk: KVKK, sağlayıcı koşulları"]
  LEG -.-> M3
```

| Faz | Amaç | Tahmini süre | Önkoşul |
|---|---|---|---|
| Phase 0 | Araştırma, karar matrisi, PoC planı | Tamamlandı (owner kararı bekliyor) | — |
| Phase 0.5 | Dalga 1 PoC'leri, PoC-1 ve PoC-10; ADR'lerin kesinleşmesi; PRD'nin tamamlanması | Tek mühendisle 6–9 hafta; iki kişiyle paralel 4–6 hafta | Owner kararları O-01…O-05, O-12 |
| M1 | İnce dikey dilim | 6–8 hafta | PoC-1, 2, 3, 4, 10 geçmiş |
| M2 | İlk satılabilir akış | 8–10 hafta | M1 kapıları; PoC-5, 6, 7 geçmiş |
| M3 | Pilot | 8–10 hafta | M2 kapıları; PoC-8 geçmiş; hukuki hazırlık |
| M4 | Ticari SaaS hazırlığı | 6–8 hafta | Pilot geri bildirimi; PoC-9 geçmiş |
| M5 | Otonom operasyonlar | Pilot verisine göre | M4 |
| M6 | Büyüme paketi | Platform onaylarına bağlı | Başvurular onaylanmış |
| M7 | Genişleme | Sürekli | — |

## Phase 0.5 — PoC sprint

Kapsam [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) içindedir. İki dalga:

- **Dalga 1 (temel, M1'in ön koşulu):** ortak sentetik veri seti ve asgari eval altyapısı; PoC-4 tenant izolasyonu, PoC-2 modül sözleşmesi ve veri keşfi, PoC-3 yetkili araç çalıştırma ve `ProposedAction`. Runtime ve kimlik doğrulama seçimi M1'i etkilediği için PoC-1 ve küçük kapsamlı PoC-10 da bu fazda tamamlanır.
- **Dalga 2 (M1 ile paralel, ilgili kilometre taşının ön koşulu):** PoC-5 özel alanlar ve pack, PoC-6 belge benchmark'ı ve PoC-7 hafıza M2'yi; PoC-8 dayanıklı ajan çalıştırma M3'ü; PoC-9 sağlayıcı uyumu ve maliyet M4'ü kapılar.

PoC planı toplam eforu tek mühendis için ardışık 65–104 iş günü olarak tahmin ediyor; bu yüzden bütün PoC'ler M1'den önce bitirilmez. Phase 0.5'in payı (ortak altyapı, PoC-1, 2, 3, 4, 10) yaklaşık 29–46 iş günüdür; bu, tek mühendis için 6–9 hafta demektir. PoC-6 için belge toplama ve etiketleme uzun sürer; dalga 1 sırasında başlatılır.

Aynı dönemde, koddan bağımsız: Anthropic ve OpenRouter'a yazılı koşul soruları; KVKK danışmanlığı; ilk dikey için müşteri görüşmeleri.

**Çıkış kapısı:** bu fazdaki her PoC'nin yazılı sonucu ve karar matrisinde durum değişikliği; kabul edilen kararlar için ADR; PRD tamamlanmış; M1 backlog'u kabul kriterleriyle hazır; CI iskeleti (lint, tip kontrolü, test, sınır denetimi, lisans ve sır taraması) hazır.

## M1 — İnce dikey dilim ("walking skeleton")

**Gösterilecek senaryo:** İki ayrı şirket (tenant) sisteme girer. Bir depo sorumlusu asistana "kritik seviyenin altındaki ürünleri ve tedarikçilerini göster" der; asistan iki modülden veri getirip tablo olarak sunar. "Bu üründen 50 adedi merkez depodan şubeye transfer et" dediğinde asistan işlemi önizlemeyle önerir, kullanıcı onaylar, işlem gerçekleşir ve audit kaydına düşer. Yetkisi olmayan kullanıcı aynı isteği yaptığında asistan işlemi öneremez ve nedenini söyler.

**Kapsam:**
- Tenancy, kimlik doğrulama (auth portu), organizasyon, departman, rol ve veri kapsamı; "neden erişebiliyor" açıklaması.
- Module Registry ve iki modül: cari/CRM-lite (müşteri, tedarikçi, kişi) ve katalog/stok (ürün, SKU, depo, stok hareketi).
- Tek action/query kaydı; REST/OpenAPI ve AI araçlarının kayıttan türetilmesi; tipli sorgu katmanı.
- `AgentRuntime`, model gateway (tek sağlayıcı), `UIBlock` ve `ProposedAction` protokolü; uygulama içi asistan paneli.
- Audit kaydı; kullanım defteri; outbox.
- Arayüz kabuğu: tablo, form, detay paneli; TR + EN.
- CI: iki-tenant sızıntı paketi, AI eval paketi, otomatik deploy ve rollback.

**Kabul kapıları:**
- Sızıntı paketi: her tablo, her API rotası ve her AI aracı için iki-tenant testi; geçme oranı %100. Kapının kendisi bilerek bozularak kırmızıya döndüğü gösterilmiş.
- Eval paketi: yetki doğruluğu, tenant izolasyonu ve yinelenen işlem önleme %100; araç seçimi ve iş verisi doğruluğu için PoC'de belirlenen eşikler.
- Üçüncü bir örnek modül, AI koduna dokunulmadan asistan tarafından kullanılabiliyor.
- Görev başına maliyet ve gecikme ölçülüyor ve defterde görünüyor.

## M2 — İlk satılabilir akış

**Gösterilecek senaryo:** Müşteriden gelen bir sipariş talebi (PDF) sisteme yüklenir; sistem belgeyi okur, müşteriyi ve ürünleri eşleştirir, belirsiz alanları işaretler. Satış temsilcisi asistandan teklif hazırlamasını ister; teklif onaylanınca siparişe döner, stok rezerve edilir, sevk kaydı oluşur. Stok yetersizse asistan satın alma talebi önerir.

**Kapsam:**
- Sales (teklif, sipariş, sevk), Procurement (talep, sipariş, mal kabul), stok rezervasyonu.
- Belge yaşam döngüsü ve değişmezlik kuralları; para birimi, vergi ve birim işlemleri.
- Document Intelligence hattı: belge girişi, deterministik ayrıştırma, çıkarım, doğrulama, inceleme kuyruğu. Tedarikçi faturası bu aşamada eşleştirilmiş taslak kayıt olarak kalır; cari hesaba işlenmesi M3'tedir.
- Veri içe aktarma: cari, ürün ve açılış stoku için CSV/Excel içe aktarma (doğrulama ve önizlemeyle).
- Özel alanlar; görünüm ve form konfigürasyonu.
- **Industry Pack v0 "toptan/dağıtım"**: roller, izinler, özel alanlar, görünümler, belge şemaları; dry-run ve uygulama günlüğüyle. Ajan şablonları pack'e M3'te, workflow şablonları M5'te eklenir.
- Bağlama duyarlı asistan (kayıt ve ekran bağlamı) ve conversation workspace'in ilk sürümü.
- Hafıza: organizasyon ve kullanıcı fact'leri; hybrid retrieval.
- Güvenilmeyen içerik etiketi (taint): belge girişiyle birlikte bu aşamada başlar; belgeden gelen içerikle çalışan asistan oturumunda yazma işlemleri onaya yükselir. Otonom ajan politikasıyla birleşimi M3'tedir.

**Kabul kapıları:**
- Akış, asistanla ve asistansız (klasik arayüzle) uçtan uca tamamlanıyor.
- Finans ve stok belgelerinde değişmezlik testleri; stok bakiyesi hareketlerden yeniden hesaplanabiliyor.
- Belge çıkarımı PoC-6'da belirlenen eşikleri üretim hattında da tutuyor; her çıkarılan alan kaynağına bağlanıyor.
- Pack kaldırılıp yeniden uygulandığında veri kaybı sıfır.
- Bu noktada platform API başvuruları (karar O-10'a göre) başlatılır.

## M3 — Pilot

**Gösterilecek senaryo:** Gerçek bir şirket sistemi kendi verisiyle kullanır. Kurulumda AI, şirket sahibine sorular sorarak bir konfigürasyon önerir; sahip önizleyip onaylar. Düşük stok ajanı her sabah stokları kontrol edip satın alma talebi taslakları hazırlar; teklif takip ajanı yanıtlanmamış teklifler için e-posta taslağı önerir. Gelen e-Fatura otomatik eşleştirilir.

**Kapsam:**
- `AgentRunExecutor`: zamanlanmış ve olay tetiklemeli ajanlar; adım günlüğü; durdurma, iptal ve bütçe; ajan tanımı konfigürasyon olarak.
- Risk kademeli otonomi politikası ve taint takibi.
- Integration Hub: connector sözleşmesi, OAuth modülü, Microsoft 365 e-posta (şirket ajan hesabı ve kullanıcı hesabı ayrı), IMAP/SMTP, bir e-belge özel entegratörü.
- Finance-lite: cari hesap, fatura, tahsilat ve ödeme; muhasebeciye dışa aktarım dosyası.
- Pilot müşterinin mevcut verisinin taşınması.
- Configuration Engine: AI destekli kurulum (pack + tenant override, önizleme, onay).
- Operasyon: yedekleme ve geri yükleme provası, tenant dışa aktarma ve kalıcı silme, izleme.
- Bir SaaS pilot tenant'ı ve bir özel kurulum provası.

**Kabul kapıları:**
- Dayanıklılık test paketi (çökme, yeniden başlatma, yinelenen yan etki) geçiyor.
- Güvenlik kapıları: [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md) içindeki "gerçek veri öncesi" listesi tamam; bağımsız güvenlik incelemesi yapılmış.
- Hukuki hazırlık: veri işleme sözleşmeleri, alt işleyen listesi, aydınlatma metinleri (hukuk danışmanıyla).
- Geri yükleme provası başarılı; özel kurulum aynı image ile kurulmuş ve yükseltilmiş.
- Pilot başarı ölçütleri ([PRD](../product/PRD.md)) tanımlı ve ölçülüyor.

## M4 — Ticari SaaS hazırlığı

Self-service kayıt ve otomatik tenant kurulumu; planlar, seat ve modül hakları, kullanım bazlı faturalama; BYOK; ikinci LLM sağlayıcısı; süper admin paneli (tenant, lisans, kullanım, sağlık, destek erişimi); SSO; durum sayfası ve destek süreçleri.

**Kabul kapısı:** bir müşteri insan müdahalesi olmadan kayıt olup ilk iş senaryosunu tamamlayabiliyor; fatura kullanım defteriyle mutabık.

## M5 — Otonom operasyonlar

Agent Studio arayüzü; kısıtlı workflow builder (yalnız ilan edilmiş action ve event'lerle); ek tetikleyiciler (webhook, eşik, kayıt değişikliği); ek connector'lar (pazaryeri, ödeme, mesajlaşma); MCP gateway'in tenant'lara açılması; rapor ve dashboard konfigürasyonu.

## M6 — Büyüme paketi

Pazarlama, SEO, sosyal medya, içerik ve analitik. Platform onaylarına ve her platformun AI ile veri saklama koşullarına bağlıdır. İlk adım mevcut araçları bağlamaktır ("mevcut Matomo veya Mautic'inizi bağlayın"); yeniden yazmak değil.

## M7 — Genişleme

Ek sektör pack'leri; ikinci ve üçüncü dikey; gelişmiş kurumsal özellikler; genel muhasebe defteri (karar O-11); mobil uygulama.

## Ertelenen işlevler

| İşlev | Ertelendiği yer | Neden |
|---|---|---|
| Faturalama arayüzü, self-service kayıt | M4 | Ölçüm ilk günden var; arayüz pilot sonrası |
| Agent Studio arayüzü, workflow builder | M5 | Ajanlar M3'te konfigürasyonla çalışır |
| Module Builder, Dashboard/Report Builder | M5 sonrası | Inner-platform riski |
| Knowledge graph, harici hafıza kütüphanesi | Ölçülen ihtiyaçla | V1'de PostgreSQL yeterli görünüyor |
| Bağımsız OCR motoru | PoC-6 sonucuna göre | Benchmark karar verir |
| Ayrı yetkilendirme servisi (OpenFGA) | Ölçülen ihtiyaçla | RBAC + kapsam yeterli |
| Pazarlama, SEO, sosyal medya | M6 | Platform onayları ve koşulları |
| Genel muhasebe, bordro, üretim, İK | M7 | Kapsam |
| Mobil uygulama | M7 | API-first sayesinde sonradan eklenebilir |
| Yerel/self-hosted LLM, air-gapped kurulum | Karar O-03 ve O-05'e göre | Kalite ve operasyon belirsizliği |

## Brief'teki yol haritasıyla karşılaştırma

| Brief | Bu yol haritası |
|---|---|
| Phase 1 Platform Foundation | M1'e, yalnız ilk senaryonun gerektirdiği kadar |
| Phase 2 AI Core | M1 (runtime, gateway, veri erişimi), M2 (hafıza, belge) |
| Phase 3 Business Core | M1 (cari, stok), M2 (satış, satın alma, belge), M3 (ön muhasebe) |
| Phase 4 Autonomous Operations | M3 (ajan çalıştırma, e-posta), M5 (Studio, workflow builder) |
| Phase 5 Growth Suite | M6 |
| Phase 6 Commercial Platform | Pack'ler M2'ye, Configuration Engine M3'e, faturalama M4'e |
| Phase 7 Expansion | M7 |
