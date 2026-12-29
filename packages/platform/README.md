# @aibos/platform

Tenant kökü (`app.tenant`): `provisionTenant`, `getCurrentTenant`. Modül hakkı ve durumu (`app.entitlement`, `app.module_state`, `app.module`): `setEntitlement`, `enableModule`, `disableModule`, `usableModules`; kuralları [izin kataloğu](../../docs/security/PERMISSION_CATALOGUE.md) belgesinde.

🔴 **Hak (entitlement) henüz bir sınır değildir.** `app_runtime` kendi tenant'ının `app.entitlement` satırını ekleyip değiştirebilir: uygulamadaki bir hata, bir modülü lisanslamış gibi gösterebilir. **Kabul kriteri (ilk isteğe bağlı modülden önce, en geç A2-03'te):** `app_runtime`'dan `app.entitlement` üzerindeki `INSERT` ve `UPDATE` alınır ve yazma operatörün yoluna verilir; `module_state` uygulamada kalabilir.

- **`provisionTenant(db, audit, input)` üç kayıt yazar, iki kapıdan:** platform audit'e `requested` (pre-login kapısı), sonra tenant ve **aynı transaction'da** tenant'ın kendi `audit_event` kaydı (`tenant.provision`), sonra platform audit'e `succeeded` veya `failed`. İç içe açılmaz; `audit` portunu composition root verir (`recordPlatformAudit` + `withAuthTx`). Üç kayıt aynı `request_id`'yi taşır.
  - `requested` yazılamazsa tenant yaratılmaz.
  - **Sonucu olmayan `requested`:** süreç arada çöktü, bağlantı COMMIT sırasında koptu veya sonuç kaydı yazılamadı (`audit.lost` çağrılır). Tenant'ın var olup olmadığını aynı `request_id`'li `app.audit_event` kaydı söyler: varsa yaratılmıştır, yoksa yaratılmamıştır.
  - `failed` yalnız hiçbir şeyin commit edilmediği bilindiğinde yazılır.
- `app_runtime` bir tenant'ta yalnız `name`, `locale`, `version`, `updated_at` sütunlarını değiştirebilir. `slug` veya `base_currency` değiştiren bir servis gerekirse sütun, migration'a ve sızıntı kapısının izin listesine o zaman eklenir.
- **Askıya alma ve yeniden açma için ayrı bir platform yolu gerekir; henüz yoktur.** Tenant kendi durumunu değiştiremez.
- Tenant açıcısı (`withTenantTx`) askıya alınmış tenant'ı da açar: oturum katmanı durumu **her istekte** denetlemelidir.
