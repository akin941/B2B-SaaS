# ADR-0013 — Monorepo: TypeScript, pnpm workspaces, Turborepo

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-020, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [M1_BACKLOG](../../roadmap/M1_BACKLOG.md)

## Bağlam

Ürün TypeScript modular monolith'tir ve kod AI ajanlarıyla yazılır. AI ekosistemi ve MCP SDK'ları TypeScript'te güçlüdür; tek dil, arayüz ve sunucu arasında tip paylaşımı sağlar. M1'in ilk işlerinden biri depo iskeletidir (H-02).

## Karar

- Tek TypeScript monorepo; pnpm workspaces ve Turborepo.
- Node 26 LTS ve TypeScript 6.0.x (7.x araç zinciriyle henüz uyumsuz).
- Sürümler proje başlangıcında yeniden doğrulanır ve sabitlenir.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Nx | Alternatif olarak anıldı; öneri pnpm + Turborepo oldu |
| Bun workspaces | Alternatif olarak anıldı; öneri pnpm + Turborepo oldu |

## Sonuçlar

- Kolaylaşan: tek dil, paylaşılan sözleşme ve tipler, tek CI.
- Zorlaşan: paket sınırları mekanik olarak denetlenmezse aşınır (D-010; DECISION_REVIEW'da Proposed).
- Yeniden bakılacak: TypeScript 7.x, araç zinciri uyumlu olduğunda.

## Uygulama notları

- H-02: paket haritası, boş paketler ve sınır denetimi; temiz klonda install, typecheck ve lint yeşil, yasak yönde import kırmızı.
- Paket haritası [Öneri] durumundadır ve H-02 ile sabitlenir.
- Sürüm sabitlenir, lisans izin verici olmalıdır.
- Bağımlılık değişikliği kendi commit'inde ayrılır (`chore(deps): …`); ad, tam sürüm, lisans ve yayın tarihi görev kaydına yazılır; lockfile değiştiği için her zaman kritik yol sayılır `[Koordinatör kararı]`.
