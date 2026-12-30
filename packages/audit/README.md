# @aibos/audit

Değiştirilemez iz. İki tablo, ikisi de append-only:

| Tablo | İçerik | Kim yazar | Kim okur |
|---|---|---|---|
| `app.audit_event` | tenant'ın olayları (RLS, `tenant_id`) | `app_runtime` (`recordAudit`, `recordDenied`); operatörün komutu `app_owner` olarak (`recordOperatorAudit`), yalnız `INSERT` | `app_runtime`, yalnız kendi tenant'ı |
| `app.platform_audit_event` | tenant'sız olaylar: giriş, çıkış, oturum iptali, kullanıcı kapatma, tenant açma | `app_auth` (`recordPlatformAudit`), yalnız `INSERT` | hiçbir uygulama rolü; `FORCE` RLS yüzünden M1'de yalnız superuser |

## Kullanım

- `recordAudit(tx, ctx, entry)` **değişikliğin kendi transaction'ında** çağrılır ve `await` edilir. `ctx`, o transaction'ın açıldığı **nesnenin kendisi** olmalıdır (`isOpenedWith`): kopya, başka bir isteğin context'i ve kapanmış transaction `AuditEntryError` (`context`) ile reddedilir ve hiçbir şey commit edilmez. Tenant, aktör, adına hareket edilen kişi ve istek kimliği `ctx`'ten gelir; `entry`'de bu alanlar yoktur ve verilirse reddedilir. Yazılamazsa (geçersiz girdi dahil) transaction düşer: çağıran hatayı yutsa da hiçbir şey commit edilmez.
- `recordOperatorAudit(db, { tenantId, requestId }, entry)` yalnız operatörün transaction'ında (`withOperatorTransaction`) yazar. `actor_id = system:operator` yalnız operatörün adıdır: `operator_name_reserved` policy'si `app_runtime`'ın bu adla olay eklemesini reddeder.
- `recordDenied(db, ctx, entry, failed)` kendi transaction'ını açar, hiçbir zaman reddetmez; açık bir transaction içinden çağrılmaz.
- `diffFields(before, after, spec)`: `spec` **her** alanı `normal`, `sensitive` (yalnız "değişti") veya `secret` (hiç yok) olarak sınıflandırır; sınıflandırılmamış alan hatadır. `normal` alan yalnız skaler veya skaler listesi olabilir (nesne, içinde sır saklayabilir: `unsupported-value`). 500 karakterden uzun değer uzunluk ve SHA-256 olur.
- **İçerik (prompt, yanıt, belge, not) audit değeri olmaz;** `contentRefs` ile kimliği yazılır. `reason` küçük harfli bir kod veya izin adıdır (en çok 100 karakter; izin adının sınırı da budur), `field` bir alan yoludur (`name`, `lines.0.amount`), `idempotencyKey` bir kimliktir (harf, rakam, `_ : -`); serbest metin ve adres reddedilir.
- Sınırlar: her değer en çok 500 karakter (elle kurulan `fieldChanges` dahil), en çok 100 alan değişikliği, 100 referans, ikisi birlikte 64 KiB; aşılırsa `AuditEntryError` (`too-large`), kesme yoktur.
- `client_ip_prefix` yalnız ağdır (IPv4 /24, IPv6 /48; IPv4-mapped ve 6to4 adreslerde içindeki IPv4'ün /24'ü); tam adres sütuna sığmaz (check). Bilinmeyen e-postayla başarısız girişte adres hiçbir biçimde saklanmaz.

- **Platform olayları kapalı bir listedir** (`PLATFORM_EVENTS`, `REASON_CODES`): `auth.sign_in`, `auth.sign_out`, `auth.session_revoked`, `auth.active_tenant_changed`, `auth.requests_limited`, `user.created`, `user.credential_given`, `user.disabled`, `user.enabled`, `tenant.provisioned`. Giriş olaylarının sırası ve yazılamayınca ne olduğu: [`packages/identity`](../identity/README.md#audit-olayları-sıra-ve-yazılamazsa-ne-olur).

## Append-only neyi durdurur, neyi durdurmaz

`app_runtime` ve `app_auth`'un `UPDATE`, `DELETE`, `TRUNCATE` yetkisi yoktur. Arkasında her rol için trigger durur (`app.refuse_audit_change`): satıra ulaşan `UPDATE`/`DELETE` ve her `TRUNCATE` hata verir. `FORCE` RLS altında `app_owner` hiçbir satıra ulaşamaz (0 satır değişir).

**Veritabanının zorladığı / zorlamadığı:** `occurred_at` ve `actor_id` veritabanınındır: `app_runtime`'ın bu iki sütunda `INSERT` yetkisi yoktur; `actor_id`, gate'in açıcısının kurduğu `app.actor_id` değerini sütun varsayılanı olarak alır (boşsa satır reddedilir) ve bir check `actor_type` ile biçimini bağlar (`system` ⇔ `system:` ile başlar; diğerleri id). `actor_type`, `on_behalf_of` ve `request_id`'yi veritabanı **zorlamaz**; onları `recordAudit` context'ten yazar (yukarıdaki kontrol). Transaction içinde kendi `INSERT`'ünü yazan kod, açan aktörün id'siyle, uydurma bir `on_behalf_of` veya `request_id` ile satır ekleyebilir.

## Hangi id nerede

| Yer | İnsan | Ajan | Kendi işimiz |
|---|---|---|---|
| `audit_event.actor_id` | **membership id** | service identity id | `system:<ad>` |
| `audit_event.on_behalf_of` | boş | **user id** (adına hareket edilen) | boş |
| Günlük satırı `actorId` | **user id** | service identity id | `<ad>` |

Tenant içinde özne üyedir; kişiye membership üzerinden gidilir. Günlük ile audit'i birbirine **`request_id` / `requestId`** bağlar.

**Durdurmadıkları:**

- Tablonun sahibi (`app_owner`, yani migration'lar) trigger'ı silebilir veya devre dışı bırakabilir, sonra satırı değiştirebilir.
- Superuser trigger'ları devre dışı bırakabilir (`session_replication_role = replica` dahil).
- Hash zinciri yoktur (DOMAIN_MODEL §8): silinen satır sonradan **tespit edilemez**.

## Deployment: yalnız ileri

Bu migration'lar çalıştıktan sonra eski sürüme dönülmez: eski migration seti reddedilir (`Applied migration is missing`), ve giriş öncesi havuzu (`createAuthDb`) olan eski bir süreç rol denetiminde kalır (`open-policy`: açılışta ve periyodik denetimde, varsayılan olarak bir dakika içinde). Yalnız `app_runtime` havuzu olan eski bir süreç bu denetimden geçer. Sıra: eski süreçleri durdur, migration'ları uygula, yeni sürümü başlat. Sorun çıkarsa **ileri onarım**: yeni bir migration ve yeni bir sürüm; uygulanan migration geri alınmaz ve değiştirilmez.

## Açık owner kararları

Henüz hiçbiri kurulmadı: audit saklama süresi (O-15); audit kaydı olan bir tenant'ın silinmesi (foreign key bugün engeller); `field_changes` içindeki kişisel verinin silinmesi/anonimleştirilmesi (kayıtlar değiştirilemez).
