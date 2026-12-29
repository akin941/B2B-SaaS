# ADR-0007 — Model sağlayıcı yolu: OpenRouter birincil aday, M1 doğrudan Anthropic API

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-043, O-09, D-111, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [RUNTIME_BOUNDARIES](../../ai/RUNTIME_BOUNDARIES.md), [not 16](../../research/notes/16-agent-sdk-openrouter-reassessment.md), [RUNTIME_POC_BUDGET](../../research/RUNTIME_POC_BUDGET.md)

> **Not (2026-12-29):** Agent SDK'nın depoya girmemesi ve müşteriye model erişiminin nasıl sunulacağı [ADR-0027](0027-model-access-in-the-offer.md)'dedir.

## Bağlam

Fiyatlandırma, marj, veri yerleşimi ve sağlayıcı riski bu yola bağlıdır. OpenRouter §5.1 hizmeti kendi ürünümüze gömmeyi öngörür; §7 model API erişiminin yeniden satışını ve rakip hizmeti yasaklar (hukuki görüş değildir). Owner aboneliğin dışında ödeme yapmayacağı için OpenRouter doğrulaması ertelendi.

## Karar

- OpenRouter birincil platform sağlayıcısı **adayıdır**; doğrudan sağlayıcı alternatifleri korunur.
- Bu kabul **doğrulanmamıştır**: OpenRouter kolları PoC-1'in ilk koşumunda yoktur.
- M1 doğrudan Anthropic API ile, `ModelPort` arkasında başlar.
- OpenRouter bağdaştırıcısı `ModelPort` arkasında sonradan eklenir ve aynı senaryo setiyle doğrulanır.
- Müşteriye ham model erişimi veya anahtar/kredi satılmaz.
- BYOK'ta paylaşılan kapasiteye düşme kapatılır.
- Tenant başına workspace değerlendirilir.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Doğrudan sağlayıcı sözleşmeleri birincil | Her sağlayıcı ayrı entegrasyon ve sözleşme; alternatif olarak korunur |
| Yalnız BYOK, platform anahtarı yok | Kurulum sürtünmesi yüksek; self-service SaaS deneyimi zayıflar |

## Sonuçlar

- Kolaylaşan (doğrulanırsa): tek entegrasyonla çok model, AB uç noktası, workspace başına anahtar ve bütçe.
- Maliyet ve risk: kredi alımında %5,5 ücret; tek aracıya bağımlılık; askıya alma riski; model koşullarını müşteriye aktarma yükümlülüğü ve müşteri ihlalinden sorumluluk.
- Ölçülmeyen: sağlayıcı bağımsızlığı (D-042, Proposed) sözleşmede durur, ölçülmemiştir.
- Yeniden bakılacak: ertelenen kollar bütçe elverdiğinde koşulur (tahmini yaklaşık $19).
- Yazılı teyit: kalem kalem, sağlayıcı fiyatına yakın fiyatlandırma seçilirse OpenRouter'a; SaaS içinde müşteri BYOK'u için Anthropic'e.
- Açık: veri yerleşimi ve LLM erişim politikası (O-03).

## Uygulama notları

- Model çağrıları `ModelPort` üzerinden yapılır; sağlayıcı ve model kimliği çağıran kodda sabitlenmez.
