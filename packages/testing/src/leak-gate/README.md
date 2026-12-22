# Katalog sızıntı kapısı (T1)

`pnpm test:leak` (önce `pnpm db:up`): bütün gerçek migration'lar geçici bir veritabanına uygulanır ve **son durum** `pg_catalog`'dan yargılanır. Allowlist dışındaki her tablo tenant izolasyonunu kanıtlamak zorundadır. Kapının anlamadığı şey ihlaldir. Satır davranışı testleri (T2, T7, T8) bu kapıda değildir (H-10).

## Tenant tablosu sözleşmesi

Her tenant tablosu (partition'lar dahil) bu şekli kopyalar:

```sql
CREATE TABLE app.example (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- sütunlar
  PRIMARY KEY (tenant_id, id)
);
ALTER TABLE app.example ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.example FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.example FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
```

`nullif` zorunludur: transaction bittikten sonra, yeniden kullanılan bağlantıda özel ayar `NULL` yerine boş string dönebilir. Tenant tabloları arasındaki FK `(tenant_id, …)` ile `(tenant_id, …)`'yi eşler.

## Kurallar

| Kural | İhlal |
|---|---|
| `tenant-column` | `tenant_id` yok, `uuid` değil, `NOT NULL` değil veya doğrulanmamış |
| `rls-enabled`, `rls-forced` | RLS açık veya zorlanmış değil |
| `policy-exact` | tam olarak bir policy yok: permissive, `FOR ALL`, yalnız `app_runtime`, iki ifade de yukarıdaki metin. İkinci her policy (restrictive dahil) ihlaldir |
| `tenant-index` | `tenant_id` ile başlayan geçerli, kısmi olmayan index yok |
| `composite-fk` | `tenant_id`'yi eşlemeyen veya `NOT ENFORCED` FK (hedefi global tablo değilse) |
| `tenant-unique` | anahtarında `tenant_id` olmayan unique index, primary key veya exclusion |
| `view-invoker` | `security_invoker` olmayan view; her materialized view ve foreign table |
| `definer-function` | `SECURITY DEFINER`; izinliyse `search_path` sabit olmalı (`''` ya da yalnız `pg_catalog`, `app` ve sonda `pg_temp`) |
| `table-trigger`, `table-rule` | tablo veya view üzerinde trigger ya da rule |
| `owner` | şema, tablo, view, sequence veya fonksiyonun sahibi `app_owner` değil |
| `runtime-grants` | uygulama rollerinde (`app_runtime`, `app_auth`) `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN`, sequence `SELECT`/`UPDATE`, grant option, `migrations` üzerinde yetki, herhangi bir şemada `CREATE`, veritabanında `CREATE`/`TEMPORARY`; `PUBLIC`'e verilen her yetki |
| `auth-grants` | `app_auth`'un herhangi bir şema, tablo, sütun, sequence veya fonksiyon yetkisi |
| `default-privileges` | varsayılan yetkiler beklenen kümeden farklı |
| `runtime-role` | `assertRuntimeRole` iki uygulama rolünden birinde geçmiyor; `app_owner` superuser veya `BYPASSRLS` |
| `extension`, `extension-function` | izinsiz extension; uygulama rolünün çalıştırabildiği extension fonksiyonu |
| `language` | `internal`, `c`, `sql`, `plpgsql` dışında dil |
| `unknown-schema` | `app` ve allowlist dışında şema; `public` içinde herhangi bir nesne |
| `unknown-relation` | tanınmayan relation türü; klasik tablo kalıtımı (`INHERITS`) |
| `empty-catalog`, `min-tenant-tables` | `app` şeması yok; tenant tablosu sayısı `MIN_TENANT_TABLES`'ın altında |
| `stale-allowlist` | hiçbir şeyi karşılamayan, gerekçesiz veya kural dışı girdi |

## Allowlist (`allowlist.ts`)

Girdi: `{ object, exempts, reason, replacement? }`. **Tek bir nesneyi yalnız yazılan kurallardan** muaf tutar; joker yoktur. `object` ihlalin yazdığı addır (`app.plan`, `app.plan.plan_pkey`, `app.f(uuid)`). Global tablo, `tenant-column` muafiyeti olan tablodur; her unique index'i ayrıca `tenant-unique` ile yazılır. `runtime-grants`, `default-privileges`, `runtime-role`, `language` ve `unknown-relation` için istisna yoktur; `plperl`, `pltcl`, `plpython` hiçbir zaman izinli olamaz.

`replacement` (`policy-exact` ile): tablonun tek policy'si ad, roller, komut ve `pg_get_expr` metniyle (`search_path = pg_catalog, pg_temp`) birebir bu olmalıdır. Uygulama fonksiyonuna, operatörüne, tipine veya view'ına bağlı policy kabul edilmez: metni aynı kalırken davranışı değişebilir.

`MIN_TENANT_TABLES` yalnız büyür; tenant tablosu ekleyen görev artırır. Girdi eklemek ve değeri düşürmek `test-tamper`'da owner onayı ister.

## Sınırlar

Kapı bunları yargılamaz: satırların gerçekten ayrıldığını (H-10); fonksiyon gövdelerini (izinli bir `SECURITY DEFINER` fonksiyonunun gövdesi değişirse fark etmez); global tabloya verilen `ON DELETE CASCADE` gibi FK eylemlerinin tenant satırlarına etkisini; tipler, large object, foreign server ve publication yetkilerini. Denetlenen veritabanı migration'lardan sıfırdan kurulandır; çalışan bir ortamdaki elle yapılmış değişiklik görülmez.
