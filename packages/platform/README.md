# @aibos/platform

Tenant kökü (`app.tenant`): `provisionTenant`, `getCurrentTenant`.

- `app_runtime` bir tenant'ta yalnız `name`, `locale`, `version`, `updated_at` sütunlarını değiştirebilir. `slug` veya `base_currency` değiştiren bir servis gerekirse sütun, migration'a ve sızıntı kapısının izin listesine o zaman eklenir.
- **Askıya alma ve yeniden açma için ayrı bir platform yolu gerekir; henüz yoktur.** Tenant kendi durumunu değiştiremez.
- Tenant açıcısı (`withTenantTx`) askıya alınmış tenant'ı da açar: oturum katmanı durumu **her istekte** denetlemelidir.
