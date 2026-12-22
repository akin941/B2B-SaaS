# Revised Delivery Roadmap — AI Business OS

Durum: Proposed — owner kararlarıyla (D-107, D-108) yeniden yazıldı, 2026-12-22

## Özet

Bu sürüm iki owner kararına göre yeniden yazıldı:

- **D-107:** ilk dikey profesyonel hizmet şirketleridir; pilot, mevcut şirkete benzeyen firmalardır. Mevcut iç sisteme özgü analiz araçları, denetim algoritmaları ve sektörel iş mantığı kapsam dışıdır.
- **D-108:** tek insan geliştirici ve ürün sahibi vardır; geliştirme Claude Code ve paralel ajanlarla yürür; ChatGPT bağımsız inceleme desteği verir. Kesin pilot tarihi yoktur.

Bu yüzden yol haritasında **insan-hafta tahmini yoktur**. İş, gösterilebilir küçük artımlara bölünmüştür; takvim tahmini ilk artımlarda ölçülen hızdan üretilecektir.

Brief'teki ilk öneri yatay katmanlarla ilerliyordu (platform → AI çekirdeği → iş modülleri). Bu yapı korunmadı: her kilometre taşı uçtan uca çalışan bir iş senaryosu teslim eder (D-101).

## 1. Tek insan ve AI ajanları modeliyle planlama

İnsan mühendis ekibinde kıt kaynak kod yazma kapasitesidir. Bu modelde kod yazma kapasitesi boldur; kıt olan **tek insanın dikkatidir**. Plan buna göre kurulur.

### İnsanın yapması gerekenler

| İş | Neden devredilemez |
|---|---|
| Ürün ve mimari kararları, ADR onayı | Yön ve sorumluluk |
| Yüksek riskli değişikliklerin incelenmesi: yetki, tenancy, migration, finansal kural, CI kapı dosyaları | Hata bedeli yüksek; ajan incelemesi tek başına yetmez |
| Pilot şirketle domain keşfi ve geri bildirim | Gerçek ihtiyacı yalnız insan doğrular |
| Hukuki ve ticari işler: sağlayıcı koşulları, KVKK, sözleşmeler, hesaplar, bütçe | Tüzel kişi adına işlem |
| Üretim ortamı, olay müdahalesi, geri yükleme provasının sonucu | Gerçek müşteri verisinin sorumluluğu |

Bunların dışındaki her şey (uygulama, test, mekanik dönüşüm, doküman, ilk inceleme, araştırma) ajanlara devredilir.

### Planlama kuralları

1. **Küçük artımlar.** Her artım tek başına gösterilebilir ve kabul kriterlidir. Bir artım bitmeden bir sonrakinin yüksek riskli işi açılmaz.
2. **Eşzamanlı iş sınırı insan dikkatine göre.** İnsan incelemesi bekleyen iş sayısı sınırlıdır; sınır dolunca yeni yüksek riskli iş başlatılmaz, ajanlar düşük riskli işe yönlendirilir. Başlangıç sınırı ilk artımlarda ölçülerek belirlenir.
3. **Otomatik kapı, insan incelemesinin yerini alabildiği her yerde alır.** Düşük riskli değişiklik kapılar ve ajan incelemesiyle birleşir ([DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md)).
4. **Çekirdek az ajanla, modüller çok ajanla.** Tenancy, yetki, kayıt ve runtime sınırı paralelleşmez; sözleşmesi hazır modüller paralelleşir (D-105).
5. **Asgari operasyon.** Tek kişinin işletebileceğinden fazlası kurulmaz: yedek doğrulaması ve izleme otomatik, özel kurulum ve çok bölgeli yapı ertelenmiş.
6. **Bağımsız inceleme belirli noktalarda.** Her kilometre taşının mimari kararları ve yüksek riskli tasarımlar, uygulamadan önce bağımsız incelemeden geçer (§7).
7. **Takvim ölçümden sonra.** İlk üç artımın sonunda hız ölçülür ve kalan artımlar için ilk tahmin üretilir; her kilometre taşında güncellenir (§8).

## 2. Fazlar ve bağımlılıklar

```mermaid
flowchart LR
  P0["Phase 0<br/>Araştırma ve kararlar"] --> DK["Domain keşfi<br/>ve PRD"]
  P0 --> RP["Runtime PoC'si<br/>PoC-0 ve PoC-1"]
  DK --> M1["M1<br/>İnce dikey dilim"]
  RP -->|"yalnız AI artımları"| M1
  M1 --> M2["M2<br/>İlk satılabilir akış"]
  M2 --> M3["M3<br/>Pilot"]
  M3 --> M4["M4<br/>Ticari SaaS hazırlığı"]
  M4 --> M5["M5<br/>Otonom operasyonlar"]
  M5 --> M6["M6<br/>İkinci pack ve büyüme"]
  P0 -.-> LEG["Hukuk: KVKK, sağlayıcı koşulları"]
  LEG -.-> M3
```

| Faz | Amaç | Büyüklük | Önkoşul |
|---|---|---|---|
| Phase 0 | Araştırma, karar matrisi, planlar | Tamamlandı; kararlar tek tek değerlendiriliyor | — |
| Domain keşfi ve PRD | İlk pack'in genel yeteneklerle tanımlanması | Küçük; insan zamanı ağırlıklı | D-107 |
| Runtime PoC'si | Dört adaylı runtime karşılaştırması | Orta; M1'in platform artımlarıyla paralel | O-01, O-09, API bütçesi |
| M1 | İnce dikey dilim | 6 artım | O-06, O-07, O-08; AI artımları için PoC-1 |
| M2 | İlk satılabilir akış | 6–7 artım | M1 kapıları; PoC-5 ve PoC-6; hafıza için PoC-7 |
| M3 | Pilot | 6–7 artım | M2 kapıları; PoC-8; hukuki hazırlık |
| M4 | Ticari SaaS hazırlığı | Pilot verisine göre | Pilot geri bildirimi |
| M5 | Otonom operasyonlar | Pilot verisine göre | M4 |
| M6 | İkinci pack ve büyüme paketi | — | Pazar ve platform onayları |

Artım sayıları kapsam göstergesidir; süre değildir.

## 3. Domain keşfi

Owner'ın notu: mevcut şirket yalnız bir denetim firması değil, aracı ihracatçı ve dış ticaret sermaye şirketidir; bu kavram mevcut sistemde oturmamıştır. İlk pack bu hatayı tekrarlamamalıdır.

Keşfin amacı pilot şirketin süreçlerini ürüne taşımak değil, **başka profesyonel hizmet şirketlerinde de geçerli olan ortak çekirdeği** ayırmaktır. Beklenen çıktı: ortak yetenek listesi, pilot şirkete özgü olup konfigürasyonla karşılanacaklar ve kapsam dışı kalacaklar.

Ön hipotez (keşifle doğrulanacak): ortak çekirdek altı yetenekten oluşur.

| Yetenek | Genel karşılığı |
|---|---|
| Karşı taraf firmalar | Müşteri ve ilişkili firmalar; çok seviyeli, türü olan ilişkiler; çalışma durumu |
| İş dosyası | Bir firma için, bir dönemde yürütülen iş; ekip, durum, son tarih |
| Beklenen ve gelen belgeler | İş dosyasına göre beklenen belge listesi; geldi, eksik, uygulanamaz |
| İnceleme ve bulgu | Belge veya kayıt üzerinde inceleme, bulgu, risk işareti |
| Görev ve atama | Kontrol listeleri, görevler, sorumlular |
| Raporlama | Dönem ve firma bazında durum |

Her gereksinim şu sorudan geçer: **başka bir profesyonel hizmet şirketi de bunu ister mi?** Geçmeyen ya tenant konfigürasyonuna iner (özel alan, belge tipi, kontrol listesi şablonu) ya da kapsam dışı kalır. Pilot şirkete özgü analiz araçları kendi mevcut sisteminde kalır.

## 4. Runtime PoC'si ve M1'e hazırlık

Kapsam ve öncelik: [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md). **M1'in başlamasını bloke eden PoC yoktur.**

- **Bloke eden tek konu:** agent runtime seçimi (PoC-1, dört aday) ve ortak altyapısı (PoC-0). Yalnız M1'in AI artımlarını bekletir.
- **M1'e alınanlar:** tenant izolasyonu, modül sözleşmesi ve veri keşfi, `ProposedAction` ve auth denemesi M1'in artımlarıdır; kabul kriterleri M1 kapısıdır.
- **Sonraki kapılar:** PoC-5 ve PoC-6 M2'yi, PoC-7 yalnız M2'nin hafıza özelliğini, PoC-8 M3'ü kapılar. PoC-9 sürekli ölçümdür.

Aynı dönemde, koddan bağımsız ve insan zamanı gerektiren işler: Anthropic ve OpenRouter'a yazılı koşul soruları; KVKK danışmanlığı; belge benchmark'ı için örnek belgelerin toplanması.

**M1 başlamadan hazır olması gerekenler:** kalan owner kararları (O-06, O-07, O-08); kabul edilen kararların ADR'leri; domain keşfinin çıktısı ve PRD; kabul kriterli M1 backlog'u; geliştirme işleyişi ([DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md)).

## 5. Kilometre taşları

### M1 — İnce dikey dilim

**Gösterilecek senaryo:** İki ayrı şirket (tenant) sisteme girer ve birbirini göremez. Bir yönetici asistana "bu dönem teslim tarihi geçen görevleri ve ilgili müşteri firmaları göster" der; asistan iki modülden veri getirip tablo olarak sunar. "Bu görevleri şu uzmana ata" dediğinde asistan işlemi önizlemeyle önerir, yönetici onaylar, işlem gerçekleşir ve audit kaydına düşer. Yetkisi olmayan kullanıcı aynı isteği yaptığında asistan işlemi öneremez ve nedenini söyler.

| Artım | İçerik | Gösterim | Ajan paralelliği |
|---|---|---|---|
| A1 İskelet | Monorepo, CI kapıları (hedefleme gölge modda), staging'e otomatik deploy ve rollback, tenant, kimlik doğrulama, organizasyon ağacı, sızıntı paketinin ilk hâli | İki tenant giriş yapar; biri diğerinin verisine ulaşamaz ve bunu test kanıtlar | Düşük |
| A2 Yetki | Roller, izin kataloğu, veri kapsamı, "neden erişebiliyor" açıklaması | Aynı ekran iki farklı rolde farklı görünür; açıklama ekranı nedenini gösterir | Düşük |
| A3 Kayıt ve ilk modül | Action/query kaydı; karşı taraf firmalar modülü (firma, çok seviyeli ilişki, kişi); REST ve arayüz | Firma ağacı tabloda ve detay panelinde | Orta |
| A4 İkinci modül | İş dosyası ve görevler modülü (dönem, ekip, görev, kontrol listesi) | Bir firmaya iş dosyası açılır, görevler atanır | Orta |
| A5 Asistan: okuma | Seçilen runtime bağdaştırıcısı, model gateway, tipli sorgu, tablo çıktısı, kullanım defteri | Modüller arası soru yanıtlanır; maliyet defterde görünür | Düşük; PoC-1 sonucu gerekir |
| A6 Asistan: yazma | `ProposedAction`, üç yazma action'ı (görev oluştur, görev ata, iş dosyası durumunu güncelle), audit | Senaryonun tamamı | Düşük |

Hızın ilk ölçümü A1–A3 sonunda yapılır (§8).

**Kabul kapıları:**
- Sızıntı paketi: her tablo, her API rotası ve her AI aracı için iki-tenant testi; geçme oranı %100. Kapının kendisi bilerek bozularak kırmızıya döndüğü gösterilmiş.
- Eval paketi: yetki doğruluğu, tenant izolasyonu ve yinelenen işlem önleme %100; araç seçimi ve iş verisi doğruluğu için PoC-1'de belirlenen eşikler.
- Üçüncü bir örnek modül, AI koduna dokunulmadan asistan tarafından kullanılabiliyor.
- Görev başına maliyet ve gecikme ölçülüyor.
- Akış yanıtları Cloudflare Tunnel arkasında çalışıyor ([DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md)).

### M2 — İlk satılabilir akış

**Gösterilecek senaryo:** Bir müşteri firma için yeni dönem iş dosyası açılır; sistem beklenen belgeleri listeler. Belgeler yüklendikçe sistem sınıflandırır, alanlarını çıkarır, eksik ve belirsiz olanları işaretler. Uzman belgeleri inceler ve bulgularını yazar. Yönetici asistandan dönem özet raporu ister; asistan iş dosyasındaki kayıtlardan taslağı hazırlar ve her ifadeyi kaynağına bağlar.

| Artım | İçerik |
|---|---|
| B1 Belgeler | Dosya, sürüm, önizleme, temiz portal rotaları, ön imzalı URL ile yükleme |
| B2 Beklenen belgeler | Belge tipleri, iş dosyasına göre beklenen liste, "geldi, eksik, uygulanamaz" durumları |
| B3 Document Intelligence | Deterministik ayrıştırma, sınıflandırma, şemaya çıkarım, doğrulama, inceleme kuyruğu; güvenilmeyen içerik etiketi (taint) |
| B4 İnceleme ve bulgu | İnceleme kaydı, bulgu, risk işareti (kurallar tenant konfigürasyonu; pilot şirkete özgü algoritma yok) |
| B5 Konfigürasyon | Özel alanlar, görünüm ve form ayarları; **Industry Pack v0 "profesyonel hizmetler"** (roller, izinler, iş dosyası türleri, kontrol listesi şablonları, belge tipleri ve şemaları) |
| B6 Veri içe aktarma | Firma, kişi ve açık iş dosyaları için CSV/Excel içe aktarma |
| B7 Rapor ve hafıza | Kaynak gösteren dönem raporu taslağı: iş dosyası kayıtlarından üretilir, hafızaya bağlı değildir. Hafıza kısmı (firma ve kullanıcı fact'leri, hybrid retrieval) PoC-7'ye bağlıdır; gecikirse yalnız o kısım M3'e kayar |

**Kabul kapıları:**
- Akış, asistanla ve asistansız uçtan uca tamamlanıyor.
- Belge çıkarımı PoC-6'da belirlenen eşikleri tutuyor; her çıkarılan alan kaynağına bağlanıyor.
- Pack kaldırılıp yeniden uygulandığında veri kaybı sıfır.
- Pack içeriğinde pilot şirkete özgü hiçbir iş mantığı yok; "başka bir profesyonel hizmet şirketi de ister mi?" denetiminden geçmiş.

Bu aşamada swarm gerçek hız verir: modüller ve ekranlar, sözleşmeleri hazır olduğu için paralel ilerler.

### M3 — Pilot

**Gösterilecek senaryo:** Pilot şirket sistemi kendi verisiyle kullanır. Kurulumda AI sorular sorarak bir konfigürasyon önerir; yönetici önizleyip onaylar. Eksik belge ajanı her sabah bekleyen belgeleri kontrol edip müşteriye gidecek hatırlatma e-postalarının taslağını hazırlar; son tarih ajanı yaklaşan görevleri sorumlulara bildirir; haftalık durum raporu ajanı yöneticiye özet çıkarır.

| Artım | İçerik |
|---|---|
| C1 Ajan çalıştırma | Zamanlanmış ve olay tetiklemeli ajanlar; ince adım günlüğü; durdurma, iptal, bütçe |
| C2 Otonomi politikası | Risk kademeleri; taint ile birleşim; yüksek riskli alanlarda zorunlu insan onayı |
| C3 E-posta | Microsoft 365 ve IMAP/SMTP; şirket ajan hesabı ve kullanıcı hesabı ayrı kimlikler |
| C4 Dış paydaş girişi | Müşteri firmanın kendi belgelerini yüklemesi; yalnız kendi iş dosyalarını görmesi |
| C5 Configuration Engine | AI destekli kurulum: pack ve tenant override, önizleme, onay |
| C6 Operasyon | Otomatik yedek doğrulaması ve geri yükleme provası, tenant dışa aktarma ve kalıcı silme, izleme ve alarm |
| C7 Hizmet faturası (pilot ihtiyacına bağlı) | Hizmet faturası ve tahsilat takibi; e-belge entegratörü; muhasebeciye dışa aktarım |

**Kabul kapıları:**
- Dayanıklılık test paketi (çökme, yeniden başlatma, yinelenen yan etki) geçiyor.
- [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md) içindeki "gerçek veri öncesi güvenlik kapıları" tamam; bağımsız güvenlik incelemesi yapılmış.
- Hukuki hazırlık: veri işleme sözleşmeleri, alt işleyen listesi, aydınlatma metinleri.
- Geri yükleme provası başarılı ve süresi kayıtlı.
- Pilot başarı ölçütleri ([PRD](../product/PRD.md)) tanımlı ve ölçülüyor.

Pilot şirkete özgü analiz araçları ve denetim algoritmaları kendi mevcut sisteminde kalır; pilot, platformun genel pack'ini kullanır.

### M4 — Ticari SaaS hazırlığı

Self-service kayıt ve otomatik tenant kurulumu; planlar, kullanıcı ve modül hakları, kullanım bazlı faturalama; BYOK; süper admin paneli; SSO; destek süreçleri.

**Kabul kapısı:** bir müşteri insan müdahalesi olmadan kayıt olup ilk iş senaryosunu tamamlayabiliyor; fatura kullanım defteriyle mutabık. **Ön koşul:** tek kişinin dış müşterilere hizmet taahhüdü verebilmesi için destek ve nöbet modeli tanımlanmış (§6).

### M5 — Otonom operasyonlar

Agent Studio arayüzü; kısıtlı workflow builder; ek tetikleyiciler; ek connector'lar; MCP gateway'in tenant'lara açılması; rapor ve dashboard konfigürasyonu.

### M6 — İkinci pack ve büyüme paketi

İkinci Industry Pack, ortak modüllerin yeniden kullanılabilirliğini kanıtlar: aday ticaret ve dağıtım (stok, satış, satın alma). Hangi pack'in ikinci olacağı pazar verisiyle seçilir. Pazarlama, SEO ve sosyal medya modülleri platform onaylarına ve koşullarına bağlıdır.

## 6. Tek kişilik modelin riskleri ve önlemleri

| Risk | Önlem |
|---|---|
| Tek kişiye bağımlılık: hastalık, izin, olay sırasında ulaşılamama | Yazılı kılavuzlar; otomatik yedek doğrulaması; acil durumda sistemi güvenli duruma alan (ajanları durduran, yazmayı kapatan) tek komut; ikinci bir erişim sahibi belirlenmesi |
| İnceleme kuyruğunun birikmesi | Eşzamanlı iş sınırı; risk sınıfı; düşük riskli işlerde kapı ve ajan incelemesiyle birleşme |
| Ajanların makul görünen ama yanlış kod üretmesi | Önce kabul testi; bağımsız inceleyen ajan; test kurcalama denetimi; yüksek riskli yollarda insan incelemesi |
| Gerçek müşteri verisiyle üretim işletmenin yükü | Pilot önce sahibin kendi şirketiyle; dış müşteri taahhüdü M4'teki destek modeli tanımlanmadan verilmez; özel kurulum ertelenir |
| Veritabanını kendi yönetmenin yükü | Yedek ve geri yükleme provası otomatik; sonuç alarmla bildirilir; yük taşınamaz hâle gelirse yönetilen veritabanına geçiş (O-18) |
| Karar ve bağlam kaybı (oturumlar arası) | Kararlar ADR'de, görev durumu issue ve PR'da; sohbet hafızasına dayanılmaz |
| Kapsamın pilot şirkete doğru kayması | D-107'deki genellik sorusu; pack içeriğinin M2 kabul kapısında denetlenmesi |
| Maliyetin görünmeden büyümesi (ajan token'ı, CI, eval API) | Birleşen PR başına maliyet izlenir; eval için ayrı anahtar ve aylık harcama sınırı |

## 7. Bağımsız inceleme

ChatGPT'nin bağımsız mimari değerlendirme ve teknik inceleme rolü belirli noktalara bağlanır; her PR'a değil.

| Ne zaman | Ne gönderilir |
|---|---|
| Her kilometre taşından önce | O kilometre taşının mimari kararları ve ADR taslakları |
| Yüksek riskli tasarımlardan önce | Yetki modeli, tenant izolasyonu, `ProposedAction` güvenliği, veri modeli değişiklikleri, migration planı |
| PoC sonuçlarında | Ölçüm raporu ve çıkarılan karar |
| İstek üzerine | Belirli bir PR'ın diff'i ve gereksinimi |

Kurallar:

- **Gönderilmez:** sırlar, kimlik bilgileri, müşteri verisi, pilot şirketin gerçek verisi veya iç sisteminin kodu.
- **İnceleme girdidir, karar değildir.** Bulgular doğrulanır; kabul edilen bulgu ADR'ye veya issue'ya işlenir, reddedilen gerekçesiyle kaydedilir.
- **Anlaşmazlıkta owner karar verir;** karar ve iki görüş ADR'de durur. İki AI arasında tur atlatılmaz.
- **Bağımsızlık korunur:** inceleyene önerilen çözüm değil, gereksinim ve tasarım verilir; "bunu onayla" yerine "bunda neyin yanlış olabileceğini bul" sorulur.

## 8. Hız ölçümü ve takvim

Takvim tahmini şu an verilmez. İlk ölçüm A1–A3 sonunda yapılır.

| Ölçüm | Ne için |
|---|---|
| Artım başına geçen takvim süresi ve harcanan insan saati | Kalan artımlar için tahmin |
| İnsan incelemesi bekleyen iş sayısı ve bekleme süresi | Eşzamanlı iş sınırının ayarı |
| Hazır → birleşti süresi; yeşile ulaşma süresi | CI'ın darboğaz olup olmadığı |
| Yeniden iş oranı: birleştikten sonra düzeltilen veya geri alınan değişiklikler | Ajan çıktısının kalitesi |
| Artım başına maliyet: ajan token'ı, CI, eval API | Bütçe |
| Kabul kapısından ilk denemede geçme oranı | Kabul kriterlerinin netliği |

Tahmin yöntemi: kalan artım sayısı × ölçülen artım süresi; çekirdek artımlar (A1, A2, A5, A6 türü) ile modül artımları (A3, A4, B türü) ayrı ortalamalarla. Tahmin her kilometre taşı sonunda güncellenir ve aralık olarak verilir.

## 9. Ertelenen işlevler

| İşlev | Ertelendiği yer | Neden |
|---|---|---|
| Stok, satış, satın alma modülleri | İkinci pack (M6) | İlk dikey profesyonel hizmetler (D-107) |
| Pilot şirkete özgü analiz araçları ve denetim algoritmaları | Kapsam dışı | D-107 |
| Özel kurulum | Pilot sonrası | Tek kişilik modelde destek yükü |
| Faturalama arayüzü, self-service kayıt | M4 | Ölçüm ilk günden var; arayüz pilot sonrası |
| Agent Studio arayüzü, workflow builder | M5 | Ajanlar M3'te konfigürasyonla çalışır |
| Module Builder, Dashboard/Report Builder | M5 sonrası | Inner-platform riski |
| Knowledge graph, harici hafıza kütüphanesi | Ölçülen ihtiyaçla | V1'de PostgreSQL yeterli görünüyor |
| Bağımsız OCR motoru | PoC-6 sonucuna göre | Benchmark karar verir |
| Ayrı yetkilendirme servisi | Ölçülen ihtiyaçla | RBAC ve kapsam yeterli |
| Pazarlama, SEO, sosyal medya | M6 | Platform onayları ve koşulları |
| Genel muhasebe, bordro, üretim, İK | M6 sonrası | Kapsam |
| Mobil uygulama | M6 sonrası | API-first sayesinde sonradan eklenebilir |
| Yerel LLM, air-gapped kurulum | O-03 ve O-05'e göre | Kalite ve operasyon belirsizliği |

## 10. Brief'teki yol haritasıyla karşılaştırma

| Brief | Bu yol haritası |
|---|---|
| Phase 1 Platform Foundation | M1'in A1–A3 artımları, yalnız ilk senaryonun gerektirdiği kadar |
| Phase 2 AI Core | M1 (runtime, gateway, veri erişimi), M2 (belge, hafıza) |
| Phase 3 Business Core | M1 ve M2: karşı taraf firmalar, iş dosyası, belgeler. CRM, stok, teklif ve satın alma ikinci pack'e |
| Phase 4 Autonomous Operations | M3 (ajan çalıştırma, e-posta), M5 (Studio, workflow builder) |
| Phase 5 Growth Suite | M6 |
| Phase 6 Commercial Platform | Pack M2'ye, Configuration Engine M3'e, faturalama M4'e |
| Phase 7 Expansion | M6 ve sonrası |
