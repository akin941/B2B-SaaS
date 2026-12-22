# Product Vision — AI Business OS (geçici ad)

Durum: Proposed — Phase 0, 2026-12-22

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

Bu bir hipotezdir. İlk dikeyde en az üç potansiyel müşteriyle doğrulanmalıdır.

## Hedef müşteri (varsayım)

İlk dikey: Türkiye'de toptan/dağıtım yapan, 10–50 çalışanlı, birden fazla deposu olan, satış, stok, satın alma ve ön muhasebeyi birbirinden kopuk araçlarla yürüten şirketler. Bu varsayım owner kararını bekliyor ([OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md) O-02).

## Başarı nasıl görünür

- **Pilot (M3):** bir şirket teklif → sipariş → sevk ve satın alma akışını sistemde yürütüyor; ajanların hazırladığı taslakların kabul oranı ve kazanılan süre ölçülüyor.
- **Ticari (M4):** bir müşteri insan müdahalesi olmadan kayıt olup ilk iş senaryosunu tamamlıyor; görev başına AI maliyeti fiyatlandırmayla uyumlu.
- **Platform:** ikinci dikey, çekirdeğe dokunmadan yalnız yeni modüller ve yeni bir pack ile eklenebiliyor.

## İlgili dokümanlar

- [PRD taslağı](PRD.md)
- [Mimari genel bakış](../architecture/ARCHITECTURE_OVERVIEW.md)
- [Karar matrisi](../architecture/DECISION_REVIEW.md)
