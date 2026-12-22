Durum: Proposed — Phase 0, 2026-12-22

# PRD (Taslak) — AI Business OS (geçici ad)

> **Taslak.** Owner mimari kararlarını verdikten ve §10 domain keşfi yapıldıktan sonra kesinleştirilecektir. Kararlar: [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) (D-107 ve D-108 Accepted; diğerleri Proposed). Kavramsal model: [DOMAIN_MODEL](../data/DOMAIN_MODEL.md). Kilometre taşı ve artımların geçerli tanımı: [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md).
>
> **Ekip (D-108):** tek insan geliştirici ve ürün sahibi; geliştirme AI kodlama ajanlarıyla. Bu dokümanda takvim tahmini yoktur; tahmin ölçülen hızdan üretilir (roadmap §8).

## 1. Problem ve hedef müşteri

**Problem hipotezi (domain keşfiyle doğrulanmadı):**

- Müşteri firmalar, aralarındaki ilişkiler ve yürütülen işler dağınık araçlarda (tablo, e-posta, mesajlaşma, ortak klasör) tutulur.
- "Bu firmanın bu dönemi ne durumda, hangi belge eksik, kim bekliyor, hangi görev gecikti?" sorusu birkaç kişiye sorularak cevaplanır.
- Belge isteme, takip etme ve hatırlatma elle yapılır; gelen belgenin içeriği yeniden yazılır.
- Bulguların ve raporlardaki ifadelerin dayanağı sonradan zor bulunur.
- AI yardımcıları çoğunlukla yan paneldir; iş sürecinin içinde yetkili ve denetlenebilir işlem yapmaz (mevcut iç sistem dersi, N12).

**Hedef profil (ilk dikey, D-107):** denetim ve profesyonel hizmet şirketleri; birçok müşteri firma için dönemsel dosya yürüten, belge yoğun çalışan küçük ve orta ölçekli ekipler. İlk pilot sahibin mevcut şirketine benzeyen bir firmadır (**pilot şirket**).

**Sınır:** ürün mevcut iç sistemin kopyası değildir. Pilot yalnız gerçek ihtiyacı anlamak ve platformu test etmek içindir. Her gereksinim "başka bir profesyonel hizmet şirketi de bunu ister mi?" sorusundan geçer.

**Ürün vaadi:** firma, iş dosyası ve belge verisinde çalışan, kullanıcının yetkisini aşmayan, ne yapacağını önceden gösteren, kaynağını gösteren ve her yaptığını kayıt altına alan AI destekli operasyon platformu. "AI ile kayıt oluşturma" tek başına ayırt edici değildir (D-001, [N08](../research/notes/08-erp-metadata-references.md) §10). Ortak modüller başka sektör pack'lerinde yeniden kullanılır.

## 2. Persona'lar

| Persona | Ne yapar | Temel ihtiyaç | Tipik yetki (preset önerisi) |
|---|---|---|---|
| Ortak / yönetici | Portföyü izler, iş dağıtır, raporu onaylar | Geciken ve riskli işlerin tek bakışta görünmesi | Ekip/departman veya tüm tenant; atama ve onay |
| Uzman / denetçi | İş dosyasını yürütür, belge inceler, bulgu yazar | Eksik belge ve dayanak takibi | Kendi/ekip dosyaları; inceleme ve bulgu |
| Asistan (insan rolü) | Belge toplar, yükler, hatırlatır, görev izler | Az elle iş | Atandığı dosyalar; belge yükleme; onay yetkisi yok |
| Organization admin | Kullanıcı, rol, modül, konfigürasyon | Anlaşılır yetki, "neden görüyor?" | Tenant yönetimi |
| Müşteri firma kullanıcısı (dış, C4) | İstenen belgeleri yükler | Ne beklendiğini görmek | Yalnız kendi firmasının iş dosyaları |
| Platform super admin | Tenant, plan, sağlık, destek | Müşteri verisine bakmadan işletim | Tenant verisi yok (D-064) |

Metinde "asistan" AI asistanını anlatır; insan rolü "asistan rolü" diye anılır.

## 3. Jobs-to-be-done

1. Bir firmanın dönem dosyasını açıp ekibi, görevleri ve beklenen belgeleri tek yerde yürütmek.
2. Geciken görevleri ve eksik belgeleri fark edip doğru kişiye atamak veya hatırlatmak.
3. Gelen belgeyi yeniden yazmadan sınıflandırmak, alanlarını doğrulamak.
4. İnceleme sonucunu, bulguyu ve riski dayanağıyla kaydetmek.
5. Dönem özetini kayıtlardan, kaynak göstererek üretmek.
6. Kimin neyi neden yaptığını (insan veya ajan) sonradan gösterebilmek.
7. Müşteri firmadan belgeyi e-posta trafiği olmadan almak.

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

### 5.1 M1 — İnce dikey dilim

**Senaryo:** İki ayrı tenant sisteme girer ve birbirini göremez. Yönetici asistana "bu dönem teslim tarihi geçen görevleri ve ilgili müşteri firmaları göster" der; asistan iki modülden veri getirip tablo sunar. "Bu görevleri şu uzmana ata" dediğinde işlemi önizlemeyle önerir, yönetici onaylar, işlem gerçekleşir ve audit'e düşer. Yetkisi olmayan kullanıcıya asistan işlemi öneremez ve nedenini söyler.

M1'in **üç yazma action'ı:** görev oluştur, görev ata, iş dosyası durumunu güncelle. Agent runtime önceden seçilmemiştir; gereksinimler runtime'dan bağımsızdır ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)).

**A1 İskelet — tenant, giriş, organizasyon**
- Kullanıcı giriş yapar; tek aktif tenant içinde çalışır.
- Bir tenant diğerinin verisine ulaşamaz; iki-tenant testi bunu kanıtlar ve kapı bilerek bozulunca kırmızı olur.
- CI kapıları, staging'e otomatik deploy ve rollback çalışır.

**A2 Yetki** — Admin olarak rol ve veri kapsamı atamak istiyorum.
- Rol, isteğe bağlı olarak organizasyon ağacının (tüzel kişi → şube → departman → ekip) bir alt ağacına bağlanır.
- Aynı ekran iki rolde farklı görünür; "neden görüyor/göremiyor" rol, düğüm, izin, kapsam ve koşulla açıklanır.
- İzni olmayan menü gizlenir **ve** API isteği reddedilir.

**A3 Karşı taraf firmalar** — Uzman olarak firma, ilişkili firmalar ve kişileri yönetmek istiyorum.
- Çok seviyeli, türü olan ilişkiler ağaç ve detay panelinde görünür; hiyerarşik ilişkide döngü reddedilir.
- Çalışma durumu tarihçeli değişir; arşivleme vardır, silme yoktur; Türkçe karakter duyarlı arama.
- Kapsam dışı firma liste, arama, export ve asistanda görünmez.

**A4 İş dosyası ve görevler** — Yönetici olarak bir firmaya dönemlik iş dosyası açıp görev dağıtmak istiyorum.
- Dosya: firma, tür, dönem, ekip, son tarih, durum; kontrol listesi.
- Görev: sorumlu, son tarih, durum; gecikme bunlardan türetilir.
- Yalnız izinli durum geçişleri yapılır; kapalı dosya salt okunurdur.

**A5 "Teslim tarihi geçen görevleri ve ilgili müşteri firmaları göster"**
- Görev, sorumlu, son tarih, gecikme süresi, iş dosyası ve firma tablosu; sayılar aynı query'yi kullanan ekranla aynıdır.
- "Bu dönem" belirsizse yorumlanan tarih aralığı cevapta yazılır.
- *Yetki yoksa:* görev izni olmayana liste veya sayı verilmez; kapsam dışı dosyalar dahil edilmez ve cevap kapsam sınırını belirtir; firma görme izni yoksa firma bilgisi verilmez.
- Model çağrıları kullanım defterine tenant, aktör, model, token, maliyet ile yazılır.

**A6 Üç yazma action'ı**
- *"Bu görevleri şu uzmana ata" — proposed:* her görevin eski ve yeni sorumlusu listelenir; uzmanın erişemeyeceği dosyalar uyarılır.
- *Executed:* onayla atanır; görev bazında sonuç döner; audit'te kullanıcı, run ve onay görünür.
- *"Şu dosyaya görev aç" / "dosyayı incelemeye al":* aynı önizleme ve onay; izinsiz durum geçişi nedeniyle reddedilir.
- Preview'den sonra kayıt değiştiyse onay reddedilir, yeni preview üretilir; tekrar gönderim ikinci kez uygulanmaz.
- *Yetki yoksa:* öneri yürütülebilir sunulmaz, nedeni söylenir; sunucu yürütmeyi de reddeder.

**M1 kabul kapıları (roadmap §5):** sızıntı paketi %100 (tablo, rota, AI aracı); yetki, izolasyon ve yinelenen işlem eval'leri %100 (D-056); sahte veya tekrar kullanılan onayın reddi; üçüncü örnek modülün AI koduna dokunulmadan kullanılması; görev başına maliyet ve gecikme ölçümü; akış yanıtlarının Cloudflare Tunnel arkasında çalışması. Tenant izolasyonu, modül sözleşmesi, `ProposedAction` ve auth denemesi ayrı PoC değil, M1'in işidir.

### 5.2 M2 — İlk satılabilir akış

**Senaryo:** Bir müşteri firma için yeni dönem iş dosyası açılır; sistem beklenen belgeleri listeler. Belgeler yüklendikçe sistem sınıflandırır, alanlarını çıkarır, eksik ve belirsiz olanları işaretler. Uzman belgeleri inceler ve bulgularını yazar. Yönetici dönem özet raporu ister; asistan iş dosyasındaki kayıtlardan taslağı hazırlar ve her ifadeyi kaynağına bağlar.

**B1 Belgeler**
- Yükleme ön imzalı URL ile; sürümler korunur; önizleme ve indirme ayrı; ham depolama URL'si gösterilmez.
- Belgeye erişim bağlı iş dosyasının yetkisinden türer.

**B2 Beklenen belgeler** — "Bu dönem için eksik belgeler hangileri?"
- İş dosyası türüne göre liste oluşur; durumlar: geldi, eksik, uygulanamaz (gerekçeli).
- Asistan firma ve dosya bazında eksikleri, son tarih ve kimden beklendiğiyle listeler; kapsam dışı dosya görünmez.
- Beklenen listesi tanımlı olmayan dosya "eksik yok" sayılmaz; bu belirtilir.

**B3 Document Intelligence** — "Bu yüklenen belgeyi incele"
- Deterministik ayrıştırma, sınıflandırma, şemaya çıkarım, doğrulama ([N07](../research/notes/07-observability-evals-document-parsing.md) §6).
- *Proposed:* belge tipi, eşleşen beklenen belge ve alanlar kanıtıyla; şüpheli alanlar vurgulanır.
- *Executed:* insan onayıyla belge bağlanır ve `geldi` olur. M2'de otomatik kabul yoktur [Öneri].
- Belge içeriği güvenilmeyendir; o oturumdaki yazmalar onaya yükselir.
- *Yetki yoksa:* içerik ve çıkarılan alanlar gösterilmez.

**B4 İnceleme ve bulgu**
- Uzman belge/kayıt üzerinde inceleme kaydeder, bulgu ve risk işareti ekler; bulgu dayanağına bağlanır.
- Risk bayrağı kuralları tenant konfigürasyonudur; pilota özgü algoritma yoktur.
- Tamamlanan inceleme ve kapalı dosyadaki bulgu değiştirilemez.
- AI bulgu taslağı önerebilir; kaydı insan onaylar [Öneri].

**B5 Konfigürasyon ve Pack v0 "profesyonel hizmetler"**
- Admin özel alan ve görünüm ayarlar; alan arşivlenir, verisi silinmez, tipi değişmez.
- Pack rol, izin, iş dosyası türü, kontrol listesi, belge tipi ve şema getirir ([DOMAIN_MODEL](../data/DOMAIN_MODEL.md) §4.5 örnekleri); dry-run, onay, konfigürasyon rollback'i.
- Kaldırıp yeniden uygulamada veri kaybı sıfırdır; pack'te pilota özgü iş mantığı yoktur.

**B6 İçe aktarma** — Firma, kişi ve açık iş dosyalarını CSV/Excel'den yüklemek istiyorum.
- Doğrulama ve önizleme (eklenecek, mükerrer, hatalı) olmadan uygulanmaz; aynı dosyanın tekrarı mükerrer üretmez; izni olmayan yürütemez.

**B7 Hafıza ve rapor** — "Bu firmanın dönem özet raporunu hazırla"
- *Proposed:* taslak; durum, gelen/eksik belgeler, bulgular, açık görevler; her ifade kaynak kayda bağlı. Kaynaksız ifade yazılmaz veya işaretlenir.
- *Executed:* kullanıcı düzenler ve rapor sürümü olarak kaydeder; onay ve paylaşım ayrı, izinli adımlardır. Onaylı sürüm değişmez.
- *Yetki yoksa:* taslak yalnız isteyenin görebildiği kayıtlardan üretilir ve eksik kapsam belirtilir; raporu görmek kaynak yetkilerine bağlıdır [Öneri].
- Firma ve kullanıcı fact'leri kaynağıyla görünür, düzeltilebilir, silinebilir; firmayı göremeyen fact'i göremez; kayıttan okunabilen güncel değerler hafızaya yazılmaz.

M2 akışı asistanla ve asistansız uçtan uca tamamlanır; çıkarılan her alan kaynağına bağlanır. TR ve EN arayüz ve asistan.

### 5.3 M3 — Pilot

**Senaryo:** Pilot şirket sistemi kendi verisiyle kullanır. Kurulumda AI sorular sorarak konfigürasyon önerir; yönetici önizleyip onaylar. Eksik belge ajanı her sabah bekleyen belgeleri kontrol edip hatırlatma e-postası taslakları hazırlar; son tarih ajanı yaklaşan görevleri sorumlulara bildirir; haftalık durum raporu ajanı yöneticiye özet çıkarır.

**C1 Ajan çalıştırma**
- Ajanın service identity'si, sorumlu insanı, izinli action listesi ve bütçesi vardır; durdurulabilir ve iptal edilebilir.
- Yeniden başlatmada run kaybolmaz, mükerrer taslak/bildirim oluşmaz; aynı koşul her seferinde yeni iş açmaz.
- Üç ajan: eksik belge (taslak hazırlar, göndermez), son tarih (yalnız tenant içi bildirim), haftalık durum raporu (kaynaklı taslak).

**C2 Otonomi politikası**
- Admin action bazında onay kademesini ayarlar; yüksek riskli alanlarda onay kapatılamaz; tainted çalışmada yazma ve dış eylem onaya yükselir.

**C3 E-posta** — "Eksik belgeler için hatırlatma e-postası hazırla"
- Microsoft 365 ve IMAP/SMTP; şirket ajan hesabı ve kullanıcı hesabı ayrı kimliktir, fallback yoktur (D-086).
- *Proposed:* alıcı (kayıtlı ilgili kişi), konu, eksik belge listesi ve hangi hesaptan gideceği.
- *Executed:* onayla gönderilir; iş dosyasına aktivite olarak bağlanır; sonuç belirsizse tekrar gönderilmez.
- Gelen e-postadaki talimat uygulanmaz; kullanıcı mailbox'ı başkasına akmaz.
- *Yetki yoksa:* gönderim izni olmayan yalnız taslak görür veya hiç üretemez; adres untrusted içerikten alınmaz.

**C4 Dış paydaş girişi** — Müşteri firma kullanıcısı olarak istenen belgeleri yüklemek istiyorum.
- Yalnız kendi firmasının iş dosyalarını, beklenen belgeleri ve kendi yüklemelerini görür; iç görev, inceleme, bulgu ve risk işareti görünmez [Öneri].
- Yükleme belgeyi inceleme kuyruğuna düşürür; kendi yüklemesini onaylayamaz.
- Davet süreli ve geri alınabilir; iki firma arasında sızıntı testi vardır.

**C5 Configuration Engine**
- Sorular → pack + tenant override önerisi → doğrulama → diff → admin onayı → apply journal. AI doğrudan uygulayamaz (D-072).

**C6 Operasyon**
- Otomatik yedek doğrulaması ve geri yükleme provası (süresi kayıtlı); tenant export eksiksiz; purge ayrı onaylı; izleme ve alarm.
- Destek erişimi süreli, gerekçeli, tenant onaylı ve audit'li; break-glass ayrı yol (D-064).

**C7 Hizmet faturası (opsiyonel; pilot ihtiyacına bağlı)**
- Hizmet faturası ve tahsilat takibi, e-belge entegratörü, muhasebeciye dışa aktarım.
- Düzenlenen fatura değiştirilemez; iptal ters kayıtladır; ajan fatura düzenlemez [Öneri]; gönderim preview ve onaylıdır.

**M3 kapıları:** dayanıklılık test paketi, gerçek veri öncesi güvenlik kapıları ve bağımsız inceleme, hukuki hazırlık, geri yükleme provası, pilot metriklerinin tanımlı ve ölçülüyor olması.

### 5.4 Sonrası

M4 self-service kayıt, planlar ve faturalama, BYOK, super admin paneli, SSO · M5 Agent Studio, kısıtlı workflow builder, ek connector'lar, MCP gateway · M6 ikinci pack (aday ticaret ve dağıtım) ve büyüme paketi.

## 6. Non-functional requirements

| Alan | Gereksinim | Hedef değer |
|---|---|---|
| Tenant izolasyonu | DB, dosya, vektör, cache, iş, log, rapor, ajan oturumu (D-061) | Sızıntı 0; test eşiği %100 |
| Yetki | Sunucuda, fail-closed; dış kullanıcı dahil | Test eşiği %100 |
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
| Yedekleme | RPO / RTO | M3 öncesi iş kararı (O-14) |
| Veri koruma | KVKK/GDPR; sağlayıcı alt işleyen; tenant veri politikası; tenant başına sarılı veri anahtarı (D-090, D-092) | Danışmanlık M1 ile paralel; gerçek müşteri verisinden önce tamamlanır |

**Yerelleştirme:** TR ve EN; İ/ı, Türkçe sıralama ve arama; locale'e göre tarih ve sayı; M1'den itibaren metinler çeviri anahtarıyla [Öneri].

**Erişilebilirlik [Öneri, owner teyidi gerekir]:** WCAG 2.1 AA hedefi; klavye ile kullanım, görünür odak, ekran okuyucu etiketleri, yalnız renge dayanmayan durum gösterimi.

## 7. V1 için açık non-goals

- Pilot şirkete özgü analiz araçları, denetim algoritmaları ve sektörel iş mantığı; mevcut iç sistemden kod, metin veya veri yapısı taşımak (D-107).
- Stok, satış, satın alma modülleri (ikinci pack).
- Pilot öncesi özel kurulum.
- Genel muhasebe, resmi muhasebe, bordro, İK, zaman çizelgesi ve saatlik ücretlendirme.
- Sosyal medya ve pazarlama; Workflow/Module Builder, custom object, Agent Studio arayüzü; mobil uygulama.
- Müşteriye özel fork veya tenant kodu (D-003); model eğitimi/fine-tuning; air-gapped kurulum.
- AI'ın yetki veya kullanıcı değiştirmesi, silmesi, onaysız dış gönderim/ödeme yapması (tenant'ın açıkça gevşettiği düşük riskli action'lar D-053'e tabidir).

## 8. Pilot başarı metrikleri

Baz çizgi pilotla ölçülür; hedef sayı şimdi verilmez.

| Metrik | Tanım |
|---|---|
| Belge takibi | Beklenen belgelerden sistemde takip edilenlerin oranı |
| Dosya derleme süresi | Bir dönem dosyasını tamam hale getirme süresi (öncesi/sonrası) |
| Gecikme | Son tarihi geçen görev ve eksik belge oranı |
| Çıkarım | Alan düzeltme oranı; sınıflandırma düzeltme oranı; sessiz hata |
| Taslak kabulü | Ajanın hatırlatma ve rapor taslaklarında aynen / düzeltilerek / reddedilen oranı |
| Kaynak bütünlüğü | Rapor ifadelerinden kaynağa bağlı olanların oranı |
| AI benimseme | Haftalık aktif asistan kullanıcısı; öneri onay oranı |
| Cevapsız | Yetki dahilinde olup cevaplanamayan soru oranı ve nedeni |
| Dış yükleme | Belgelerin müşteri girişinden gelen oranı |
| Güvenlik | Tenant/firma/yetki sızıntısı ve mükerrer işlem (hedef 0) |
| Maliyet | Tenant başına aylık AI maliyeti |

## 9. Varsayımlar ve açık ürün soruları

**Varsayımlar (owner cevaplayana kadar):** V1'de bulut LLM kabul; geliştirme dili TypeScript; pilot mevcut muhasebe yazılımını korur; pilot SaaS üzerindedir.

**Açık sorular:**
1. Sahibin şirketi dışında ikinci bir profesyonel hizmet firmasıyla genellik doğrulaması yapılacak mı?
2. Pilot verisi bulut modele gönderilecek mi; hukuki dayanak ve anonimleştirme (O-03, O-12)?
3. C7 (hizmet faturası, e-belge) pilot için gerekli mi (O-11)?
4. API, eval ve hukuk bütçesi tavanı; benchmark belge örneklerinin kaynağı (O-12)?

## 10. Domain keşfi

PRD kesinleşmeden owner'a sorulacak sorular. Cevaplanmamıştır.

**Ortak ve özgü olan**
1. Pilot şirketin hangi süreçleri başka profesyonel hizmet firmalarında da vardır, hangileri ona özgüdür?
2. Özgü olanlardan hangileri konfigürasyonla karşılanmalı, hangileri mevcut sistemde kalmalıdır?
3. Şirket aynı zamanda aracı ihracatçı ve dış ticaret sermaye şirketi: bu kimlik günlük işte ne demektir, mevcut sistemde neden oturmadı, platformun genel modelinde neyi etkiler, neyi etkilememeli?

**Firmalar ve dönemler**

4. Firmalar arası ilişkiler gerçekte nasıl kullanılıyor (kaç seviye, hangi türler, ilişki zamanla değişiyor mu)?
5. Dönem ne demek (ay, yıl, proje); dönemler arası ne devreder?
6. "Çalışma durumu" hangi kararları etkiliyor?

**İş dosyası**

7. "İş" veya "dosya" orada ne demek; ne zaman açılır, kim kapatır, yeniden açılır mı?
8. Bir dosyada ekip nasıl kurulur, kim kimin işini görür?

**Belge ve inceleme**

9. Hangi belgeler kimden, ne zaman beklenir; liste firmaya göre değişir mi?
10. Kim inceler, kim onaylar; reddedilen belgeye ne olur?
11. Bulgu ve risk nasıl sınıflandırılır; hangi kurallar genel, hangileri özgüdür?

**Müşteri tarafı ve raporlama**

12. Müşteri kullanıcıları neyi görmeli, neyi asla görmemeli?
13. Yönetim hangi raporlara bakıyor; raporu kim onaylar, kime gider?

**Mevcut araçlar**

14. Hangi araçlar mevcut sistemde kalacak; platformla veri alışverişi gerekiyor mu?
15. Bugün en çok zaman kaybettiren ve en az güvenilen adım hangisi?

## 11. PoC bağımlılıkları

Sınıflandırma [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) §1'e göredir. M1'in başlamasını bloke eden PoC yoktur.

| PoC | Konu | Neyi kapılar |
|---|---|---|
| PoC-0 | Ortak altyapı: sentetik veri, asgari ToolExecutor, senaryo seti | PoC-1 |
| PoC-1 | Agent runtime, dört aday (D-040) | Yalnız AI artımları A5–A6 |
| PoC-5 | Özel alan ve pack | B5 (M2) |
| PoC-6 | Belge zekâsı benchmark'ı | B3 (M2) |
| PoC-7 | Hafıza retrieval | B7 hafızası; gecikirse M3'e kayar |
| PoC-8 | Dayanıklı ajan çalıştırma | C1 (M3) |
| PoC-10 (depolama) | Depolama portu | M3 öncesi |
| PoC-9 | Sağlayıcı uyumu ve maliyet | Kapı değil; sürekli ölçüm |

M1 içinde yapılanlar: tenant izolasyonu (PoC-4), modül sözleşmesi ve veri keşfi (PoC-2), `ProposedAction` (PoC-3), auth (PoC-10).

Kod dışı bağımlılıklar: sağlayıcı koşulları ve KVKK; Microsoft 365 uygulama doğrulaması ([N10](../research/notes/10-platform-api-access-constraints.md)); C7 açılırsa e-belge entegratörü anlaşması.

## 12. Açık çelişkiler

1. D-083 e-belge entegratörünü, D-085 muhasebeci dışa aktarımını M3'e koyar; yol haritasında ikisi de opsiyonel C7'dedir.
2. Yol haritası B7 rapor taslağını hafızayla birlikte PoC-7'ye bağlar; M2 demo senaryosu ise rapor taslağını gerektirir.
3. O-05 önerisi "özel kurulum M3'te prova" der; yol haritası özel kurulumu pilot sonrasına erteler.
