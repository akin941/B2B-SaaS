# ADR-0006 — Uygulama arayüzü: Vite SPA + React

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-023, O-08, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [OPEN_DECISIONS](../OPEN_DECISIONS.md)

## Bağlam

İlk öneri Next.js idi. Uygulama kimlik doğrulamalı ve veri yoğundur; sunucu bileşenlerinden kazanç azdır. Yavaş güncellenen özel kurulumlarda framework sunucu açıkları risk oluşturur (ikincil kaynak).

## Karar

- Uygulama kabuğu Vite SPA + React'tir; yönlendirme TanStack Router ile yapılır.
- Next.js yalnız herkese açık site için kullanılır; bu site ayrıdır.
- Bağımlılıklarda bekleme süreli sürüm politikası uygulanır (TanStack Router ailesi Mayıs 2026'da tedarik zinciri saldırısı yaşadı).

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Next.js her şey için | Sunucu tarafı saldırı yüzeyi büyür; uygulama için kazanç az |
| React Router 8 SPA mode | Alternatif olarak anıldı; öneri TanStack Router oldu |

## Sonuçlar

- Kolaylaşan: özel kurulumda küçük sunucu tarafı saldırı yüzeyi, basit dağıtım.
- Zorlaşan: SEO gerektiren sayfalar ayrı projede yapılır.
- Yeniden bakılacak: React Native + Expo mobil uygulama ertelenmiştir; API-first yaklaşım sayesinde sonradan eklenebilir (D-035, Proposed).

## Uygulama notları

- Arayüz ayarları build sırasında gömülmez, çalışma zamanında okunur; image ortamdan bağımsız kalır ([ADR-0008](0008-hosting-hetzner-compose.md)).
- Tailwind, shadcn/ui, TanStack Table ve React Hook Form için öneri "Adopt"tur (D-024; DECISION_REVIEW'da Proposed).
- Arayüz TR + EN birlikte geliştirilir (O-16 varsayımı; açık karar).
