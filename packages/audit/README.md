# @aibos/audit

Değiştirilemez iz. İki tablo, ikisi de append-only:

| Tablo | İçerik | Kim yazar | Kim okur |
|---|---|---|---|
| `app.audit_event` | tenant'ın olayları (RLS, `tenant_id`) | `app_runtime` (`recordAudit`, `recordDenied`) | `app_runtime`, yalnız kendi tenant'ı |
| `app.platform_audit_event` | tenant'sız olaylar: giriş, çıkış, oturum iptali, kullanıcı kapatma, tenant açma | `app_auth` (`recordPlatformAudit`), yalnız `INSERT` | hiçbir uygulama rolü; `FORCE` RLS yüzünden M1'de yalnız superuser |

## Kullanım

- `recordAudit(tx, ctx, entry)` **değişikliğin kendi transaction'ında** çağrılır ve `await` edilir. Tenant, aktör, adına hareket edilen kişi ve istek kimliği `ctx`'ten gelir; `entry`'de bu alanlar yoktur ve verilirse reddedilir. Yazılamazsa (geçersiz girdi dahil) transaction düşer: çağıran hatayı yutsa da hiçbir şey commit edilmez.
- `recordDenied(db, ctx, entry, failed)` kendi transaction'ını açar, hiçbir zaman reddetmez; açık bir transaction içinden çağrılmaz.
- `diffFields(before, after, spec)`: `spec` **her** alanı `normal`, `sensitive` (yalnız "değişti") veya `secret` (hiç yok) olarak sınıflandırır; sınıflandırılmamış alan hatadır. 500 karakterden uzun değer uzunluk ve SHA-256 olur.
- **İçerik (prompt, yanıt, belge, not) audit değeri olmaz;** `contentRefs` ile kimliği yazılır. `reason` serbest metin değil, koddur.
- Sınırlar: en çok 100 alan değişikliği, 100 referans, ikisi birlikte 64 KiB; aşılırsa `AuditEntryError` (`too-large`), kesme yoktur.
- `client_ip_prefix` yalnız ağdır (IPv4 /24, IPv6 /48); tam adres sütuna sığmaz (check). Bilinmeyen e-postayla başarısız girişte adres hiçbir biçimde saklanmaz.

## Append-only neyi durdurur, neyi durdurmaz

`app_runtime` ve `app_auth`'un `UPDATE`, `DELETE`, `TRUNCATE` yetkisi yoktur. Arkasında her rol için trigger durur (`app.refuse_audit_change`): satıra ulaşan `UPDATE`/`DELETE` ve her `TRUNCATE` hata verir. `FORCE` RLS altında `app_owner` hiçbir satıra ulaşamaz (0 satır değişir).

**Durdurmadıkları:**

- Tablonun sahibi (`app_owner`, yani migration'lar) trigger'ı silebilir veya devre dışı bırakabilir, sonra satırı değiştirebilir.
- Superuser trigger'ları devre dışı bırakabilir (`session_replication_role = replica` dahil).
- `app_runtime` kendi tenant'ında **yeni** satır ekleyebilir: transaction içinde kod yazan biri uydurma bir olay (ör. başka bir aktör veya geçmiş bir `occurred_at`) ekleyebilir. `recordAudit` bunları bağlamdan ve veritabanı saatinden alır; veritabanı bunu zorlamaz.
- Hash zinciri yoktur (DOMAIN_MODEL §8): silinen satır sonradan **tespit edilemez**.
