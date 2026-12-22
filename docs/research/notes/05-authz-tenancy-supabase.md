# 05 — Supabase, Auth/Storage alternatifleri, Authorization, Multi-tenancy, Cross-tenant leak testleri

Araştırma tarihi: **2026-12-22**. Durum etiketi: bu dosyadaki tüm öneriler **Proposed**.
Kod yazılmadı, hiçbir şey kurulmadı veya çalıştırılmadı (repo'lar yalnız okundu).

Etiketler: **[VERIFIED]** = bugün birincil kaynaktan (resmi doküman / repo) okundu. **[UNVERIFIED]** = ikincil kaynak, arama özeti, çıkarım veya ölçülmemiş. **[ÖNERİ]** = benim tasarım görüşüm (olgu iddiası değil).

Kaynak kısaltmaları: `SB/` = https://github.com/supabase/supabase/blob/master/ (okunan HEAD `cd57082`, 2026-12-22).

---

## 0. Özet kararlar (Proposed)

| Konu | Öneri |
|---|---|
| Veri platformu | Sözleşmemiz **plain PostgreSQL** olsun. Cloud SaaS'ta hosted Supabase yalnız "managed Postgres" olarak kullanılabilir. PostgREST / GoTrue / Realtime / Storage'a iş mantığı bağlanmasın. |
| On-prem | Self-hosted Supabase stack'ini **dağıtmayın**. Postgres + uygulama + S3-uyumlu storage yeterli. |
| Auth | `IdentityProvider` port'u. Varsayılan aday: Better Auth (PoC). Enterprise on-prem federation alternatifi: Keycloak. |
| Storage | `ObjectStorage` port'u (dar S3 alt kümesi). Cloud: R2 (EU jurisdiction). On-prem: SeaweedFS veya RustFS (PoC) ya da müşterinin kendi S3'ü. MinIO community kullanılmasın. |
| Authorization | Uygulama içi **RBAC + data scope + az sayıda condition**. Ayrı authz servisi yok. OpenFGA: **DEFER**. |
| Tenancy | Shared schema + `tenant_id` + FORCE RLS (pool). Dedicated kurulum = aynı şema, tek tenant. |
| Test | Katalog tabanlı CI kapısı + iki tenant fixture + route/AI tool registry'den otomatik üretilen testler. |

---

## 1. Supabase

### 1.1 Lisanslar

| Bileşen | Lisans | Kaynak | Etiket |
|---|---|---|---|
| Studio / self-host docker config (ana repo) | Apache-2.0 | SB/LICENSE | [VERIFIED] |
| Auth (GoTrue) | MIT | https://github.com/supabase/auth/blob/master/LICENSE | [VERIFIED] |
| Postgres dağıtımı (supabase/postgres) | PostgreSQL License | https://github.com/supabase/postgres | [VERIFIED] |
| PostgREST | MIT | https://github.com/PostgREST/postgrest/blob/main/LICENSE | [VERIFIED] |
| Realtime | Apache-2.0 | https://github.com/supabase/realtime | [VERIFIED] |
| Storage | Apache-2.0 | https://github.com/supabase/storage | [VERIFIED] |
| Supavisor | Apache-2.0 | https://github.com/supabase/supavisor | [VERIFIED] |
| postgres-meta / edge-runtime | Apache-2.0 / MIT | https://github.com/supabase/postgres-meta , https://github.com/supabase/edge-runtime | [VERIFIED] |
| Envoy / imgproxy / Logflare | Apache-2.0 | ilgili repo LICENSE dosyaları | [VERIFIED] |

AGPL/GPL/SSPL/BSL/ELv2 bileşen listede görmedim. **Açık nokta:** `supabase/postgres` image'ındaki extension'ların ve image zincirindeki diğer parçaların (ör. Vector, RustFS override) tek tek lisans envanteri çıkarılmadı [UNVERIFIED].

### 1.2 Self-hosting: resmi durum

- Desteklenen yol Docker Compose; Kubernetes (operator/Helm) ve observability projeleri **community** projeleri. Self-hosted **community-supported**. https://supabase.com/docs/guides/self-hosting [VERIFIED]
- Self-host'ta **olmayanlar:** branching, log ötesi advanced metrics, **managed backup ve PITR**, analytics/vector buckets, ETL, Management API. Studio tek organization / tek project (self-hosted Supabase tek project olarak çalışır). Aynı kaynak [VERIFIED]
- Varsayılan `docker-compose.yml` **11 container**: studio, api-gw (Envoy v1.39.6), auth (gotrue v2.200.0), rest (PostgREST v14.18), realtime, storage, imgproxy, meta, functions, db (Postgres **17.6**), supavisor. Logs override ek container getirir. SB/docker/docker-compose.yml [VERIFIED]
- Minimum: 4 GB RAM / 2 CPU / 40 GB SSD; önerilen 8 GB+ / 4 core+ / 80 GB+. SB/apps/docs/content/guides/self-hosting/docker.mdx [VERIFIED]
- **Upgrade:** `update.sh` (self-hosted v0.7.1+) config üzerinde 3-way merge yapar; **Postgres ve Storage verisini yedeklemez**; eski/izlenmeyen kurulumlar elle müdahale ister. SB/apps/docs/content/guides/self-hosting/updating.mdx [VERIFIED]
- Major upgrade (PG15→17) ayrı script ile `pg_upgrade`, stack durdurularak. SB/apps/docs/content/guides/self-hosting/postgres-upgrade-17.mdx [VERIFIED]
- Churn: image'lar sık güncelleniyor (2026-11-23, 11-30, 12-21 sürümleri); 12-21 sürümü güvenlik düzeltmeleri içeriyor; Kong, MinIO override (`docker-compose.s3.yml`) ve PG15 override kaldırılacak. SB/docker/CHANGELOG.md , SB/docker/versions.md [VERIFIED]
- Backup/PITR self-host'ta sizin işiniz (pg_dump / WAL arşivleme: pgBackRest, WAL-G vb.) [ÖNERİ].
- HIPAA kontrolleri self-host'ta hazır gelmez. SB/apps/docs/content/guides/security/hipaa-compliance.mdx [VERIFIED]

### 1.3 Supabase Auth — B2B yetenekleri

| Yetenek | Durum | Kaynak | Etiket |
|---|---|---|---|
| SAML 2.0 SSO | Hosted: Pro/Team 50 MAU dahil, sonrası $0.015/MAU; Free'de yok. Self-host: destekleniyor, IdP'ler admin API ile yönetiliyor | https://supabase.com/pricing , SB/apps/docs/content/guides/self-hosting/self-hosted-saml-sso.mdx | [VERIFIED] |
| MFA | TOTP + phone; phone için SMS sağlayıcı gerekir | SB/apps/docs/content/guides/auth/auth-mfa.mdx , .../self-hosting/self-hosted-phone-mfa.mdx | [VERIFIED] |
| Passkeys | Self-host rehberi var | SB/apps/docs/content/guides/self-hosting/self-hosted-passkeys.mdx (dosya mevcut) | [VERIFIED] |
| Custom claims / hooks | Custom Access Token hook (Postgres function veya HTTP); self-host'ta env ile. MFA/Password verification hook'ları hosted'da Teams/Enterprise | SB/apps/docs/content/guides/auth/auth-hooks.mdx , .../self-hosted-auth-hooks.mdx | [VERIFIED] |
| OAuth 2.1 server | Var; **`client_credentials` grant desteklenmiyor** | SB/apps/docs/content/guides/auth/oauth-server/oauth-flows.mdx | [VERIFIED] |
| Service account / machine identity | Kullanıcı/servis kimliği kavramı yerine API key (secret key = BYPASSRLS `service_role`) | SB/apps/docs/content/guides/database/postgres/row-level-security.mdx | [VERIFIED] (kavramın yokluğu: dokümanda bulamadım [UNVERIFIED]) |
| Organizations / teams | Yerleşik son-kullanıcı organization modeli görmedim; SSO dokümanı tenant eşlemesini **sizin** tablonuzla (IdP UUID → organization) yapmayı gösteriyor | SB/apps/docs/content/guides/auth/enterprise-sso/auth-sso-saml.mdx | [VERIFIED] (örnek) / yokluk iddiası [UNVERIFIED] |
| SCIM | GoTrue kodunda var ama **experimental, varsayılan kapalı** (`GOTRUE_EXPERIMENTAL_SCIM_ENABLED`); pricing/doküman/self-host compose'da iz yok | https://github.com/supabase/auth/blob/master/internal/conf/configuration.go , CHANGELOG.md | [VERIFIED] |

Sonuç [ÖNERİ]: organization, membership, role, department, agent identity **bizim domain tablolarımız** olmalı; auth sağlayıcısı yalnız "bu kişi kim" sorusunu cevaplamalı.

### 1.4 Hosted: region, fiyat, compliance

- Region'lar AWS: US (4), Canada, Ireland, London, Paris, Frankfurt, Zurich, Stockholm, Mumbai, Singapore, Tokyo, Seoul, Sydney, São Paulo. **Türkiye ve Orta Doğu yok.** SB/packages/shared-data/regions.ts [VERIFIED]
- Region proje oluşturulduktan sonra değiştirilemez; "Europe" genel region'ı AB üyesi olmayan London/Zurich'i de içerebilir. SB/apps/docs/content/guides/platform/regions.mdx [VERIFIED]
- **AWS Istanbul Local Zone** 2026-05-20'de GA (EC2, EBS, S3 One Zone-IA vb.; RDS listede yok). Parent'ın eu-central-1 olduğu zone adından çıkarım. https://aws.amazon.com/about-aws/whats-new/2026/05/aws-local-zones-istanbul-turkiye/ [VERIFIED] — Supabase bu zone'u sunmuyor (region listesinde yok) [VERIFIED].
- Google Cloud Türkiye region'ı (Turkcell ile) duyurulmuş, 2028-2029 hedefi. https://cloud.google.com/blog/products/infrastructure/new-google-cloud-region-coming-to-turkiye/ [UNVERIFIED: arama özeti]

| Plan | Fiyat | Öne çıkan | SOC2 | HIPAA |
|---|---|---|---|---|
| Free | $0 | 500 MB DB, 50k MAU, 1 hafta inaktivitede pause | — | — |
| Pro | $25/ay'dan | 100k MAU, 8 GB disk/proje, 7 gün backup | — | — |
| Team | $599/ay'dan | 14 gün backup, SLA | dahil | ücretli add-on |
| Enterprise | custom | 30 güne kadar backup | dahil | ücretli add-on |

Kaynak: https://supabase.com/pricing , SB/apps/docs/content/guides/platform/backups.mdx [VERIFIED]
- PITR: $100/ay (7 günlük retention başına); en kötü RPO 2 dk. Branching: $0.01344/branch/saat. Aynı kaynaklar [VERIFIED]
- SOC 2 Type 2; kapsam hosted platform sınırı içinde. SB/apps/docs/content/guides/security/soc-2-compliance.mdx [VERIFIED]
- GDPR DPA mevcut. SB/apps/docs/content/guides/security/gdpr-compliance.mdx [VERIFIED]
- Residency FAQ: DB/Auth/Storage/backup seçilen region'da; telemetry/log, support, billing ve CDN içeriği başka yerde işlenebilir; primary processor Supabase Pte. Ltd. (Singapore); SCC'ler; **Türkiye'den hiç söz yok**. https://supabase.com/legal/privacy-resources/data-residency-and-transfers-faq [VERIFIED]
- **KVKK:** KVKK Kurulu dört standart sözleşme yayımlamış https://www.kvkk.gov.tr/Icerik/7991/Standard-Contracts [VERIFIED]; imzadan itibaren 5 iş günü içinde Kurum'a bildirim şartı [UNVERIFIED: ikincil kaynaklar, ör. https://www.mondaq.com/turkey/data-protection/1539716/]. Supabase'in KVKK standart sözleşmesi imzalayıp imzalamadığı bilinmiyor [UNVERIFIED]. Global sağlayıcıların bu metinleri imzalamaya direnebildiği bildiriliyor [UNVERIFIED]. Hukukçu görüşü şart.

### 1.5 Storage, Realtime, pgvector, Branching

- Storage: S3 protocol endpoint (self-host'ta da; backend varsayılan local filesystem, S3'e çevrilebilir) SB/apps/docs/content/guides/self-hosting/self-hosted-s3.mdx [VERIFIED]. S3 protocol versioning semantiği henüz desteklemiyor SB/.../storage/s3/compatibility.mdx [VERIFIED]. Resumable upload TUS SB/.../storage/uploads/resumable-uploads.mdx [VERIFIED].
- Storage authorization `storage.objects` üzerinde RLS. Secret key tüm policy'leri atlar; **signed URL süresi dolana kadar policy kontrol edilmeden çalışır**; public bucket path'i bilen herkese açık. SB/.../storage/security/access-control.mdx [VERIFIED]
- Realtime authorization: private channel + `realtime.messages` RLS. **Policy sonucu bağlantı boyunca cache'lenir; yetki iptal edilse bile JWT süresi dolana / yeni JWT gelene kadar mesaj akar.** SB/.../realtime/authorization.mdx [VERIFIED] → kısa JWT TTL veya sunucu taraflı disconnect gerekir [ÖNERİ].
- Realtime hosted limitleri: Pro 10.000 concurrent connection, 2.500 msg/s; Free 200 / 100. SB/.../realtime/limits.mdx [VERIFIED]
- pgvector: Postgres extension'ı, Supabase'e özgü değil. **pgvector 1.0.0 (2026-12-08)** iterative index scan'i HNSW için varsayılan yaptı; README çok tenant'lı kullanımda paylaşılan ANN index'in recall/hızı etkileyebileceğini, izolasyon için list partitioning veya ayrı tablo önerdiğini yazıyor. https://github.com/pgvector/pgvector (README, CHANGELOG) [VERIFIED]. Supabase image'ındaki pgvector sürümü kontrol edilmedi [UNVERIFIED].
- Branching: hosted-only; branch'ler varsayılan **verisiz** kopya environment. SB/.../deployment/branching.mdx [VERIFIED]

### 1.6 Hosted vs self-hosted Supabase vs plain Postgres

| Kriter | Hosted Supabase | Self-hosted Supabase | Plain Postgres (+ bizim bileşenler) |
|---|---|---|---|
| Operasyon yükü | Düşük | **Yüksek** (11 container, sık güncelleme) | Orta |
| Backup/PITR | Dahil / add-on | Kendin | Kendin (veya managed PG) |
| Destek | Ticari (plana göre) | Community | Postgres ekosistemi / managed sağlayıcı |
| Türkiye'de barındırma | Yok | Mümkün | Mümkün |
| Branching | Var | Yok | Yok (CI'da ephemeral DB) |
| Çok proje | Var | Tek proje | Serbest |
| Auth/Storage/Realtime | Hazır | Hazır, işletmesi sizde | Kendin seç |
| Taşınabilirlik | Orta (Auth/Storage/Realtime'a bağlanırsan düşer) | Orta | **Yüksek** |

(Hücreler 1.2-1.5 kaynaklarından türetildi; "yüksek/orta/düşük" değerlendirmeleri [ÖNERİ].)

---

## 2. Kritik soru: custom backend + pooled connection + RLS

### 2.1 Neden RLS kendiliğinden uygulanmaz

- Superuser ve `BYPASSRLS` rolleri RLS'i **her zaman** atlar; table owner `FORCE ROW LEVEL SECURITY` yoksa atlar. https://www.postgresql.org/docs/current/ddl-rowsecurity.html [VERIFIED]
- Supabase'de `postgres` rolü **`bypassrls`** taşır. SB/apps/docs/content/guides/database/postgres/row-level-security.mdx [VERIFIED] → Backend dashboard'daki varsayılan connection string ile bağlanırsa **RLS tamamen devre dışıdır**. `service_role` / secret key de öyle.
- `auth.uid()` PostgREST'in set ettiği `request.jwt.claims` GUC'ünden okur SB/.../row-level-security-performance.mdx [VERIFIED]; custom backend bunu set etmezse değer boştur.

### 2.2 Doğru pattern [ÖNERİ; yapı taşları doğrulanmış]

Roller:
1. `app_owner` — tabloların sahibi, yalnız migration; uygulama bu rolle asla bağlanmaz.
2. `app_runtime` — `LOGIN NOSUPERUSER NOBYPASSRLS`, hiçbir tablonun sahibi değil, yalnız gereken GRANT'ler.
3. `app_platform` (gerekirse) — cross-tenant işler için ayrı pool, ayrı secret, her kullanımı audit'li.

Her tenant tablosunda:

```sql
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
ALTER TABLE t FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON t FOR ALL TO app_runtime
  USING      (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
```

Her request / job / tool call:

```sql
BEGIN;
SELECT set_config('app.tenant_id', $1, true),
       set_config('app.actor_id',  $2, true);
-- iş sorguları
COMMIT;
```

- `set_config(..., true)` ve `SET LOCAL` yalnız mevcut transaction'da geçerli; transaction dışında `SET LOCAL` uyarı verir ve etkisizdir. https://www.postgresql.org/docs/current/functions-admin.html , https://www.postgresql.org/docs/current/sql-set.html [VERIFIED]
- `nullif(...,'')` + tanımsızsa NULL → eşleşme yok → **fail closed**. OWASP de transaction başına context ve eksikse fail-closed ister. https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html [VERIFIED]
- Tenant context yalnız **doğrulanmış session/membership**'ten türetilir; header/body/LLM argümanından asla.
- Uygulamada tek bir `withTenantTx(ctx, fn)` kapısı olsun; ham pool export edilmesin (lint ile yasakla).

### 2.3 Transaction-mode pooling uyarıları

- PgBouncer transaction mode'da `SET/RESET`, `LISTEN`, session advisory lock, `PREPARE`, `WITH HOLD` cursor **desteklenmez**; protocol-level prepared statement `max_prepared_statements > 0` ister. https://www.pgbouncer.org/features.html [VERIFIED]. `SET LOCAL` tablo dışında; transaction-scoped olduğu için güvenli olması çıkarımdır [UNVERIFIED — testle kanıtlanmalı].
- Supabase shared pooler transaction mode (6543) prepared statement ve pipelining desteklemiyor; dedicated PgBouncer (Pro+) prepared statement destekliyor. SB/.../database/connecting-to-postgres.mdx [VERIFIED]
- Self-host compose Supavisor `POOLER_POOL_MODE: transaction`. SB/docker/docker-compose.yml [VERIFIED]

### 2.4 Failure modes

| Hata | Sonuç | Önlem |
|---|---|---|
| Owner/superuser/BYPASSRLS ile bağlanmak | RLS sessizce yok | Startup assertion: `rolsuper=false, rolbypassrls=false`, owner değil; aksi halde boot etme |
| `set_config(..., false)` / session `SET` pooled connection'da | Sonraki client başka tenant context'i devralır | Yasak (lint); connection reuse testi |
| Sorgu transaction dışında | Context yok → 0 satır (fail closed tasarımında) veya eski session değeri | Tek tx kapısı |
| Yeni tabloda RLS unutmak | Tam sızıntı | CI katalog kapısı (§6) |
| View owner yetkisiyle çalışır | Policy atlanır | `security_invoker = true` https://www.postgresql.org/docs/current/sql-createview.html [VERIFIED] |
| `SECURITY DEFINER` function | Owner yetkisiyle okur | Minimize; `search_path=''`; SB RLS dokümanı [VERIFIED] |
| Materialized view, TRUNCATE | RLS uygulanmaz (TRUNCATE/REFERENCES [VERIFIED]; matview [UNVERIFIED]) | Runtime role TRUNCATE yok; matview'ları tenant_id ile filtrele |
| FK/unique check RLS'i atlar (covert channel) | Başka tenant'ın kaydına referans / varlık sızıntısı | Composite FK `(tenant_id, id)`, unique'ler `tenant_id` ile. https://www.postgresql.org/docs/current/ddl-rowsecurity.html [VERIFIED] |
| Backup RLS'li rolle | Eksik yedek | `row_security=off` (filtreleme olacaksa hata verir) aynı kaynak [VERIFIED] |
| SQL injection / ham SQL çalıştıran AI tool | Saldırgan `set_config` ile tenant değiştirebilir; **GUC tabanlı RLS buna karşı koruma değildir** | Parametreli sorgu; LLM'e ham SQL verme; text-to-SQL gerekirse tenant'a sabitlenmiş ayrı read-only mekanizma [UNVERIFIED: tasarım çıkarımı] |
| Postgres RLS açıkları | CVE listesi: `CVE-2024-10976`, 2026 içinde "row security caching disregards role modifications" (18.6/17.11'de fix), "INSERT ... ON CONFLICT can read rows despite row security policies" (18.7/17.12'de fix) | Minor patch disiplini. https://www.postgresql.org/support/security/ [VERIFIED] |

RLS **tek** savunma olmamalı.

### 2.5 Performans

- Policy her aday satır için değerlendirilir; policy kolonlarına index şart (composite'te leading column). Fonksiyonları `(select ...)` ile sar → initPlan, statement başına bir kez. Client sorgusunda da filtreyi açıkça yaz. Policy içinde join'den kaçın; gerekirse security definer function; 1000+ elemanlı listelerde yaklaşımı yeniden değerlendir. SB/.../row-level-security.mdx ve row-level-security-performance.mdx [VERIFIED]
- **LEAKPROOF tuzağı:** RLS'li tabloda non-leakproof operator içeren kullanıcı koşulu policy'den **önce** çalıştırılamaz; bu bazı index'lerin (ör. text search/trigram, JSON operator) kullanımını engelleyebilir. Mekanizma: https://www.postgresql.org/docs/current/sql-createfunction.html [VERIFIED]; belirli index türlerine etkisi [UNVERIFIED — EXPLAIN ile PoC].
- Index'ler `tenant_id` ile başlasın; ORM'in ürettiği sorgu planlarını **runtime rolüyle** ölç [ÖNERİ].

---

## 3. Plain Postgres alternatifleri: Auth ve Object Storage

### 3.1 Auth

| Çözüm | Sürüm / lisans (bugün) | Self-host | Organizations | SSO | SCIM | Not |
|---|---|---|---|---|---|---|
| **Better Auth** | 1.7.31, MIT (`sso`, `scim` paketleri de MIT) | Library, in-process, kendi Postgres'in | organization plugin + teams | SAML/OIDC plugin | plugin | TS monolith'e en iyi uyum |
| **Keycloak** | 26.8.x, Apache-2.0 | Evet (ayrı JVM servisi) | Organizations | SAML/OIDC | **26.8'de supported** | En olgun on-prem federation; ağır |
| **Zitadel** | v4.x, **AGPL-3.0** (bazı dizinler Apache/MIT) | Evet | Var (çok-org tasarım) [UNVERIFIED] | Var [UNVERIFIED] | proto'larda SCIM var | **AGPL uyarısı** |
| **Ory (Kratos/Hydra)** | Apache-2.0 (OSS) | Evet (çok parça) | OSS'te yok | OSS'te sınırlı | **OSS'te yok** | SCIM, SAML, organization login Ory Enterprise License'ta |
| **WorkOS** | SaaS | Pricing sayfasında on-prem yok | Var | $125/connection/ay (1-15) | aynı fiyat | 1M MAU ücretsiz |
| **Clerk** | SaaS (SDK MIT) | Pricing sayfasında self-host yok | 100 aktif org dahil; Enhanced $100/ay | Pro'da 1 dahil, sonrası $75/ay | 1 dahil; ek $75/ay (2027-01-01'den) | On-prem'e uymaz |

Kaynaklar: https://registry.npmjs.org/better-auth , https://github.com/better-auth/better-auth , https://github.com/keycloak/keycloak (release notes 26_8_0.adoc) , https://github.com/zitadel/zitadel/blob/main/LICENSING.md , https://github.com/ory/kratos (README) , https://workos.com/pricing , https://clerk.com/pricing — hepsi [VERIFIED]; aksi işaretlenenler hariç.

- **Better Auth, Temmuz 2026'da Vercel tarafından satın alındı**; MIT'in süreceği açıklanmış. https://vercel.com/blog/vercel-acquires-better-auth [UNVERIFIED: arama özeti]. Arama sonuçlarında kritik bir OAuth advisory'den de söz ediliyor; kontrol edilmedi [UNVERIFIED]. PoC öncesi security advisory geçmişine bakılmalı.

**Öneri [ÖNERİ]:** Better Auth ile PoC (SSO + SCIM + organization + on-prem SAML IdP). PoC başarısızsa veya Türkiye enterprise müşterileri LDAP/AD federation isterse Keycloak. İkisi birden ilk günden desteklenmesin; port OIDC odaklı olsun ki ikinci adapter ucuz olsun.

### 3.2 `IdentityProvider` port'u [ÖNERİ]

- Domain'de `user`, `organization`, `membership`, `role`, `service_identity` **bizim**. Auth tarafı yalnız `(issuer, subject) → user_id` eşlemesi.
- Port: `verifySession(request) → Principal{userId, authStrength, sessionId}`, `startSso(orgId)`, `provisionUser/deactivateUser` (SCIM event'leri domain servisine akar).
- JWT'ye role/permission gömme (stale claim); permission'ı her istekte DB'den (kısa cache) çöz.
- Better Auth organization plugin'i authorization kaynağı yapılmasın.
- Agent/service identity: auth sağlayıcısına bağlı olmayan kendi tablo + kısa ömürlü token.

### 3.3 Object storage

| Seçenek | Lisans | Durum / eksik | Uygunluk |
|---|---|---|---|
| MinIO community | **AGPL-3.0** | README: **"THIS REPOSITORY IS NO LONGER MAINTAINED"**; yönlendirme AIStor Free (proprietary "free license") / Enterprise | **Kullanma** |
| SeaweedFS | Apache-2.0 | Aktif | On-prem aday |
| RustFS | Apache-2.0 | 1.x (1.1.0 tag); versioning, object lock iddiası; genç proje | On-prem aday (olgunluk PoC) |
| Garage | **AGPL-3.0** | versioning yok, object lock yok, bucket policy/ACL yok, SSE yalnız SSE-C | Önerilmez |
| Cloudflare R2 | SaaS | EU jurisdiction var, **Türkiye yok**; Standard $0.0185/GB-ay (2027-01-01'den; önceki $0.015), egress ücretsiz | Cloud varsayılanı |

Kaynaklar: https://github.com/minio/minio , https://github.com/seaweedfs/seaweedfs , https://github.com/rustfs/rustfs , https://git.deuxfleurs.fr/Deuxfleurs/garage (LICENSE) , https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/ , https://developers.cloudflare.com/r2/pricing/ , https://developers.cloudflare.com/r2/reference/data-location/ [VERIFIED]

AGPL notu: değiştirilmemiş ayrı bir sunucuyla network üzerinden konuşmak ile onu **on-prem paketinizin içinde dağıtmak** farklı yükümlülükler doğurur; hukuk görüşü alınmalı [UNVERIFIED].

**`ObjectStorage` port'u [ÖNERİ]:** `put / get / head / delete / listByPrefix / presignGet / presignPut / multipart`. Versioning, object lock, bucket policy, lifecycle gibi özelliklere core bağımlı olmasın (capability flag). Authorization storage'da değil uygulamada; object key `tenants/{tenantId}/{module}/{objectId}` server tarafından üretilir; kullanıcıya ham URL yerine app route veya çok kısa TTL presigned URL. Adapter'lar: R2/S3, self-hosted S3, (küçük kurulum için) filesystem; hepsi aynı contract test'inden geçer.

---

## 4. Authorization modelleri

### 4.1 Karşılaştırma

| Model | Güçlü | Zayıf | Bu ürüne uyum |
|---|---|---|---|
| RBAC | UI basit, anlaşılır | "Kendi kayıtları / departmanı" ifade edemez; role explosion | Temel katman |
| ABAC | Koşullu kurallar (tutar limiti, durum) | UI karmaşık, debug zor | Az sayıda, kodda tanımlı condition |
| ReBAC | Paylaşım, hiyerarşi, external collaborator | Ayrı veri senkronu, list filtering zor | İleride (record-level sharing) |
| Capability (scoped token/grant) | Agent delegation için doğal | İptal ve yönetim | Agent oturumları için |
| **Hybrid (öneri)** | RBAC + data scope + condition + delegation intersection | Kendi motorumuz; disiplin ister | **Day one** |

### 4.2 Araçlar

| Araç | Sürüm / lisans | Tür | List filtering | Not |
|---|---|---|---|---|
| OpenFGA | v1.23.1, Apache-2.0, CNCF **Incubating** (2025-10-28) | ReBAC servis (Postgres/MySQL/SQLite datastore) | ListObjects: deadline 3 s, max 1000 sonuç (varsayılan) | §4.3 |
| SpiceDB | v1.58.0, Apache-2.0 | ReBAC servis (Zanzibar) | LookupResources; ZedToken ile consistency | OpenFGA'ya en güçlü alternatif |
| Cerbos | v0.58.0, Apache-2.0 | Stateless PDP (ABAC/policy) | **PlanResources** → AST; Prisma/Drizzle/SQLAlchemy adapter'ları | Veri senkronu yok; 1.0 öncesi sürüm |
| OPA | v1.23.x, Apache-2.0 | Genel policy engine (Rego) | Data filtering / partial evaluation → SQL | Rego öğrenme maliyeti |
| Oso | OSS library **arşivlendi / bakımsız**; Oso Cloud $0 (3 user), $15/user/ay, on-prem yalnız Enterprise | SaaS | — | Önerilmez |
| CASL | @casl/ability 7.1.4, @casl/prisma 2.2.1, MIT | In-process TS | Prisma where üretimi | Day one için kullanılabilir; ORM'e bağlı |

Kaynaklar: https://github.com/openfga/openfga (LICENSE, pkg/server/config/config.go, CHANGELOG) , https://www.cncf.io/projects/openfga/ , https://github.com/authzed/spicedb , https://github.com/cerbos/cerbos , https://docs.cerbos.dev/cerbos/latest/api/index.html , https://github.com/open-policy-agent/opa/tree/main/docs/docs/filtering , https://github.com/osohq/oso (README "Archived") , https://www.osohq.com/pricing , https://registry.npmjs.org/@casl/ability [VERIFIED]

### 4.3 OpenFGA değerlendirmesi

- **Operasyonel ayak izi:** ayrı server + kalıcı datastore; default memory engine production'a uygun değil; TLS, OIDC/preshared key, replica lag yönetimi. https://openfga.dev/docs/getting-started/setup-openfga/configure-openfga [VERIFIED]. Ayrıca her membership/kayıt değişikliğini tuple olarak senkronlamak gerekir (dual-write → outbox) [ÖNERİ].
- **Modelling:** type/relation tabanlı DSL; conditions ve contextual tuples var https://openfga.dev/docs/modeling/conditions [VERIFIED: sayfa erişilebilir; içerik ayrıntılı okunmadı].
- **Consistency:** varsayılan `MINIMIZE_LATENCY`; cache açıksa yeni yazılan/iptal edilen tuple hemen görünmeyebilir; `HIGHER_CONSISTENCY` pahalı; cache varsayılan kapalı; **Zookie/consistency token henüz yok**. https://openfga.dev/docs/interacting/consistency [VERIFIED]
- **Latency:** bağımsız benchmark yapılmadı/doğrulanmadı [UNVERIFIED].
- **Tablo filtreleme problemi:** resmi doküman üç yol veriyor: (1) DB'de ara, sonra batch-check; (2) `/changes`'tan local index; (3) ListObjects ile ID listesi — yaklaşık **1.000** erişilebilir objenin üstünde "impractical". https://openfga.dev/docs/interacting/search-with-permissions [VERIFIED] → ERP tablolarında (server-side sort/filter/pagination, aggregate, rapor) bu ciddi bir maliyet.

**Verdict: DEFER.** (Model tasarlanırken `subject–relation–object` düşüncesi mimari referans olarak kullanılabilir.) Yeniden değerlendirme tetikleyicileri [ÖNERİ]: kayıt bazında ad-hoc paylaşım ana ürün özelliği olursa; external collaborator'lar çok sayıda tekil objeye erişecekse; çok seviyeli organization/iş ortağı grafı SQL ile bakılamaz hale gelirse; birden çok bağımsız servis aynı authz'ye ihtiyaç duyarsa.

### 4.4 Ayrı authz servisi ilk gün gerekli mi?

**Hayır** [ÖNERİ]. Tek TypeScript monolith + tek Postgres var; yetki verisi iş verisiyle aynı DB'de (tek transaction, anında revocation, SQL ile filtreleme). Ayrı servis on-prem'e bir bileşen daha ve senkron hatası riski ekler.

### 4.5 Önerilen en basit yeterli model [ÖNERİ]

```
permission  = module.resource.action          (crm.deal.read, fin.invoice.approve) — kodda registry
role        = {grant}                          sistem rolleri + tenant'ın custom rolleri
grant       = (permission, scope, condition?)
scope       = own | team | department (alt birimler dahil) | organization
condition   = kodda tanımlı, parametreli küçük katalog (amount_lte, status_in)
membership  = (user, organization, role[], department, teams)
```

- UI: rol × modül matrisi (None / View / Edit) + scope dropdown. "View/Edit" preset'leri permission setine açılır; ince action'lar "gelişmiş" altında.
- Başta yalnız allow (additive union); deny kuralı yok.
- External collaborator: ayrı membership tipi + açık kayıt paylaşımı tablosu `resource_share(tenant_id, subject, resource_type, resource_id, relation)` — ReBAC'a köprü.

**Agent / service identity:**
- Delegated (kullanıcı adına): `effective = perms(user) ∩ perms(agent)` ve her permission'da scope/condition'ların **daha dar** olanı. Uygulama: iki ayrı `can()` ve iki ayrı query filter AND'lenir (scope'ları birleştirip tek hesaplamaktan daha güvenli).
- Autonomous: yalnız agent'a açıkça atanmış grant'lar; sorumlu insan sahibi; asla wildcard.
- Token: kısa ömürlü, `tenant_id + actor(agent) + subject(user) + session_id`; her tool call'da yetki yeniden hesaplanır (job başlangıcında snapshot alınmaz).
- Standart referans: RFC 8693 `act` claim https://www.rfc-editor.org/rfc/rfc8693 [UNVERIFIED: metin bugün okunmadı]. Agent delegation IETF draft'ları henüz taslak https://datatracker.ietf.org/doc/draft-oauth-ai-agents-on-behalf-of-user/ [UNVERIFIED].
- Audit: her eylemde hem actor hem on-behalf-of.

**Enforcement katmanları:**

| Katman | Sorumluluk |
|---|---|
| API guard | authentication, tenant çözümü, kaba permission (route manifest'te zorunlu `permission`; yoksa boot/CI fail) |
| Domain service | kayıt seviyesi karar `authorize(principal, action, resource)` — HTTP, job ve **AI tool** aynı servisten geçer |
| Repository | `scopeFilter(principal, permission)` → WHERE; list, export, aggregate, search, vector aynı fonksiyon |
| RLS | yalnız tenant boundary (+ çok hassas birkaç tabloda ek restrictive policy); own/department mantığını RLS'e taşımayın |

Frontend gizleme yalnız UX'tir. `can()` imzasını `check(subject, action, object)` biçiminde tutun ve karar nedeni (`explain`) döndürün.

**ReBAC'a geçiş yolu:** (1) tek `AuthorizationService` port'u; (2) membership/share verisini tuple-benzeri normalize tut; (3) ihtiyaç doğunca OpenFGA/SpiceDB'ye outbox ile dual-write; (4) shadow mode'da kararları karşılaştır; (5) yalnız paylaşım gerektiren resource tiplerini taşı; kaba scope filtreleri SQL'de kalsın.

---

## 5. Multi-tenant izolasyon ve iki dağıtım modeli

### 5.1 Modeller

| Kriter | Pool: shared schema + tenant_id + RLS | Bridge: schema-per-tenant | Silo: DB veya stack-per-tenant |
|---|---|---|---|
| İzolasyon | Mantıksal (kod + RLS) | Orta | En güçlü |
| Maliyet/tenant | En düşük | Düşük-orta | En yüksek |
| Self-service onboarding | Anında (INSERT) | DDL gerekir | Provisioning otomasyonu |
| Migration | 1 kez | N şema; katalog şişmesi, drift | N DB/stack; orchestration şart |
| Noisy neighbour | Var | Var | Yok (stack) / kısmi (DB) |
| Tenant restore | **Zor** (selective) | Orta | Kolay (PITR) |
| Export/delete | Sorgu bazlı, kod ister | `pg_dump -n` / DROP SCHEMA | Dump / DROP DATABASE |
| Per-tenant key | Uygulama seviyesi | Uygulama seviyesi | Disk/instance seviyesi mümkün |
| Pooling | Tek pool | search_path tuzağı (transaction mode) | Tenant başına pool |

Silo/bridge/pool tanımları ve pool'da RLS zorunluluğu: https://docs.aws.amazon.com/prescriptive-guidance/latest/saas-multitenant-managed-postgresql/partitioning-models.html [UNVERIFIED: arama özeti; doğrudan fetch 404]. Tablo değerlendirmeleri [ÖNERİ].

### 5.2 Öneri [ÖNERİ]

- **Tek şema, her yerde `tenant_id NOT NULL` + FORCE RLS.** Dedicated cloud veya on-prem = aynı image, aynı migration'lar, **tek tenant satırı**. RLS tek tenant'ta da açık kalır (kod yolu ayrışmasın, test edilmemiş mod doğmasın).
- Deployment farkları yalnız config/adapter: signup açık/kapalı, IdP, storage, AI provider, billing/licence, telemetry.
- Ek olarak `tenant → database` routing katmanını (bugün tek hedef) ince bir soyutlama olarak bırakın; büyük/regüle müşteri sonradan ayrı DB'ye alınabilsin.
- Alternatifler neden değil: schema-per-tenant iki modelde de migration ve tooling karmaşası; DB-per-tenant SaaS self-service'te erken maliyet; müşteri başına fork **asla**.
- UUID'ler global benzersiz (UUIDv7) olsun; tenant taşıma (pool↔silo) mümkün kalır.

### 5.3 Ölçekte operasyon

- **Migration:** expand/contract; uzun lock'tan kaçın; backfill job'ları tenant-batch'li. On-prem müşteriler farklı sürümde kalacağı için desteklenen upgrade atlama aralığı tanımlanmalı ve CI'da test edilmeli. Data migration'lar RLS'e takılmasın: owner rolü `FORCE` altında policy'ye tabidir → ayrı migration stratejisi (BYPASSRLS'li migration rolü veya migrator için policy).
- **Noisy neighbour:** runtime role `statement_timeout`/`idle_in_transaction_session_timeout`; tenant başına rate limit, job concurrency, AI token bütçesi, max export boyutu; ağır rapor için replica.
- **Export/delete/restore:** tablo registry'sinden (FK sırasıyla) otomatik `exportTenant`/`purgeTenant`; yeni tablo registry'ye eklenmezse CI fail. Pool'da tek tenant restore = PITR'ı yan instance'a aç → o tenant'ı seçerek geri yükle (prosedür tatbikatla kanıtlanmalı). Silme backup'larda retention süresince kalır; bunu sözleşmede yaz.
- **Encryption:** Postgres'in dokümante seçenekleri disk/filesystem seviyesi (veri mount'luyken koruma sağlamaz) ve kolon seviyesi (pgcrypto). https://www.postgresql.org/docs/current/encryption-options.html [VERIFIED]. Per-tenant key: yalnız hassas alanlar ve **integration credential'ları** için envelope encryption (tenant DEK, KMS/master key ile sarılı); tenant silmede crypto-shredding. Tüm satırları per-tenant şifrelemek arama/index'i bozar — yapmayın. Supabase Vault hosted/pg tarafında secret saklama seçeneği SB/.../database/vault.mdx [VERIFIED] ama taşınabilirlik için port arkasında tutun.

### 5.4 DB dışı izolasyon gereksinimleri [ÖNERİ; OWASP cache/storage/job/log maddeleri VERIFIED]

Kaynak: https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html

| Alan | Gereksinim |
|---|---|
| Object storage | Server-üretimli tenant prefix; prefix tek başına boundary değil → her işlemde DB'den ownership kontrolü; kısa TTL presigned URL; silmede tam prefix (trailing slash) |
| Vector embeddings | `tenant_id` + RLS **ve** kaynak kaydın permission scope'u retrieval anında filtrelenir; izin değişimi/silme embedding'e yansır; paylaşılan ANN index recall etkisi → partition PoC |
| Cache | Key = `tenant:user-scope:permission-version:...`; önce authorize sonra oku; prompt/semantic cache tenant'lar arası paylaşılmaz |
| Background jobs | Zarf: tenant_id + actor; consumer context'i yeniden kurar ve **yetkiyi yeniden kontrol eder**; payload'a güvenilmez |
| Agent sessions / memory | (tenant, agent, user) anahtarlı; kullanıcılar arası memory paylaşımı açık tasarım kararı; tool sonuçları başka oturuma taşınmaz; LLM tenant_id parametresi **alamaz** |
| Logs / traces / LLM observability | Tenant + actor etiketi; PII/secret redaction; prompt içeriği için retention ve tenant-scoped erişim |
| Search index | Aynı `scopeFilter`; external engine gelirse tenant filtreli token/index |
| Integration credentials | Tenant DEK ile şifreli; agent'a secret verilmez, tool server tarafında kullanır; webhook'ta tenant endpoint/imzadan türetilir |
| Reports / exports / BI | İsteyen principal'ın scope'uyla üretilir; dosya sahibine bağlı; aggregate'ler scope dışı sızdırmaz |
| Realtime | Channel adında tenant; authz server'da; revocation'da disconnect |
| Email/notification | Alıcı yetkisi gönderim anında kontrol edilir |

---

## 6. Otomatik cross-tenant leak test stratejisi

### Araçlar ve referanslar

- **pgTAP** 1.3.4 yayımlanmış (2025-10-04), 1.3.5 henüz release edilmemiş. https://github.com/theory/pgtap (Changes) [VERIFIED]
- Supabase'in RLS test rehberi (pgTAP; policy'yi `using (true)` ile kasıtlı bozup testin kırmızı olduğunu gösterme önerisi). SB/apps/docs/content/guides/database/postgres/testing-row-level-security.mdx [VERIFIED]
- **splinter** (Postgres lint SQL'leri, PostgreSQL License): `0007 policy_exists_rls_disabled`, `0008 rls_enabled_no_policy`, `0010 security_definer_view`, `0011 function_search_path_mutable`, `0013 rls_disabled_in_public`, `0024 rls_policy_always_true` vb. https://github.com/supabase/splinter [VERIFIED] — `public` şeması ve Supabase rollerine göre yazılmış; uyarlama gerekir.
- OWASP test maddeleri (katalog karşılaştırması, rol attribute assertion'ı, reused connection ile iki tenant, gerçek pooling mode). [VERIFIED, yukarıdaki URL]

### Katmanlar [ÖNERİ]

1. **Katalog kapısı (her PR, gerçek migration'lanmış DB):** `pg_class/pg_attribute/pg_policy/pg_roles` sorgusu. Açık allowlist dışındaki her tablo: `tenant_id NOT NULL`, `relrowsecurity`, `relforcerowsecurity`, en az bir policy, her komut için `USING`/`WITH CHECK`, `tenant_id` ile başlayan index, FK'ler composite; view'lar `security_invoker`; `SECURITY DEFINER` allowlist; runtime role superuser/bypassrls/owner değil.
2. **Policy davranış testleri (pgTAP veya TS):** tablo listesi katalogdan üretilir. Her tablo için A context'iyle B satırına SELECT=0, UPDATE/DELETE=0 satır, INSERT tenant_id=B reddedilir, UPDATE ile tenant_id değiştirme reddedilir, context yokken 0 satır; **ve** A kendi satırını görür (pozitif kontrol — yoksa boş tabloda test yalancı yeşil olur).
3. **API testleri (auto-generated):** route manifest'ten her route için iki-tenant fixture; A token'ı + B'nin id'leri (path, query, body, nested relation, bulk, export) → 404/403 ve response'ta B verisi yok; DB'de B değişmemiş. Manifest'te fixture'ı olmayan route CI'ı kırar.
4. **AI tool testleri:** tool registry'den aynı matris; `user ∩ agent` tablosu (user var/agent yok, agent var/user yok); prompt-injection ile başka tenant id'si verdirme. LLM'i mock'layıp tool'u doğrudan forged argümanla çağırın (deterministik).
5. **Property/fuzz:** `fast-check` ile rastgele permission/scope setleri: `filter(list) == {x | can(x)}` eşdeğerliği; delegation sonucu her zaman iki tarafın alt kümesi; rastgele/forged ID, header, JWT claim. (fast-check sürümü kontrol edilmedi [UNVERIFIED].)
6. **Canary:** B tenant'ında benzersiz marker string'ler (kayıt, dosya, embedding, cache). A'nın tüm response, export, rapor, AI cevabı, log ve trace'lerinde grep. Production'da sentetik canary tenant + periyodik probe.
7. **Storage/vector/cache/job:** path traversal, başka tenant object key'i, süresi dolmuş presigned URL, cache key çakışması, forged job payload, reused pooled connection (transaction mode pooler **CI'da da** kullanılmalı), exception sonrası context temizliği.
8. **Kapının kendisini test et:** mutation — bir tabloda RLS'i kapat / policy'yi `true` yap; suite kırmızı olmalı.

İki izolasyon hattını ayrı test edin: RLS kapalıyken app filtreleri, app filtresi olmadan RLS. Aksi halde biri diğerinin hatasını gizler.

---

## 7. Açık noktalar / PoC listesi

1. PoC: RLS + seçilecek ORM + transaction-mode pooler; EXPLAIN ile LEAKPROOF/index etkisi; connection reuse testi.
2. PoC: Better Auth SSO+SCIM+on-prem; advisory geçmişi; Keycloak ile karşılaştırma.
3. PoC: SeaweedFS vs RustFS (backup/restore, upgrade, presign, multipart).
4. Hukuk: KVKK yurt dışı aktarım (Supabase/R2/AI provider), AGPL dağıtımı.
5. Müşteri doğrulaması: Türkiye private müşterileri veri yurt içinde mi istiyor? AD/LDAP gerekli mi?
6. Doğrulanmayanlar: OpenFGA latency; Supabase image extension lisans envanteri; AWS tenancy guidance sayfa metni; Zitadel özellikleri; Better Auth satın alma ayrıntıları; SET LOCAL'ın pooler davranışı (testle).
