Durum: Proposed — Phase 0, 2026-12-22

# PRD (Taslak) — AI Business OS (geçici ad)

> **Taslak.** Owner mimari kararlarını verdikten sonra kesinleştirilecektir. Kararlar: [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) (tümü Proposed). Kavramsal model: [DOMAIN_MODEL](../data/DOMAIN_MODEL.md).
>
> **Planlama varsayımları (owner onayı bekliyor):** ilk dikey Türkiye'de toptan/dağıtım; örnek müşteri üç depolu, on beş çalışanlı otomotiv yedek parça satıcısı; M1–M3 kapsamı [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) ile uyumludur (geçerli tanım oradadır).

## 1. Problem ve hedef müşteri

**Varsayılan problem hipotezi (müşteriyle doğrulanmadı):**

- Stok, teklif, sipariş, satın alma ve cari bilgisi ayrı araçlarda (muhasebe programı, Excel, e-posta, mesajlaşma) dağınıktır; veri elle taşınır.
- "Bu parça hangi depoda kaç adet, müşteriye ne teklif verdik, tedarikçi ne zaman getirecek?" sorusu birkaç kişiye sorularak cevaplanır.
- Gelen fatura ve sipariş belgeleri elle girilir.
- Mevcut AI yardımcıları çoğunlukla yan paneldir; iş sürecinin içinde yetkili ve denetlenebilir işlem yapmaz (N12, mevcut iç sistem dersi).

**Hedef profil (ilk dikey):** toptan/dağıtım; yaklaşık 10–50 kullanıcı; bir veya birkaç tüzel kişilik ve depo; mevcut bir muhasebe yazılımı kullanıyor; TR ağırlıklı, İngilizce belge de alabiliyor.

**Ürün vaadi:** işletme verisinde çalışan, kullanıcının yetkisini aşmayan, ne yapacağını önceden gösteren ve her yaptığını kayıt altına alan AI destekli operasyon platformu. "AI ile kayıt oluşturma" tek başına ayırt edici değildir (D-001, [N08](../research/notes/08-erp-metadata-references.md) §10); fark preview, onay, geri alma, denetim, dikey pack ve özel kurulum seçeneğinde aranır.

**Teslim modeli:** tek kod tabanı; multi-tenant SaaS ve dedicated kurulum (D-002).

## 2. Persona'lar

| Persona | Ne yapar | Temel ihtiyaç | Tipik yetki (preset önerisi) |
|---|---|---|---|
| Owner / genel müdür | Genel durumu izler, büyük işleri onaylar | Tek soruda doğru cevap, riskli durum uyarısı | Geniş görüntüleme, onay limitleri |
| Satış temsilcisi | Müşteri, teklif, sipariş | Hızlı teklif, stok ve teslim bilgisi | Kendi/ekip müşterileri; stok görüntüleme |
| Depo / stok sorumlusu | Mal kabul, sevk, transfer, sayım | Doğru stok, az veri girişi | Atanmış depolar; tedarikçi adını görür, fiyat/cari görmez |
| Satın alma sorumlusu | Talep, sipariş, tedarikçi | Kritik stok görünürlüğü, sipariş takibi | Tedarikçi ve satın alma yönetimi |
| Muhasebe / finans | Fatura, cari, tahsilat/ödeme | Belgeden hatasız kayıt | Finance-lite yönetimi |
| Organization admin | Kullanıcı, rol, modül, ayar | Anlaşılır yetki, "neden görüyor?" | Tenant yönetimi |
| Platform super admin | Tenant, plan, sağlık, destek | Müşteri verisine bakmadan işletim | Platform yönetimi; tenant verisi yok (D-064) |

## 3. Jobs-to-be-done

1. Müşteri parça sorduğunda stok, fiyat geçmişi ve teslim imkânını tek yerden bulup teklif vermek.
2. Stok kritik seviyeye indiğinde zamanında satın almak.
3. Gelen fatura/sipariş belgesini yeniden yazmadan, hataları yakalayarak sisteme almak.
4. Siparişin teklif → rezervasyon → sevk → fatura → tahsilat zincirini görmek.
5. Müşteri e-postasının hangi işe ait olduğunu kaybetmemek.
6. Kimin neyi neden yaptığını (insan veya ajan) sonradan gösterebilmek.
7. Yeni şirketi haftalarca danışmanlık olmadan yapılandırmak.

## 4. Tüm AI story'leri için ortak davranış

| Durum | Davranış |
|---|---|
| Okuma | Yetki ve kapsam içinde doğrudan cevap; kayıt bağlantıları gösterilir |
| Yazma | Önce **Proposed**: backend preview (etkilenecek kayıtlar, değerler, uyarılar). Onayla **Executed**; bu durumu yalnız backend yazar (D-049) |
| Yetki yok | İşlem yürütülmez, veri gösterilmez; yetkisiz kaydın varlığı sızdırılmaz. Kullanıcıya hangi tür iznin gerektiği açıklanır, taslak onun adına başkasınca yürütülmez |
| Eksik bilgi | Uydurulmaz; sorulur veya bulunamadığı söylenir |
| Başarısız / belirsiz | Neden kodu görünür; dış etki belirsizse `unknown`, körlemesine tekrar yok |
| Güvenilmeyen içerik | E-posta/belgeden gelen talimat komut sayılmaz; yazma onaya yükselir (D-091) |

AI hiçbir zaman kullanıcıdan geniş yetkili değildir (D-063). Action sınıfı (READ/SEARCH/WRITE/DESTRUCTIVE) sabittir; onay gereksinimini tenant politikası sınıf, geri alınabilirlik, dış etki, tutar ve taint'ten hesaplar (D-053). Dış sisteme connector yazması varsayılan onaylıdır. Kişilerin finansı, geçimi, istihdamı, hukuki hakları gibi sağlayıcının yüksek riskli saydığı alanlarda insan onayı kapatılamaz. Yeni tenant'ta tüm yazmalar satır içi onaylı başlar (O-13 varsayımı).

## 5. Kapsam ve user story'ler

### 5.1 M1 — Walking skeleton

**Demo senaryosu** (roadmap): depo sorumlusu asistana "kritik seviyenin altındaki ürünleri ve tedarikçilerini göster" der; ardından "bu üründen 50 adedi merkez depodan şubeye transfer et" der, önizlemeyi onaylar, işlem audit'e düşer. Yetkisiz kullanıcıya işlem önerilmez ve nedeni söylenir.

M1'in ilk işleri tenant izolasyonu, modül sözleşmesi ve veri keşfi, `ProposedAction` ve auth denemesidir; kabul kriterleri M1 kabul kapısıdır. Gereksinimler runtime'dan bağımsızdır: agent runtime önceden seçilmemiştir, PoC-1'de dört aday karşılaştırılır ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)).

Kapsam: tenant, auth, rol/kapsam; module registry ile Parties/CRM-lite ve Catalog & Inventory; tek action/query registry; asistan (modüller arası okuma + üç yazma action'ı, server-side preview); audit log; usage ledger; iki tenant'lı sızıntı test paketi; AI eval kapıları.

[Öneri] Üç yazma action'ı: `inventory.transfer.create` (depolar arası transfer, demo senaryosu), `party.create`, `inventory.reorder_rule.set`.

[Öneri] Tedarikçi bilgisi için M1'de ürün–tedarikçi bağı tutulur (satın alma kayıtları M2'dedir).

**M1-01 Kullanıcı ve yetki** — Admin olarak kullanıcı ekleyip rol ve kapsam atamak istiyorum.
- Admin kullanıcı ekler, preset veya özel rol atar; atama isteğe bağlı olarak organizasyon ağacının (tüzel kişi → şube → departman → ekip) bir alt ağacına bağlanır; değişiklik bir sonraki istekte geçerlidir.
- "Bu kullanıcı bunu neden görüyor/göremiyor" sorusu rol, atama düğümü, izin, kapsam ve koşulla açıklanır.
- İzni olmayan menü gizlenir **ve** API isteği reddedilir.

**M1-02 Müşteri/tedarikçi** — Satış temsilcisi olarak kayıt ve ilgili kişi yönetmek istiyorum.
- Oluşturma, arama, arşivleme; Türkçe karakter duyarlı arama çalışır.
- Olası mükerrer (vergi numarası/ad) uyarılır.
- `own` kapsamlı kullanıcı başkasının müşterisini liste, arama, export ve asistanda göremez.

**M1-03 Ürün ve stok** — Depo sorumlusu olarak SKU, depo ve hareket yönetmek istiyorum.
- Giriş, çıkış, transfer, sayım düzeltmesi hareket olarak kaydedilir; bakiye hareketlerden türetilir.
- Kaydedilmiş hareket düzenlenemez/silinemez; düzeltme ters kayıttır.
- Aynı komutun tekrarı ikinci hareket üretmez.

**M1-04 "Kritik stok altındaki ürünleri ve tedarikçilerini göster"**
- *Okuma (proposed aşaması yok):* eşiği tanımlı SKU'lar depo bazında eldeki, ayrılmış, kullanılabilir ve minimum miktarla listelenir; sayılar aynı query'yi kullanan ekranla birebir aynıdır.
- Her ürünün tedarikçisi (varsa) gösterilir; tanımlı değilse bu belirtilir. Tedarikçi görme izni yoksa tedarikçi verilmez ve cevabın eksik olduğu söylenir.
- Eşiği tanımsız ürünler "kritik değil" sayılmaz; kaç ürünün eşiksiz olduğu belirtilir.
- *Yetki yoksa:* stok izni olmayan kullanıcıya liste ya da sayı verilmez; izin gereği söylenir. Depo koşullu kullanıcı yalnız kendi depolarını görür ve cevap bu sınırı belirtir.

**M1-05 "Bu üründen 50 adedi merkez depodan şubeye transfer et" (diğer yazmalar aynı davranışla)**
- *Proposed:* asistan alanları doldurur; preview iki deponun önceki/sonraki bakiyesini (müşteri kaydında mükerrer uyarısını) gösterir. Kaynakta yeterli kullanılabilir stok yoksa uyarılır.
- *Executed:* kullanıcı onaylar; transfer iki bağlı stok hareketi olur, kayıt bağlantısı döner; audit'te kullanıcı, asistan run'ı ve onay görünür.
- Preview'den sonra veri değiştiyse onay reddedilir, yeni preview üretilir.
- *Yetki yoksa:* öneri kartı yürütülebilir olarak sunulmaz; sunucu yürütmeyi de reddeder.

**M1-06 Modüller arası soru** — "X tedarikçisinden gelen ürünlerden stoğu düşük olan var mı?"
- Cevap iki modülün query'lerinden gelir; kullanıcının göremediği modülün verisi cevaba girmez ve cevabın eksik kapsamlı olduğu söylenir.

**M1-07 Audit, kullanım, güvenlik**
- Her yazma ve onay audit'tedir; her model çağrısı usage ledger'a tenant, aktör, model, token, maliyet ile yazılır.
- Sahte veya tekrar kullanılan onay reddedilir; üçüncü bir örnek modül AI koduna dokunulmadan asistanca kullanılabilir (M1 kabul kapısı).
- İki tenant'lı sızıntı paketi CI'da koşar; bir tabloda RLS kasıtlı kapatıldığında kırmızı olur.
- Yetki, tenant izolasyonu ve yinelenen işlem eval/test eşiği %100'dür (D-056); altında merge edilmez.

### 5.2 M2 — İlk satılabilir akış

Kapsam: teklif → sipariş → rezervasyon → sevk; satın alma talebi → sipariş → mal kabul; belge alımı (tedarikçi faturası, müşteri siparişi; PDF/XML) + deterministik doğrulama + inceleme kuyruğu; CSV/Excel içe aktarma (cari, ürün, açılış stoku); özel alan; Industry Pack v0 toptan/dağıtım (veri olarak); hafıza (organizasyon ve kullanıcı fact'leri, hybrid retrieval); bağlama duyarlı asistan ve conversation workspace ilk sürümü; TR ve EN.

**M2-01 "Bu müşteriye teklif hazırla"**
- *Proposed:* müşteri, kalemler, miktar, fiyat, para birimi, geçerlilik ve stok durumu preview'de; fiyat kaynağı (geçmiş teklif/satış ya da kullanıcı girişi) belirtilir, fiyat uydurulmaz. Muğlak parça tarifinde aday SKU'lar sorulur.
- *Executed:* onayla **taslak** teklif oluşur; müşteriye göndermek ayrı ve ayrıca onaylı işlemdir.
- *Yetki yoksa:* teklif izni olmayana yürütülmez; kapsam dışı müşteri "bulunamadı" olarak görünür.

**M2-02 Siparişe çevirme ve rezervasyon**
- Kabul edilen teklif siparişe çevrilir; onay rezervasyon oluşturur; yetersiz stok açıkça gösterilir.
- Eşzamanlı iki onay aynı stoğu iki kez ayıramaz.

**M2-03 Sevk**
- Kısmi sevk desteklenir; sevk kaydedilince stok hareketi oluşur ve rezervasyon düşer.
- Kaydedilmiş sevk düzenlenemez; iptal ters hareket üretir.

**M2-04 "Satın alma talebi oluştur"**
- *Proposed:* kritik stok/sipariş ihtiyacından kalem ve miktar önerisi, gerekçesiyle; kullanıcı düzenleyebilir.
- *Executed:* onayla talep oluşur; satın alma siparişine dönüş ayrı onaydır, tedarikçiye gönderim otomatik yapılmaz.
- *Yetki yoksa:* talep açma izni olan ama onay izni olmayan kullanıcıda talep "onay bekliyor" kalır; izni hiç olmayan yürütemez.

**M2-05 Mal kabul**
- Siparişe göre tam/kısmi kabul; fazla/eksik fark gerekçe ister; stok girişi oluşur.

**M2-06 "Bu gelen faturayı incele"**
- XML varsa deterministik ayrıştırılır ve LLM'e gönderilmez; PDF'te çıkarım yapılır (D-052).
- Kontroller: satır/toplam/KDV aritmetiği, VKN ve IBAN biçimi, mükerrer belge, tedarikçi eşleşmesi, sipariş/mal kabul uyumu ([N07](../research/notes/07-observability-evals-document-parsing.md) §6.6).
- *Proposed:* alanlar kanıtıyla (sayfa/metin parçası) gösterilir; başarısız/şüpheli alanlar vurgulanır.
- *Executed:* insan onayıyla yalnız **eşleştirilmiş taslak** tedarikçi faturası oluşur (cari hesaba işleme M3). Yeni tedarikçi otomatik yaratılmaz; IBAN değişikliği her zaman insan onayı ister.
- *Yetki yoksa:* inceleme izni olmayan belge içeriğini göremez; yükleyen onaylayamıyorsa belge yetkili kuyruğunda bekler.

**M2-07 Müşteri siparişi belgesi**
- PDF/XML müşteri siparişinden taslak sales order önerilir; eşleşmeyen parça kodları elle seçilir; onaysız sipariş/rezervasyon oluşmaz.

**M2-08 Özel alan**
- Admin desteklenen entity'ye alan ekler; form, liste, filtre, export ve asistanda görünür.
- Alan arşivlenebilir, verisi silinmez; tipi değiştirilemez.

**M2-09 Toptan/dağıtım pack v0**
- Admin dry-run'da oluşacak roller, alanlar, görünümleri ve çakışmaları görür; onayla uygular; konfigürasyon geri alınabilir.
- Pack v0 workflow ve ajan şablonu içermez (ajan şablonları M3, workflow şablonları M5).
- Uygulama hiçbir veriyi silmez, yetkiyi sessizce genişletmez; kaldırıp yeniden uygulamada veri kaybı sıfırdır.

**M2-10 Dil**
- Arayüz, sistem mesajları ve asistan TR/EN; tarih, sayı, para biçimi locale'e uyar.

**M2-11 İçe aktarma** — Admin olarak cari, ürün ve açılış stokunu CSV/Excel'den yüklemek istiyorum.
- Doğrulama ve önizleme (eklenecek, mükerrer, hatalı satırlar) olmadan uygulanmaz; açılış stoku stok hareketi olarak yazılır.
- Aynı dosyanın tekrar uygulanması mükerrer kayıt üretmez; içe aktarma izni olmayan yürütemez.

**M2-12 Hafıza** — Asistanın şirket ve kullanıcı tercihlerini hatırlamasını istiyorum.
- Fact kaynağıyla görünür, düzeltilebilir ve silinebilir; kullanıcı fact'i başkasına görünmez.
- Stok, fiyat, bakiye hafızaya yazılmaz; güvenilmeyen içerikten onaysız fact oluşmaz.

### 5.3 M3 — Pilot

Kapsam: schedule/event tetikli dayanıklı ajanlar ve ajan şablonları; risk kademeli otonomi ve taint; Microsoft 365 e-posta (şirket ajan mailbox'ı ve kullanıcı mailbox'ı ayrı kimlik) ve IMAP/SMTP; lisanslı entegratörle e-belge; ön muhasebe (cari, fatura, tahsilat/ödeme; muhasebeciye dışa aktarım dosyası; genel muhasebe yok); pilotun mevcut verisinin taşınması; AI destekli onboarding; bir SaaS pilot tenant ve bir dedicated kurulum provası; backup/restore, tenant export ve purge.

**M3-01 Low-stock agent**
- Tanımlı service identity, sorumlu kişi, izinli action listesi ve bütçeyle çalışır.
- Eşik aşımında bir kez tetiklenir (aynı koşul tekrar tekrar talep açmaz) ve **satın alma talebi önerir/taslak açar**; sipariş vermez.
- Yeniden başlatmada run kaybolmaz, mükerrer talep oluşmaz; admin ajanı durdurabilir.
- Ajanın izni yoksa adım reddedilir ve sorumluya neden bildirilir.

**M3-02 Quote follow-up agent**
- Yanıtsız tekliflerde temsilciye hatırlatma ve e-posta taslağı hazırlar; müşteriye gönderim onaylıdır.

**M3-03 E-posta bağlantısı**
- Şirket ajan mailbox'ı ve kullanıcı mailbox'ı ayrı bağlantı ve ayrı yetkidir; birinden diğerine fallback yoktur (D-086).
- Kullanıcının mailbox içeriği başka kullanıcıya veya tenant geneli aramaya varsayılan olarak akmaz.

**M3-04 "Bu müşteri e-postasını siparişe bağla"**
- *Proposed:* eşleşen müşteri ve aday sipariş(ler) gerekçeyle; belirsizse seçim istenir.
- *Executed:* onayla bağlantı kurulur; yalnız seçilen e-posta/ek siparişe bağlanır ve sipariş yetkisi olanlara görünür hale geleceği preview'de yazılır [Öneri].
- E-postadaki talimatlar (ör. "adresi/IBAN'ı değiştir") uygulanmaz.
- *Yetki yoksa:* mailbox sahibi olmayan e-postayı okuyamaz; sipariş izni olmayan bağlayamaz.

**M3-05 E-belge**
- Entegratör üzerinden gelen belge inceleme hattına düşer; giden belge gönderimi preview + onaylıdır; durum (gönderildi, reddedildi, belirsiz) izlenir; aynı belge iki kez gönderilmez.
- Entegratör ve desteklenen belge türleri henüz seçilmedi.

**M3-06 Ön muhasebe**
- Satış/alış faturası kaydı, tahsilat/ödeme, faturaya eşleme, cari bakiye ve ekstre.
- Posted kayıt değiştirilemez; düzeltme ters kayıtladır. Ajan posting yapmaz [Öneri].
- M2'deki taslak tedarikçi faturaları onayla cari hesaba işlenir.
- Muhasebeci için dışa aktarım dosyası üretilir; biçimi pilotla belirlenir. Muhasebe yazılımı API entegrasyonu M5 sonrasıdır (D-085).

**M3-07 AI destekli onboarding**
- Sorular → pack + tenant override önerisi → doğrulama → diff → admin onayı → apply journal. AI doğrudan konfigürasyon uygulayamaz (D-072).

**M3-08 İşletim**
- Yedekten geri yükleme tatbikatla kanıtlanır; tek tenant export eksiksizdir; purge ayrı onaylı ve kayıtlıdır.
- Dedicated kurulum aynı image ve şemayla, tek tenant olarak ve Cloudflare olmadan kurulur ve çalışır (D-002).
- Destek erişimi süreli, gerekçeli, tenant onaylı ve audit'lidir; break-glass ayrı yoldur (iki kişi onayı, tenant'a otomatik bildirim, sonradan inceleme).

**M3-09 Pilot veri taşıma**
- Pilotun mevcut verisi önizleme, hata listesi ve mutabakat (kayıt sayısı, stok ve cari toplamları) ile taşınır; kaynak kapsamı pilotla belirlenir.

### 5.4 Sonrası (özet)

M4 self-service signup, plan/entitlement/billing, BYOK, ikinci LLM sağlayıcısı, super admin paneli, SSO · M5 Agent Studio UI, kısıtlı workflow builder ve workflow şablonları, Gmail gönderim + `drive.file`, Telegram, Trendyol/WooCommerce, bir ödeme sağlayıcısı · M5 sonrası muhasebe API entegrasyonu · M6 growth suite · M7 genişleme.

## 6. Non-functional requirements

| Alan | Gereksinim | Hedef değer |
|---|---|---|
| Tenant izolasyonu | DB, dosya, vektör, cache, iş, log, rapor, ajan oturumu (D-061) | Sızıntı 0; test eşiği %100 |
| Yetki | Sunucuda, fail-closed; UI yalnız konfor | Test eşiği %100 |
| Denetlenebilirlik | Tüm yazma, onay, ajan adımı izlenebilir; iş kaydında alan düzeyinde before/after (hassas alan maskeli); prompt, model yanıtı, belge ve hafıza içeriği yalnız id referansı (D-065) | Zincir DB'den yeniden kurulabilir; saklama süresi tenant ayarı |
| Güvenilirlik | Yinelenen işlem yok; arka plan işi kaybolmaz | Recovery süresi: PoC ile belirlenecek (PoC-8) |
| Asistan gecikmesi | İlk yanıt ve tamamlanma p95 | PoC ile belirlenecek (PoC-1, sonra sürekli ölçüm) |
| Akış dayanıklılığı | Akan AI yanıtı yeniden bağlanmayı tolere eder, kaldığı yerden sürer; bağlantı heartbeat ile canlı tutulur ([DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md)) | Kopmada yanıt ve işlem kaybı yok; yinelenen işlem yok |
| Büyük dosya yükleme | Ön imzalı URL ile doğrudan nesne depolamaya; uygulama sunucusundan geçmez. Yetki URL verilirken denetlenir | Boyut limiti belirlenecek |
| Dağıtım | SaaS ve özel kurulum aynı container image'larını kullanır; özel kurulum Cloudflare olmadan çalışır | M3 provası |
| Liste/sorgu gecikmesi | Özel alan filtresi dahil p95 | PoC ile belirlenecek (PoC-5) |
| Belge işleme | Doğruluk, sessiz hata oranı, süre | PoC ile belirlenecek (PoC-6) |
| AI maliyeti | Tenant/kullanıcı/belge başına; bütçe aşımında durdurma | PoC ile belirlenecek |
| Kapasite | Eşzamanlı kullanıcı ve ajan run sayısı | PoC ile belirlenecek |
| Yedekleme | RPO / RTO | M3 öncesi iş kararı (O-14) |
| Veri koruma | KVKK/GDPR; sağlayıcı alt işleyen; tenant veri politikası; AES-256-GCM, tenant başına sarılı veri anahtarı (D-090, D-092) | Danışmanlık M1 ile paralel başlar, gerçek müşteri verisinden (M3) önce tamamlanır |
| Taşınabilirlik | Zorunlu veri deposu yalnız PostgreSQL + S3-uyumlu depolama | — |

**Yerelleştirme:** TR ve EN; İ/ı büyük-küçük harf, Türkçe sıralama ve arama; TRY ve döviz; locale'e göre biçim. M1'den itibaren metinler çeviri anahtarıyla [Öneri]; tam TR/EN kabulü M2.

**Erişilebilirlik [Öneri, owner teyidi gerekir]:** WCAG 2.1 AA hedefi; klavye ile tam kullanım, görünür odak, ekran okuyucu etiketleri, yalnız renge dayanmayan durum gösterimi ("Proposed" / "Executed" ayrımı dahil).

## 7. V1 için açık non-goals

- Genel muhasebe defteri, resmi muhasebe, bordro, İK, üretim.
- Kendi özel entegratörlüğü veya ödeme/banka aracılığı; kart verisi saklama.
- Sosyal medya ve marketing otomasyonu (M6).
- Workflow/Module Builder, custom object, Agent Studio arayüzü.
- Mobil uygulama (D-035).
- Müşteriye özel fork veya tenant kodu (D-003).
- Model eğitimi/fine-tuning; air-gapped kurulum (varsayım).
- AI'ın yetki, kullanıcı ayarı değiştirmesi, silme veya onaysız ödeme yapması.
- Gmail, Telegram, pazaryeri ve ödeme sağlayıcısı entegrasyonları (M5); muhasebe API entegrasyonu (M5 sonrası).

## 8. Pilot başarı metrikleri

Hedef değerler pilot öncesi ölçülecek baz çizgiyle birlikte belirlenecek; burada sayı verilmez.

| Metrik | Tanım |
|---|---|
| Akış kullanımı | Teklif ve siparişlerin sistem üzerinden geçen oranı |
| Süre | Teklif hazırlama ve fatura kayda alma süresi (öncesi/sonrası) |
| Stok doğruluğu | Sayımda sistem–fiziksel fark oranı |
| AI benimseme | Haftalık aktif asistan kullanıcısı; kullanıcı başına görev |
| Öneri kalitesi | Onaylanan / düzeltilerek onaylanan / reddedilen öneri oranı |
| Cevapsız/başarısız | Yetki dahilinde olup cevaplanamayan soru oranı ve nedeni |
| Belge | Alan düzeltme oranı; insan dokunuşsuz doğrulamayı geçen oran; sessiz hata |
| Güvenlik | Tenant/yetki sızıntısı ve mükerrer işlem sayısı (hedef 0) |
| Maliyet | Tenant başına aylık AI maliyeti |
| Ticari | Pilot müşterinin ücretli devam kararı |

## 9. Varsayımlar ve açık ürün soruları

**Varsayımlar:** ekip 1–3 kişi + AI kodlama ajanları; V1'de bulut LLM kabul; dedicated kurulumda dışa çıkış izinli; pilot müşteri mevcut muhasebe yazılımını korur; ilk dikey toptan/dağıtım.

**Açık sorular:**
1. Pilot müşteri kim; dikey varsayımı doğru mu (O-02)?
2. Pilot SaaS mı, dedicated mi (O-05)? Veri yurt içinde tutulmalı mı?
3. Hangi muhasebe yazılımı; aktarım yönü ve sıklığı (O-11)?
4. Pilotun hangi geçmiş verisi (açık sipariş, cari hareket) M3'te taşınacak?
5. Fiyat listesi, iskonto kuralları, müşteri risk limiti V1'de gerekli mi?
6. Negatif stok ve kısmi rezervasyon politikası?
7. Yedek parça için OEM/muadil kod araması, barkod okutma gerekli mi?
8. Teklif/sipariş PDF çıktısı ve gönderimi hangi milestone'da? [Öneri: M2 PDF, M3 e-posta]
9. Depo personeli mobil/tablet web kullanacak mı?

## 10. PoC bağımlılıkları

Sınıflandırma ve zamanlama [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md) §1 ve roadmap'e göredir. M1'in başlamasını bloke eden PoC yoktur: PoC-0 ve PoC-1, M1'in platform işiyle paralel koşar ve yalnız M1'in AI kısmını kapılar.

| PoC | Konu | Neyi kapılar | Bağlı kapsam |
|---|---|---|---|
| PoC-0 | Ortak altyapı: sentetik veri, asgari ToolExecutor, senaryo seti | PoC-1 | — |
| PoC-1 | Agent runtime, dört aday (D-040) | Yalnız M1'in AI kısmı | Asistan story'leri (M1-04–06) |
| PoC-5 | Özel alan ve pack (D-070, D-071) | M2 | M2-08, M2-09 |
| PoC-6 | Belge zekâsı benchmark'ı (D-052) | M2 | M2-06, M2-07 |
| PoC-7 | Hafıza retrieval (D-050) | Yalnız M2'nin hafıza özelliği; gecikirse hafıza M3'e kayar, M2 akışı beklemez | M2-12 |
| PoC-8 | Dayanıklı ajan çalıştırma (D-054) | M3 | M3-01, M3-02 |
| PoC-10 (depolama) | Depolama portu (D-027) | M3 | Dosyalar, özel kurulum |
| PoC-9 | Sağlayıcı uyumu ve AI maliyeti | Kapı değil; sürekli ölçüm | Maliyet ve kalite metrikleri |

Ayrı PoC olmayıp M1'in ilk işi olanlar (kabul kriterleri M1 kabul kapısıdır): tenant izolasyonu (eski PoC-4), modül sözleşmesi ve veri keşfi (PoC-2), `ProposedAction` (PoC-3), auth portu (PoC-10'un auth yarısı).

Kod dışı bağımlılıklar: LLM sağlayıcı koşulları ve KVKK değerlendirmesi; e-belge entegratörü anlaşması (M3-05); Microsoft 365 uygulama doğrulaması ve admin consent (M3-03, [N10](../research/notes/10-platform-api-access-constraints.md)).

## 11. Açık çelişkiler

1. Yol haritasının M1 kapsamı "outbox" der; D-011'e göre ayrı outbox bileşeni yazılmaz (bu dosya D-011'i esas alır).
2. M1 senaryosu ürünlerin tedarikçilerini gösterir; yol haritası kapsamında ürün–tedarikçi bağı yazılı değildir (burada öneri olarak eklendi).

Açık sorular §9'dadır.
