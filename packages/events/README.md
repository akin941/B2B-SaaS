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
- **Payload yalnız kimlik, sabit liste, sayı ve tarih taşır.** Ad, serbest metin, dosya içeriği ve sır taşımaz; `defineEvent` serbest metne yer bırakan şemayı, sınırsız listeyi (`z.array(…)` için `.max(n)` zorunludur) ve her `record`'u reddeder. Tüketici kaydı kendisi okur.
- Tenant, aktör ve istek kimliği `ctx`'ten gelir; çağıran veremez. Veritabanı da yalnız transaction'ın açıldığı tenant ve aktör adına iş kabul eder (`publish_own` policy'si): modül kodu tabloya elle yazsa bile başka tenant adına iş koyamaz. İkinci policy (`publish_as_queue`) işi yalnız o olaya abone bir kuyruğa ve **tam o kuyruğun ayarlarıyla** kabul eder: başka ayarlı tek bir iş (sonsuz deneme, tek aktif iş, taşan tarih) kuyruğu herkes için durdurabilirdi.
- **Bir iş, metin olarak en çok 16 KiB'dır** (`MAX_JOB_BYTES`, `src/size.ts`; aynı sınır policy'de). `publishEvent` daha uzununu `EventTooLargeError` ile reddeder. Saklanan boyut değil metin ölçülür, çünkü worker işi metin olarak okur: tabloda 3 kB tutan sayılar metin olarak 1 GB'ı aşabilir ve öyle tek bir iş kuyruğun hiçbir okumasını geçirmez.
- Ajan aktörü (A2-06'ya kadar) ve listede olmayan sistem adı (`src/actors.ts`) yayınlarken reddedilir: worker da reddederdi ve olay kaybolurdu.
- Abonesi olmayan olay hiçbir şey yazmaz. Abone kuyruğu olup da tüketicisi çalışmayan olay kuyrukta bekler ve **bir yıl sonra silinir**; worker açılışta böyle her kuyruk için bir satır yazar (`queue-without-consumer`).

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

### Olayın yeni sürümü

Payload'ın alanları veya anlamı değişince `version` artar. Tanımadığı sürümü alan tüketici işi denemeden `dead_letter`'a atar; bu yüzden sıra şudur:

1. Bütün tüketiciler iki sürümü de kabul eder ve yayına çıkar: `event: [TaskClosedV1, TaskClosedV2]`. `handle` iki payload'ın birleşimini alır; her iş kendi sürümünün şemasıyla ayrıştırılır.
2. Sonra yayıncı yeni sürüme geçer.
3. Kuyrukta (ve `dead_letter`'da) eski sürümlü iş kalmayınca tüketiciler eskisini bırakır.

Olayın **anlamı** değişiyorsa yeni sürüm değil, yeni bir olay adı ve yeni bir tüketici kullanılır.

## Ne olunca ne olur

| Durum | İş | Günlük |
|---|---|---|
| tamam; daha önce yapılmış | tamamlandı | — |
| zarf, tenant, üyelik veya aktör doğru değil | denemesiz `dead_letter` | `job-rejected`, `reason` |
| `handle` veya bir deyim hata verdi | geri alınır; artan ve rastgele aralıkla 8 kez daha denenir, sonra `dead_letter` | `job-failed`, son denemede `job-dead-lettered` |
| `COMMIT`'in cevabı gelmedi (`outcome-unknown`) | yeniden teslim edilir; **yapılmış olabilir**, `processed_event` karar verir | aynı |
| veritabanına bağlanılamadı (`database-unavailable`) | hiçbir şey çalışmadı; aynı aralıklarla yeniden denenir | aynı |
| rol denetimi veya transaction'ın açılması başarısız (`database-check-failed`) | hiçbir şey çalışmadı; aynı aralıklarla yeniden denenir. Neden giderilmeden düzelmez: `api` de aynı denetimde durur | aynı |
| worker öldü | kira (120 sn) bitince yeniden teslim edilir | — |

`outcome-unknown` ile yeniden teslim edilen işin satır eklemesi, sunucuda hâlâ açık olan önceki transaction'ı **bekler**; bu yüzden "baktım, yoktu" durumu oluşmaz. Son denemede de sonuç bilinmiyorsa iş `dead_letter`'a düşer ve gerekçesi bunu söyler; yeniden kuyruğa koymak güvenlidir.

Günlüğe ve işin `output` alanına yalnız kimlik ve gerekçe kodu yazılır; payload ve hata iletisi yazılmaz. Satırlar sunucunun tek günlük fonksiyonundan geçer ([apps/server](../../apps/server/README.md)): `queue` tüketicinin adıdır, `count` kaçıncı deneme olduğu (yığılma uyarısında bekleyen iş sayısı), `reason` gerekçe, `code` hatanın veya uyarının kodu.

**Kira süresi** (`expire_seconds`, 120 sn) bir denemenin en uzun süresinden büyüktür: bağlantı bekleme 10 + rol denetimi 20 + `BEGIN` ve açıcı 10 + transaction sınırı 60 + son iki cevap (`COMMIT` veya son deyim, `ROLLBACK`) 10 = 110 sn (`longestAttemptMs`, `@aibos/db/bootstrap`; sayılar kapının kendi sabitleridir). `DB_TRANSACTION_TIMEOUT_MS` 70 sn veya üstüyse tüketicisi olan worker başlamaz; önce bir migration kirayı uzatmalıdır.

## Bugünkü sınırlar

- **Tüketici başına aynı anda tek iş, bütün tenant'lar için.** İşler geliş sırasıyla alınır: çok olay yayınlayan bir tenant ötekileri bekletir. Bir iş kuyruğu durduramaz, ama **bir tenant çok sayıda gerçek olay yayınlayabilir**; tenant'lar arası adalet ve sınır ayrı bir görevdir. Yeniden bakılacağı an: ilk gerçek tüketicinin ortalama işi 1 saniyeyi aşınca, `queue_backlog` uyarısı birkaç dakika sürünce ya da ikinci gerçek tenant toplu iş çalıştırmaya başlayınca. O zamana kadar ikinci bir worker süreci güvenle eklenebilir.
- **Süreç başına 10 veritabanı bağlantısı.** Çalışan her tüketici birini tutar. Bir süreçte 8'den çok tüketici olmadan önce havuz büyütülmeli veya tüketiciler süreçlere bölünmelidir; yoksa işler bağlantı bekler ve `database-unavailable` ile denemelerini tüketir.
- **Yığılma uyarısı 100 işte** (`warningQueueSize`, `src/worker/library.ts`): bir kuyrukta 100'den çok iş beklerse dakikada bir `queue-warning` (`code: queue_backlog`, `queue`, `count`) yazılır; `dead_letter` da sayılır. Tek tek çalışan bir tüketici saniyede onlarca iş bitirir: 100 iş birkaç saniyelik gecikmedir ve tüketicinin yetişemediğini ya da hiç olmadığını gösterir. Kütüphanenin varsayılanı olan 10.000, az olaylı bir kuyrukta günler sonra uyarırdı.

- **16 KiB sınırı yalnız `app_runtime`'ı bağlar.** `app_queue` ve `app_owner` (migration, elle bakım) daha uzun iş yazabilir. Kütüphane işi okurken hata alırsa onu ayıklamaz, hep aynı işe döner: metin olarak yaklaşık 1 GB'ı aşan bir iş kuyruğu durdurur, 512 MB'ı aşan worker sürecini düşürür. Belirtisi, art arda `queue-error` satırları veya `ERR_STRING_TOO_LONG` ile kapanan süreçtir; çözüm o satırı silmektir. Elle yalnız `data`'sı değişmemiş işler taşınmalıdır. `queue-error` satırı şöyledir (kütüphane `Error` değil düz bir nesne verir, bu yüzden `error` alanı `object` yazar; `sqlstate` yalnız sunucu hatasında, `queue` yalnız kuyruk belliyse bulunur):

  ```text
  {"time":"…","level":"error","event":"queue-error","error":"object","sqlstate":"54000","queue":"work.notify_owner"}
  ```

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
| `app_queue` | kütüphanenin işletme deyimleri ve onların iki transaction kilidi (`pg_advisory_xact_lock`, `pg_try_advisory_xact_lock`); `app` ve `auth` şemalarında **hiçbir** yetki. Handler'lar bu rolle çalışmaz |
| `app_auth` | hiçbir şey |
| `app_owner` | yalnız migration |

**`app_queue` sırrını ele geçiren** her işteki kimlikleri okuyabilir, bir işte kimliği geçen herhangi bir tenant'ta herhangi bir tüketiciyi çalıştırabilir ve bütün işleri silebilir. Worker'ın doğrulaması yalnız **doğru olmayan** iddiaları durdurur: gerçek bir tenant ve gerçek bir üyelikle yazılmış iş geçer. Bu sır `app_runtime`'ınki gibi korunur: yalnız worker sürecine verilir, `api`'ye verilmez.

Yetkilerin her birinin gerekli olduğunu `test/schema.db.test.ts` ve `test/publish-pin.db.test.ts` tek tek geri alarak gösterir.

### Kapalı özellikler (`src/worker/library.ts`)

| Kapalı | Sonucu |
|---|---|
| `reindex` | şişen iş index'leri kendiliğinden yenilenmez. `boss.getReindexCommands()` gereken komutları yazar; `app_owner` elle çalıştırır |
| `persistQueueStats` | kuyruk geçmişi tutulmaz, günlük partition oluşturulmaz. Kütüphanenin kurulum planındaki iki tarihli partition da migration'a alınmadı: `queue_stats`'a hiç satır yazılmadığı için tükenecek bir şey yoktur |
| `monitorVacuum`, `persistWarnings` | vacuum gecikmesi ve uyarılar veritabanına yazılmaz; kuyruk yığılması günlüğe düşer (`queue-warning`) |
| `registerInstance` | çalışan worker'ların listesi tutulmaz |
| `schedule`, akışlar (`flow`) | zamanlanmış ve birbirini bekleyen iş yoktur |
| LISTEN/NOTIFY | iş en geç 2 saniyelik yoklamayla alınır |

Açık kalan bakım (dakikada bir): kirası biten işi yeniden teslim, eski işi silme, kuyruk sayaçları.

### Kütüphaneyi yükseltmek

`test/schema.db.test.ts` ve `test/publish-pin.db.test.ts` başka sürümde kırmızıdır. Sırayla: `getMigrationPlans` çıktısı yeni bir migration olur; yeni tablo, sütun ve deyimlerin yetkileri aynı testlerle bulunur; `src/publish.ts` kütüphanenin yeni ekleme deyimiyle karşılaştırılır; sabitlenen sürüm değiştirilir.

`pgboss`'ta bir role **yeni bir yetki veren** migration (yeni sütun da olsa), çalışmakta olan eski süreçlerin rol denetimini düşürür: denetim fazla yetkiyi reddeder ve bağlantı başına yaklaşık dakikada bir yinelenir. Bir dakika içinde eski `api` ve worker süreçleri yeni transaction açamaz (`database-check-failed`). Bu yüzden sıra şöyledir:

1. Yeni yetkiyi tanıyan (ama ona ihtiyaç duymayan) kod yayına çıkar. Denetim yalnız fazlasını reddeder, eksik yetkiyle çalışır.
2. Bütün eski süreçler kapanınca yetkiyi veren migration çalışır.
3. Yetkiyi kullanan kod ve yeni kütüphane sürümü yayına çıkar.

Yetki **kaldırılırken** sıra terstir: önce kullanmayan kod, sonra migration, en son listeden çıkarma. Kesinti kabul edilebiliyorsa süreçleri durdurup hepsini birlikte yayınlamak da yeterlidir.

### Geri dönüş

Eski uygulama kodu yeni şemayla çalışır: migration'lar yalnız ekler, `api` kuyruk olmadan da açılır. Kuyruğu **kaldırmak** geri alma değil, planlanmış ileri bir migration'dır: önce yayıncılar durur, kuyruklar boşalır, sonra şema düşer; düşen şemayla bekleyen işler de gider. Kütüphanenin eski sürümüne dönüş desteklenmez: yeni sürümün şemasıyla eski kütüphane sınanmamıştır.
