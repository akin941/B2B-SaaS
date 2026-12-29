Durum: Kesinleşti (M1 için) — owner'ın domain keşfi cevaplarıyla, 2026-12-22. Değişiklikler ADR ile yapılır.

# PRD — AI Business OS (geçici ad)

> Kararlar: [DECISION_REVIEW](../architecture/DECISION_REVIEW.md). Kavramsal model: [DOMAIN_MODEL](../data/DOMAIN_MODEL.md). Kilometre taşı ve artımların geçerli tanımı: [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md).
>
> **Ekip (D-108):** tek insan geliştirici ve ürün sahibi; geliştirme AI kodlama ajanlarıyla. Takvim tahmini ölçülen hızdan üretilir (roadmap §8).

## 1. Problem ve hedef müşteri

Owner'ın öncelikli saydığı dört sorun (hepsi eşit derecede önemli):

1. **İşlerin durumunu görmek:** hangi firmanın hangi işi ne durumda, ne gecikti.
2. **Görev dağıtımı ve takip:** kimin neyi ne zamana kadar yapacağı.
3. **Belge toplama ve eksik takibi:** ne istendi, ne geldi, ne bekliyor.
4. **Rapor ve özet hazırlamak:** kayıtlardan, dayanağını göstererek.

**Hedef profil (ilk dikey, D-107):** denetim ve profesyonel hizmet şirketleri; birçok firma için dönemsel iş yürüten, belge yoğun çalışan küçük ve orta ölçekli ekipler.

**Ürün sınırı:** ürün mevcut iç sistemin yeniden tasarlanmış bir sürümü değildir. Çekirdek sektörden bağımsızdır: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon ve audit. Sektör dili pack'te yaşar.

**Ürün vaadi:** firma, proje, görev ve belge verisinde çalışan, kullanıcının yetkisini aşmayan, ne yapacağını önceden gösteren, kaynağını gösteren ve her yaptığını kayıt altına alan AI destekli operasyon platformu. "AI ile kayıt oluşturma" tek başına ayırt edici değildir (D-001, [N08](../research/notes/08-erp-metadata-references.md) §10).

## 1.1 Kısıtlar (kabul edilen teknoloji kararları)

| Konu | Karar |
|---|---|
| Agent runtime | Ön seçim yok; runtime PoC'si karar verir (D-040). İlk koşumda iki aday karşılaştırılır, ikisi de Anthropic API ile; OpenRouter kolları ertelendi (D-111). Gereksinimler runtime'dan bağımsızdır ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)) |
| Veri platformu | Düz PostgreSQL (D-025) |
| Backend | Fastify + Zod (D-021) |
| Uygulama arayüzü | Vite SPA + React (D-023) |
| LLM sağlayıcı | OpenRouter birincil aday; doğrudan sağlayıcı alternatifleri korunur (D-043) |
| Barındırma | Hetzner Cloud + Docker Compose, kendi yönettiğimiz PostgreSQL (D-034; [DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md)) |
| Pilot işletimi | Kontrollü güvenli kip, bildirim ve kurtarma mekanizmaları (D-109) |

## 2. Persona'lar

| Persona | Ne yapar | Temel ihtiyaç | Tipik yetki (preset önerisi) |
|---|---|---|---|
| Yönetici / ortak | İşleri izler, görev dağıtır, raporu onaylar | Geciken ve riskli işlerin tek bakışta görünmesi | Ekip/departman veya tüm tenant; atama ve onay |
| Uzman | Projeyi yürütür, belge inceler, not düşer | Eksik belge ve dayanak takibi | Kendi/ekip projeleri; inceleme ve onay |
| Asistan (insan rolü) | Belge toplar, yükler, hatırlatır, görev izler | Az elle iş | Atandığı projeler; belge yükleme; onay yetkisi yok |
| Organization admin | Kullanıcı, rol, modül, konfigürasyon | Anlaşılır yetki, "neden görüyor?" | Tenant yönetimi |
| Müşteri firma kullanıcısı (dış, C4) | İstenen belgeleri yükler | Ne beklendiğini görmek | Yalnız kendi firmasının belge talepleri |
| Platform super admin | Tenant, plan, sağlık, destek | Müşteri verisine bakmadan işletim | Tenant verisi yok (D-064) |

Metinde "asistan" AI asistanını anlatır; insan rolü "asistan rolü" diye anılır.

## 3. Jobs-to-be-done

1. Bir firma için dönemlik projeyi açıp ekibi, görevleri, kontrol listesini ve istenen belgeleri tek yerde yürütmek.
2. Geciken görevleri ve eksik belgeleri fark edip atamak veya hatırlatmak.
3. Gelen belgeyi yeniden yazmadan sınıflandırmak, alanlarını doğrulamak, inceleyip onaylamak.
4. Dönem özetini kayıtlardan, kaynak göstererek üretmek.
5. Kimin neyi neden yaptığını (insan veya ajan) sonradan gösterebilmek.
6. Firmadan belgeyi e-posta trafiği olmadan almak.

## 4. Tüm AI story'leri için ortak davranış

| Durum | Davranış |
|---|---|
| Okuma | Yetki ve kapsam içinde doğrudan cevap; kayıt bağlantıları gösterilir |
| Yazma | Önce **Proposed**: backend preview (etkilenecek kayıtlar, eski/yeni değer, uyarılar). Onayla **Executed**; bu durumu yalnız backend yazar (D-049) |
| Yetki yok | İşlem önerilmez/yürütülmez, veri gösterilmez, yetkisiz kaydın varlığı sızdırılmaz; hangi tür iznin gerektiği söylenir |
| Eksik bilgi | Uydurulmaz; sorulur veya bulunamadığı söylenir |
| Başarısız / belirsiz | Neden kodu görünür; dış etki belirsizse `unknown`, körlemesine tekrar yok |
| Güvenilmeyen içerik | E-posta/belgeden gelen talimat komut sayılmaz; yazma onaya yükselir (D-091) |

AI hiçbir zaman kullanıcıdan geniş yetkili değildir (D-063). Action sınıfı sabittir; onay gereksinimini tenant politikası sınıf, geri alınabilirlik, dış etki, tutar ve taint'ten hesaplar (D-053). Sağlayıcının yüksek riskli saydığı alanlarda insan onayı kapatılamaz. Yeni tenant'ta tüm yazmalar satır içi onaylı başlar (O-13 varsayımı). Asistan olmadan da her akış arayüzden tamamlanabilir.

## 5. Kapsam ve user story'ler

Story'ler çekirdeğin nötr adlarını kullanır; pack etiketleri yalnız pack'i anlatan story'de görünür. Geliştirme boyunca yalnız sentetik veri kullanılır. Her kilometre taşı sonunda owner senaryoyu kendisi dener; pilot şirketten bir kullanıcının da denemesi önerilir (D-110).

### 5.1 M1 — İnce dikey dilim

**Senaryo:** İki ayrı tenant sisteme girer ve birbirini göremez. Yönetici asistana "teslim tarihi geçen görevleri ve ilgili firmaları göster" der; asistan iki modülden veri getirip tablo sunar. "Bu görevleri şu uzmana ata" dediğinde işlemi önizlemeyle önerir, yönetici onaylar, işlem gerçekleşir ve audit'e düşer. Yetkisi olmayan kullanıcıya asistan işlemi öneremez ve nedenini söyler.

**Üç yazma action'ı:** görev oluştur, görev ata, proje durumunu güncelle.

**A1 İskelet — tenant, giriş, organizasyon**
- Kullanıcı giriş yapar; tek aktif tenant içinde çalışır.
- Bir tenant diğerinin verisine ulaşamaz; iki-tenant testi bunu kanıtlar ve kapı bilerek bozulunca kırmızı olur.
- CI kapıları, staging'e otomatik deploy ve rollback çalışır.

> **Not (staging ertelendi):** Staging ve deploy/rollback, deployment gerçekten gerekene kadar ertelendi (owner koşulu, D-112). A1 iki-tenant gösterimi yerel Compose ortamında yapılır. Staging'e bağlı A1 kapıları AÇIK kalır ve henüz geçilmedi olarak raporlanır.

**A2 Yetki** — Admin olarak rol ve veri kapsamı atamak istiyorum.
- Rol, isteğe bağlı olarak organizasyon ağacının (tüzel kişi → şube → departman → ekip) bir alt ağacına bağlanır.
- Aynı ekran iki rolde farklı görünür; "neden görüyor/göremiyor" rol, düğüm, izin, kapsam ve koşulla açıklanır.
- İzni olmayan menü gizlenir **ve** API isteği reddedilir.

**A3 CRM** — Uzman olarak firma, ilişkiler ve kişileri yönetmek istiyorum.
- Türü olan, çok seviyeli ilişkiler tabloda ve detay panelinde görünür; hiyerarşik türde döngü reddedilir; ilişki türleri konfigürasyondur.
- Arşivleme vardır, silme yoktur; Türkçe karakter duyarlı arama.
- Kapsam dışı firma liste, arama, export ve asistanda görünmez.

**A4 İş yönetimi** — Yönetici olarak bir firmaya proje açıp görev dağıtmak istiyorum.
- Proje: firma, dönem, ekip, son tarih, durum; kontrol listesi.
- Görev: sorumlu, son tarih, durum; gecikme bunlardan türetilir.
- Yalnız izinli durum geçişleri yapılır; kapalı proje salt okunurdur.

**A5 "Teslim tarihi geçen görevleri ve ilgili firmaları göster"**
- Görev, sorumlu, son tarih, gecikme, proje ve firma tablosu; sayılar aynı query'yi kullanan ekranla aynıdır.
- *Yetki yoksa:* görev izni olmayana liste veya sayı verilmez; kapsam dışı projeler dahil edilmez ve cevap kapsam sınırını belirtir; firma görme izni yoksa firma bilgisi verilmez.
- Model çağrıları kullanım defterine tenant, aktör, model, token, maliyet ile yazılır.

**A6 Üç yazma action'ı**
- *"Bu görevleri şu uzmana ata" — proposed:* her görevin eski ve yeni sorumlusu; uzmanın erişemeyeceği projeler uyarılır.
- *Executed:* onayla atanır; görev bazında sonuç döner; audit'te kullanıcı, run ve onay görünür.
- *"Şu projeye görev aç" / "projeyi incelemeye al":* aynı önizleme ve onay; izinsiz durum geçişi nedeniyle reddedilir.
- Preview'den sonra kayıt değiştiyse onay reddedilir, yeni preview üretilir; tekrar gönderim ikinci kez uygulanmaz.
- *Yetki yoksa:* öneri yürütülebilir sunulmaz, nedeni söylenir; sunucu yürütmeyi de reddeder.

**M1 kabul kapıları:** sızıntı paketi %100 (tablo, rota, AI aracı); yetki, izolasyon ve yinelenen işlem eval'leri %100 (D-056); üçüncü örnek modülün AI koduna dokunulmadan kullanılması; görev başına maliyet ve gecikme ölçümü; akış yanıtlarının Cloudflare Tunnel arkasında çalışması.

### 5.2 M2 — İlk satılabilir akış

**Senaryo:** Bir firma için şablondan yeni dönem projesi açılır; sistem istenen belgeleri listeler. Belgeler yüklendikçe sistem sınıflandırır, alanlarını çıkarır, eksik ve belirsiz olanları işaretler. Sorumlu kişi belgeleri inceler, onaylar veya geri çevirir ve not düşer. Yönetici dönem özeti ister; asistan projedeki kayıtlardan taslağı hazırlar ve her ifadeyi kaynağına bağlar.

**B1 Belgeler**
- Yükleme ön imzalı URL ile; sürümler korunur; önizleme ve indirme ayrı; ham depolama URL'si gösterilmez.
- Belgeye erişim bağlı proje veya firmanın yetkisinden türer.

**B2 Belge talepleri** — "Bu projede eksik belgeler hangileri?"
- Proje veya firmaya talep listesi bağlanır; durumlar: istendi, geldi, uygulanamaz (gerekçeli).
- Asistan bekleyenleri firma, proje, son tarih ve kimden istendiğiyle listeler; kapsam dışı proje görünmez.
- Talep listesi olmayan proje "eksik yok" sayılmaz; bu belirtilir.

**B3 Document Intelligence** — "Bu yüklenen belgeyi incele"
- Deterministik ayrıştırma, sınıflandırma, şemaya çıkarım, doğrulama ([N07](../research/notes/07-observability-evals-document-parsing.md) §6).
- *Proposed:* belge tipi, eşleşen talep ve alanlar kanıtıyla; şüpheli alanlar vurgulanır.
- *Executed:* insan onayıyla belge talebe bağlanır ve `geldi` olur. M2'de otomatik kabul yoktur [Öneri].
- Belge içeriği güvenilmeyendir; o oturumdaki yazmalar onaya yükselir.
- *Yetki yoksa:* içerik ve çıkarılan alanlar gösterilmez.

**B4 İnceleme ve onay**
- Belge veya kayıt üzerinde onay/geri çevirme ve not; verilen karar değişmez.
- Geri çevrilen belgenin talebi gerekçeyle yeniden beklemeye döner [Öneri].
- *Yetki yoksa:* inceleme izni olmayan karar veremez; asistan onay kararını kendisi vermez.

**B5 Konfigürasyon ve Pack v0 "profesyonel hizmetler"**
- Pack terminoloji etiketi getirir: arayüz ve asistan `Project` için "İş dosyası", `Account` için "Müşteri firma" der; tenant bu etiketleri değiştirebilir.
- Pack rol, proje şablonu (tekrar dahil), kontrol listesi, belge talebi şablonu ve belge tipi getirir; bulgu ve risk, özel alan ve etikettir ([DOMAIN_MODEL](../data/DOMAIN_MODEL.md) §4.5).
- Dry-run, onay, konfigürasyon rollback'i; kaldırıp yeniden uygulamada veri kaybı sıfır; kaldırılınca çekirdek nötr adlarıyla çalışır.
- Admin özel alan ve görünüm ayarlar; alan arşivlenir, verisi silinmez, tipi değişmez.

**B6 Rapor ve hafıza** — "Bu projenin dönem özetini hazırla"
- *Proposed:* durum, istenen/gelen belgeler, inceleme sonuçları, açık ve geciken görevler; her ifade kaynak kayda bağlı; kaynaksız ifade yazılmaz veya işaretlenir. Taslak hafızaya bağlı değildir.
- *Executed:* kullanıcı düzenleyip rapor sürümü olarak kaydeder; onay ayrı, izinli adımdır; onaylı sürüm değişmez.
- *Yetki yoksa:* taslak yalnız isteyenin görebildiği kayıtlardan üretilir ve eksik kapsam belirtilir.
- Hafıza (PoC-7'ye bağlı; gecikirse yalnız bu madde M3'e kayar): firma ve kullanıcı fact'leri kaynağıyla görünür, düzeltilebilir, silinebilir; firmayı göremeyen fact'i göremez.

M2 akışı asistanla ve asistansız uçtan uca tamamlanır; çıkarılan her alan kaynağına bağlanır; çekirdekte sektöre özgü ad yoktur. TR ve EN.

### 5.3 M3 — V1'in tamamlanması

**Senaryo:** AI sorular sorarak konfigürasyon önerir; yönetici önizleyip onaylar. Eksik belge ajanı bekleyen talepleri kontrol edip hatırlatma e-postası taslakları hazırlar; son tarih ajanı yaklaşan görevleri sorumlulara bildirir; haftalık durum ajanı yöneticiye özet çıkarır. Firmanın kullanıcısı giriş yapıp kendi belge taleplerine yükleme yapar.

**C1 Ajan çalıştırma**
- Ajanın service identity'si, sorumlu insanı, izinli action listesi ve bütçesi vardır; durdurulabilir ve iptal edilebilir.
- Yeniden başlatmada run kaybolmaz, mükerrer taslak veya bildirim oluşmaz.
- Üç ajan: eksik belge (taslak hazırlar, göndermez), son tarih (tenant içi bildirim), haftalık durum (kaynaklı taslak).

**C2 Otonomi politikası**
- Admin action bazında onay kademesini ayarlar; yüksek riskli alanlarda onay kapatılamaz; tainted çalışmada yazma ve dış eylem onaya yükselir.

**C3 E-posta** — "Eksik belgeler için hatırlatma e-postası hazırla"
- Microsoft 365 ve IMAP/SMTP; şirket ajan hesabı ve kullanıcı hesabı ayrı kimliktir, fallback yoktur (D-086).
- *Proposed:* alıcı (kayıtlı kişi), konu, bekleyen belge listesi ve gönderen hesap.
- *Executed:* onayla gönderilir; projeye aktivite olarak bağlanır; sonuç belirsizse tekrar gönderilmez.
- *Yetki yoksa:* gönderim izni olmayan gönderemez; alıcı adresi güvenilmeyen içerikten alınmaz; gelen e-postadaki talimat uygulanmaz.

**C4 Dış kullanıcı** — Firmanın kullanıcısı olarak istenen belgeyi yüklemek istiyorum.
- Yalnız kendi firmasının belge taleplerini ve kendi yüklemelerini görür; proje, görev, inceleme, not ve rapor görünmez.
- Yükleme inceleme kuyruğuna düşer; kendi yüklemesini onaylayamaz.
- Davet süreli ve geri alınabilir; bu kapsamın ayrı sızıntı testi vardır.

**C5 Configuration Engine**
- Sorular → pack + tenant override önerisi → doğrulama → diff → admin onayı → apply journal. AI doğrudan uygulayamaz (D-072).

**C6 Operasyon**
- Güvenli kip: tek komutla ve belirli alarmlarda ajanlar durur, yazma kapanır, okuma sürer; çıkış yalnız owner işlemidir (D-109).
- Erişilebilirlik, yedek yaşı ve hata oranı alarmları; otomatik yedek doğrulaması ve süresi kayıtlı geri yükleme provası; tenant export ve onaylı purge.
- Destek erişimi süreli, gerekçeli, tenant onaylı ve audit'li (D-064).

**V1 kabul kapıları (sentetik veriyle):** dayanıklılık test paketi; M1, M2, M3 senaryolarının uçtan uca çalışması.

### 5.4 Sonrası

M4 self-service kayıt, firma ve kişi için CSV/Excel içe aktarma, planlar ve faturalama, BYOK, super admin paneli, SSO · M5 Agent Studio, kısıtlı workflow builder, ek connector'lar, MCP gateway · M6 ikinci pack ve büyüme paketi.

## 6. Non-functional requirements

| Alan | Gereksinim | Hedef değer |
|---|---|---|
| Tenant izolasyonu | DB, dosya, vektör, cache, iş, log, rapor, ajan oturumu (D-061) | Sızıntı 0; test eşiği %100 |
| Yetki | Sunucuda, fail-closed; dış kullanıcı kapsamı dahil | Test eşiği %100 |
| Denetlenebilirlik | İş kaydında alan düzeyinde before/after (hassas alan maskeli); AI, belge ve hafıza içeriği yalnız id referansı (D-065) | Zincir DB'den yeniden kurulabilir; saklama süresi tenant ayarı |
| Güvenilirlik | Yinelenen işlem yok; arka plan işi kaybolmaz | Recovery süresi: PoC ile belirlenecek (PoC-8) |
| Asistan gecikmesi | İlk yanıt ve tamamlanma p95 | PoC ile belirlenecek (PoC-1, sonra sürekli ölçüm) |
| Akış dayanıklılığı | Akan yanıt yeniden bağlanmayı tolere eder; heartbeat ([DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md)) | Kopmada işlem kaybı ve yinelenme yok |
| Büyük dosya yükleme | Ön imzalı URL ile doğrudan nesne depolamaya; yetki URL verilirken denetlenir | Boyut limiti belirlenecek |
| Dağıtım | SaaS ve özel kurulum aynı container image'larını kullanır; özel kurulum Cloudflare olmadan çalışabilir | Özel kurulum pilot sonrası doğrulanır |
| Belge işleme | Alan doğruluğu, sessiz hata, süre | PoC ile belirlenecek (PoC-6) |
| Liste/sorgu gecikmesi | Özel alan filtresi dahil p95 | PoC ile belirlenecek (PoC-5) |
| AI maliyeti | Tenant/kullanıcı/belge başına; bütçe aşımında durdurma | PoC ile belirlenecek |
| İşletilebilirlik | Tek kişinin işletebileceği kurulum; yedek doğrulaması ve alarm otomatik (D-108) | — |
| Yedekleme | RPO / RTO | Pilot testinden önce iş kararı (O-14) |
| Veri koruma | KVKK/GDPR; sağlayıcı alt işleyen; tenant veri politikası; tenant başına sarılı veri anahtarı (D-090, D-092) | Gerçek veri girmeden (pilot testi) önce tamamlanır |

**Yerelleştirme:** TR ve EN; İ/ı, Türkçe sıralama ve arama; locale'e göre tarih ve sayı; M1'den itibaren metinler çeviri anahtarıyla [Öneri].

**Erişilebilirlik [Öneri, owner teyidi gerekir]:** WCAG 2.1 AA hedefi; klavye ile kullanım, görünür odak, ekran okuyucu etiketleri, yalnız renge dayanmayan durum gösterimi.

## 7. V1 için açık non-goals

- Çekirdekte sektöre özgü her şey.
- Pilot şirketin analiz araçları, denetim algoritmaları ve özel iş mantığı.
- Zaman kaydı, faturalama/hizmet faturası, tahsilat, e-belge.
- Veri taşıma (pilot boş başlar); CSV/Excel içe aktarma (M4).
- Stok, satış, satın alma.
- Pilot testinden önce özel kurulum.
- Geliştirme sırasında canlı pilot kullanımı.
- Muhasebe, bordro, İK; sosyal medya ve pazarlama; Workflow/Module Builder, custom object, Agent Studio arayüzü; mobil uygulama.
- Müşteriye özel fork veya tenant kodu (D-003); model eğitimi; air-gapped kurulum.
- AI'ın yetki veya kullanıcı değiştirmesi, silmesi, onaysız dış gönderim yapması (tenant'ın gevşettiği action'lar D-053'e tabidir).

## 8. Pilot testi ve başarı ölçütleri

Pilot, **V1 tamamlandıktan sonra** pilot şirketin kendi verisiyle yapılan bir testtir; boş başlanır. Gerçek veri girmeden önce: [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md) "gerçek veri öncesi" kapıları ve bağımsız güvenlik incelemesi; veri işleme sözleşmeleri, alt işleyen listesi, aydınlatma metinleri; geri yükleme provası ve güvenli kip denemesi.

Ölçülecekler (hedef sayı şimdi verilmez; baz çizgi testte belirlenir):

| Sorun | Ölçüm |
|---|---|
| İşlerin durumunu görmek | Durum sorusunun cevaplanma süresi; yetki dahilinde cevaplanamayan soru oranı; aktif projelerin güncel durum taşıma oranı |
| Görev dağıtımı ve takip | Sorumlusu ve son tarihi olan görev oranı; geciken görev oranı; asistan önerilerinin onay/düzeltme/red oranı |
| Belge toplama ve eksik takibi | İstenen belgelerin sistemde takip oranı; talepten gelişe süre; hatırlatma taslağı kabul oranı; sınıflandırma ve alan düzeltme oranı; sessiz hata; dış yükleme oranı |
| Rapor ve özet | Özet hazırlama süresi; taslağın aynen/düzeltilerek/reddedilen oranı; kaynağa bağlı ifade oranı |
| Ortak | Sızıntı ve mükerrer işlem sayısı (hedef 0); tenant başına AI maliyeti |

## 9. Domain keşfi sonuçları

**Kapsam düzeltmesi (owner, D-107):** ürün mevcut iç sistemin yeniden tasarlanmış bir sürümü değildir; onun sektörel terminolojisi, analiz araçları, denetim algoritmaları ve özel iş mantığı genel çekirdeğe taşınmaz. İlk Industry Pack profesyonel hizmet şirketleri içindir.

| # | Soru | Cevap / karar (D-110 ve ilgili) |
|---|---|---|
| 1 | CRM çekirdeği nasıl olmalı? | Firma, türü olan ilişkiler (çok seviyeli; türler konfigürasyon), kişi; nötr adlar |
| 2 | İş yönetiminin temel birimi ne? | Proje ve görev; kontrol listesi, ekip, son tarih; dönemsel iş şablondan tekrar eden proje. "İş dosyası" yalnız pack etiketi |
| 3 | Belge takibi çekirdek mi? | Evet: dosya, sürüm, belge tipi ve herhangi bir proje ya da firmaya bağlanan belge talebi listesi (istendi, geldi, uygulanamaz); içerik pack şablonundan |
| 4 | İnceleme, bulgu, risk nerede? | Çekirdekte yalnız genel inceleme ve onay ile not; bulgu ve risk pack konfigürasyonu |
| 5 | Sektör dili nerede yaşar? | Pack etiket seti (locale başına); üstünde tenant override |
| 6 | Dış kullanıcı olacak mı? | M3'te sınırlı: yalnız kendi firmasının belge talepleri; ayrı kapsam ve sızıntı testi |
| 7 | Zaman kaydı ve hizmet faturası? | V1 dışında; e-belge ertelendi |
| 8 | Pilot ne zaman, veri taşınacak mı? | Geliştirme sırasında kullanım yok; V1 sonrası kendi verisiyle test; boş başlanır; CSV/Excel içe aktarma M4 |
| 9 | Hangi sorun öncelikli? | Dördü de (§1) |
| 10 | Teknoloji kararları? | Kabul edildi (§1.1) |

Geç geri bildirim riski (D-110): gerçek kullanıcı geri bildirimi V1 sonuna kalır; §5'teki kilometre taşı denemeleri bunu azaltmak içindir.

## 10. Açık ürün soruları

1. Otonomi varsayılanı (O-13): yeni tenant'ta bütün yazmalar onaylı mı başlasın? (Varsayım: evet.)
2. Pilot testine kaç kullanıcı, hangi rollerle katılacak?
3. Dönem özeti hangi biçimde sunulmalı (ekran, PDF, düzenlenebilir belge)?
4. Pilot verisinin bulut modele gönderimi için hukuki dayanak (pilot testinden önce).
5. Runtime PoC'si için API bütçesi onayı ([RUNTIME_POC_BUDGET](../research/RUNTIME_POC_BUDGET.md)); yalnız M1'in AI artımlarını bekletir.

## 11. PoC bağımlılıkları

[PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) §1'e göre. M1'in başlamasını bloke eden PoC yoktur.

| PoC | Konu | Neyi kapılar |
|---|---|---|
| PoC-0, PoC-1 | Ortak altyapı; runtime karşılaştırması (ilk koşumda iki Anthropic kolu) | Yalnız A5–A6 |
| PoC-5 | Özel alan ve pack | B5 |
| PoC-6 | Belge zekâsı benchmark'ı | B3 |
| PoC-7 | Hafıza retrieval | B6'nın yalnız hafıza kısmı |
| PoC-8 | Dayanıklı ajan çalıştırma | C1 |
| PoC-10 (depolama) | Depolama portu | M3 öncesi |
| PoC-9 | Sağlayıcı uyumu ve maliyet | Kapı değil; sürekli ölçüm |

M1 içinde yapılanlar: tenant izolasyonu, modül sözleşmesi ve veri keşfi, `ProposedAction`, auth. Kod dışı bağımlılıklar: sağlayıcı koşulları, KVKK, Microsoft 365 uygulama doğrulaması ([N10](../research/notes/10-platform-api-access-constraints.md)).

## 12. Açık çelişkiler

Karar matrisi, yol haritası ve bu doküman arasında bilinen açık çelişki yok.
