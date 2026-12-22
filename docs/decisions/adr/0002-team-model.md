# ADR-0002 — Ekip modeli: tek insan, AI kodlama ajanları, bağımsız inceleme

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-108, O-12, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [DELIVERY_ROADMAP](../../roadmap/DELIVERY_ROADMAP.md) §1, §6–§8, [DEVELOPMENT_WORKFLOW](../../process/DEVELOPMENT_WORKFLOW.md)

## Bağlam

Yol haritası insan mühendis ekibi varsayımıyla kurulamaz: tek insan geliştirici ve ürün sahibi owner'dır. Bu modelde kıt kaynak kod yazma kapasitesi değil, tek insanın dikkatidir; karar, yüksek riskli inceleme, pilot desteği ve operasyon aynı kişidedir. Owner kesin bir pilot tarihi belirlemedi; takvim tahminleri gerçek geliştirme hızı ölçüldükten sonra güncellenecek.

## Karar

- Tek insan geliştirici ve ürün sahibi owner'dır.
- Geliştirme Claude Code ve paralel ajanlarla yürür.
- ChatGPT bağımsız mimari değerlendirme ve teknik inceleme desteği verir. İnceleme girdidir, karar değildir; anlaşmazlıkta owner karar verir.
- İncelemeye sır, kimlik bilgisi, müşteri verisi, pilot şirketin gerçek verisi veya iç sisteminin kodu gönderilmez.
- Kesin pilot tarihi yoktur. İnsan-hafta tahmini verilmez.
- İlk hız ölçümü A1–A3 artımları sonunda yapılır; tahmin aralık olarak verilir ve her kilometre taşı sonunda güncellenir.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| İnsan mühendis ekibi varsayımı ve insan-hafta tahmini | Gerçek ekip modeli bu değil; tahminler yol haritasından kaldırıldı |

## Sonuçlar

- Kolaylaşan: sözleşmesi hazır modüller, testler ve mekanik işler ajanlarla paralelleşir.
- Zorlaşan: tenancy, yetki, kayıt ve runtime sınırı işleri paralelleşmez; insan incelemesi darboğazdır.
- Kabul edilen riskler: tek kişiye bağımlılık (hastalık, izin, olay müdahalesi), inceleme kuyruğunun birikmesi, gerçek müşteri verisiyle üretim işletmenin yükü.
- Ölçülecek: artım başına takvim süresi ve insan saati, inceleme bekleyen iş sayısı ve süresi, yeniden iş oranı, artım başına maliyet, kabul kapısından ilk denemede geçme oranı ([DELIVERY_ROADMAP](../../roadmap/DELIVERY_ROADMAP.md) §8).

## Uygulama notları

- Küçük, tek başına gösterilebilir ve kabul kriterli artımlar; bir artım bitmeden sonrakinin yüksek riskli işi açılmaz.
- İnsan incelemesi bekleyen iş sayısı sınırlıdır; başlangıç sınırı ilk artımlarda ölçülerek belirlenir.
- Yetki, tenancy, migration, finansal kural ve CI kapı dosyaları insan tarafından incelenir.
- M1 çekirdeği az sayıda ajanla yazılır (D-105).
- Kararlar ADR'de, görev durumu issue ve PR'da tutulur; sohbet hafızasına dayanılmaz.
