# @aibos/platform

Tenant kökü (`app.tenant`): `provisionTenant`, `getCurrentTenant`. Modül hakkı ve durumu (`app.entitlement`, `app.module_state`, `app.module`): `setEntitlement` (operatörün, [aşağıda](#hakkı-yalnız-operatör-yazar)), `enableModule`, `disableModule`, `usableModules`; kuralları [izin kataloğu](../../docs/security/PERMISSION_CATALOGUE.md) belgesinde.

## Hakkı yalnız operatör yazar

Uygulama kendine lisans veremez: `app_runtime` `app.entitlement`'ı yalnız okur; `app.module_state` (tenant'ın kendi modülünü açıp kapatması) yazılabilir kalır. Hakkı deployment'ın operatörü, aynı imajın bir moduyla yazar:

```sh
DB_HOST=… DB_PORT=… DB_NAME=… DB_OWNER_PASSWORD_FILE=… node apps/server/src/main.ts set-entitlement \
  --tenant <uuid> --module <anahtar> --valid-to <zaman|none> --limits '{"seats":5}' \
  --expected-version <sürüm|none> [--valid-from <zaman>] [--apply]
```

- **`--apply` yoksa kuru koşumdur:** her şeyi yapar (denetimler, yazma, audit), önceki ve sonraki hâli gösterir ve geri alır.
- `--expected-version` önceki hâlin sürümüdür, satır yoksa `none`; uymazsa `VERSION_CONFLICT` ve komut o anki hâli yazar (`current:` — dönem, sınırlar ve sürüm, ya da `none`). Bir seçenek iki kez verilemez; `--limits`, boşluklar dışında okunduğu gibi geri yazılamıyorsa reddedilir (yinelenen anahtar; `1.0`, `1e1`, `-0` gibi başka biçimde yazılmış ya da yuvarlanacak sayı), `__proto__` anahtarı da; milisaniyeden ince zaman da reddedilir. Zamanlar `Z` veya ofsetle yazılır. `--valid-from` verilmezse ilk hakta şimdi, değişiklikte kayıtlı başlangıç. Satır silinmez: hak `--valid-to` ile bitirilir.
- Çıkış: 0 tamam, 1 reddedildi veya yazılamadı, 2 eksik ya da yanlış seçenek.
- Yazma ve audit kaydı (`platform.entitlement.set`, `actor_id = system:operator`) **tek transaction'dadır**. Kaydın aktörü komutu çalıştıran kişiyi söylemez: komut da kişi kaydetmez ve günlüğe yazmaz. **Bunu deployment'ın kendi günlüğünün tutması gerekir**; bugün bunu yapan bir şey yoktur. Uygulama `system:operator` adıyla transaction açabilir, ama o adla olay ekleyemez (`app.audit_event`, `operator_name_reserved`; ayrılan yalnız bu tam dizgedir).
- Komut `app_owner` olarak, migration'larla aynı sırla ve aynı kilitle koşar (`withOperatorTransaction`); yeni bir veritabanı rolü ve `SECURITY DEFINER` fonksiyonu yoktur. `FORCE` row-level security sahibi de tutar: `operator_*` policy'leri yalnız transaction'ın **tek** tenant'ını ve yalnız aktörü `system:operator` olan transaction'da açar; migration'lar ve sahibin diğer işleri satır görmemeye devam eder.
- **Sınır:** bu, uygulama rollerine karşı bir sınırdır. `app_owner` sırrını tutan biri şemayı zaten değiştirebilir.

**Yükseltme sırası:** olağan deploy (migrate, sync-catalogue, başlat). Önceki sürümün süreçleri migration'dan sonra çalışmaya devam edebilir: kaybettikleri tek şey hiçbir kodun çağırmadığı hak yazımıdır; yeni policy'ler rol denetimini ilgilendirmez. Kod geri alınırken eski `api`, `worker` ve `sync-catalogue` yeni şemayla başlar, ama eski imajın `migrate`'i `Applied migration is missing` ile durur: geri dönüşte `migrate` adımı atlanır. Yükseltmeden önce uygulamanın yazdığı hak satırları, operatör kaydı olmadan geçerli kalır: bugün çalışan bir ortam yoktur; verisi olan bir veritabanı yükseltilirken `app.entitlement` bir kez elle denetlenir.

- **`provisionTenant(db, audit, input)` üç kayıt yazar, iki kapıdan:** platform audit'e `requested` (pre-login kapısı), sonra tenant ve **aynı transaction'da** tenant'ın kendi `audit_event` kaydı (`tenant.provision`), sonra platform audit'e `succeeded` veya `failed`. İç içe açılmaz; `audit` portunu composition root verir (`recordPlatformAudit` + `withAuthTx`). Üç kayıt aynı `request_id`'yi taşır.
  - `requested` yazılamazsa tenant yaratılmaz.
  - **Sonucu olmayan `requested`:** süreç arada çöktü, bağlantı COMMIT sırasında koptu veya sonuç kaydı yazılamadı (`audit.lost` çağrılır). Tenant'ın var olup olmadığını aynı `request_id`'li `app.audit_event` kaydı söyler: varsa yaratılmıştır, yoksa yaratılmamıştır.
  - `failed` yalnız hiçbir şeyin commit edilmediği bilindiğinde yazılır.
- `app_runtime` bir tenant'ta yalnız `name`, `locale`, `version`, `updated_at` sütunlarını değiştirebilir. `slug` veya `base_currency` değiştiren bir servis gerekirse sütun, migration'a ve sızıntı kapısının izin listesine o zaman eklenir.
- **Askıya alma ve yeniden açma için ayrı bir platform yolu gerekir; henüz yoktur.** Tenant kendi durumunu değiştiremez.
- Tenant açıcısı (`withTenantTx`) askıya alınmış tenant'ı da açar: oturum katmanı durumu **her istekte** denetlemelidir.
