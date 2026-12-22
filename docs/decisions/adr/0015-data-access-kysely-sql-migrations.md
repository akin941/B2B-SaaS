# ADR-0015 — Veri erişimi: Kysely ve SQL migration'ları

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-029, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-4, [M1_BACKLOG](../../roadmap/M1_BACKLOG.md) (A1-01, H-07)

## Bağlam

Brief veri erişim katmanını belirtmiyordu. RLS için transaction kapsamlı oturum değişkeni ve ham SQL kaçış yolu gerekir. Araştırma günü Prisma 8 ve Drizzle 1.0 hâlâ RC idi.

## Karar

- Veri erişimi Kysely ile yapılır; şema SQL migration'larıyla yönetilir.
- Tenant verisine tek giriş kapısı `withTenantTx`'tir; ham pool dışa verilmez ([ADR-0021](0021-tenancy-shared-schema-rls.md)).
- Ham SQL kaçış yolu geliştirici kodu içindir; model SQL yazmaz ([ADR-0016](0016-typed-query-layer-for-ai.md)).

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Drizzle | 1.0 hâlâ RC |
| Prisma | 8 hâlâ RC |
| MikroORM | Yalnız Kysely ile tenant kapısı zorlanamazsa denenecek fallback adayı |

## Sonuçlar

- Kolaylaşan: SQL üzerinde doğrudan denetim; RLS ve tenant bağlamı açık.
- Zorlaşan: ORM'in hazır kolaylıkları yoktur.
- Doğrulanacak (M1): transaction-mode pooler altında `SET LOCAL` güvenliği. Kapı Kysely ile zorlanamazsa bu karar yeniden ele alınır (needs rework).

## Uygulama notları

- H-07: zaman damgalı SQL migration'ları, ayrı tek seferlik adım; sıfırdan ve önceki sürümden denenir; geriye uyumsuz örnek CI'da kırmızı.
- Migration'lar `app_owner`, uygulama `app_runtime` rolüyle bağlanır.
- Migration değişiklikleri kritik yoldadır ([ADR-0023](0023-autonomous-development-rules.md)).
