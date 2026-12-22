# ADR-0014 — Kimlik doğrulama port arkasında, Better Auth sarmalanarak

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-026, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §2, [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-10, [BUILD_VS_ADOPT](../../architecture/BUILD_VS_ADOPT.md)

## Bağlam

İlk öneri Supabase Auth idi. Araştırmaya göre B2B için organizasyon kavramı yoktur, SCIM deneyseldir ve makine kimliği akışı yoktur. Ürünün organizasyon, rol ve ajan kimliğine kendisinin sahip olması gerekir.

## Karar

- Auth bir portun arkasındadır; Better Auth sarmalanarak kullanılır. Yedek Keycloak'tır.
- Sözleşme yalnız "bu kişi kim" sorusunu cevaplar: `(issuer, subject) → user_id`.
- Organizasyon, membership, rol, departman, ajan ve service identity kendi tablolarımızdadır; auth tabloları organizasyon veya rol kaynağı olarak kullanılmaz.
- Rol ve izin token'a veya oturuma gömülmez; her istekte çözülür.
- Seçim M1'in başında kısa bir denemeyle doğrulanır.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Supabase Auth | Organizasyon, SCIM ve makine kimliği eksikleri |
| Keycloak | Yedek seçenek; ek servis |
| Zitadel (AGPL), Ory, WorkOS | Alternatif olarak anıldı; denenmeyecek |

## Sonuçlar

- Kolaylaşan: ek servis olmadan giriş; sağlayıcı değiştirilebilir.
- Kabul edilen risk: Better Auth sık güvenlik sürümü yayımlar; acil yama kanalı ve desteklenen sürüm penceresi gerekir.
- Ertelenen: SSO, SCIM ve SAML M4'e aittir.
- Deneme başarısız olursa veya advisory geçmişi kabul edilemezse Keycloak bağdaştırıcısına geçilir.

## Uygulama notları

- A1-03: advisory geçmişi denemeden önce incelenir; pasif üyelikte erişim kapanır; sonuç bu karara bağlı olarak kayda geçer.
- A1-04: sunucu tarafında iptal edilebilir oturum, `HttpOnly`/`Secure`/`SameSite` cookie, CSRF koruması (öneri).
