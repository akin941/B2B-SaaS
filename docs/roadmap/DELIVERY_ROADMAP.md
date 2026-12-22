# Revised Delivery Roadmap — AI Business OS

Durum: owner kararları ve domain keşfi cevaplarıyla güncellendi (D-107 – D-110), 2026-12-22

## Özet

Bu sürüm iki owner kararına göre yeniden yazıldı:

- **D-107:** ilk dikey profesyonel hizmet şirketleridir; pilot, mevcut şirkete benzeyen firmalardır. Mevcut iç sisteme özgü analiz araçları, denetim algoritmaları ve sektörel iş mantığı kapsam dışıdır.
- **D-108:** tek insan geliştirici ve ürün sahibi vardır; geliştirme Claude Code ve paralel ajanlarla yürür; ChatGPT bağımsız inceleme desteği verir. Kesin pilot tarihi yoktur.
- **D-110:** domain keşfi tamamlandı. Çekirdek sektörden bağımsızdır: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon ve audit. Sektör dili pack'te etiket olarak yaşar. Pilot şirket platformu geliştirme sırasında kullanmaz; V1 tamamlanınca kendi verisiyle test eder.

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
  P0["Phase 0<br/>Araştırma, kararlar,<br/>domain keşfi, PRD"] --> M1
  P0 --> RP["Runtime PoC'si<br/>PoC-0 ve PoC-1"]
  RP -->|"yalnız AI artımları"| M1["M1<br/>İnce dikey dilim"]
  M1 --> M2["M2<br/>İlk satılabilir akış"]
  M2 --> M3["M3<br/>V1 ve pilot testi"]
  M3 --> M4["M4<br/>Ticari SaaS hazırlığı"]
  M4 --> M5["M5<br/>Otonom operasyonlar"]
  M5 --> M6["M6<br/>İkinci pack ve büyüme"]
  P0 -.-> LEG["Hukuk: KVKK, sağlayıcı koşulları"]
  LEG -.-> M3
```

| Faz | Amaç | Büyüklük | Önkoşul |
|---|---|---|---|
| Phase 0 | Araştırma, karar matrisi, planlar | Tamamlandı; kararlar tek tek değerlendiriliyor | — |
| Runtime PoC'si | Runtime karşılaştırması: Agent SDK ile kendi runtime'ımız, Anthropic API üzerinden. OpenRouter kolları ertelendi | Orta; M1'in platform artımlarıyla paralel | Anthropic Console anahtarı ve harcama sınırı (D-111) |
| M1 | İnce dikey dilim | 6 artım | Teknoloji kararları verildi; AI artımları için PoC-1 ve API bütçesi |
| M2 | İlk satılabilir akış | 6 artım | M1 kapıları; PoC-5 ve PoC-6; hafıza için PoC-7 |
| M3 | V1'in tamamlanması ve pilot testi | 6 artım ve pilot testi | M2 kapıları; PoC-8; pilot testi için hukuki hazırlık |
| M4 | Ticari SaaS hazırlığı | Pilot verisine göre | Pilot geri bildirimi |
| M5 | Otonom operasyonlar | Pilot verisine göre | M4 |
| M6 | İkinci pack ve büyüme paketi | — | Pazar ve platform onayları |

Artım sayıları kapsam göstergesidir; süre değildir.

## 3. Domain keşfinin sonucu

Owner'ın düzeltmesi: ürün mevcut iç sistemin yeniden tasarlanmış bir sürümü değildir; onun sektörel terminolojisi, analiz araçları, denetim algoritmaları ve özel iş mantığı çekirdeğe taşınmaz. Keşif soruları owner tarafından yanıtlandı (D-110).

| Konu | Karar |
|---|---|
| CRM | Firma kaydı ve firmalar arasında **türü olan ilişkiler**; çok seviyeli yapılar desteklenir; ilişki türleri konfigürasyondur |
| İş yönetimi | Temel birim **proje ve görev**; kontrol listeleri; dönemsel işler şablondan tekrar eden proje olarak açılır |
| Belge yönetimi | **Belge talebi listesi** çekirdekte, genel bir yetenek: herhangi bir projeye veya firmaya bağlanır; "istendi, geldi, uygulanamaz" durumları; hangi belgelerin isteneceği pack şablonundan gelir |
| İnceleme | Çekirdekte yalnız sektörden bağımsız **inceleme ve onay adımı** ile notlar. Bulgu ve risk işareti çekirdek kaydı değildir; pack konfigürasyonudur (özel alan, etiket, kontrol listesi maddesi) |
| Terminoloji | Çekirdek nötr adlar kullanır (firma, proje, görev, belge talebi). Sektör dili pack'te etiket olarak tanımlanır; örneğin profesyonel hizmetler pack'i projeye "iş dosyası" der |
| Dış kullanıcı | M3'te, sınırlı: müşteri firmanın kullanıcısı yalnız kendi firmasının belge taleplerini görür ve belge yükler |
| Zaman kaydı ve hizmet faturası | V1 kapsamı dışında; e-belge entegrasyonu da ertelendi |
| Pilot | Pilot şirket platformu geliştirme sırasında kullanmaz; mevcut uygulamasıyla çalışmaya devam eder. V1 tamamlanınca kendi verisiyle test edilir |
| Veri taşıma | Boş başlanır; mevcut sisteme özgü bir taşıma aracı yazılmaz |
| Öncelikli sorunlar | Dördü de: işlerin durumunu görmek, görev dağıtımı ve takip, belge toplama ve eksik takibi, rapor ve özet hazırlamak |

Her yeni gereksinim şu sorudan geçmeye devam eder: **başka bir şirket de, başka bir sektörde de bunu ister mi?** Geçen çekirdeğe, yalnız profesyonel hizmetlerde geçerli olan pack'e, yalnız pilot şirkete özgü olan tenant konfigürasyonuna gider veya kapsam dışı kalır.

## 4. Runtime PoC'si ve M1'e hazırlık

Kapsam ve öncelik: [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md). **M1'in başlamasını bloke eden PoC yoktur.**

- **Bloke eden tek konu:** agent runtime seçimi (PoC-1) ve ortak altyapısı (PoC-0). İlk koşumda iki aday karşılaştırılır, ikisi de Anthropic API ile: Claude Agent SDK ve Vercel AI SDK üstünde kendi runtime'ımız. OpenRouter kolları ertelendi (D-111). Yalnız M1'in AI artımlarını bekletir.
- **M1'e alınanlar:** tenant izolasyonu, modül sözleşmesi ve veri keşfi, `ProposedAction` ve auth denemesi M1'in artımlarıdır; kabul kriterleri M1 kapısıdır.
- **Sonraki kapılar:** PoC-5 ve PoC-6 M2'yi, PoC-7 yalnız M2'nin hafıza özelliğini, PoC-8 M3'ü kapılar. PoC-9 sürekli ölçümdür.

Aynı dönemde, koddan bağımsız ve insan zamanı gerektiren işler: runtime PoC'si için sağlayıcı hesapları ve API bütçesi ([RUNTIME_POC_BUDGET](../research/RUNTIME_POC_BUDGET.md)); Anthropic ve OpenRouter'a yazılı koşul soruları; belge benchmark'ı için örnek belgelerin toplanması. KVKK danışmanlığı pilot testinden önce tamamlanır.

**M1 başlamadan hazır olması gerekenler:** kabul edilen kararların ADR'leri; kabul kriterli M1 backlog'u; geliştirme işleyişi ([DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md)). Teknoloji kararları verildi ve [PRD](../product/PRD.md) ile [domain modeli](../data/DOMAIN_MODEL.md) keşif cevaplarıyla kesinleşti.

## 5. Kilometre taşları

### M1 — İnce dikey dilim

**Gösterilecek senaryo:** İki ayrı şirket (tenant) sisteme girer ve birbirini göremez. Bir yönetici asistana "teslim tarihi geçen görevleri ve ilgili firmaları göster" der; asistan iki modülden veri getirip tablo olarak sunar. "Bu görevleri şu uzmana ata" dediğinde asistan işlemi önizlemeyle önerir, yönetici onaylar, işlem gerçekleşir ve audit kaydına düşer. Yetkisi olmayan kullanıcı aynı isteği yaptığında asistan işlemi öneremez ve nedenini söyler.

| Artım | İçerik | Gösterim | Ajan paralelliği |
|---|---|---|---|
| A1 İskelet | Monorepo, CI kapıları (hedefleme gölge modda), staging'e otomatik deploy ve rollback, tenant, kimlik doğrulama, organizasyon ağacı, sızıntı paketinin ilk hâli | İki tenant giriş yapar; biri diğerinin verisine ulaşamaz ve bunu test kanıtlar | Düşük |
| A2 Yetki | Roller, izin kataloğu, veri kapsamı, "neden erişebiliyor" açıklaması | Aynı ekran iki farklı rolde farklı görünür; açıklama ekranı nedenini gösterir | Düşük |
| A3 Kayıt ve CRM | Action/query kaydı; CRM modülü (firma, türü olan ilişkiler, kişi); REST ve arayüz | Firmalar ve ilişkileri tabloda ve detay panelinde | Orta |
| A4 İş yönetimi | Proje ve görev modülü (firmaya bağlı proje, ekip, görev, kontrol listesi, son tarih) | Bir firmaya proje açılır, görevler atanır | Orta |
| A5 Asistan: okuma | Seçilen runtime bağdaştırıcısı, model gateway, tipli sorgu, tablo çıktısı, kullanım defteri | Modüller arası soru yanıtlanır; maliyet defterde görünür | Düşük; PoC-1 sonucu gerekir |
| A6 Asistan: yazma | `ProposedAction`, üç yazma action'ı (görev oluştur, görev ata, proje durumunu güncelle), audit | Senaryonun tamamı | Düşük |

> **Not (staging ertelendi):** Staging ve deploy/rollback, deployment gerçekten gerekene kadar ertelendi (owner koşulu, D-112). A1 iki-tenant gösterimi yerel Compose ortamında yapılır. Staging'e bağlı A1 kapıları AÇIK kalır ve henüz geçilmedi olarak raporlanır.

Hızın ilk ölçümü A1–A3 sonunda yapılır (§8).

**Kabul kapıları:**
- Sızıntı paketi: her tablo, her API rotası ve her AI aracı için iki-tenant testi; geçme oranı %100. Kapının kendisi bilerek bozularak kırmızıya döndüğü gösterilmiş.
- Eval paketi: yetki doğruluğu, tenant izolasyonu ve yinelenen işlem önleme %100; araç seçimi ve iş verisi doğruluğu için ölçümden önce, PoC-0'da yazılan eşikler (başlangıç önerileri PoC planındadır).
- Üçüncü bir örnek modül, AI koduna dokunulmadan asistan tarafından kullanılabiliyor.
- Görev başına maliyet ve gecikme ölçülüyor.
- Akış yanıtları Cloudflare Tunnel arkasında çalışıyor ([DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md)).

### M2 — İlk satılabilir akış

**Gösterilecek senaryo:** Bir firma için şablondan yeni dönem projesi açılır; sistem istenen belgeleri listeler. Belgeler yüklendikçe sistem sınıflandırır, alanlarını çıkarır, eksik ve belirsiz olanları işaretler. Sorumlu kişi belgeleri inceler, onaylar veya geri çevirir ve not düşer. Yönetici asistandan dönem özeti ister; asistan projedeki kayıtlardan taslağı hazırlar ve her ifadeyi kaynağına bağlar.

| Artım | İçerik |
|---|---|
| B1 Belgeler | Dosya, sürüm, önizleme, temiz portal rotaları, ön imzalı URL ile yükleme |
| B2 Belge talepleri | Belge tipleri; projeye veya firmaya bağlı belge talebi listesi; "istendi, geldi, uygulanamaz" durumları |
| B3 Document Intelligence | Deterministik ayrıştırma, sınıflandırma, şemaya çıkarım, doğrulama, inceleme kuyruğu; güvenilmeyen içerik etiketi (taint) |
| B4 İnceleme ve onay | Belge veya kayıt üzerinde sektörden bağımsız inceleme ve onay adımı, notlar |
| B5 Konfigürasyon ve pack | Özel alanlar, etiketler, görünüm ve form ayarları, proje şablonları ve tekrar; **Industry Pack v0 "profesyonel hizmetler"**: terminoloji etiketleri, roller, proje türleri, kontrol listesi ve belge talebi şablonları, bulgu ve risk için özel alan ve etiket tanımları |
| B6 Rapor ve hafıza | Kaynak gösteren dönem özeti taslağı: proje kayıtlarından üretilir, hafızaya bağlı değildir. Hafıza kısmı (firma ve kullanıcı fact'leri, hybrid retrieval) PoC-7'ye bağlıdır; gecikirse yalnız o kısım M3'e kayar |

**Kabul kapıları:**
- Akış, asistanla ve asistansız uçtan uca tamamlanıyor.
- Belge çıkarımı PoC-6'da belirlenen eşikleri tutuyor; her çıkarılan alan kaynağına bağlanıyor.
- Pack kaldırılıp yeniden uygulandığında veri kaybı sıfır.
- Çekirdekte sektöre özgü ad veya kavram yok; sektör dili yalnız pack etiketlerinde. Pack içeriğinde pilot şirkete özgü iş mantığı yok.
- Pack kaldırıldığında çekirdek modüller nötr adlarıyla çalışmaya devam ediyor.

Bu aşamada swarm gerçek hız verir: modüller ve ekranlar, sözleşmeleri hazır olduğu için paralel ilerler.

### M3 — V1'in tamamlanması ve pilot testi

**Gösterilecek senaryo:** Kurulumda AI sorular sorarak bir konfigürasyon önerir; yönetici önizleyip onaylar. Eksik belge ajanı her sabah bekleyen belge taleplerini kontrol edip müşteriye gidecek hatırlatma e-postalarının taslağını hazırlar; son tarih ajanı yaklaşan görevleri sorumlulara bildirir; haftalık durum ajanı yöneticiye özet çıkarır. Müşteri firmanın kullanıcısı giriş yapar, yalnız kendi firmasının belge taleplerini görür ve belge yükler.

| Artım | İçerik |
|---|---|
| C1 Ajan çalıştırma | Zamanlanmış ve olay tetiklemeli ajanlar; ince adım günlüğü; durdurma, iptal, bütçe |
| C2 Otonomi politikası | Risk kademeleri; taint ile birleşim; yüksek riskli alanlarda zorunlu insan onayı |
| C3 E-posta | Microsoft 365 ve IMAP/SMTP; şirket ajan hesabı ve kullanıcı hesabı ayrı kimlikler |
| C4 Dış kullanıcı | Müşteri firmanın kullanıcısı yalnız kendi firmasının belge taleplerini görür ve belge yükler; ayrı yetki kapsamı ve sızıntı testi |
| C5 Configuration Engine | AI destekli kurulum: pack ve tenant override, önizleme, onay |
| C6 Operasyon | Güvenli kip, bildirim ve kurtarma mekanizmaları (D-109); otomatik yedek doğrulaması ve geri yükleme provası; tenant dışa aktarma ve kalıcı silme |

**V1 kabul kapıları (sentetik veriyle):**
- Dayanıklılık test paketi (çökme, yeniden başlatma, yinelenen yan etki) geçiyor.
- Üç senaryonun (M1, M2, M3) tamamı uçtan uca çalışıyor.

**Pilot testi.** Pilot şirket platformu geliştirme sırasında kullanmaz. V1 kabul kapıları geçildikten sonra kendi verisiyle test eder; boş başlanır, veri taşınmaz. Gerçek veri sisteme girmeden önce şunlar tamam olmalıdır:
- [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md) içindeki "gerçek veri öncesi güvenlik kapıları"; bağımsız güvenlik incelemesi.
- Hukuki hazırlık: veri işleme sözleşmeleri, alt işleyen listesi, aydınlatma metinleri.
- Geri yükleme provası başarılı ve süresi kayıtlı; güvenli kip denenmiş.
- Pilot başarı ölçütleri ([PRD](../product/PRD.md)) tanımlı.

Pilot şirkete özgü analiz araçları ve denetim algoritmaları kendi mevcut sisteminde kalır.

### M4 — Ticari SaaS hazırlığı

Self-service kayıt ve otomatik tenant kurulumu; firma ve kişi kayıtları için CSV/Excel içe aktarma; planlar, kullanıcı ve modül hakları, kullanım bazlı faturalama; BYOK; süper admin paneli; SSO; destek süreçleri.

**Kabul kapısı:** bir müşteri insan müdahalesi olmadan kayıt olup ilk iş senaryosunu tamamlayabiliyor; fatura kullanım defteriyle mutabık. **Ön koşul:** tek kişinin dış müşterilere hizmet taahhüdü verebilmesi için destek ve nöbet modeli tanımlanmış (§6).

### M5 — Otonom operasyonlar

Agent Studio arayüzü; kısıtlı workflow builder; ek tetikleyiciler; ek connector'lar; MCP gateway'in tenant'lara açılması; rapor ve dashboard konfigürasyonu.

### M6 — İkinci pack ve büyüme paketi

İkinci Industry Pack, ortak modüllerin yeniden kullanılabilirliğini kanıtlar: aday ticaret ve dağıtım (stok, satış, satın alma). Hangi pack'in ikinci olacağı pazar verisiyle seçilir. Pazarlama, SEO ve sosyal medya modülleri platform onaylarına ve koşullarına bağlıdır.

## 6. Tek kişilik modelin riskleri ve önlemleri

| Risk | Önlem |
|---|---|
| Tek kişiye bağımlılık: hastalık, izin, olay sırasında ulaşılamama | Güvenli kip, bildirim ve kurtarma mekanizmaları (D-109); yazılı kılavuzlar; ikinci erişim sahibi kararı M4 öncesi yeniden açılır |
| İnceleme kuyruğunun birikmesi | Eşzamanlı iş sınırı; risk sınıfı; düşük riskli işlerde kapı ve ajan incelemesiyle birleşme |
| Ajanların makul görünen ama yanlış kod üretmesi | Önce kabul testi; bağımsız inceleyen ajan; test kurcalama denetimi; yüksek riskli yollarda insan incelemesi |
| Gerçek müşteri verisiyle üretim işletmenin yükü | Geliştirme boyunca yalnız sentetik veri; gerçek veri ilk kez V1 sonrası pilot testinde; dış müşteri taahhüdü M4'teki destek modeli tanımlanmadan verilmez; özel kurulum ertelenir |
| Veritabanını kendi yönetmenin yükü | Yedek ve geri yükleme provası otomatik; sonuç alarmla bildirilir; yük taşınamaz hâle gelirse yönetilen veritabanına geçiş (O-18) |
| Karar ve bağlam kaybı (oturumlar arası) | Kararlar ADR'de, görev durumu issue ve PR'da; sohbet hafızasına dayanılmaz |
| Kapsamın pilot şirkete doğru kayması | D-107'deki genellik sorusu; pack içeriğinin M2 kabul kapısında denetlenmesi |
| Maliyetin görünmeden büyümesi (ajan token'ı, CI, eval API) | Ürün API harcaması ayda en fazla $150 (D-111): sahte model, Haiku, en son Sonnet kuralı; eval altyapısında harcama sayacı; sağlayıcı tarafında sınır. Aylık harcama her artım sonunda raporlanır |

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
| Zaman kaydı, hizmet faturası, e-belge entegrasyonu | V1 sonrası, pilot geri bildirimine göre | Owner kararı (D-110) |
| Veri içe aktarma | M4 | Pilot boş başlar (D-110) |
| Bulgu ve risk işareti için çekirdek kayıt türleri | Kapsam dışı; pack konfigürasyonu | Çekirdek sektörden bağımsız (D-110) |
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
| Phase 3 Business Core | M1 ve M2: CRM, iş yönetimi, belge yönetimi. Stok, teklif ve satın alma ikinci pack'e |
| Phase 4 Autonomous Operations | M3 (ajan çalıştırma, e-posta), M5 (Studio, workflow builder) |
| Phase 5 Growth Suite | M6 |
| Phase 6 Commercial Platform | Pack M2'ye, Configuration Engine M3'e, faturalama M4'e |
| Phase 7 Expansion | M6 ve sonrası |
