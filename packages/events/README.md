# @aibos/events

Bir değişikliği ve olayını aynı transaction'da yazar; olayı alan tüketiciyi, olayın tenant'ında ve **bir kez** etkili olacak biçimde çalıştırır. Altında `pg-boss` vardır; onu yalnız bu paket içe aktarabilir (`queue-library-restricted`).

| Giriş | İçerik | Kim kullanabilir |
|---|---|---|
| `@aibos/events` | `publishEvent`, `defineConsumer` | modüller ve platform paketleri |
| `@aibos/events/worker` | `startWorker` | yalnız `apps/server` ve testler (`event-worker-restricted`) |

## Yayınlamak

```ts
const TaskClosed = defineEvent({
  type: 'work.task.closed', // modül.varlık.fiil
  version: 1,
  payload: z.strictObject({ taskId: z.uuid() }),
});

await db.withTenantTx(ctx, async (tx) => {
  await closeTask(tx, taskId);
  await publishEvent(tx, ctx, TaskClosed, { taskId });
});
```

- İş ve olay birlikte commit edilir veya hiçbiri edilmez. `TenantTx` olmadan yayınlamanın yolu yoktur; ayrı outbox tablosu yoktur (D-011).
- **Payload yalnız kimlik, sabit liste, sayı ve tarih taşır.** Ad, serbest metin, dosya içeriği ve sır taşımaz; `defineEvent` serbest metne yer bırakan şemayı reddeder. Tüketici kaydı kendisi okur.
- Tenant, aktör ve istek kimliği `ctx`'ten gelir; çağıran veremez. Veritabanı da yalnız transaction'ın açıldığı tenant ve aktör adına iş kabul eder (`publish_own` policy'si): modül kodu tabloya elle yazsa bile başka tenant adına iş koyamaz.
- Ajan aktörü (A2-06'ya kadar) ve listede olmayan sistem adı (`src/actors.ts`) yayınlarken reddedilir: worker da reddederdi ve olay kaybolurdu.
- Abonesi olmayan olay hiçbir şey yazmaz.

## Tüketmek

```ts
export const notifyOwner = defineConsumer({
  name: 'work.notify_owner', // kuyruğunun adı; bir daha değişmez
  event: TaskClosed,
  handle: async (tx, ctx, { taskId }) => { … },
});
```

Kuyruğu, tüketicinin sahibi olan paketin **migration'ı** kurar; çalışan uygulama kuyruk oluşturamaz:

```text
SELECT app.create_event_consumer('work.notify_owner', 'work.task.closed');
```

Tüketici ayrıca `apps/server/src/worker.ts` listesine eklenir. Kuyruğu, aboneliği veya dead letter kuyruğu olmayan ya da kira süresi yetmeyen tüketiciyle worker **başlamaz**.

Her iş için sırayla: zarf katı biçimde ayrıştırılır; işin **iddia ettiği** tenant'ın transaction'ı açılır; tenant'ın, üyeliğin ve kişinin o andaki durumu orada okunur; `app.processed_event` satırı eklenir; `handle` aynı transaction'da çağrılır. Satır zaten varsa `handle` çağrılmaz, iş tamamlanmış sayılır.

- **Dış etki** (e-posta, dış servis) `handle` içinde yapılmaz: transaction geri alınınca o geri alınamaz. Yalnız doğrulanmış commit'ten sonra yapılabilir ve kendi görevini bekler.
- Aktörün işi yapmaya **yetkisi olup olmadığı burada denetlenmez**; politika motoruyla (A2) gelir.

## Ne olunca ne olur

| Durum | İş | Günlük |
|---|---|---|
| tamam; daha önce yapılmış | tamamlandı | — |
| zarf, tenant, üyelik veya aktör doğru değil | denemesiz `dead_letter` | `job-rejected`, `reason` |
| `handle` veya bir deyim hata verdi | geri alınır; artan ve rastgele aralıkla 8 kez daha denenir, sonra `dead_letter` | `job-failed`, son denemede `job-dead-lettered` |
| `COMMIT`'in cevabı gelmedi (`outcome-unknown`) | yeniden teslim edilir; **yapılmış olabilir**, `processed_event` karar verir | aynı |
| veritabanına bağlanılamadı (`database-unavailable`) | hiçbir şey çalışmadı; aynı aralıklarla yeniden denenir | aynı |
| worker öldü | kira (120 sn) bitince yeniden teslim edilir | — |

`outcome-unknown` ile yeniden teslim edilen işin satır eklemesi, sunucuda hâlâ açık olan önceki transaction'ı **bekler**; bu yüzden "baktım, yoktu" durumu oluşmaz. Son denemede de sonuç bilinmiyorsa iş `dead_letter`'a düşer ve gerekçesi bunu söyler; yeniden kuyruğa koymak güvenlidir.

Günlüğe ve işin `output` alanına yalnız kimlik ve gerekçe kodu yazılır; payload ve hata iletisi yazılmaz.

**Kira süresi** (`expire_seconds`, 120 sn) bir denemenin en uzun süresinden büyüktür: bağlantı bekleme 10 + rol denetimi 20 + `BEGIN` ve açıcı 10 + transaction sınırı 60 + `COMMIT` cevabı 5 = 105 sn (`attemptLimitMs`). `DB_TRANSACTION_TIMEOUT_MS` 75 sn veya üstüyse tüketicisi olan worker başlamaz; önce bir migration kirayı uzatmalıdır.

## Dead letter kuyruğunu elle boşaltmak

Araç yoktur. Neden düzeltildikten sonra, `app_owner` olarak, iş başına bir kez (`psql -v id=<işin kimliği>`). Olay kimliği aynı kaldığı için daha önce yapılmış bir iş ikinci kez yapılmaz.

```sql
WITH taken AS (
  DELETE FROM pgboss.job WHERE name = 'dead_letter' AND id = :'id' RETURNING source_name, data
)
-- LEFT JOIN: kuyruk artık yoksa deyim hata verir ve iş silinmez.
INSERT INTO pgboss.job (name, data, policy, retry_limit, retry_delay, retry_backoff,
                        retry_delay_max, expire_seconds, deletion_seconds, keep_until, dead_letter)
SELECT q.name, t.data, q.policy, q.retry_limit, q.retry_delay, q.retry_backoff, q.retry_delay_max,
       q.expire_seconds, q.deletion_seconds,
       now() + q.retention_seconds * interval '1 second', q.dead_letter
FROM taken t LEFT JOIN pgboss.queue q ON q.name = t.source_name;
```

`dead_letter` içindeki iş bir yıl sonra silinir; worker'ı olmayan bir kuyruktaki iş de. Biten iş bir hafta sonra silinir.

## `pgboss` şeması

Bütün tenant'ların işleri buradadır. Tabloları migration kurar; kütüphane çalışırken hiçbir şema değişikliği yapmaz (`migrate`, `createSchema` kapalı; rolün yetkisi de yoktur).

| Rol | Ne yapabilir |
|---|---|
| `app_runtime` | `job_common`'a 13 sütunla ekleme (yalnız kendi tenant'ı ve aktörü adına); `subscription` ve `queue`'nun ayar sütunlarını okuma. **Hiçbir işi okuyamaz**, değiştiremez, silemez |
| `app_queue` | kütüphanenin işletme deyimleri; `app` ve `auth` şemalarında **hiçbir** yetki. Handler'lar bu rolle çalışmaz |
| `app_auth` | hiçbir şey |
| `app_owner` | yalnız migration |

Yetkilerin her birinin gerekli olduğunu `test/schema.db.test.ts` ve `test/publish-pin.db.test.ts` tek tek geri alarak gösterir.

### Kapalı özellikler (`src/worker/library.ts`)

| Kapalı | Sonucu |
|---|---|
| `reindex` | şişen iş index'leri kendiliğinden yenilenmez. `boss.getReindexCommands()` gereken komutları yazar; `app_owner` elle çalıştırır |
| `persistQueueStats` | kuyruk geçmişi tutulmaz, günlük partition oluşturulmaz. Kütüphanenin kurulum planındaki iki tarihli partition da migration'a alınmadı: `queue_stats`'a hiç satır yazılmadığı için tükenecek bir şey yoktur |
| `monitorVacuum`, `persistWarnings` | vacuum gecikmesi ve uyarılar veritabanına yazılmaz; kuyruk yığılması uyarısı günlüğe (`queue-warning`) düşer |
| `registerInstance` | çalışan worker'ların listesi tutulmaz |
| `schedule`, akışlar (`flow`) | zamanlanmış ve birbirini bekleyen iş yoktur |
| LISTEN/NOTIFY | iş en geç 2 saniyelik yoklamayla alınır |

Açık kalan bakım (dakikada bir): kirası biten işi yeniden teslim, eski işi silme, kuyruk sayaçları.

### Kütüphaneyi yükseltmek

`test/schema.db.test.ts` ve `test/publish-pin.db.test.ts` başka sürümde kırmızıdır. Sırayla: `getMigrationPlans` çıktısı yeni bir migration olur; yeni tablo, sütun ve deyimlerin yetkileri aynı testlerle bulunur; `src/publish.ts` kütüphanenin yeni ekleme deyimiyle karşılaştırılır; sabitlenen sürüm değiştirilir.
