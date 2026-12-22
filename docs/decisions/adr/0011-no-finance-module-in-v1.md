# ADR-0011 — V1'de finans modülü yok

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-085, D-110, O-11, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [OPEN_DECISIONS](../OPEN_DECISIONS.md), [DELIVERY_ROADMAP](../../roadmap/DELIVERY_ROADMAP.md) §9, [DOMAIN_MODEL](../../data/DOMAIN_MODEL.md)

## Bağlam

Kendi finans/muhasebe modülü ve Türkiye uyumu hedeflenmişti. e-Fatura bir özel entegratör üzerinden yürür; resmî muhasebe ayrı bir uzmanlık ve sürekli mevzuat yüküdür. O-11'deki önceki öneri ön muhasebe + e-belge entegratörüydü; domain keşfinde owner bunları V1 dışında bıraktı.

## Karar

- V1'de finans modülü yoktur: zaman kaydı, hizmet faturası, tahsilat takibi ve e-belge entegrasyonu yapılmaz.
- Bunlar pilot geri bildirimine göre V1 sonrasına planlanır.
- Stokla bağlantılı ön muhasebe ikinci pack'e, genel muhasebe defteri daha sonraya ertelenir.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Ön muhasebe + e-belge entegratörü, resmî muhasebe mevcut yazılımla | V1 için kapsam dışı bırakıldı (D-110) |
| Tam genel muhasebe ve resmî defterler | Büyük kapsam ve mevzuat riski |

## Sonuçlar

- Kolaylaşan: V1 kapsamı küçülür; mevzuat yükü üstlenilmez.
- Zorlaşan: "tek sistem" vaadi finans tarafında eksik kalır.
- Yeniden bakılacak: pilot testinden sonra. Sonradan modül, `Project` ve `Task` üzerine action/event sözleşmesiyle eklenir.
- Bu karar ürünün kendi AI kullanım ölçümünü (kullanım defteri, D-004; Proposed) kapsamaz.

## Uygulama notları

- V1 veri modelinde finans entity'si yoktur.
- Kullanım maliyeti ve tutar tipli özel alanlar decimal + para birimi taşır.
