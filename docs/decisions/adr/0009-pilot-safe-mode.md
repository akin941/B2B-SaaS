# ADR-0009 — Pilotta kontrollü güvenli kip, bildirim ve kurtarma

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-109, O-19, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [OPEN_DECISIONS](../OPEN_DECISIONS.md), [DELIVERY_ROADMAP](../../roadmap/DELIVERY_ROADMAP.md) §6, [DEPLOYMENT_PLAN](../../architecture/DEPLOYMENT_PLAN.md)

## Bağlam

Tek insanlı modelde (D-108) owner'a ulaşılamadığında üretime müdahale edecek kimse yoktur. Gerçek veri barındırılmadan önce bu açığın karşılanması gerekir. Güvenli kip kesintiyi önlemez, zararı sınırlar.

## Karar

Pilot sırasında ikinci bir erişim sahibi yerine üç mekanizma kurulur:

- **Güvenli kip:** tek komutla ve belirli alarmlarda kendiliğinden ajanlar durur, yazma kapanır, okuma sürer. Çıkış yalnız owner'ın işlemidir.
- **Bildirim:** dışarıdan erişilebilirlik izleme, yedek yaşı ve hata oranı alarmları, zamanlanmış işler için ölü adam anahtarı.
- **Kurtarma:** otomatik yedek doğrulaması, betikle geri yükleme provası, yazılı olay kılavuzu.

Dış müşteriye hizmet taahhüdü verilmeden önce (M4) ikinci erişim sahibi kararı yeniden açılır.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Sınırlı acil durum erişimli ikinci kişi | Pilot için seçilmedi; kişi seçimi, sözleşme ve sır yönetimi yükü. M4 öncesi yeniden ele alınır |
| Yönetilen servislere ağırlık | Daha yüksek maliyet; müdahale ihtiyacı sıfırlanmaz |

## Sonuçlar

- Kolaylaşan: ek kişi gerekmez.
- Kabul edilen risk: owner dönene kadar hizmet kısıtlı kalır.
- Belirlenecek: güvenli kipi kendiliğinden tetikleyen alarmlar ve eşikleri kaynaklarda tanımlı değildir.
- Yeniden bakılacak: M4 öncesi ikinci erişim sahibi.
- [DEPLOYMENT_PLAN](../../architecture/DEPLOYMENT_PLAN.md) §7–§8 bu karara göre güncellenmiştir.

## Uygulama notları

- Güvenli kip ve kurtarma roadmap'te C6 (M3) artımındadır; güvenli kip pilot testinden (gerçek veriden) önce denenmiş olmalıdır.
