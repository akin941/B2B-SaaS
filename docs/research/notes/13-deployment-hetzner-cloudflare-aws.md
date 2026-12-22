# 13 — Deployment: Hetzner Cloud + Docker Compose + Cloudflare, AWS taşınabilirliği

Araştırma tarihi: **2026-12-22**. Kapsam: yalnız araştırma; hiçbir hesap açılmadı, hiçbir kaynak provision edilmedi, hiçbir şey kurulmadı.

**Etiketler**
- `[V]` = [VERIFIED]: bugün satıcının / projenin kendi sayfasından okundu (URL bölüm sonundaki kaynak listesinde, `[Kn]`). Sayfalar bir özetleyici fetch aracıyla okundu; sözleşme ve fiyat için karar anında sayfa gözle tekrar kontrol edilmeli.
- `[U]` = [UNVERIFIED]: ikincil kaynak, arama özeti, eğitim bilgisi veya çıkarım.
- **Yargı** = benim önerim / değerlendirmem.

Fiyatlar KDV/VAT hariçtir.

## 0. Kısa sonuç

| Konu | Sonuç |
|---|---|
| Hetzner managed PostgreSQL | **Yok** (cloud DB ürünü yok; yalnız web hosting / managed server içindeki DB'ler) `[V K5]` |
| Türkiye'de / yakınında Hetzner | **Yok.** Lokasyonlar: Falkenstein, Nuremberg, Helsinki, Ashburn, Hillsboro, Singapore `[V K2]` |
| Başlangıç önerisi (**Yargı**) | 2 sunucu (app + db), eu-central (NBG1/FSN1), Compose, pgBackRest ile PITR, iki ayrı backup hedefi, Cloudflare Tunnel |
| Cloudflare sınırları | Free/Pro upload 100 MB; Proxy Read Timeout 125 s (yalnız Enterprise değiştirir) `[V K20 K21]` |
| Dikkat çeken | CX/CAX (ucuz ve ARM hatları) şu an satışta değil; FSN Object Storage'da 2027-01-04'ten itibaren yeni bucket açılamayacak; MinIO arşivlendi; pgBackRest 2026'da bir kez "bakım bitti" dedi, sonra döndü; pgvector 1.0.0 çıktı ama RDS/Aurora 0.8.x'te |

---

## 1. Hetzner Cloud (bugünkü durum)

### 1.1 Sunucu hatları

| Hat | CPU | Ne için | Durum | Etiket |
|---|---|---|---|---|
| CX (Cost-Optimized) | shared x86 (Intel/AMD) | düşük maliyet, dev | **"Currently unavailable"** | `[V K1 K3]` |
| CAX (Cost-Optimized) | shared ARM (Ampere) | ARM iş yükü; yalnız EU | **"Currently unavailable"** | `[V K3 K2]` |
| CPX (Regular Performance) | shared AMD x86 | genel uygulama | listede; sayfa HTML'inde "unavailable" metni de var, Console'dan teyit edilmeli `[U]` | `[V K4]` |
| CCX (General Purpose) | dedicated vCPU (AMD) | DB, CPU yoğun | listede (aynı teyit notu) | `[V K6]` |

Hetzner dokümanı bulut instance'larının zaman zaman sipariş edilemeyebileceğini ayrıca söylüyor `[V K2]`. **Yargı:** kapasite gerçek bir operasyonel risk; "yedek sunucuyu olay anında açarım" planı tek başına yeterli değil.

### 1.2 Örnek fiyatlar (EUR/ay, 2026-12-22)

| Tip | vCPU / RAM / NVMe | HEL1 | FSN1/NBG1 | EU traffic | Etiket |
|---|---|---|---|---|---|
| CX23 / CAX11 (satışta değil) | 2 / 4 / 40 | 5.99 / 6.49 (liste "from") | — | 20 TB | `[V K3]` |
| CPX22 | 2 shared / 4 / 80 | 16.99 | 19.99 | 20 TB | `[V K4]` |
| CPX32 | 4 shared / 8 / 160 | 30.49 | 35.99 | 20 TB | `[V K4]` |
| CPX42 | 8 shared / 16 / 320 | 59.49 | 69.99 | 20 TB | `[V K4]` |
| CCX13 | 2 ded. / 8 / 80 | 36.99 | 43.49 | 20 TB | `[V K6]` |
| CCX23 | 4 ded. / 16 / 160 | 73.49 | (daha yüksek) | 20 TB | `[V K6]` |

- 2026'da iki zam turu oldu (1 Nisan; 15 Haziran — yeni sipariş ve rescale) `[V K7]`; 10 Kasım'da yalnız HEL1 CPX/CCX yeni siparişlerde %15 indirim `[V K8]`. **Fiyat stabilitesi varsayılmamalı**; rescale yeni fiyata geçirir `[V K9]`.
- Faturalama saatlik, aylık tavanlı; kapalı sunucu da faturalanır `[V K10]`.

### 1.3 Diğer yapı taşları

| Bileşen | Önemli noktalar | Etiket |
|---|---|---|
| Lokasyon / network zone | eu-central (FSN1, NBG1, HEL1), us-east, us-west, ap-southeast. Private network tek zone içinde; Object Storage yalnız 3 EU lokasyonunda | `[V K2]` |
| Volumes | 10 GB–10 TB, 3 fiziksel sunucuda replikasyon; sunucu başına 16; 5k IOPS / 200 MB/s sürekli; küçültülemez. **Hetzner Volume için backup/snapshot vermez** | `[V K11 K12]` |
| Volume fiyatı | ~€0.0572/GB/ay (üçüncü taraf) | `[U]` |
| Backups | günlük, 7 slot, sunucu fiyatının %20'si; **bağlı Volume'ler dahil değil** | `[V K13 K10]` |
| Snapshots | manuel, silinene kadar kalır, GB başına (CCX sayfasında ~€0.0143/GB/ay `[U]`); Volume dahil değil | `[V K13]` |
| Load Balancer | LB11 €7.49 (25 target, 1 TB), LB21 €21.49, LB31 €42.99 | `[V K14]` |
| Private network | ücretsiz; 100 kaynak, sunucu başına 3 network; **trafik otomatik şifrelenmez** (TLS kullan) | `[V K15 K16]` |
| Cloud Firewall | ücretsiz; kural yoksa inbound kapalı, outbound açık; sunucu başına 5. Private network trafiğine uygulanıp uygulanmadığı okunan sayfada yazmıyor `[U]` (**Yargı:** uygulanmadığını varsay, host tarafında `pg_hba` + bind adresi ile kısıtla) | `[V K17]` |
| Primary / Floating IP | IPv4 €0.50/ay, IPv6 ücretsiz; sunucu başına 1+1 Primary; Floating IP aynı zone | `[V K18 K2]` |
| Traffic | yalnız outbound ücretli; EU CPX/CCX 20 TB+ dahil; aşım EU'da €1/TB | `[V K10 K3]` |
| API / IaC | Cloud API; resmi `hcloud` Terraform provider (MPL-2.0), `hcloud` CLI (MIT) | `[V K19]` |
| Storage Box | 1 TB €3.20, 5 TB €10.90; SFTP/Borg/restic/rsync; snapshot'lı; DE/FI | `[V K22]` |

### 1.4 Object Storage

| Özellik | Değer | Etiket |
|---|---|---|
| Lokasyon | FSN1, NBG1, HEL1 | `[V K23]` |
| Fiyat | €6.49/ay taban (1 TB storage + 1 TB egress dahil); üstü €0.0087/TB-saat; egress aşımı ~€1/TB | `[V K24]` |
| Dayanıklılık | Ceph + erasure coding; 3 storage sunucusu arızasına dayanır; **sayısal durability/SLA ilanı yok**; bucket **tek datacenter'da**, cross-location replication yok | `[V K25]` |
| S3 uyumu | S3 API; versioning; Object Lock (legal hold/retention); lifecycle kısıtlı (yalnız noncurrent expiration günleri); **SSE yalnız SSE-C** | `[V K26]` |
| Limitler | 100 bucket; bucket 100 TB / 50M obje; 750 req/s; 10 Gbit/s; tek PUT 5 GB | `[V K23 K24]` |
| Operasyonel | paylaşımlı servis, yavaşlama/timeout olabilir; NBG'de geçici upload/concurrency limiti (503) → retry şart | `[V K25]` |
| Duyuru | status sayfası: **FSN'de 2027-01-04'ten itibaren yeni bucket oluşturma geçici olarak kapalı** (2026-12-18 girişi) | `[V K27]` |

### 1.5 Kısıtlar, SLA, uyum

| Konu | Bulgu | Etiket |
|---|---|---|
| Port 25/465 | tüm cloud sunucularda outbound kapalı; açtırmak için ≥1 ay + ödenmiş ilk fatura; 587 açık. **Yargı:** e-posta için transactional provider (587/HTTPS) | `[V K28]` |
| Kaynak limitleri | hesap başına varsayılan limit (sayılar Console'da); artırım aynı 1 ay koşuluna bağlı. **Erken hesap aç, limitleri prod'dan önce yükselt** | `[V K28]` |
| Hesap doğrulama | kimlik belgesi veya kendi adına kartla ön ödeme; VPN doğrulamayı zorlaştırır; iDenfy KYC | `[U]` (arama özeti; K29) |
| Abuse | ihlalde (spam, saldırı, open relay) uyarısız kilitleme hakkı; müşteri, 3. taraf kullanımından tam sorumlu; 3. tarafa kullanım hakkı vermek (SaaS) serbest | `[V K30]` |
| IP reputation | IP'ler paylaşımlı havuzdan; e-posta ve bazı 3. taraf API'lerde engel riski | `[U]` (**Yargı**) |
| Backup sorumluluğu | ToS: müşteri, sunucu **dışında** düzenli backup almak zorunda | `[V K30]` |
| SLA | Cloud server başına aylık %99.9 "commercially reasonable efforts"; telafi yalnız Cloud Credit; bakım hariç. Genel ToS: network yıllık ort. %99.9 | `[V K31 K30]` |
| Sertifika | ISO/IEC 27001:2022 (NBG, FSN, HEL); **BSI C5 Type 2** (dönem 2025-02…08, rapor 2025-11-17, yalnız EU siteleri). Almanca/İngilizce doküman arasında eski tutarsızlık raporlanmıştı; İngilizce sertifika sayfası bugün Type 2 diyor | `[V K32]` |
| GDPR DPA | Art. 28 DPA **otomatik değil**; hesap panelinden imzalanmalı; işleme AB/AEA'da | `[U]` (arama özeti; K33) |
| Güncel arıza | 2026-11-25'ten beri açık vSwitch coupling arızası (cloud private network'ü etkileyebiliyor) | `[V K27]` |

### 1.6 Türkiye müşteri verisi

| Konu | Bulgu | Etiket |
|---|---|---|
| Aktarım niteliği | Hetzner (DE/FI) kullanmak KVKK açısından **yurt dışına aktarım** olur | `[U]` (hukuki yorum; avukat teyidi) |
| KVKK m.9 mekanizması | 7499 sayılı değişiklik (2024-06-01): yeterlilik kararı / standart sözleşme (imzadan itibaren **5 iş günü** içinde Kurum'a bildirim) / BCR / arızi istisnalar. Bildirim cezası TRY 50k–1M (2024 tutarı; güncel değerleme farklı olabilir) | `[U]` (ikincil kaynaklar; K34). Kurum sayfası özet düzeyinde `[V K35]` |
| Yeterlilik kararı (TR tarafı) | Yayımlanmış bir karar bulunamadı | `[U]` |
| AB tarafı | Türkiye AB yeterlilik listesinde **yok** → AB verisi Türkiye'ye giderse (dedicated install, destek erişimi) SCC vb. gerekir | `[V K36]` |
| Hetzner + KVKK standart sözleşmesi | Hetzner'in KVKK standart sözleşmesini imzalayıp imzalamayacağı **doğrulanmadı** — satıştan önce sorulmalı. Aynı soru Cloudflare ve LLM sağlayıcıları için de geçerli | `[U]` |

**Yargı:** Bu, teknik değil **ticari bir kapıdır**. Bazı Türk müşterileri (finans, kamu, sağlık) yurt içi barındırma şart koşacaktır; bunların karşılığı model (B) private install'dur. Aynı image'ların Türkiye'deki herhangi bir Linux host'ta çalışması bu yüzden birinci sınıf gereksinim olmalı.

### 1.7 Türkiye'ye en yakın seçenekler

| Seçenek | Durum | Etiket |
|---|---|---|
| Hetzner | FSN/NBG/HEL (Almanya/Finlandiya). **Yargı:** Türkiye kullanıcıları için DE, FI'den yakın; gecikme ölçülmedi | `[V K2]`; gecikme `[U]` |
| AWS İstanbul Local Zone `eu-central-1-ist-1a` | GA (Mayıs 2026), parent Frankfurt. EC2 C7i/M7i/R7i, EBS + Local Snapshots, ECS, EKS, ALB, S3 yalnız One Zone-IA, NAT Gateway listede yok | `[V K37 K38]` |
| İstanbul LZ'de RDS | **Çelişkili:** özellik sayfası RDS'i listeliyor; lansman duyurusunda yok; RDS User Guide "RDS'in bulunduğu tek Local Zone Los Angeles" diyor. **Kullanılabilir varsayma** | `[V K37 K38 K39]` |
| Google Cloud Türkiye region (Turkcell ile) | 2025-11-20'de duyuruldu; açılış tarihi verilmedi | `[V K40]` |
| AWS tam region (TR) / Azure TR region | duyuru bulunamadı | `[U]` |
| Yerli sağlayıcılar | S3 uyumlu storage sunanlar var; yönetilen PostgreSQL ve sertifikalar doğrulanmadı | `[U]` |

---

## 2. Managed servis olmadan PostgreSQL

Sürümler: PG 18.7 güncel (EOL 2030-11-14); **PG 19, 2026-11-19'da çıktı** `[V K41]`. pgvector **1.0.0 (2026-12-08)**, PG13/14 desteği düştü; `pgvector/pgvector:pg18` image'ları var `[V K42 K43]`. 0.8.3 (2026-06) HNSW vacuum kaynaklı olası index bozulmasını düzeltti → **0.8.3 altına inme** `[V K42]`.

### 2.1 Backup araçları

| Araç | Lisans | Olgunluk / durum | S3 | Yargı |
|---|---|---|---|---|
| pgBackRest | MIT | 2.60.2 (2026-12-21). 2026-04-27'de "artık bakılmıyor" ilan edildi; 05-18'de sponsor koalisyonuyla (AWS, Supabase, Percona vb.) sürdürüldü; Ekim'de zayıf şifreleme anahtarı güvenlik uyarısı (≥2.59.3 kullan) `[V K44 K45]` | S3/Azure/GCS/SFTP; path-style; client-side AES-256; çoklu repo; `[V K45 K46]` | **Birinci tercih.** Risk: bakım kapasitesi; yılda bir gözden geçir |
| WAL-G | Apache-2.0 (LZO kısmı GPL-3) | v3.0.10 (2026-11-17) `[V K47]` | S3 `[V K48]` | İyi yedek plan; daha az "rehberli" restore |
| Barman | GPL-3.0 (EDB) | 3.21.0 (2026-11-17) `[V K49 K50]` | `barman-cloud-*`, `--endpoint-url` ile S3 uyumlu `[U]` (arama özeti; K51) | Ayrı backup sunucusu modeli; küçük ekip için fazladan parça |

GPL'li araçlar private install'da **dağıtım** yapıldığında lisans yükümlülüğü doğurur; ayrı süreç olarak kullanmak ürün kodunu etkilemez ama hukuk teyidi iyi olur `[U]`.

### 2.2 Operasyon maliyeti (self-managed, Compose)

| İş | İçerik | Tahmini efor (**Yargı**, `[U]`) |
|---|---|---|
| İlk kurulum | pgvector image + pgBackRest (custom Dockerfile), `archive_command`, stanza, retention, alarm | 3–5 gün |
| Restore otomasyonu + prova | temiz host'a restore script'i, PITR denemesi | 2–3 gün + ayda 0.5 gün |
| Minor upgrade | image tag değiştir, restart (kısa kesinti) | ayda 0.5 saat |
| Major upgrade (18→19) | `pg_upgrade` (18'de istatistikler taşınıyor; `--swap` hızlı ama eski cluster'ı bozar; standby'lar ayrıca yenilenir) `[V K52]`; alternatif logical replication | yılda 1–3 gün |
| Streaming standby | ikinci host, replication slot, lag alarmı, manuel failover runbook | kurulum 2–3 gün; ayda birkaç saat |
| İzleme | disk, WAL archive gecikmesi/başarısızlığı, son başarılı backup yaşı, connections, long tx, bloat/autovacuum, replication lag | sürekli |

Docker tuzağı: PG18 image'ında `PGDATA=/var/lib/postgresql/18/docker` ve volume **`/var/lib/postgresql`**'e mount edilir (17 ve öncesindeki `/data` değil) `[V K53]`.

### 2.3 Hetzner'den erişilebilen managed PostgreSQL

| Sağlayıcı | Hetzner'e yakın region | PG18 | pgvector | Not |
|---|---|---|---|---|
| Ubicloud | Hetzner Almanya üzerinde `[V K54]` | `[U]` (3. taraf) | 0.8.2 `[V K55]` | En düşük gecikme adayı; küçük sağlayıcı; 2026'da %26 zam `[U]` |
| Neon | Frankfurt (AWS), London `[V K56]` | 14–19, varsayılan 18 `[V K57]` | var, sürüm `[U]` | PITR penceresi planla 1–30 gün `[U]` |
| Aiven | region listesi teyit edilmedi `[U]` | 18 varsayılan `[U]` | 0.8.7 `[V K58]` | |
| Supabase | Frankfurt `[U]` | **doğrulanamadı** `[U]` | var `[U]` | |
| AWS RDS | Frankfurt | 18.x (18.7 listede) `[V K59]` | 18.7 → 0.8.6 `[V K59]` | Hetzner↔AWS public internet + egress |
| AWS Aurora | Frankfurt | 18.6 `[V K60]` | 0.8.2 `[V K60]` | |

- **pgvector 1.x** hiçbir managed serviste doğrulanmadı. Ürün 1.0'a özgü özelliğe bağımlı olmasın (**Yargı**).
- Gecikme (**Yargı**, ölçülmedi `[U]`): FSN/NBG ↔ Frankfurt tek haneli ms; HEL ↔ Frankfurt ~20–30 ms. Queue ve outbox da Postgres'te olduğundan çok round-trip var; HEL app + Frankfurt DB kombinasyonundan kaçın.
- Dış managed DB, veri için bir **ek alt işleyici** ve public internet üzerinden DB bağlantısı demek.

### 2.4 RPO / RTO (nitel, **Yargı** `[U]`)

| Seçenek | RPO | RTO | Prova edilmesi gereken |
|---|---|---|---|
| Yalnız Hetzner Backups (günlük imaj) | 24 saate kadar; DB tutarlılığı crash-consistent | 30 dk – saatler | **DB yedeği sayılmamalı** |
| pg_dump cron → S3 | 24 saate kadar | veriyle büyür | restore + pgvector index rebuild süresi |
| pgBackRest full/diff + sürekli WAL archive | ~1–5 dk (`archive_timeout` ve upload'a bağlı); async arıza olursa daha kötü → alarm şart | 30 dk – birkaç saat | boş host'a PITR; repo2'den restore; şifre anahtarı olmadan restore edilemediğini doğrulama |
| + async streaming standby | saniyeler (senkron: 0, ama yazma gecikmesi ve tek standby'da yazma durma riski) | dakikalar (manuel promote) | failover, eski primary'nin yeniden katılması (`pg_rewind`), DSN değişimi. Standby mantıksal hatayı korumaz → PITR yine gerekli |
| Managed (RDS Multi-AZ vb.) | ~0 (AZ arızası); PITR ~5 dk | 1–5 dk failover; PITR yeni instance, onlarca dk+ | PITR'den yeni instance + uygulamayı yönlendirme |
| Managed single-AZ | ~5 dk | onlarca dk – saatler | aynı |

---

## 3. Production'da Docker Compose

### 3.1 Ne verir, ne vermez

| Konu | Compose | Eksik / yapılacak |
|---|---|---|
| Restart policy | var | `unhealthy` konteyner kendiliğinden restart edilmez: policy yalnız **çıkışta** çalışır `[V K61]` (unhealthy davranışı sayfada yazmıyor; çıkarım `[U]`) → süreç kendini öldürsün veya dış watchdog |
| Healthcheck | var; `up --wait [--wait-timeout]` healthy olana kadar bekler `[V K62]` | deploy script'inin kapısı olarak kullan |
| Zero-downtime | **yok**: `up -d --no-deps web` eski konteyneri durdurup yenisini açar `[V K63]` | blue/green veya rollout aracı |
| Otomatik rollback | yok (`update_config`/`rollback_config` Swarm semantiği `[U]`) | script: önceki digest'e dön |
| Secrets | dosya olarak `/run/secrets/<ad>`; uygulama `*_FILE` desteklemeli `[V K64]` | host'ta şifreli saklama (SOPS/age) `[U]` |
| Resource limits | `deploy.resources` tanımlanabilir `[U]` | DB ve app için memory limit; OOM testi |
| Loglar | varsayılan `json-file` **rotation yapmaz** `[V K65]` | `local` driver veya `max-size`/`max-file` |
| Firewall | yayınlanan portlar **ufw'yi atlar** `[V K66]` | port yayınlama (Tunnel) veya `127.0.0.1` bind + Hetzner Cloud Firewall |
| Çoklu host | yok | — |

Ek not: Docker Engine 29 temiz kurulumlarda containerd image store varsayılan; image verisi `/var/lib/containerd` altında → disk izleme oraya da baksın `[U]` (arama özeti; K67).

### 3.2 Near-zero-downtime (tek host)

| Yöntem | Lisans | Not | Yargı |
|---|---|---|---|
| Elle blue/green: `api-blue`/`api-green` + Caddy upstream değiştir | — | ~50 satır script; en şeffaf; private install'da da aynı | **Öneri** |
| `docker-rollout` | MIT `[V K68]` | servis ölçekle → healthy bekle → eskiyi sil; `ports`/`container_name` yasak; proxy şart; draining elle | kabul edilebilir |
| Kamal 2.x (2.13) | MIT `[V K69 K70]` | zero-downtime, accessories; SSH ile deploy, kendi proxy'si; Compose'dan **ayrı** bir model | Compose seçildiyse ikinci araç yükü |
| Docker Swarm | Apache-2.0 `[U]` | `stack deploy` rolling update | tek host için gereksiz |

Uygulama tarafı zorunlulukları (**Yargı**):
- DB migration'ları **expand → deploy → contract**; migration ayrı one-shot servis; rollback = yalnız image rollback, ters migration yok.
- SSE: SIGTERM'de yeni bağlantı kabul etme, açık stream'leri süreyle drain et (ör. 60–120 s), istemci yeniden bağlanıp kaldığı yerden devam etsin (`Last-Event-ID` / mesajı DB'den tamamlama).
- Worker: graceful shutdown + job'lar idempotent + lease timeout.

### 3.3 Registry, imza, SBOM

| Konu | Bulgu | Etiket / Yargı |
|---|---|---|
| GHCR | Container registry storage+bandwidth "currently free", değişirse ≥1 ay önce haber. Private paket kotası tablosu ayrıca var (Free 500 MB) — container için ücretsizlik ayrı | `[V K71]` |
| SBOM/provenance | BuildKit: provenance `mode=min` varsayılan, `--sbom=true` ile SBOM; in-toto | `[V K72]` |
| cosign | Apache-2.0; keyless veya key pair; bundle ile **offline doğrulama** (trusted root güncelliği sende) | `[V K73 K74]` |
| GitHub artifact attestations | private repo için **GitHub Enterprise Cloud** gerekiyor | `[U]` (arama özeti; K75) |
| Öneri | **Yargı:** key-pair cosign (public key müşteri kurulumunda gömülü) + BuildKit SBOM. Keyless, private repo adını public transparency log'a yazar ve air-gap'i zorlaştırır `[U]` | |

Image'lar **digest** ile pin'lenir; CI'da bir kez build, staging → prod → private install aynı digest.

### 3.4 Reverse proxy / TLS

| Proxy | Lisans | SSE / not | Yargı |
|---|---|---|---|
| Caddy | Apache-2.0 `[V K76]` | otomatik HTTPS; `text/event-stream` anında flush; health check; reload'da stream'ler için `stream_close_delay` `[V K77]` | **Öneri** (SaaS ve private install) |
| Traefik | MIT `[V K78]` | Docker label ile discovery; Docker socket erişimi ister `[U]` | rollout aracıyla kullanılacaksa |
| nginx | BSD-2 `[U]` | SSE için buffering kapatmak gerekir `[U]` | müşteri zaten kullanıyorsa desteklenir |

### 3.5 İkinci host / orchestrator ne zaman (**Yargı**)

| Tetikleyici | Adım |
|---|---|
| İlk ücretli müşteri | DB'yi ayrı host'a al |
| Sözleşmede RTO < 1 saat | DB standby |
| RTO < ~15 dk veya host bakımında kesinti kabul edilmiyor | 2. app host + Hetzner LB (veya Cloudflare Tunnel replica) |
| >3–4 app host, sık autoscale, çok servis | orchestrator (büyük olasılıkla AWS ECS; k8s değil) |

---

## 4. Cloudflare

### 4.1 Özellik / plan

| Özellik | Plan | Bu ürün için | Etiket |
|---|---|---|---|
| DNS, proxy/CDN | Free+ | evet | `[U]` |
| Plan fiyatı | Free $0; Pro $20/ay (yıllık) – $25; Business $200 – $250 | | `[V K79]` |
| DDoS (unmetered) | tüm planlar | evet | `[V K79]` |
| WAF managed rules | Free: yalnız Free Managed Ruleset; **Cloudflare Managed + OWASP: Pro+** | prod için Pro | `[V K80]` |
| Rate limiting rules | Free 1 kural (10 s, IP); Pro 2; Business 5; path dışı karakteristik Enterprise | **tenant/kullanıcı bazlı limit uygulamada yapılmalı** | `[V K81]` |
| Tunnel (cloudflared) | tüm planlar; outbound-only, inbound port gerekmez | **evet** | `[V K82]` |
| Authenticated Origin Pulls | tüm planlar; global sertifika "bir Cloudflare isteği" kanıtlar, **senin zone'unu değil**; Tunnel ile uyumsuz | Tunnel yoksa zone-level sertifika | `[V K83]` |
| Access / Zero Trust | Free <50 kullanıcı, sonrası $7/kullanıcı | admin paneli, SSH, izleme UI | `[U]` (arama özeti; K84) |
| R2 | $0.0185/GB-ay (yeni fiyat; mevcut abonelere $0.015, 2027-03-15'e kadar); egress ücretsiz; 10 GB free | backup 2. kopya / dosya | `[V K85]` |
| R2 EU jurisdiction | bucket oluştururken `eu`; sonradan değişmez | EU verisi için zorunlu seç | `[V K86]` |
| R2 S3 boşlukları | **versioning yok, S3 Object Lock yok**, bucket policy/ACL yok; SSE yalnız SSE-C | immutability gereken backup için tek başına yetersiz (R2'nin kendi "bucket lock"u ayrı konu `[U]`) | `[V K87]` |
| Workers static assets (SPA) | static istekler ücretsiz; Range desteği yok | opsiyonel | `[V K88]` |
| Turnstile | Free: 20 widget, widget başına 10 hostname, sınırsız challenge | login/şifre sıfırlama; private install'da kapatılabilir olmalı | `[V K89]` |

**Yargı (SPA):** SPA'yı app image'ından servis et (hash'li asset'ler Cloudflare'da cache'lenir). Pages/Workers'a koymak SaaS ile private install arasında iki ayrı dağıtım yolu yaratır ve API/SPA sürüm kaymasına yol açar.

### 4.2 Uygulamayı etkileyen limitler

| Limit | Değer | Sonuç | Etiket |
|---|---|---|---|
| Request body | Free/Pro 100 MB, Business 200 MB, Enterprise 500 MB varsayılan – 5 GB'a kadar; aşımda 413 | büyük dosyada **chunked/multipart** veya presigned URL ile doğrudan object storage | `[V K20 K90]` (Enterprise varsayılanı `[U]`) |
| Proxy Read Timeout | **125 s** → 524; yalnız Enterprise 6000 s'e çıkarır. Tanım: origin'e ardışık iki okuma arasındaki süre | SSE'de **15–30 s heartbeat**; uzun senkron endpoint yazma, job + poll/stream kullan. Heartbeat'in sayacı sıfırladığı bu tanımdan **çıkarım** `[U]` → gerçek zone'da test et | `[V K21 K91]` |
| Proxy Write Timeout | 30 s (değişmez) | | `[V K21]` |
| Proxy Idle Timeout | 900 s → 520 | | `[V K21]` |
| Tunnel | CDN ve Tunnel timeout'larından kısa olan geçerli | | `[V K21]` |
| Tunnel buffering | yanıtlar **varsayılan olarak buffer'lanır**, `Content-Type: text/event-stream` ile stream edilir | SSE header'ı zorunlu | `[U]` (arama özeti; K92) |
| Proxy buffering (CDN) | topluluk raporlarında SSE ~100 KB biriktirme hatası (sonradan düzeltildiği bildirilmiş) | SSE path'inde cache bypass + `Cache-Control: no-cache, no-transform`; sentetik SSE latency izlemesi | `[U]` |
| WebSocket | tüm planlar; idle kapanır; Cloudflare deploy'larında bağlantı kopabilir | reconnect zorunlu (SSE için de aynı tasarım) | `[V K93]` |
| Header/URL | 128 KB / 16 KB | | `[V K21]` |

**WAF uyarısı (Yargı `[U]`):** AI chat gövdeleri (kod, SQL, HTML) OWASP kurallarında false positive üretebilir; chat/upload path'leri için kuralları "log" modunda başlatıp ayarla.

### 4.3 Veri yerelliği

| Konu | Bulgu | Etiket |
|---|---|---|
| Data Localization Suite | **yalnız Enterprise, ücretli add-on** | `[V K94]` |
| Türkiye | Regional Services **destekli**; Geo Key Manager ve Customer Metadata Boundary yok | `[V K95]` |
| Sonuç | Free/Pro'da TLS, Cloudflare'ın anycast ağında sonlanır; Cloudflare tüm istek/yanıtı açık görür → alt işleyici listesine yaz, KVKK/GDPR belgelerine ekle. R2 `eu` jurisdiction yalnız **at-rest** konumu çözer | çıkarım `[U]` |

### 4.4 Origin'i kilitleme

| Desen | Artı | Eksi | Yargı |
|---|---|---|---|
| Tunnel | hiç inbound port yok; origin IP gizli olsa da olmasa da fark etmez | Cloudflare'e tam bağımlı; cloudflared güncelle/izle | **Öneri (SaaS)** |
| Firewall allowlist (CF IP aralıkları) | basit | tek başına yetersiz (başka CF müşterisi de o IP'lerden gelir) | AOP ile birlikte |
| AOP (zone-level/per-hostname cert) | güçlü kimlik | origin'de mTLS yapılandırması | Tunnel alternatifi |
| SSH | yalnız Access/Tunnel veya sabit IP allowlist + key; parola kapalı | | |

### 4.5 Cloudflare olmayan kurulum

| Kaybolan | Uygulamada karşılığı (zorunlu tasarım) |
|---|---|
| TLS/sertifika | Caddy (ACME) **veya müşterinin sertifikası**; air-gap'te internal CA |
| WAF/DDoS | müşteri ağı; uygulamada input validation, body limit |
| Rate limiting | **uygulama içinde** (Postgres tabanlı) |
| Turnstile | config flag ile kapalı; login lockout |
| Access | uygulamanın kendi authz'u; admin yüzeyi IP/VPN |
| R2 | herhangi bir S3 endpoint'i (config) |
| `CF-Connecting-IP` | `TRUSTED_PROXIES` config'i; CF header'larını domain kodunda okuma |
| Cache/SPA | app kendi asset'lerini doğru cache header'larıyla servis eder |

---

## 5. AWS taşınabilirliği

### 5.1 Bileşen eşlemesi

| Başlangıç | AWS karşılığı | Not |
|---|---|---|
| Hetzner server + Compose | **ECS on Fargate** (öneri) / EC2 + aynı Compose / Lightsail | App Runner 2026-04-30'dan beri yeni müşteriye kapalı; AWS "ECS Express Mode" öneriyor `[U]` (K96) |
| Self-managed PG | RDS PostgreSQL (18.x, pgvector 0.8.6) `[V K59]` / Aurora (18.6, 0.8.2) `[V K60]` | pgvector 1.0'dan 0.8'e **downgrade** sorun olur → SaaS'ta 0.8.x ile uyumlu kal (**Yargı**) |
| Hetzner Object Storage / R2 | S3 | SSE, policy, KMS farkları |
| PG queue/outbox | aynı (RDS'te) | değişmez |
| `.env` / Compose secrets | Secrets Manager / SSM Parameter Store | ECS env/file injection; uygulama yine env/`*_FILE` okur |
| Caddy / Hetzner LB | ALB | idle timeout varsayılan **60 s**, 1–4000 s; HTTP/2 PING sayılmaz → SSE heartbeat `[V K97]` |
| Cloudflare | Cloudflare kalabilir (en ucuz geçiş) veya CloudFront + AWS WAF | CloudFront origin response timeout limitleri ayrıca kontrol `[U]` |
| GHCR | ECR (veya GHCR kalır) | |
| pgBackRest | RDS automated backup/PITR | veri taşıma: logical replication veya dump/restore |
| Region | eu-central-1 (Frankfurt); İstanbul LZ (§1.7) sınırlı | |

### 5.2 Geçişi ucuz tutan kurallar

1. 12-factor: tüm ortam farkı env/secret; image ortam-bağımsız (Vite SPA için runtime config endpoint'i; build-time gömme yok).
2. Yalnız **S3 API'nin ortak alt kümesi**: put/get/head/delete/list, multipart, presigned. ACL, tagging, versioning, SSE-KMS'e bağımlılık yok (R2/Hetzner boşlukları).
3. Host path state yok; kalıcı state yalnız Postgres + object storage. Geçici dosya `tmp`, yeniden üretilebilir.
4. Domain kodunda provider SDK yok; `Storage`, `Secrets`, `Mailer`, `LLM` port'ları.
5. İlk günden IaC: **OpenTofu** (MPL-2.0) `[V K98]`. Terraform 1.6+ BSL 1.1 `[U]`; Pulumi Apache-2.0 `[V K99]` (TypeScript ekibi için cazip; **Yargı:** OpenTofu — daha küçük yüzey, hcloud/cloudflare/aws provider'ları hazır). State'i şifreli ve uzakta tut.
6. Bir kez build, digest ile promote; **linux/amd64 birincil**, ARM opsiyonel multi-arch.
7. Standart Postgres: superuser'a veya RDS'te olmayan extension'a bağımlılık yok.
8. Health/readiness endpoint'leri, stdout JSON log, graceful SIGTERM.

### 5.3 Yine de farklı kalacaklar

IAM (task role vs statik key) · VPC/subnet/SG/NAT · managed backup/PITR ve upgrade prosedürü · gözlemlenebilirlik (CloudWatch) · egress ücreti · fatura karmaşıklığı.

### 5.4 Maliyet büyüklük mertebesi — **TAHMİN** `[U]`

Varsayım: küçük prod; API ~1–2 vCPU/2–4 GB + worker ~0.5–1 vCPU/1–2 GB; DB 2 vCPU/4–8 GB, 100 GB; <1 TB egress; staging hariç; vergi hariç.

| Kalem | Hetzner + CF (NBG1) | AWS Frankfurt (ECS Fargate + RDS) |
|---|---|---|
| Compute | CPX32 €36 `[V]` | ~$55–75 (Fargate us-east x86: $0.0405/vCPU-saat, $0.0044/GB-saat `[V K100]`; Frankfurt daha pahalı `[U]`) |
| DB | CCX13 €43.5 `[V]` | db.t4g.medium ~$54 Single-AZ / ~2× Multi-AZ `[U]` + storage ~$12–25 |
| Backup / disk / IP | Backups %20 ≈ €16 + Volume 100 GB ≈ €6 `[U]` + 2×IPv4 €1 | snapshot ~dahil–$10 |
| Object storage (+2. kopya) | €6.5 + birkaç € | ~$5–10 |
| LB / NAT | yok (Tunnel) | ALB ~$20–30, NAT ~$35–50 (public subnet ile kaçınılabilir) |
| Edge / log | CF Pro $20–25 | CloudWatch vb. $10–40; (CF kalırsa +$20–25) |
| **Toplam** | **~€110–120 + $25 ≈ $150/ay** | **~$220–350 (Single-AZ); ~$300–450 (Multi-AZ)** |

Oran ~2–3×. Ancak AWS tutarı PITR, failover ve patch işini satın alır; 1–3 kişilik ekipte bir günlük mühendis zamanı farkı kapatır. Tek host Hetzner (CPX42 €70) daha ucuz ama önerilmiyor. Lightsail alternatifi: 8 GB instance $44, 8 GB managed DB $115 / HA $230 `[V K101]` (Lightsail managed DB'de PG18/pgvector doğrulanmadı `[U]`).

---

## 6. Private install (aynı image'lar)

| Konu | Öneri (**Yargı**) |
|---|---|
| Minimum host | x86_64 Linux (desteklenen: Ubuntu LTS / Debian), Docker Engine + Compose v2+, **4 vCPU / 8 GB / 100 GB SSD** (küçük), 8 vCPU / 16 GB (orta). Yük testiyle doğrulanmalı `[U]` |
| İçerik | release = `compose.yaml` + image digest listesi + `.env` şablonu + `install/upgrade/backup/restore/doctor` script'leri |
| Dağıtım | (1) registry pull (müşteriye özel read-only token, egress izni gerekir); (2) **imzalı offline bundle**: `docker save` veya `cosign save` + SHA256 + cosign imzası + SBOM. `docker save`'in attestation'ları koruduğu doğrulanmadı `[U]`; `cosign save` imzaları taşır `[V K74]` |
| Güncelleme | müşteri tetikler; otomatik pull yok; upgrade öncesi zorunlu backup; atlanabilen sürüm aralığı tanımlı |
| Config / secret | dosya tabanlı secrets, ilk kurulumda üretilen anahtarlar; **varsayılan parola yok**; şifreleme anahtarının müşteri tarafından yedeklenmesi belgelenir |
| Object storage | müşterinin S3'ü tercih; yoksa bundle içi S3 sunucusu. **MinIO deposu 2026-04-25'te arşivlendi, artık bakılmıyor (AGPL)** `[V K102]`. Aday: SeaweedFS (Apache-2.0; presigned, multipart, Object Lock) `[V K103]`; Garage (lisans teyit edilmedi `[U]`). Seçim ayrı PoC |
| TLS | müşteri sertifikası / internal CA / ACME — üçü de desteklenmeli |
| Backup sorumluluğu | **Biz işletiyorsak**: biz (PITR + off-site + prova). **Müşteri altyapısı**: müşteri saklar ve test eder; biz script + runbook + `doctor` kontrolü veririz. Sözleşmede RACI tablosu |
| Destek penceresi | ör. son 2 minor + 12 ay LTS; PG major upgrade'i yılda en çok 1; güvenlik düzeltmesi SLA'sı |
| Telemetry | **varsayılan kapalı**, opt-in; yalnız sürüm, health, sayaçlar; PII/içerik yok; gönderilen JSON müşteri tarafından görülebilir; alternatif: elle "support bundle" export (redaksiyonlu) |
| Lisans kontrolü | varsa offline çalışan imzalı lisans dosyası |

**Varsayılmaması gerekenler:** Cloudflare; Hetzner API/metadata/LB/Volumes; yapılandırılmış LLM/API endpoint'leri dışında internet (font/CDN/telemetry/ACME dahil); public DNS adı; SMTP port 25; bizim SSH erişimimiz; NTP doğruluğu dışında saat servisi; GHCR erişimi; root DB erişimi (müşteri kendi Postgres'ini verebilir → PG18 + pgvector sürüm kontrolü `doctor`'da). Kurumsal HTTP proxy ve özel CA desteği gerekir.

---

## 7. Sentez ve öneri

### 7.1 Önerilen başlangıç topolojisi (**Yargı**)

```
Kullanıcı ─TLS─> Cloudflare (Pro: DNS, CDN, WAF managed, rate limit, Access)
                        │ Tunnel (outbound-only)
   eu-central (NBG1 veya FSN1) ─ private network ─
   [app host: CPX32]  cloudflared → Caddy → api(blue/green) + worker + migrate(one-shot)
   [db  host: CCX13]  PostgreSQL 18 + pgvector + pgBackRest (data: Volume veya local NVMe)
                        │ WAL + backup (client-side encrypted)
        repo1: Hetzner Object Storage, FARKLI lokasyon (ör. HEL1)
        repo2: Hetzner DIŞI S3, EU (AWS S3 eu-central-1 Object Lock'lu; alternatif R2 eu)
   Uygulama dosyaları: Hetzner Object Storage (+ repo2 sağlayıcısına günlük senkron)
   Staging: ayrı küçük tek host (CPX22), ayrı Hetzner project, sentetik veri
```

| Karar | Gerekçe |
|---|---|
| İlk ücretli müşteriden itibaren app/db ayrı | bağımsız restart/upgrade; DB'ye dedicated CPU; deploy DB'yi etkilemez. Müşterisiz dönemde tek host yeterli |
| NBG1/FSN1 (HEL1 değil) | Türkiye ve Frankfurt'a yakınlık (`[U]` ölç); HEL1 ~%15 ucuz. Not: FSN'de yeni bucket kısıtı |
| x86 CPX/CCX | CX/CAX alınamıyor `[V K3]` |
| DB local NVMe + Volume kararı | local NVMe daha hızlı `[U]`; Volume 3 kopyalı ve host'tan bağımsız. **Yargı:** local NVMe + PITR; kapasite dar gelirse Volume |
| Managed DB kullanmama | Hetzner'de yok; dış managed DB ek alt işleyici + internet üzerinden DB. **Ekip Postgres restore provasını düzenli yapamayacaksa**, AWS Frankfurt'ta RDS + ECS ile başlamak daha dürüst seçenek |
| Backup'ta Hetzner dışı kopya | hesap kilidi / tek sağlayıcı riski; ToS zaten sunucu dışı backup'ı müşteriye yüklüyor `[V K30]` |
| Firewall | app: hiç inbound yok (Tunnel); db: public inbound yok; 5432 yalnız private IP'ye bind + `pg_hba` + TLS |

### 7.2 Day-2 checklist

| Alan | Yapılacak | Sıklık |
|---|---|---|
| Backup | full haftalık, diff günlük, WAL sürekli; "son başarılı backup yaşı" ve "archive failure" alarmı | sürekli |
| Restore provası | boş host'a PITR + satır sayısı/smoke; repo2'den ayrıca | aylık / üç ayda bir; süreyi kaydet (gerçek RTO) |
| Monitoring | dışarıdan uptime + sentetik SSE testi; disk %, RAM, CPU steal, WAL/disk, job queue yaşı, outbox gecikmesi, 5xx/524, sertifika süresi; dead-man's switch (cron heartbeat) | sürekli |
| Alerting | tek kanal + nöbet sahibi; alarm testi | aylık test |
| Patching | OS unattended security updates; Docker/PG minor planlı pencere; image rebuild + CVE tarama | haftalık/aylık |
| Secrets | rotation; backup şifre anahtarının 2 kişide offline kopyası | 6 ayda bir |
| Erişim | MFA (Hetzner, Cloudflare, GitHub, AWS); Access ile SSH; ayrılan kişi prosedürü | üç ayda bir gözden geçirme |
| Incident runbook | senaryolar: host ölü, DB bozuk, yanlış DELETE (PITR), disk dolu, Cloudflare kesintisi (DNS-only'ye geçiş planı: Caddy + açık 443), Hetzner hesabı kilitli, sızan secret; ihlal bildirimi süreleri (GDPR 72 saat; KVKK 72 saat `[U]`) | yazılı + yılda 2 tatbikat |
| Uyum | DPA'lar (Hetzner, Cloudflare, LLM), alt işleyici listesi, KVKK standart sözleşme bildirimi | müşteri öncesi |

### 7.3 SPOF listesi ve kaldırma tetikleyicisi

| SPOF | Etki | Kaldırma | Tetikleyici |
|---|---|---|---|
| DB host | tam kesinti | streaming standby (farklı placement group, sonra HEL1) | RTO taahhüdü <1 saat veya ilk "kritik" müşteri |
| App host | tam kesinti | 2. app host + LB / Tunnel replica | RTO <15 dk veya sürekli CPU >%60 |
| Tek lokasyon | bölge olayı | DR: başka lokasyonda IaC ile ayağa kaldırma; sonra uzak standby | kurumsal DR maddesi |
| Object storage (tek DC) | dosya kaybı/erişilemez | 2. sağlayıcıya replikasyon | **gün 1'den** (günlük sync) |
| Hetzner hesabı | her şey | off-provider backup + AWS'de prova edilmiş IaC | backup gün 1; DR ortamı: gelir/sözleşme eşiği |
| Cloudflare hesabı/ağı | erişim yok | DNS-only fallback runbook; DNS zone export | runbook gün 1 |
| GitHub / GHCR | deploy edilemez | host'ta son N image; ikinci registry mirror | ilk private install'lar |
| Kapasite (Hetzner stok) | yedek host açılamaz | standby'ı **önceden** çalıştır | standby kararıyla |
| Tek kişi (bus factor) | olay çözülemez | yazılı runbook, ikinci erişim sahibi | gün 1 |
| LLM sağlayıcısı | AI özellikleri durur | ikinci sağlayıcı/model port'u | müşteri SLA'sı |

### 7.4 Büyüme yolu

| Aşama | Topoloji | Geçiş sinyali |
|---|---|---|
| 0 — geliştirme/pilot | tek host (CPX32), her şey Compose, **backup yine off-host** | ilk ücretli müşteri |
| 1 — başlangıç prod | app + db ayrı (önerilen) | RTO/RPO taahhüdü, CPU/IO baskısı |
| 2 — standby | + DB standby; sonra 2. app host + LB | enterprise sözleşme, DR maddesi |
| 3a — ikinci lokasyon | HEL1'de standby/DR | Hetzner'de kalmak yeterliyse |
| 3b — AWS | Frankfurt: ECS Fargate + RDS Multi-AZ + S3; Cloudflare kalabilir | müşteri AWS/sertifika şartı, ekip DB işletemiyor, autoscale ihtiyacı |

---

## 8. Açık / doğrulanmamış konular

1. Hetzner CPX/CCX'in seçilen lokasyonda **bugün sipariş edilebilirliği** ve hesap varsayılan limitleri (Console gerekli).
2. Volume, snapshot GB fiyatları (üçüncü taraf/özet).
3. Hetzner'in KVKK standart sözleşmesini imzalayıp imzalamayacağı; Cloudflare için aynı soru; KVKK uygulaması için hukuk görüşü.
4. Gecikmeler (Türkiye ↔ NBG/FSN/HEL; Hetzner ↔ Frankfurt) — ölçülmedi.
5. SSE: heartbeat'in Cloudflare Proxy Read Timeout'u sıfırladığı ve Tunnel arkasında buffering davranışı — **PoC testi şart**.
6. İstanbul Local Zone'da RDS (çelişkili) ve fiyatları.
7. Supabase PG18; Neon/Aiven pgvector sürüm ve region ayrıntıları; herhangi bir managed serviste pgvector 1.x.
8. AWS Frankfurt Fargate/RDS/ALB/NAT fiyatları (tahmin).
9. R2 bucket lock, Cloudflare DPA, Access free plan checkout koşulları.
10. FSN bucket oluşturma kısıtının süresi.
11. Bundle içi S3 sunucusu seçimi (SeaweedFS/Garage) — ayrı değerlendirme.

---

## Kaynaklar (erişim 2026-12-22)

- K1 https://www.hetzner.com/cloud
- K2 https://docs.hetzner.com/cloud/general/locations/
- K3 https://www.hetzner.com/cloud/cost-optimized
- K4 https://www.hetzner.com/cloud/regular-performance
- K5 https://docs.hetzner.com/llms.txt · https://docs.hetzner.com/managed/general/softwareupdates/
- K6 https://www.hetzner.com/cloud/general-purpose
- K7 https://www.hetzner.com/pressroom/standardization-and-price-adjustment-of-our-server-products/
- K8 https://www.hetzner.com/pressroom/price-reduction-cloud-servers-in-helsinki-now-15-percent-cheaper/
- K9 https://docs.hetzner.cloud/whats-new
- K10 https://docs.hetzner.com/cloud/billing/faq/
- K11 https://docs.hetzner.com/cloud/volumes/overview/
- K12 https://docs.hetzner.com/cloud/volumes/faq/
- K13 https://docs.hetzner.com/cloud/servers/backups-snapshots/overview/
- K14 https://www.hetzner.com/cloud/load-balancer/
- K15 https://docs.hetzner.com/networking/networks/overview/
- K16 https://docs.hetzner.com/networking/networks/faq/
- K17 https://docs.hetzner.com/cloud/firewalls/overview/
- K18 https://docs.hetzner.com/cloud/servers/primary-ips/overview/
- K19 https://github.com/hetznercloud/terraform-provider-hcloud · https://github.com/hetznercloud/cli
- K20 https://developers.cloudflare.com/workers/platform/limits/
- K21 https://developers.cloudflare.com/fundamentals/reference/connection-limits/ · https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/
- K22 https://www.hetzner.com/storage/storage-box/
- K23 https://docs.hetzner.com/storage/object-storage/overview/
- K24 https://www.hetzner.com/storage/object-storage/
- K25 https://docs.hetzner.com/storage/object-storage/faq/general/
- K26 https://docs.hetzner.com/storage/object-storage/supported-actions/
- K27 https://status.hetzner.com/
- K28 https://docs.hetzner.com/cloud/servers/faq/
- K29 https://docs.hetzner.com/general/security-and-identify/fraud-prevention-faq/
- K30 https://www.hetzner.com/legal/terms-and-conditions/
- K31 https://docs.hetzner.com/general/company-and-policy/slas-cloud/
- K32 https://docs.hetzner.com/general/others/certificates
- K33 https://www.hetzner.com/AV/DPA_en.pdf
- K34 https://cms.law/en/tur/legal-updates/turkiye-s-personal-data-protection-overhaul-new-era-for-cross-border-transfer-of-personal-data
- K35 https://www.kvkk.gov.tr/Icerik/6642/Transfer-of-Personal-Data-Abroad
- K36 https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en
- K37 https://aws.amazon.com/about-aws/global-infrastructure/localzones/features/
- K38 https://aws.amazon.com/about-aws/whats-new/2026/05/aws-local-zones-istanbul-turkiye/
- K39 https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.RegionsAndAvailabilityZones.html
- K40 https://cloud.google.com/blog/products/infrastructure/new-google-cloud-region-coming-to-turkiye/
- K41 https://www.postgresql.org/support/versioning/
- K42 https://raw.githubusercontent.com/pgvector/pgvector/master/CHANGELOG.md
- K43 https://github.com/pgvector/pgvector
- K44 https://pgbackrest.org/news.html
- K45 https://pgbackrest.org/
- K46 https://pgbackrest.org/configuration.html
- K47 https://github.com/wal-g/wal-g/releases
- K48 https://github.com/wal-g/wal-g
- K49 https://pgbarman.org/
- K50 https://github.com/EnterpriseDB/barman
- K51 https://docs.pgbarman.org/release/3.20.1/user_guide/barman_cloud.html
- K52 https://www.postgresql.org/docs/18/pgupgrade.html
- K53 https://hub.docker.com/_/postgres
- K54 https://www.ubicloud.com/docs/managed-postgresql/overview
- K55 https://www.ubicloud.com/docs/managed-postgresql/extensions
- K56 https://neon.com/docs/introduction/regions
- K57 https://neon.com/docs/postgresql/postgres-version-policy
- K58 https://aiven.io/docs/products/postgresql/reference/list-of-extensions-for-each-version
- K59 https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html
- K60 https://docs.aws.amazon.com/AmazonRDS/latest/AuroraPostgreSQLReleaseNotes/AuroraPostgreSQL.Extensions.html (18.6 duyurusu: https://aws.amazon.com/about-aws/whats-new/2026/09/amazon-aurora-postgresql-18-6-17-11-16-15-15-19-14-24/)
- K61 https://docs.docker.com/engine/containers/start-containers-automatically/
- K62 https://docs.docker.com/reference/cli/docker/compose/up/
- K63 https://docs.docker.com/compose/how-tos/production/
- K64 https://docs.docker.com/compose/how-tos/use-secrets/
- K65 https://docs.docker.com/engine/logging/configure/
- K66 https://docs.docker.com/engine/network/packet-filtering-firewalls/
- K67 https://docs.docker.com/engine/storage/containerd/
- K68 https://github.com/wowu/docker-rollout
- K69 https://kamal-deploy.org/
- K70 https://github.com/basecamp/kamal
- K71 https://docs.github.com/en/billing/concepts/product-billing/github-packages
- K72 https://docs.docker.com/build/metadata/attestations/
- K73 https://docs.sigstore.dev/cosign/signing/overview/
- K74 https://github.com/sigstore/cosign
- K75 https://docs.github.com/en/enterprise-cloud@latest/actions/concepts/security/artifact-attestations
- K76 https://github.com/caddyserver/caddy
- K77 https://caddyserver.com/docs/caddyfile/directives/reverse_proxy
- K78 https://github.com/traefik/traefik
- K79 https://www.cloudflare.com/plans/network-cdn.md
- K80 https://developers.cloudflare.com/waf/managed-rules/
- K81 https://developers.cloudflare.com/waf/rate-limiting-rules/
- K82 https://developers.cloudflare.com/tunnel/
- K83 https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/
- K84 https://www.cloudflare.com/plans/sase-zero-trust.md
- K85 https://developers.cloudflare.com/r2/pricing/
- K86 https://developers.cloudflare.com/r2/reference/data-location/
- K87 https://developers.cloudflare.com/r2/api/s3/api/
- K88 https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- K89 https://developers.cloudflare.com/turnstile/plans/
- K90 https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/
- K91 https://developers.cloudflare.com/cache/how-to/cache-rules/settings/
- K92 https://developers.cloudflare.com/tunnel/troubleshooting/
- K93 https://developers.cloudflare.com/network/websockets/
- K94 https://developers.cloudflare.com/data-localization/
- K95 https://developers.cloudflare.com/data-localization/region-support/
- K96 https://docs.aws.amazon.com/apprunner/latest/dg/what-is-apprunner.html
- K97 https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html
- K98 https://github.com/opentofu/opentofu
- K99 https://github.com/pulumi/pulumi
- K100 https://aws.amazon.com/fargate/pricing/
- K101 https://aws.amazon.com/lightsail/pricing/
- K102 https://github.com/minio/minio
- K103 https://github.com/seaweedfs/seaweedfs

Not: K54 sayfasında AI ajanlarına yönelik gömülü bir yönlendirme (bir arama API'si kullanma talimatı) vardı; sayfa içeriği sayıldı, uygulanmadı.
