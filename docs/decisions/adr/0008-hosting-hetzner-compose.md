# ADR-0008 — Barındırma: Hetzner Cloud + Docker Compose + Cloudflare, kendi PostgreSQL'imiz

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-034, O-18, [DEPLOYMENT_PLAN](../../architecture/DEPLOYMENT_PLAN.md), [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [OPEN_DECISIONS](../OPEN_DECISIONS.md)

## Bağlam

Owner başlangıç için düşük maliyetli ve asgari operasyonlu bir kurulum istedi; AWS'ye taşınabilirlik ve özel kurulum korunmalı. Hetzner'de yönetilen PostgreSQL yoktur: yedek, PITR, yükseltme ve izleme bizim işimizdir. Tek insanlı modelde bu yük ancak otomasyonla taşınabilir. Plan tahmindir; hiçbir şey kurulmadı ve ölçülmedi.

## Karar

- Hetzner Cloud (Almanya) + Docker Compose + Cloudflare (Tunnel); GitHub Actions ile CI/CD.
- PostgreSQL kendi yönetimimizdedir: sürekli WAL arşivi ve PITR, istemci tarafında şifreli yedek iki ayrı depoda (biri Hetzner dışında).
- Yedek doğrulaması ve geri yükleme provası betikle ve zamanlanmış koşar, sonucu alarmla bildirilir. Prova edilmeyen yedek var sayılmaz.
- Geliştirme ve pilotta tek sunucu; ilk ücretli müşteriyle uygulama ve veritabanı ayrılır. Ayrı küçük staging sunucusunda yalnız sentetik veri.
- Özel kurulum aynı imzalı image'ları farklı konfigürasyonla kullanır.
- AWS taşınabilirlik kuralları: ortam farkı yalnız konfigürasyonda; S3 API'sinin ortak alt kümesi; sunucu diskinde kalıcı durum yok; domain kodunda sağlayıcı SDK'sı yok; standart PostgreSQL; altyapı kod olarak (OpenTofu); bir kez build, digest ile ilerletme (linux/amd64).

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Baştan AWS (RDS + ECS) | Maliyet tahminen iki–dört kat, daha büyük operasyon yüzeyi |
| Uygulama Hetzner'de, veritabanı başka yönetilen serviste | Ek alt işleyen, internet üzerinden veritabanı trafiği, gecikme |
| Kubernetes | Asgari operasyon ilkesine uymuyor |

## Sonuçlar

- Kazanç: düşük maliyet. Yük: veritabanı işletimi.
- Yeniden bakılacak: ilk ücretli müşteriden önce geri yükleme provasının sonucuna göre kalma veya B (AWS) seçeneği; prova sonucu pilot testinden önce gözden geçirilir.
- Açık: RPO/RTO ve saklama hedefleri (O-14); yedekleme aracı (aday pgBackRest) M3 öncesi değerlendirilir; Cloudflare alt işleyen listesine girer.
- Doğrulanmadı: sunucu tiplerinin sipariş edilebilirliği, Türkiye–Almanya gecikmesi, Tunnel arkasında akış davranışı.

## Uygulama notları

- A1: staging'e otomatik deploy ve rollback; mavi/yeşil; yalnız geriye uyumlu (expand/contract) migration ayrı, tek seferlik adımdır.
- M1 kapısı: akış yanıtları Cloudflare Tunnel arkasında çalışır (SSE'de 15–30 saniyede heartbeat).
- Domain kodu Cloudflare başlıklarını okumaz.
- Hetzner ve Cloudflare yalnız gerçekten deployment gerektiğinde devreye alınır; yerel geliştirme bunlara bağlı değildir (D-112).
