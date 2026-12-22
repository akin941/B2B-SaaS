# Product Vision — AI Business OS (geçici ad)

Durum: owner kararlarıyla (D-107, D-108, D-110) güncellendi, 2026-12-22

## Vizyon

Farklı sektörlerdeki şirketlerin işletme süreçlerini tek bir platformda yürütebildiği ve yapay zekânın sonradan eklenmiş bir özellik değil, ürünün merkezi olduğu modüler bir işletme sistemi. Uzun vadeli hedef, şirketlerin kendi yapay zekâ destekli dijital personelini tanımlayıp yönetebilmesidir.

## Ürünü tanımlayan üç fikir

1. **Modül sözleşmesi.** Her modül entity, sorgu, action, olay ve izinlerini makinece okunur biçimde ilan eder. Arayüz, API, workflow ve AI araçları aynı kayıttan türer; yeni modül etkinleştiğinde AI onu kendiliğinden kullanabilir.
2. **Güvenli eylem.** AI yalnız yetkili olduğu action'ları çağırır. Her yazma işlemi önizlenebilir, politika gereği onaylanabilir, denetlenebilir ve mümkün olduğunda geri alınabilir. "Önerilen" ile "gerçekleştirilen" her zaman ayrıdır.
3. **Konfigürasyonla uyarlama.** Şirkete özel ihtiyaç kod fork'u ile değil; özel alan, görünüm, workflow ve sürümlenen Industry Pack'lerle karşılanır.

## Ticari model

Tek kod tabanı iki teslimatı destekler: global, çok tenant'lı bulut SaaS ve öncelikle Türkiye'ye yönelik özel kurulum. Mimari; abonelik planı, kullanıcı paketi, modül hakkı, kullanım bazlı faturalama, AI maliyet ölçümü, BYOK ve bütçe sınırlarını destekler. Fiyatlandırma ayrı bir çalışmadır.

## Bu ürün ne değildir

- Mevcut bir uygulamaya eklenmiş sohbet botu değildir.
- Müşteriye göre kod üreten veya fork edilen bir proje değildir.
- İlk sürümünde bir ERP'nin tamamı değildir: V1 tek dikey ve tek uçtan uca akıştır.
- AI'ın finansal doğruluğun kaynağı olduğu bir sistem değildir: defter, stok ve hesaplamalar deterministik kurallarla korunur.

## Modül kataloğu: vizyon haritası

Brief'teki katalog (satış ve CRM, pazarlama, sosyal medya, stok ve ticaret, finans, İK, operasyon ve üretim, iletişim ve belgeler, AI ve platform) uzun vadeli yönü gösterir. Hangi modülün ne zaman geleceği [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) içindedir; her yeni modül somut bir müşteri ihtiyacıyla gerekçelendirilir.

## Farklılaşma hipotezi

Araştırma, ajanların iş kayıtlarını oluşturup güncellemesinin büyük ERP ve CRM ürünlerinde artık standart olduğunu gösterdi. Bu yüzden iddiamız "AI var" değil, şudur:

> Bir şirket, yetki sınırları ve onay kuralları kendisi tarafından belirlenmiş dijital personele gerçek iş devredebilir; çünkü her eylem tipli, önizlenebilir, denetlenebilir ve geri alınabilirdir.

Bu bir hipotezdir. Pilot şirketin dışında en az birkaç profesyonel hizmet şirketiyle de doğrulanmalıdır; pilot sahibin kendi şirketi olduğu için tek başına yeterli kanıt değildir.

## Çekirdek, pack ve pilot (owner kararları, D-107 ve D-110)

**Bu ürün, mevcut iç sistemin yeniden tasarlanmış bir sürümü değildir.** O sistemin sektörel terminolojisi, analiz araçları, denetim algoritmaları ve özel iş mantığı platformun çekirdeğine taşınmaz.

**Ortak çekirdek** farklı sektörlerde kullanılabilecek yeteneklerden oluşur: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon ve audit. Çekirdek nötr adlar kullanır: firma, kişi, proje, görev, belge, belge talebi.

**Sektör dili pack'te yaşar.** Bir Industry Pack; terminoloji etiketlerini, rolleri, proje türlerini, kontrol listesi ve belge talebi şablonlarını ve sektöre özgü alanları veri olarak taşır. İlk pack profesyonel hizmet şirketleri içindir: müşteri firmalar için dönemsel iş yürüten, belge toplayıp inceleyen ve bunu bugün dağınık klasörler, e-posta ve Excel ile yapan firmalar.

**Pilot.** Owner'ın mevcut şirketi pilottur, ancak platformu geliştirme sırasında kullanmaz; V1 tamamlanınca kendi verisiyle test eder. Amaç gerçek ihtiyacı anlamak ve platformu sınamaktır; o şirkete özgü araçlar kendi mevcut sisteminde kalır.

Bir gereksinimin nereye gideceği üç soruyla belirlenir: başka sektörlerde de geçerliyse çekirdeğe; yalnız profesyonel hizmetlerde geçerliyse pack'e; yalnız tek bir şirkete özgüyse tenant konfigürasyonuna gider veya kapsam dışı kalır.

## Başarı nasıl görünür

- **V1 ve pilot testi (M3):** işlerin durumu tek yerden görülüyor, görevler dağıtılıp izleniyor, belge talepleri ve eksikler takip ediliyor, rapor ve özet taslakları kayıtlardan üretiliyor. Pilot testinde ajanların hazırladığı hatırlatma ve özet taslaklarının kabul oranı ile kazanılan süre ölçülüyor.
- **Ticari (M4):** bir müşteri insan müdahalesi olmadan kayıt olup ilk iş senaryosunu tamamlıyor; görev başına AI maliyeti fiyatlandırmayla uyumlu.
- **Platform:** ikinci dikey (ör. ticaret ve dağıtım), çekirdeğe dokunmadan yalnız yeni modüller ve yeni bir pack ile eklenebiliyor. Ortak modüllerin yeniden kullanılabilirliği ancak o zaman kanıtlanmış olur.

## İlgili dokümanlar

- [PRD taslağı](PRD.md)
- [Mimari genel bakış](../architecture/ARCHITECTURE_OVERVIEW.md)
- [Karar matrisi](../architecture/DECISION_REVIEW.md)
