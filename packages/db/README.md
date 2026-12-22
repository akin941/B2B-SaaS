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

- Servis `tx`'i **parametre** olarak alır; kendisi `withTenantTx` açmaz. Açık bir çağrının içinde ikincisi, aynı tenant için de, `NestedTenantTxError` verir.
- **Her sorgu `await` edilir.** `fn` bittiğinde süren sorgu varsa işlem geri alınır ve `TenantTxClosedError` döner. Saklanan `tx` sonradan hiçbir şey çalıştırmaz.
- **SQL hatası yutulmaz.** Hata veren deyimden sonra transaction bitmiştir; `fn` yine de başarıyla dönerse `TenantTxAbortedError` (`cause`: ilk hata). Çakışma beklenen eklemede `ON CONFLICT` kullanın.
- **Değer her zaman parametredir:** ``sql`… ${value}` `` veya sorgu kurucusu. `sql.raw`, `sql.lit`, elle yazılmış sorgu nesnesi ve `executeQuery` lint'te reddedilir. Metne yazılan değeri başka tenant'ın oturumu `pg_stat_activity` içinde okuyabilir.
- **Dinamik ad** (sütun, tablo) dışarıdan gelen metinden kurulmaz: büyük harfle adlandırılmış sabit bir eşlemeden okunur, ör. `sql.ref(COLUMNS[key])`.
- **`MERGE … ON true` yazılmaz;** her zaman anahtar üzerinden birleştirilir. Koşulsuz `MERGE`, başka tenant'ın satırı olduğunu ele verir (`WHEN NOT MATCHED THEN INSERT` hatasız biçimde hiçbir şey eklemez). Bu paketin hiçbir yardımcısı `MERGE` üretmez.
- Transaction yalnız `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `WITH`, `VALUES` çalıştırır; deyim yorumla başlayamaz, `set_config` içeremez, tek deyimdir. `COPY`, `TRUNCATE`, `EXPLAIN`, `SET`, `COMMIT`, `DO`, `CALL`, akış (stream) ve abort sinyali reddedilir (`TenantTxRefusedError`). Yeniden deneme, salt okunur ve isolation seçeneği şimdilik yoktur.
- Kullanıcıya veya modele keyfî SQL çalıştırtılmaz: istatistikler ve `EXPLAIN ANALYZE` bütün tenant'ların satır sayısını gösterir.

## Tenant bağlamı

`issueTenantContext(db, input)` girdiyi doğrular, dondurulmuş bir nesne döndürür ve onu **o `Db` için** kaydeder. `withTenantTx` yalnız bu nesnenin kendisini kabul eder; aynı alanları taşıyan düz nesne, kopya, proxy veya başka bir `Db` için verilmiş bağlam, bağlantı alınmadan `TenantContextError` ile reddedilir. Girdi yalnız veritabanında yeni doğrulanmış bir üyelikten ya da doğrulanmış bir iş zarfından gelir; istek gövdesinden, başlıktan veya araç argümanından asla.

Her transaction'ın ilk deyimi `app.tenant_id`, `app.actor_id` (yalnız bilgi) ve `search_path` (`pg_catalog, app, pg_temp`) değerlerini transaction kapsamında kurar.

## Açılış

`createDb` şunların hepsi doğruysa bir `Db` verir; hiçbir denetim atlanamaz:

1. PostgreSQL 18 veya üstü; yeni bağlantıda tenant veya aktör ayarı yok.
2. `assertRuntimeRole`: rol RLS'i atlayamaz.
3. Bir istemcinin session ayarı ötekinde görünmüyor. Kanıt için iki istemcinin aynı sunucu bağlantısından geçtiği görülmelidir; 50 turda görülmezse ve bağlantı doğrudan değilse açılış **reddedilir**. Session modundaki bir pooler bu yüzden kabul edilmez.

Rol denetimi her yeni bağlantıda ve bir bağlantının son denetiminden `recheckIntervalMs` (varsayılan 60 sn, en çok 1 saat) sonra, transaction açılmadan önce yinelenir. Bir bağlantıda başarısız olursa bütün bağlantılar yeniden denetlenir. Süren bir transaction yarıda denetlenmez.

Hata iletileri host, bağlantı metni ve sır içermez.

## Sınırlar

Bunlar yanlış kullanımı durdurur; süreç içindeki kötü niyetli koda karşı bir sandbox değildir. Keyfî SQL çalıştırabilen biri tenant'ı değiştirebilir (ör. dinamik SQL çalıştıran bir PostgreSQL fonksiyonuna parametreyle).
