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
  P0["Phase 0<br/>Araştırma ve kararlar"] --> M1P["M1 platform kısmı"]
  P0 --> P05["Runtime PoC'si<br/>PoC-0 ve PoC-1"]
  M1P --> M1["M1<br/>İnce dikey dilim"]
  P05 --> M1
  M1 --> M2["M2<br/>İlk satılabilir akış"]
  M2 --> M3["M3<br/>Pilot"]
  M3 --> M4["M4<br/>Ticari SaaS hazırlığı"]
  M4 --> M5["M5<br/>Otonom operasyonlar"]
  M5 --> M6["M6<br/>Büyüme paketi"]
  M6 --> M7["M7<br/>Genişleme"]
  M2 -.-> APP["Platform API başvuruları"]
  APP -.-> M6
  P0 -.-> LEG["Hukuk: KVKK, sağlayıcı koşulları"]
  LEG -.-> M3
```

| Faz | Amaç | Tahmini süre | Önkoşul |
|---|---|---|---|
| Phase 0 | Araştırma, karar matrisi, PoC planı | Tamamlandı (owner kararı bekliyor) | — |
| Runtime PoC'si | PoC-0 ortak altyapı ve PoC-1 dört adaylı runtime karşılaştırması; M1'in platform kısmıyla paralel | 13–21 iş günü | Owner kararları O-01, O-09, O-12; API bütçesi |
| M1 | İnce dikey dilim (tenant izolasyonu, modül sözleşmesi, `ProposedAction` ve auth denemesi M1'in içindedir) | Runtime PoC'si dahil: tek mühendisle 10–14 hafta, iki kişiyle 8–11 hafta | Owner kararları O-02, O-06, O-07, O-08. AI kısmı için PoC-1 sonucu |
| M2 | İlk satılabilir akış | 8–10 hafta | M1 kapıları; PoC-5 ve 6 geçmiş; hafıza özelliği için PoC-7 |
| M3 | Pilot | 8–10 hafta | M2 kapıları; PoC-8 geçmiş; hukuki hazırlık |
| M4 | Ticari SaaS hazırlığı | 6–8 hafta | Pilot geri bildirimi; sağlayıcı ve maliyet ölçümleri (PoC-9) |
| M5 | Otonom operasyonlar | Pilot verisine göre | M4 |
| M6 | Büyüme paketi | Platform onaylarına bağlı | Başvurular onaylanmış |
| M7 | Genişleme | Sürekli | — |

## Runtime PoC'si ve M1'e hazırlık

Kapsam ve öncelik [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) içindedir. Owner geri bildirimiyle PoC'ler yeniden önceliklendirildi: **M1'in başlamasını bloke eden PoC yoktur.**

- **Bloke eden tek konu:** agent runtime seçimi (PoC-1, dört aday) ve onun ihtiyaç duyduğu ortak altyapı (PoC-0). Bu, yalnız M1'in AI kısmını bekletir; M1'in platform kısmı paralel başlar.
- **M1'e alınanlar:** tenant izolasyonu, modül sözleşmesi ve veri keşfi, `ProposedAction` ve auth denemesi artık ayrı PoC değil, M1'in ilk işleridir. Kabul kriterleri M1 kapısıdır.
- **Sonraki kapılar:** PoC-5 ve PoC-6 M2'yi, PoC-7 yalnız M2'nin hafıza özelliğini, PoC-8 M3'ü kapılar. PoC-9 sürekli ölçümdür.

İlk sürümde M1 öncesi PoC payı 29–46 iş günüydü; şimdi 13–21 iş günü ve M1 ile paralel. Hepsi tahmindir.

Aynı dönemde, koddan bağımsız: Anthropic ve OpenRouter'a yazılı koşul soruları; KVKK danışmanlığı; ilk dikey için müşteri görüşmeleri; PoC-6 için belge toplama.

**M1 başlamadan hazır olması gerekenler (PoC değil):** owner kararları; kabul edilen kararların ADR'leri; PRD; kabul kriterli M1 backlog'u; CI iskeleti ve geliştirme işleyişi ([DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md)); geliştirme ve staging ortamı ([DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md)).

**Geliştirme temposu.** M1'in çekirdek işleri (tenancy, yetki, kayıt, runtime sınırı) az sayıda ajanla yapılır; agent swarm, çekirdek oturduktan sonra M2'de modüller çoğalırken devreye girer (D-105).

## M1 — İnce dikey dilim ("walking skeleton")

**Gösterilecek senaryo:** İki ayrı şirket (tenant) sisteme girer. Bir depo sorumlusu asistana "kritik seviyenin altındaki ürünleri ve tedarikçilerini göster" der; asistan iki modülden veri getirip tablo olarak sunar. "Bu üründen 50 adedi merkez depodan şubeye transfer et" dediğinde asistan işlemi önizlemeyle önerir, kullanıcı onaylar, işlem gerçekleşir ve audit kaydına düşer. Yetkisi olmayan kullanıcı aynı isteği yaptığında asistan işlemi öneremez ve nedenini söyler.

**Kapsam:**
- Tenancy, kimlik doğrulama (auth portu), organizasyon, departman, rol ve veri kapsamı; "neden erişebiliyor" açıklaması.
- Module Registry ve iki modül: cari/CRM-lite (müşteri, tedarikçi, kişi) ve katalog/stok (ürün, SKU, depo, stok hareketi, ürünün tercih edilen tedarikçisi).
- Tek action/query kaydı; REST/OpenAPI ve AI araçlarının kayıttan türetilmesi; tipli sorgu katmanı.
- `AgentRuntime`, model gateway (tek sağlayıcı), `UIBlock` ve `ProposedAction` protokolü; uygulama içi asistan paneli.
- Audit kaydı; kullanım defteri; iş verisiyle aynı transaction'da yazılan olaylar (pg-boss).
- Arayüz kabuğu: tablo, form, detay paneli; TR + EN.
- CI: iki-tenant sızıntı paketi, AI eval paketi, hedefli testler gölge modda, otomatik deploy ve rollback.
- Ortam: tek Hetzner sunucusunda Compose, Cloudflare Tunnel arkasında; akış yanıtlarının Tunnel üzerinden çalıştığı doğrulanmış.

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
