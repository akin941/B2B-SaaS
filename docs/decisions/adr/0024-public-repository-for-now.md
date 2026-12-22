# ADR-0024 — Depo şimdilik herkese açık

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-113, O-17, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [DEVELOPMENT_WORKFLOW](../../process/DEVELOPMENT_WORKFLOW.md) §0.1, [OPEN_DECISIONS](../OPEN_DECISIONS.md)

## Bağlam

Brief ürünü ticari ve kapalı kaynak tanımlıyor. Özel depoda GitHub Actions dakika sınırı owner'ın ihtiyacına yetmiyor. Açık depoda mimari, güvenlik tasarımı ve kod herkesçe okunur.

## Karar

- Depo şimdilik herkese açık kalır.
- Mevcut iç sistemin inceleme notu depoda tutulmaz.
- Lisans verilmez: depoda "tüm hakları saklıdır" bildirimi bulunur.
- Depoya sır, kimlik bilgisi, müşteri verisi ve pilot şirkete ait hiçbir şey girmez; sır taraması her PR'da zorunludur.
- Fork'lardan gelen PR'lar sırlara erişemez ve otomatik birleşmez.
- Güvenlik, tasarımın gizliliğine dayanmaz.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Özel depo ve ücretli plan | Şimdilik seçilmedi; ücretli plana geçilince yeniden değerlendirilir |

## Sonuçlar

- Kazanç: Actions dakikası sınırsız; dal koruması ücretsiz, GitHub Pro gerekmez.
- Kabul edilen risk: ticari ürünün mimarisi ve kodu herkesçe okunur.
- Yeniden bakılacak: ücretli GitHub planına geçilirken.
- Depo görünürlüğü ve koruma ayarlarındaki değişiklik owner kararıdır.

## Uygulama notları

- İş akışlarında `pull_request_target` kullanılmaz.
- CI'da production sırrı bulunmaz.
- Commit mesajı, PR, issue ve loga da sır veya gerçek veri yazılmaz; yalnız sentetik veri kullanılır.
