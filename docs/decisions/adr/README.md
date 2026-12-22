# Architecture Decision Records

| No | Başlık | Karar | Durum | Tarih |
|---|---|---|---|---|
| [0001](0001-first-vertical-and-pilot.md) | İlk dikey, pilot ve sektörden bağımsız çekirdek | D-107 | Accepted | 2026-12-22 |
| [0002](0002-team-model.md) | Ekip modeli | D-108 | Accepted | 2026-12-22 |
| [0003](0003-agent-runtime-selection-by-poc.md) | Agent runtime seçimi PoC ile | D-040 | Accepted | 2026-12-22 |
| [0004](0004-plain-postgresql.md) | Düz PostgreSQL | D-025 | Accepted | 2026-12-22 |
| [0005](0005-backend-fastify-zod.md) | Backend: Fastify + Zod | D-021 | Accepted | 2026-12-22 |
| [0006](0006-frontend-vite-spa-react.md) | Arayüz: Vite SPA + React | D-023 | Accepted | 2026-12-22 |
| [0007](0007-model-provider-path.md) | Model sağlayıcı yolu | D-043 | Accepted | 2026-12-22 |
| [0008](0008-hosting-hetzner-compose.md) | Barındırma: Hetzner + Compose + Cloudflare | D-034 (O-18) | Accepted | 2026-12-22 |
| [0009](0009-pilot-safe-mode.md) | Pilotta güvenli kip | D-109 | Accepted | 2026-12-22 |
| [0010](0010-core-shape-from-domain-discovery.md) | Çekirdeğin şekli | D-110 | Accepted | 2026-12-22 |
| [0011](0011-no-finance-module-in-v1.md) | V1'de finans modülü yok | D-085 | Accepted | 2026-12-22 |
| [0012](0012-product-api-budget.md) | Ürün API bütçesi | D-111 | Accepted | 2026-12-22 |

## ADR'ler nasıl kullanılır

1. Her karar için tek dosya tutulur.
2. Kabul edilmiş bir ADR yalnız onu geçersiz kılan (superseding) yeni bir ADR ile değiştirilir.
3. "Accepted" durumu için owner onayı gerekir.
4. Proposed kararlar kabul edilene kadar [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md) içinde kalır.
5. Sonraki işler karara ADR numarasıyla atıf yapar.
