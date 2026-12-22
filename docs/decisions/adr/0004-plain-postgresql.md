# ADR-0004 — Veri platformu: düz PostgreSQL

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-025, O-06, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [OPEN_DECISIONS](../OPEN_DECISIONS.md), [DEPLOYMENT_PLAN](../../architecture/DEPLOYMENT_PLAN.md)

## Bağlam

İlk stack önerisi Supabase'i merkeze alıyordu. Araştırmaya göre self-hosted Supabase 11 container'dır, tek projelidir, yönetilen yedek/PITR sunmaz; Türkiye bölgesi yoktur ve `postgres` rolü RLS'i atlar. Bu bağımlılık özel kurulum ve vendor bağımsızlığı hedefleriyle çelişiyordu.

## Karar

- Sözleşme düz PostgreSQL 18 + pgvector'dür.
- Hosted Supabase yalnız yönetilen PostgreSQL seçeneği olabilir; ürün Supabase'e bağımlı olmaz.
- Self-hosted Supabase özel kurulumlara paketlenmez.
- İlk sürüm PostgreSQL 18'dir. PostgreSQL 19'a geçiş, Türkçe stemmer değiştiği için reindex gerektirir.
- Süper kullanıcı yetkisine veya yönetilen servislerde bulunmayan bir eklentiye bağımlılık kurulmaz.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Supabase'e tam bağlanma (Auth, Storage, Realtime, RLS) | Özel kurulumda 11 container, B2B auth eksikleri, kilitlenme |

## Sonuçlar

- Kolaylaşan: taşınabilirlik ve sade özel kurulum.
- Zorlaşan: auth ve depolama için kendi portlarımız gerekir. Auth için [ADR-0014](0014-auth-behind-port-better-auth.md); depolama portu (D-027) henüz Proposed durumundadır ([DECISION_REVIEW](../../architecture/DECISION_REVIEW.md)).
- Ölçülecek: transaction pooler altında `SET LOCAL` davranışı doğrulanmadı (PoC-4, M1 içinde).
- Barındırma ve yedek sorumluluğu: [ADR-0008](0008-hosting-hetzner-compose.md).

## Uygulama notları

- Geliştirme, CI ve staging düz PostgreSQL 18 + pgvector ile çalışır.
- pgvector'de yalnız yönetilen servislerin sunduğu sürümde de bulunan özellikler kullanılır.
