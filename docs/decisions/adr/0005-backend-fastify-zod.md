# ADR-0005 — Backend: Fastify + Zod

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-021, O-07, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [OPEN_DECISIONS](../OPEN_DECISIONS.md), [BUILD_VS_ADOPT](../../architecture/BUILD_VS_ADOPT.md)

## Bağlam

İlk öneri NestJS idi; alternatif olarak ASP.NET Core anılmıştı. NestJS savunulabilir, ancak Node'un yerel TypeScript desteği decorator dönüştürmediği için yapısal sürtünme vardır. Modül sınırları DI konteyneri yerine paket sınırlarıyla zorlanabilir. Geliştirme dili TypeScript'tir. Karşılaştırmadaki puanlama yargıdır, ölçüm değildir.

## Karar

- Backend: Fastify 5 + Zod 4 + OpenAPI + açık bağımlılık kurulumu (DI konteyneri yerine).
- Modül sınırları paket sınırlarıyla zorlanır.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| NestJS | Decorator ve araç zinciri sürtünmesi; ikinci seçenek olarak kayıtlı |
| Hono | Değerlendirildi (not 06); öneri Fastify oldu |
| ASP.NET Core | İki dil, paylaşılan tip kaybı, ayrı araç zinciri (D-022, Proposed) |

## Sonuçlar

- Kolaylaşan: hafif yapı, Node'un yerel TypeScript desteğiyle uyum, arayüzle tek dil.
- Zorlaşan: hazır yapı daha azdır, disiplin gerekir.
- Kabul edilen risk: sınırlar yalnız niyetle kalırsa aşınır; bu yüzden CI'da mekanik denetim gerekir (D-010).

## Uygulama notları

- Tek action/query kaydı (`defineAction`) Fastify, Zod, OpenAPI eklentisi ve MCP SDK üstünde ince bir katman olarak yazılır (D-013; DECISION_REVIEW'da Proposed).
- Modül başına paket ve `exports` ile açık public API; sınır denetimi dependency-cruiser ile CI'da önerilir (D-010, Proposed).
- Sürümler proje başlangıcında yeniden doğrulanır.
