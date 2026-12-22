# @aibos/db

Tenant verisine giden tek yol `db.withTenantTx(ctx, fn)`'dir. Ham bağlantı, havuz veya bağımsız bir Kysely nesnesi hiçbir girişten dışa verilmez.

| Giriş | İçerik | Kim kullanabilir |
|---|---|---|
| `@aibos/db` | `Db` ve `TenantTx` tipleri, hata sınıfları | modüller ve veritabanına bağımlı olabilen her paket |
| `@aibos/db/bootstrap` | `createDb`, `issueTenantContext`, `assertRuntimeRole` ve hataları | `apps/server`, `identity`, `platform`, `events`, `testing`, testler |
| `@aibos/db/migrate` | migration koşucusu | `apps/server`, `testing`, `db:check` |
| `@aibos/db/test-support` | geçici veritabanları | testler |

Sınırları `.dependency-cruiser.cjs` zorlar; tam dışa aktarım listesini `test/exports.test.ts` sabitler.

## Modül yazarı için

```ts
type Tables = { 'app.account': { tenant_id: string; id: string; name: string } };

export async function renameAccount(tx: TenantTx, id: string, name: string) {
  await tx
    .$extendTables<Tables>()
    .updateTable('app.account')
    .set({ name })
    .where('id', '=', id)
    .execute();
}
```

- **`withTenantTx`'i kim çağırır:** isteği veya işi karşılayan kod (route, komut hattı, worker), istek başına bir kez. `Db`'yi kendisi açmaz; composition root (`apps/server`) `createDb` ile açar ve parametre olarak verir.
- Servis `tx`'i **parametre** olarak alır; kendisi `withTenantTx` açmaz. Açık bir çağrının içinde ikincisi `NestedTenantTxError` verir: aynı tenant için de, **başka bir `Db` ile de**.
- **Her sorgu `await` edilir.** `fn` bittiğinde süren sorgu varsa işlem geri alınır ve `TenantTxClosedError` döner. Saklanan `tx` sonradan hiçbir şey çalıştırmaz. Beklenmeyen bir sorgu hata verirse süreç sonlanmaz: `UnawaitedQueryWarning` uyarısı yazılır ve `withTenantTx` `TenantTxAbortedError` ile reddeder. Bunun için `createDb` bir `unhandledRejection` dinleyicisi ekler; o yalnız bu sorguları üstlenir, diğer her yakalanmamış ret süreci eskisi gibi sonlandırır. Çağıranın `withTenantTx`'in kendisini beklemeyi unutması da buna dahildir.
- **Deyim hatası yutulmaz.** Başarısız olan herhangi bir deyimden sonra (sunucuya hiç gidemeyen, ör. serileştirilemeyen parametre dahil) `fn` başarıyla dönse de hiçbir şey commit edilmez: `TenantTxAbortedError` (`cause`: ilk hata). Çakışma beklenen eklemede `ON CONFLICT` kullanın.
- **Değer her zaman parametredir:** ``sql`… ${value}` `` veya sorgu kurucusu. `sql.raw`, `sql.lit`, elle yazılmış sorgu nesnesi ve `executeQuery` lint'te; `sql.raw` ve elle yazılmış sorgu ayrıca çalışma anında reddedilir. Metne yazılan değeri başka tenant'ın oturumu `pg_stat_activity` içinde okuyabilir.
- **Dinamik ad** (sütun, tablo) dışarıdan gelen metinden kurulmaz: büyük harfle adlandırılmış sabit bir eşlemeden okunur, ör. `sql.ref(COLUMNS[key])`. **Fonksiyon adı** da öyle: `fn('lower', …)` veya `fn(FUNCTIONS[key], …)`.
- **`MERGE … ON true` yazılmaz;** her zaman anahtar üzerinden birleştirilir. Koşulsuz `MERGE`, başka tenant'ın satırı olduğunu ele verir (`WHEN NOT MATCHED THEN INSERT` hatasız biçimde hiçbir şey eklemez). Bu paketin hiçbir yardımcısı `MERGE` üretmez.
- Transaction yalnız `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `WITH`, `VALUES` çalıştırır; deyim yorumla başlayamaz, tek deyimdir; ayar değiştiren (`set_config`, `pg_settings`) ve metin olarak verilen sorguyu çalıştıran yerleşik fonksiyonları (`query_to_xml` ailesi, `ts_stat`, `ts_rewrite`) içeremez. `COPY`, `TRUNCATE`, `EXPLAIN`, `SET`, `COMMIT`, `DO`, `CALL`, akış (stream) ve abort sinyali reddedilir (`TenantTxRefusedError`). Yeniden deneme, salt okunur ve isolation seçeneği şimdilik yoktur.
- Kullanıcıya veya modele keyfî SQL çalıştırtılmaz: istatistikler ve `EXPLAIN ANALYZE` bütün tenant'ların satır sayısını gösterir.

- **Süre sınırı:** bir deyim en çok `statementTimeoutMs` (varsayılan 30 sn, en çok 5 dk), `fn` deyim çalıştırmadan en çok `idleInTransactionTimeoutMs` (varsayılan 5 sn, en çok 1 dk) sürebilir. İkisi de `TenantTxAbortedError` verir, hiçbir şey commit edilmez, bağlantı serbest kalır. Kapatılamazlar. Dış servis veya model çağrısı transaction içinde yapılmaz.
- `db.close()` aynı `Db`'nin açık transaction'ı içinde çağrılamaz (`TenantTxRefusedError`); kendini beklerdi.

### `withTenantTx` hangi hatalarla reddeder

| Hata | Ne zaman |
|---|---|
| `fn`'in kendi hatası | aynen, her şey geri alındıktan sonra |
| `TenantContextError` | bağlam bu `Db` için verilmemiş; bağlantı alınmaz |
| `NestedTenantTxError` | bu akışta zaten açık bir transaction var |
| `TenantTxClosedError` | `fn` bitince süren sorgu; ya da biten `tx`'in kullanılması |
| `TenantTxAbortedError` | gizlenen deyim hatası, süre sınırı |
| `TenantTxRefusedError` | izin verilmeyen deyim veya kullanım |
| `DbCheckError` | 10 sn içinde bağlantı yok, rol denetimi başarısız, `Db` kapalı |
| sürücünün hatası (`code`: SQLSTATE) | sunucunun reddettiği deyim veya COMMIT |

`DbCheckError` yalnız `@aibos/db/bootstrap`'tadır: modül onu yakalamaz, yukarı bırakır; yalnız composition root ele alır. Bağlantı COMMIT sırasında koparsa sonuç bilinmez.

## Tenant bağlamı

`issueTenantContext(db, input)` girdiyi doğrular, dondurulmuş bir nesne döndürür ve onu **o `Db` için** kaydeder. `withTenantTx` yalnız bu nesnenin kendisini kabul eder; aynı alanları taşıyan düz nesne, kopya, proxy veya başka bir `Db` için verilmiş bağlam, bağlantı alınmadan `TenantContextError` ile reddedilir. Girdi yalnız veritabanında yeni doğrulanmış bir üyelikten ya da doğrulanmış bir iş zarfından gelir; istek gövdesinden, başlıktan veya araç argümanından asla.

### Bağlam veritabanında nasıl kurulur

`BEGIN` ile aynı iletide `SET LOCAL search_path = pg_catalog, app, pg_temp` ve iki süre sınırı, ardından `SELECT app.open_tenant_transaction(tenant, actor)`: `app.tenant_id` ve `app.actor_id` (yalnız bilgi) değerlerini transaction kapsamında kurar ve aynı transaction'da **ikinci çağrıyı reddeder**. `SECURITY DEFINER`'dır, çünkü `app_runtime` `set_config`'i çalıştıramaz (`infra/compose/initdb/per-database/database.sql`). Bu yüzden metin olarak verilen bir sorguyu çalıştıran hiçbir yerleşik fonksiyon tenant'ı veya `search_path`'i değiştiremez; koruma bir isim listesine dayanmaz. Kanıt: `test/opener.db.test.ts`.

Bunun kapatmadığı: **ham bağlantı**. `SET LOCAL app.tenant_id = …` bir utility deyimidir ve her bağlantıda çalışır; `tx` onu göndermez, ham bağlantı da dışa verilmez. Başka tür bağlam gereken rol (ör. giriş öncesi `app_auth`) kendi ayrı açıcısını alır; bu fonksiyon değişmez.

## Açılış

`createDb` şunların hepsi doğruysa bir `Db` verir; hiçbir denetim atlanamaz:

1. PostgreSQL 18 veya üstü; yeni bağlantıda tenant veya aktör ayarı yok.
2. `assertRuntimeRole`: rol RLS'i atlayamaz.
3. Bir istemcinin session ayarı ötekinde görünmüyor. Kanıt için iki istemcinin aynı sunucu bağlantısından geçtiği görülmelidir; 50 turda görülmezse ve bağlantı doğrudan değilse açılış **reddedilir**. Session modundaki bir pooler bu yüzden kabul edilmez. **PgBouncer dışındaki her pooler kullanılmadan önce ayrıca denenmelidir:** gerçek sunucu bağlantı kimliğini ileten ve ilk üç turda bağlantıyı sabitleyen bir pooler doğrudan bağlantı sanılabilir.

Rol denetimi her yeni bağlantıda ve bir bağlantının son denetiminden `recheckIntervalMs` (varsayılan 60 sn, en çok 5 dk) sonra, transaction açılmadan önce yinelenir. Bir bağlantıda başarısız olursa bütün bağlantılar yeniden denetlenir. **Kalan pencere:** çalışma rolüne açılıştan sonra verilen bir yetki (ör. `BYPASSRLS`) bir sonraki denetime kadar **etkilidir** ve süren transaction'lar kesilmez.

Rol ayrıca `set_config`'i, sorgu metni çalıştıran yerleşikleri ve `pg_settings` güncellemesini çalıştıramamalı; `pg_catalog` dışında yalnız açıcıyı çalıştırabilmelidir. Kendi bootstrap dosyamızla kurulmamış (ör. yönetilen) bir veritabanında `createDb` bu yüzden başlamaz; önce `database.sql` içindeki `REVOKE` ve fonksiyon bir superuser ile uygulanır.

Sürücünün ortam değişkenleri (`PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, `PGPASSWORD`, `PGAPPNAME` …) etkisizdir; geçersiz kılınamayan `PGOPTIONS`, `PGREPLICATION` ve `PGBINARY` tanımlıysa `createDb` başlamaz. **TLS henüz yapılandırılmaz:** kararı ilk deployment görevi verir; o zamana kadar sürücü `PGSSLMODE` değişkenini izler.

Hata iletileri host, bağlantı metni ve sır içermez.

## Sınırlar

Kapı, süreç içindeki kötü niyetli koda karşı bir sandbox değildir: `pg`'yi kendisi açan kod buradan geçmez (lint ve sınır kuralı reddeder). `sql.lit` yalnız lint'te reddedilir; değeri kaçışlayarak metne yazar ve Kysely'nin JSON yardımcıları kullanır.
