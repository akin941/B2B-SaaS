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
| [0013](0013-monorepo-pnpm-turborepo.md) | Monorepo: pnpm + Turborepo | D-020 | Accepted | 2026-12-22 |
| [0014](0014-auth-behind-port-better-auth.md) | Auth port arkasında, Better Auth | D-026 | Accepted | 2026-12-22 |
| [0015](0015-data-access-kysely-sql-migrations.md) | Kysely + SQL migration | D-029 | Accepted | 2026-12-22 |
| [0016](0016-typed-query-layer-for-ai.md) | AI için tipli sorgu katmanı | D-046 | Accepted | 2026-12-22 |
| [0017](0017-module-manifest.md) | Modül manifesti | D-047 | Accepted | 2026-12-22 |
| [0018](0018-uiblock-and-proposed-action.md) | `UIBlock` ve `ProposedAction` | D-049 | Accepted | 2026-12-22 |
| [0019](0019-risk-tiered-autonomy.md) | Risk kademeli otonomi | D-053 | Accepted | 2026-12-22 |
| [0020](0020-authorization-rbac-scope-org-tree.md) | Yetkilendirme modeli | D-060 | Accepted | 2026-12-22 |
| [0021](0021-tenancy-shared-schema-rls.md) | Tenancy ve RLS | D-061, D-062 | Accepted | 2026-12-22 |
| [0022](0022-delegation-user-agent-intersection.md) | Kullanıcı ∩ ajan | D-063 | Accepted | 2026-12-22 |
| [0023](0023-autonomous-development-rules.md) | Otonom geliştirme işleyişi | D-112 | Accepted | 2026-12-22 |
| [0024](0024-public-repository-for-now.md) | Depo şimdilik herkese açık | D-113 (O-17) | Accepted | 2026-12-22 |
| [0025](0025-pre-login-database-role.md) | Giriş öncesi veritabanı rolü ve kendi açıcısı | D-066 | Accepted | 2026-12-29 |
| [0026](0026-auth-trial-result.md) | Auth denemesinin sonucu: Better Auth, kendi bağdaştırıcımızla | D-067 | Accepted | 2026-12-29 |
| [0027](0027-model-access-in-the-offer.md) | Müşteriye model erişimi: kendi anahtarı ya da OpenRouter | D-114 | Accepted | 2026-12-29 |

## ADR'ler nasıl kullanılır

1. Her karar için tek dosya tutulur.
2. Kabul edilmiş bir ADR yalnız onu geçersiz kılan (superseding) yeni bir ADR ile değiştirilir.
3. "Accepted" durumu için owner onayı gerekir.
4. Proposed kararlar kabul edilene kadar [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md) içinde kalır.
5. Sonraki işler karara ADR numarasıyla atıf yapar.
