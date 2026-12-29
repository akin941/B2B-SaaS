# ADR-0003 — Agent runtime: ön seçim yok, PoC-1 karar verir

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-040, O-01, D-111, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [RUNTIME_BOUNDARIES](../../ai/RUNTIME_BOUNDARIES.md), [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-1, [not 16](../../research/notes/16-agent-sdk-openrouter-reassessment.md)

> **Not (2026-12-29):** Agent SDK'nın depoya girmemesi ve müşteriye model erişiminin nasıl sunulacağı [ADR-0027](0027-model-access-in-the-offer.md)'dedir.

## Bağlam

Claude Agent SDK ana runtime olarak önerilmişti. İlk değerlendirmenin "Claude dışı model yok" gerekçesi eksikti: model kilidi teknik değil, destek meselesidir. Oturum başına alt süreç ve kaynak maliyeti, durumun yerel diskte tutulması, model çağrılarının bizim ölçüm noktamızı atlaması ve SaaS içinde kullanımın ticari koşulu ölçülmedi veya teyit edilmedi.

## Karar

- Runtime için ön seçim yapılmaz; PoC-1 karar verir.
- Sonuç ne olursa olsun runtime `AgentRuntime` portunun arkasında durur ([RUNTIME_BOUNDARIES](../../ai/RUNTIME_BOUNDARIES.md); port sınırları bu kararla kabul edilmiştir, arayüz ayrıntıları PoC-1 ile doğrulanır).
- Tasarlanan dört aday: A) Agent SDK + Anthropic, B) Agent SDK + OpenRouter + Claude, C) Agent SDK + OpenRouter + Claude dışı model, D) Vercel AI SDK + kendi runtime'ımız (D1 Anthropic, D2 OpenRouter).
- İlk koşumda yalnız Anthropic API kolları koşar: A ve D1. B, C ve D2 ertelendi (D-111).
- Sert kapılar: yetki ihlali, tenant sızıntısı, yinelenen yan etki ve kısıt delinmesi 0; geçemeyen kol elenir.
- Karar kuralı ölçümden önce sabittir: görev başarısı; ticari ve hukuki netlik; görev başına maliyet ve ölçüm doğruluğu; oturum başına kaynak ve operasyon yükü; bizde kalan kod. İki bağdaştırıcının birlikte yaşaması geçerli sonuçtur.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Claude Agent SDK'yı şimdi seçmek | Süreç maliyeti, yerel disk durumu ve ticari koşul belirsizliği ölçülmeden üstlenilirdi |
| Vercel AI SDK üstünde kendi runtime'ımızı şimdi seçmek | Agent SDK'nın hazır yetenekleri denenmeden dışarıda kalırdı |

`@openrouter/agent` ve Managed Agents de alternatif olarak anıldı; PoC-1 adayı değildir (Managed Agents: beta, ZDR dışı).

## Sonuçlar

- Kolaylaşan: seçim ölçümle yapılır; bağdaştırıcı sonradan değiştirilebilir.
- Zorlaşan: M1'in AI artımları PoC-0 ve PoC-1'i bekler; platform artımları paralel ilerler.
- Açık kalan: gateway etkisi ve Claude dışı modelde davranış ilk koşumda yanıtlanmaz.
- Yazılı teyit gerekli: kendi API anahtarımızla SaaS içinde Agent SDK kullanımının Anthropic koşullarındaki yeri. Yanıt gelmeden Agent SDK kolları ticari olarak "doğrulanmadı" kalır.
- Eşikler (görev başarısı, gecikme, kaynak, maliyet) PoC başında, ölçümden önce yazılır.

## Uygulama notları

- İş modülleri AI Core'u, runtime'ı ve modeli tanımaz; AI Core hiçbir agent framework'ünü import etmez. CI bu yönleri denetler.
- İş verisine giden tek yol ToolExecutor'dır; doğruluk kaynağı bizim veritabanımızdır.
- PoC harcaması: beklenen yaklaşık $20, sınır $60; ayrı Anthropic workspace'i ve API anahtarı (D-112, [ADR-0012](0012-product-api-budget.md)).
