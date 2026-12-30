# @aibos/db

Tenant verisine giden tek yol `db.withTenantTx(ctx, fn)`'dir; tenant seçilmeden önce kişi ve üyelik araması [`createAuthDb`](#giriş-öncesi-createauthdb) ile yapılır. Ham bağlantı, havuz veya bağımsız bir Kysely nesnesi hiçbir girişten dışa verilmez.

| Giriş | İçerik | Kim kullanabilir |
|---|---|---|
| `@aibos/db` | `Db` ve `TenantTx` tipleri, hata sınıfları | modüller ve veritabanına bağımlı olabilen her paket |
| `@aibos/db/bootstrap` | `createDb`, `issueTenantContext`, `assertRuntimeRole` ve hataları | `apps/server`, `identity`, `platform`, `events`, `testing`, testler |
| aynı giriş | `createAuthDb`, `AuthDb`, `AuthTx` | `apps/server`, `identity`, `testing`, testler (ESLint zorlar) |
| aynı giriş | `createQueueDatabase` | yalnız `apps/server` ve testler (ESLint zorlar); `packages/events` yalnız tipini kullanır |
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
- **Her sorgu `await` edilir.** `fn` bittiğinde süren sorgu varsa işlem geri alınır ve `TenantTxClosedError` döner. Saklanan `tx` sonradan hiçbir şey çalıştırmaz. Beklenmeyen bir sorgu hata verirse süreç sonlanmaz ([Yakalanmamış retler](#yakalanmamış-retler)).
- **Eşzamanlı sorgu veya servis çağrıları `Promise.all` ile çalıştırılır.** İkisini başlatıp sırayla `await` etmek yasaktır: birincisi hata verince ikincisini kimse dinlemez.
- **Deyim hatası yutulmaz.** Başarısız olan herhangi bir deyimden sonra (sunucuya hiç gidemeyen, ör. serileştirilemeyen parametre dahil) `fn` başarıyla dönse de hiçbir şey commit edilmez: `TenantTxAbortedError` (`cause`: ilk hata). Çakışma beklenen eklemede `ON CONFLICT` kullanın.
- **Değer her zaman parametredir:** ``sql`… ${value}` `` veya sorgu kurucusu. `sql.raw`, `sql.lit`, elle yazılmış sorgu nesnesi ve `executeQuery` lint'te; `sql.raw` ve elle yazılmış sorgu ayrıca çalışma anında reddedilir. Metne yazılan değeri başka tenant'ın oturumu `pg_stat_activity` içinde okuyabilir.
- **Dinamik ad** (sütun, tablo) dışarıdan gelen metinden kurulmaz: büyük harfle adlandırılmış sabit bir eşlemeden okunur, ör. `sql.ref(COLUMNS[key])`. **Fonksiyon adı** da öyle: `eb.fn('lower', …)` veya `eb.fn(FUNCTIONS[key], …)`; `fn` başka ada verilmez. Lint bunu biçiminden tanır. **Kaçırdıkları:** ikinci veya sonraki parametreden parçalanan `fn`, `[tx.fn].map((g) => g(name, []))`, `tx.fn.agg.call(…)`. **Yanlış kırmızıları:** `obj.fn(value)` ve kendi callback'inin adı `fn` olan bir seçenek nesnesi; adı değiştirin. **Tenant izolasyonu bu kurala bağlı değildir:** onu veritabanındaki denetim korur.
- **`MERGE … ON true` yazılmaz;** her zaman anahtar üzerinden birleştirilir. Koşulsuz `MERGE`, başka tenant'ın satırı olduğunu ele verir (`WHEN NOT MATCHED THEN INSERT` hatasız biçimde hiçbir şey eklemez). Bu paketin hiçbir yardımcısı `MERGE` üretmez.
- Transaction yalnız `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `WITH`, `VALUES` çalıştırır; deyim yorumla başlayamaz, tek deyimdir; ayar değiştiren (`set_config`, `pg_settings`) ve metin olarak verilen sorguyu çalıştıran yerleşik fonksiyonları (`query_to_xml` ailesi, `ts_stat`, `ts_rewrite`) içeremez. `COPY`, `TRUNCATE`, `EXPLAIN`, `SET`, `COMMIT`, `DO`, `CALL`, akış (stream) ve abort sinyali reddedilir (`TenantTxRefusedError`). Yeniden deneme, salt okunur ve isolation seçeneği şimdilik yoktur.
- Kullanıcıya veya modele keyfî SQL çalıştırtılmaz: istatistikler ve `EXPLAIN ANALYZE` bütün tenant'ların satır sayısını gösterir.

- **Transaction içinde dış servis veya model çağrısı yapılmaz.** Önce veya sonra yapılır.
- **Süre sınırları** (`DbConfig`; hiçbiri kapatılamaz). Aşılınca `TenantTxAbortedError` döner ve hiçbir şey commit edilmez:

  | Ayar | Neyi sınırlar | Varsayılan | En çok |
  |---|---|---|---|
  | `statementTimeoutMs` | tek deyim | 30 sn | 5 dk |
  | `idleInTransactionTimeoutMs` | `fn`'in deyim çalıştırmadığı süre | 5 sn | 1 dk |
  | `transactionTimeoutMs` | transaction'ın tamamı | 1 dk | 10 dk |

  Bunları sunucu uygular; ilkinde bağlantı kalır, öteki ikisinde sunucu bağlantıyı kapatır. İleti yalnız sunucunun söylediği nedeni yazar: yöneticinin iptal ettiği bir deyim için "süre aşıldı" denmez.
- **Cevap vermeyen bağlantı** (ağ kopması, donmuş pooler): sunucunun sınırları burada işe yaramaz, çünkü sunucunun dediği duyulmaz. Kapı her iletisinin cevabını kendi süresiyle bekler; süre dolunca bağlantıyı kapatır, havuza koymaz. Tek ayar `answerTimeoutMs`'dir (`DbConfig`; varsayılan 5 sn, 100 ms – 30 sn, kapatılamaz): sunucunun kendisine tanınan sürenin **üstüne** beklenen süre. Sağlıklı bir işlemi kesmez.

  | Kapının beklediği | En çok | Dolunca |
  |---|---|---|
  | `BEGIN`, açıcı (her biri) | `answerTimeoutMs` | `DbCheckError` (`connection`); `fn` çağrılmaz, hiçbir şey çalışmamıştır |
  | `fn`'in bir deyimi | `statementTimeoutMs` (transaction'ın kalan süresi daha kısaysa o) `+ answerTimeoutMs` | `TenantTxAbortedError`; sıradaki deyimler gönderilmez |
  | deyim çalıştırmayan `fn` | `idleInTransactionTimeoutMs + answerTimeoutMs` | `TenantTxAbortedError` |
  | `COMMIT` | transaction'ın kalan süresi `+ answerTimeoutMs` | `TenantTxOutcomeUnknownError` |
  | `ROLLBACK` | `answerTimeoutMs` | asıl hata aynen döner |

  `COMMIT`'in süresi uzundur, çünkü ertelenmiş kısıtlar (deferred constraint) onun içinde denetlenir ve PostgreSQL orada `statementTimeoutMs`'yi uygulamaz, yalnız `transactionTimeoutMs`'yi. Varsayılanlarla sessiz bir `COMMIT` en geç 65 sn'de sonuçlanır; kısaltmak için `transactionTimeoutMs` düşürülür. `BEGIN` pooler'ın kuyruğunda da bekler: pooler `answerTimeoutMs`'den uzun süre doluysa çağrı `DbCheckError` ile döner ve güvenle yinelenebilir.

  **Yineleme:** `DbCheckError` (`connection`) hiçbir şeyin çalışmadığını söyler, ama hemen yinelenmez: artan ve rastgele dağıtılmış aralıklarla (backoff ve jitter) ve sınırlı sayıda. Yoksa bütün çağrılar, zaten dolu veya yeni toparlanan bir veritabanına aynı anda yüklenir.

  **Bu sınırların kapatmadığı:** sunucu **büyük bir sonucu gönderirken** bağlantı sessizleşirse çağıran yine zamanında cevap alır, ama sunucudaki işlem kendi bütün sınırlarını aşabilir: göndermeyi beklerken hiçbirini uygulamaz. İncelemede 2 sn'lik transaction sınırıyla 17 sn sonra hâlâ açıktı ve commit edilmemiş bir eklemeyi (ve kilitlerini) tutuyordu; ağ yolu kapanınca biter. **Deployment görevi** PostgreSQL'de (`tcp_user_timeout`) ve PgBouncer'da (`tcp_user_timeout`) bu ayarı denemelidir.
- `db.close()` aynı `Db`'nin açık transaction'ı içinde çağrılamaz (`TenantTxRefusedError`); kendini beklerdi.

### `withTenantTx` hangi hatalarla reddeder

| Hata | Ne zaman |
|---|---|
| `fn`'in kendi hatası | aynen, her şey geri alındıktan sonra |
| `TenantContextError` | bağlam bu `Db` için verilmemiş; bağlantı alınmaz |
| `NestedTenantTxError` | bu akışta zaten açık bir transaction var |
| `TenantTxClosedError` | `fn` bitince süren sorgu; ya da biten `tx`'in kullanılması |
| `TenantTxAbortedError` | gizlenen deyim hatası, iptal edilen deyim, süre sınırı, kopan, kapanan veya cevap vermeyen bağlantı (`cause`: nedeni): hiçbir şey commit edilmedi |
| `TenantTxOutcomeUnknownError` | `COMMIT` gönderildikten sonra bağlantı koptu veya cevap vermedi: **commit edilip edilmediği bilinmiyor** |
| `TenantTxRefusedError` | izin verilmeyen deyim veya kullanım |
| `DbCheckError` | 10 sn içinde bağlantı yok, transaction açılırken bağlantı koptu veya cevap vermedi, rol denetimi başarısız, `Db` kapalı |
| sürücünün hatası (`code`: SQLSTATE) | sunucunun reddettiği deyim veya COMMIT |

`DbCheckError` yalnız `@aibos/db/bootstrap`'tadır: modül onu yakalamaz, yukarı bırakır; yalnız composition root ele alır.

**Sonuç bilinmiyorsa (`TenantTxOutcomeUnknownError`, `@aibos/db`):** iş yapılmış da olabilir, yapılmamış da; kapı bunu ayırt edemez. İş yalnız **idempotent ise** yinelenir (ör. aynı kimlikle ekleme ve `ON CONFLICT`); değilse önce yeni bir transaction'da yapılıp yapılmadığına bakılır. Sunucu, bağlantı koptuktan sonra da `COMMIT`'i transaction süresi dolana kadar bitirebilir: hemen bakıp "yok" görmek kesin kanıt değildir. Kullanıcıya "kaydedilmedi" denmez. `TenantTxAbortedError`'ın alt sınıfı **değildir**, çünkü o "hiçbir şey commit edilmedi" demektir. Oturumu sonlandıran her sunucu hatası (`FATAL`; transaction süresinin `COMMIT` sırasında dolması dahil) buraya girer; sunucunun `COMMIT`'i açıkça reddetmesi (ör. `23505`) girmez, o sürücünün hatasıdır.

### Yakalanmamış retler

`createDb` süreç genelinde bir `unhandledRejection` dinleyicisi ekler. Onsuz, dinleyeni kalmamış tek bir SQL hatası (ör. yinelenen anahtar) sunucuyu **bütün tenant'lar için** kapatırdı. Aşağıda sayılan retleri `UnawaitedQueryWarning` uyarısına dönüştürür, diğer her ret süreci sonlandırır; uyarı hatanın adını, kodunu ve oluştuğu dosya ile satırı yazar, iletisini **yazmaz** (veri içerebilir). `withTenantTx` yine reddeder ve hiçbir şey commit edilmez. `withTenantTx`'in kendisini beklemeyi unutmak bunun dışındadır.

| Durum | Kapının işinden gelen ret | İlgisiz ret |
|---|---|---|
| varsayılan, yalnız bizim dinleyicimiz | uyarı, süreç yaşar | süreç sonlanır |
| başka bir dinleyici de var | uyarı; öteki de görür | kararı öteki verir (bizimki yokmuş gibi) |
| `--unhandled-rejections=warn` veya `none` | uyarı, süreç yaşar | **süreç sonlanır**: dinleyicimiz Node'un bu seçimini geçersiz kılar |
| `--unhandled-rejections=strict` | süreç sonlanır | süreç sonlanır |
| worker thread | yalnız o thread için geçerli; uyarı | thread sonlanır, süreç yaşar |

**Yalnız uyarı olanlar** (tablodaki "kapının işi"):

1. Kapının kendi verdiği hata, **olduğu gibi** (sürücü hatası, `TenantTxClosedError`, …): transaction nasıl bitmiş olursa olsun, COMMIT'ten sonra da.
2. "İşaretli" bir transaction'ın `fn`'inden başlatılmış işin **herhangi bir** hatası; servisin çevirdiği hata da, sıradan bir programlama hatası da, transaction açıkken veya bittikten çok sonra. Node bunları ayıramaz. Transaction şu durumlarda işaretlidir:
   - bir deyimi başarısız olmuş veya bağlantısı kopmuş;
   - **commit edilmemiş** (`fn` hata verdiği için geri alınmış, hiçbir deyimi başarısız olmasa da) ve kapanan `tx`'i sonradan kullanılmış.

**Süreci sonlandıranlar** (tablodaki "ilgisiz"): geri kalan her şey. Özellikle:

- **Commit edilmiş** bir transaction'ın kapanan `tx`'ini kullanan ve aldığı `TenantTxClosedError`'ı kendi hatasına **çeviren**, beklenmeyen iş süreci **bütün tenant'lar için** sonlandırır. `fn`'den sonra yaşayan işe `tx` verilmez.
- Geri alınmış, hiçbir deyimi başarısız olmamış ve `tx`'i sonradan kullanılmamış bir transaction'dan gelen hata.

Süreç genelindeki ret politikasının sahibi composition root'tur: başka bir davranış isteyen kendi dinleyicisini ekler. Paketin iki kopyası yüklense de tek dinleyici çalışır. Tablo `scripts/ci/__tests__/start-up.db.test.ts` ile sabittir.

## Hazır olma (`ping()`)

`/health/ready` için: tenant yoktur, bu yüzden `withTenantTx` kullanılamaz. `ping()` havuzdan, rol denetimi güncel bir bağlantı alır ve tek sabit deyimi (`SELECT 1`) çalıştırır. Girdi almaz, veri döndürmez, havuzu dışa vermez. Bağlantı alınamazsa, rol denetimi başarısızsa (bir bağlantıdaki başarısızlık hepsini yeniden denetletir) veya `Db` kapalıysa `DbCheckError` ile reddeder; hangi türden olursa olsun açık bir transaction içinde `TenantTxRefusedError` verir. `AuthDb` aynı `ping()`'i taşır: iki havuzu olan süreç ikisi de cevap verince hazırdır. Bağlantı bekleme süresi iki kapıda da `POOL_WAIT_MS`'dir. `ping()` bütünüyle en geç 5 sn içinde sonuçlanır. Rol denetiminin ve açılıştaki pooler denemesinin her deyimi en çok 5 sn beklenir (`withTenantTx` aynı denetimi bekler); cevap vermeyen bağlantı havuza dönmez, kapatılır.

## Tenant bağlamı

`issueTenantContext(db, input)` girdiyi doğrular, dondurulmuş bir nesne döndürür ve onu **o `Db` için** kaydeder. `withTenantTx` yalnız bu nesnenin kendisini kabul eder; aynı alanları taşıyan düz nesne, kopya, proxy veya başka bir `Db` için verilmiş bağlam, bağlantı alınmadan `TenantContextError` ile reddedilir. Girdi yalnız veritabanında yeni doğrulanmış bir üyelikten ya da doğrulanmış bir iş zarfından gelir; istek gövdesinden, başlıktan veya araç argümanından asla. **İnceleme konusu:** `issueTenantContext`'i çağıranı adına çağıran bir sarmalayıcı fonksiyonu hiçbir kapı yakalamaz. Bağlamı yalnız composition root ve üyelik denetimi verir.

### Bağlam veritabanında nasıl kurulur

`BEGIN` ile aynı iletide `SET LOCAL search_path = pg_catalog, app, pg_temp` ve iki süre sınırı, ardından `SELECT app.open_tenant_transaction(tenant, actor)`: `app.tenant_id` ve `app.actor_id` değerlerini transaction kapsamında kurar ve aynı transaction'da **ikinci çağrıyı reddeder**. `app.actor_id`'yi kimin okuduğu aşağıdadır. `SECURITY DEFINER`'dır, çünkü `app_runtime` `set_config`'i çalıştıramaz (`infra/compose/initdb/per-database/database.sql`). Bu yüzden metin olarak verilen bir sorguyu çalıştıran hiçbir yerleşik fonksiyon tenant'ı veya `search_path`'i değiştiremez; koruma bir isim listesine dayanmaz. Açan deyim, veritabanının kurduğunu söylediği tenant'ı, aktörü ve `search_path`'i de döndürür; istenenle aynı değilse `fn` hiç çağrılmaz, bağlantı kapatılır ve `DbCheckError` (`opener`) döner. Kanıt: `test/opener.db.test.ts`, `test/start-up.db.test.ts`.

Bunun kapatmadığı: **ham bağlantı**. `SET LOCAL app.tenant_id = …` bir utility deyimidir ve her bağlantıda çalışır; `tx` onu göndermez, ham bağlantı da dışa verilmez. Giriş öncesi rolün kendi ayrı açıcısı vardır; bu fonksiyon değişmez.

## Giriş öncesi: `createAuthDb`

Karar ve gerekçe: [ADR-0025](../../docs/decisions/adr/0025-pre-login-database-role.md). `app_auth` rolüyle, kendi havuzu (varsayılan 3 bağlantı) ve kendi sır dosyasıyla bağlanır.

```ts
auth.withAuthTx((tx) => …);          // kimse adlandırılmadı: kişi aranır ve eklenir, kimse değiştirilemez; üyelik ve tenant görünmez
auth.withUserTx(userId, (tx) => …);  // bu kişi değiştirilebilir (durum, giriş kimliği); üyelikleri ve o tenant'lar okunur
```

- **Kurallar `withTenantTx` ile aynıdır, çünkü kod aynıdır** (`src/gate/runner.ts`): tek açık transaction, `await`, deyim filtresi, süre sınırları, hata tablosu, yakalanmamış ret dinleyicisi. `Db` ile `AuthDb` **iki yönde de iç içe açılmaz** (`NestedTenantTxError`). `AuthTx` ile `TenantTx` tip olarak birbirinin yerine geçmez.
- `withUserTx`, `app.user_id`'yi `app.open_user_transaction(uuid)` ile kurar ve geri okur; UUID olmayan değer bağlantı alınmadan `TenantContextError` verir. `withAuthTx` açıcı çağırmaz ve kimsenin adlandırılmadığını doğrular.
- Tenant açıcısı **askıya alınmış** tenant'ı da açar: durumu her istekte oturum katmanı denetler.
- `userId` doğrulanmış bir oturumdan ya da o anda yapılan aramadan gelir; istek gövdesinden asla.
- `search_path` transaction başına kurulur; değer `src/gate/auth-db.ts` içindeki `SEARCH_PATH` sabitidir; giriş kütüphanesinin tablolarını tutan `auth` şemasını da içerir ([ADR-0026](../../docs/decisions/adr/0026-auth-trial-result.md)).
- Açılış denetimleri `createDb` ile aynıdır. Beklenen fonksiyon listesi rolün kendi açıcısıdır; iki liste ayrık olduğu için **aynı rol iki havuza verilemez**.

## Açılış

API ayrıca `readStoredCatalogue(db)` ile izin kataloğunu tek deyimde okur ([izin kataloğu](../../docs/security/PERMISSION_CATALOGUE.md)). Tablo kilidi **beklenmez** (`lock_timeout` 1 ms): kilitliyse açılış `DbCheckError` (`55P03`) ile hemen biter.

`createDb` şunların hepsi doğruysa bir `Db` verir; hiçbir denetim atlanamaz:

1. PostgreSQL 18 veya üstü; yeni bağlantıda tenant, aktör veya kişi ayarı yok.
2. `assertRuntimeRole`: rol RLS'i atlayamaz ve dokunabildiği tablolarda RLS yürürlüktedir ([tablo sapması](#tablo-sapması)).
3. Bir istemcinin session ayarı ötekinde görünmüyor. Kanıt için iki istemcinin aynı sunucu bağlantısından geçtiği görülmelidir; 50 turda görülmezse ve bağlantı doğrudan değilse açılış **reddedilir**. Session modundaki bir pooler bu yüzden kabul edilmez. **PgBouncer dışındaki her pooler kullanılmadan önce ayrıca denenmelidir:** gerçek sunucu bağlantı kimliğini ileten ve ilk üç turda bağlantıyı sabitleyen bir pooler doğrudan bağlantı sanılabilir.
4. Deneme olarak açılıp geri alınan bir transaction istenen tenant ve aktörle açılıyor; açılamıyorsa hata `DbCheckError` (`opener`) olur ve yalnız SQLSTATE kodunu taşır.

Rol denetimi her yeni bağlantıda ve bir bağlantının son denetiminden `recheckIntervalMs` (varsayılan 60 sn, en çok 5 dk) sonra, transaction açılmadan önce yinelenir. Bir bağlantıda başarısız olursa bütün bağlantılar yeniden denetlenir. **Kalan pencere:** çalışma rolüne açılıştan sonra verilen bir yetki (ör. `BYPASSRLS`) bir sonraki denetime kadar **etkilidir** ve süren transaction'lar kesilmez.

Rol veritabanında `CREATE` ve `TEMPORARY` taşımamalıdır. Rol ayrıca `set_config`'i, sorgu metni çalıştıran yerleşikleri, `pg_settings` güncellemesini ve öteki oturumlara uzanan yerleşikleri (advisory kilit, oturum iptali ve sonlandırma, `pg_notify`, `pg_logical_emit_message`; `restricted-function`, `app_queue`'nun iki transaction kilidi dışında) çalıştıramamalı; `pg_catalog` dışında yalnız açıcıyı (ve `app_runtime` için, veritabanında varsa, `app.try_lock_tenant_topic`'i), yetkiyi devredemeden, çalıştırabilmelidir. Bu, iki rolün her biri için kendi açıcısıyla geçerlidir. Bir açıcıyı rolü ve sahibi dışında hiçbir rol, `set_config`'i `app_owner` dışında hiçbir rol çalıştıramamalı; `app` şemasının sahibi `app_owner` olmalıdır. Kendi bootstrap dosyamızla kurulmamış (ör. yönetilen) bir veritabanında `createDb` bu yüzden başlamaz; önce `infra/compose/initdb/per-database/database.sql` bir superuser ile `psql --single-transaction --set ON_ERROR_STOP=1 --file …` ile uygulanır (yeniden çalıştırılabilir). Bu iki seçenek olmadan çalıştırılmaz: `REVOKE` ile `GRANT` arasında uygulama yetkisiz kalır ve `psql` hatadan sonra devam eder. Yerelde `pnpm db:reset` yeter. Hata iletisi eksikleri yazar; bu çareyi yalnız dosyanın gerçekten onardığı durumlarda ekler. Dosyanın onaramadıkları: açıcının başka argüman tipli bir eşi (açılış reddedilir), başka argüman **adlı** bir açıcı (dosya hata verir ve yukarıdaki seçeneklerle hiçbir şey değiştirmez; önce eski fonksiyon silinir) ve dosyanın tanımadığı bir role verilmiş yetki (`test/drift.db.test.ts`).

### `SECURITY DEFINER` fonksiyon kuralları

Böyle bir fonksiyon `app_owner`'ın haklarıyla çalışır; yazımı şudur (sızıntı kapısı tanımı özetiyle sabitler):

- `SET search_path = ''` ve her fonksiyon ile tablo şemasıyla yazılır.
- **Tipler de şemasıyla yazılır** (`pg_catalog.text`, `pg_catalog.bool`, `pg_catalog.uuid`; parametre, dönüş, `DECLARE` ve cast). `search_path` boş olsa da PostgreSQL tip ve tablo adlarını önce `pg_temp`'te arar, PL/pgSQL de değişken ve cast tiplerini **çalışırken** çözer: geçici nesne oluşturabilen bir rol, aynı adlı bir domain koyup onun `CHECK`'ini fonksiyonun sahibi olarak çalıştırabilirdi. `boolean`, `integer` gibi anahtar sözcükler güvenlidir ama kural ayrım yapmaz.
- Bu yüzden hiçbir uygulama rolü veritabanında `TEMPORARY` taşıyamaz (`temporary-in-database`): `database.sql` onu alır, açılış denetimi ve sızıntı kapısı reddeder. PostgreSQL'in yeni veritabanı varsayılanı ise açıktır ve `CREATE DATABASE … TEMPLATE` geri almayı kopyalamaz.
- `EXECUTE` `PUBLIC`'ten alınır, yalnız adı yazılan role verilir.

### Rol denetimi ve kilitler

Denetim **hiçbir uygulama tablosunun kilidini beklemez**: policy ifadelerini tabloyu açmadan okur. Bir migration bir tabloyu ne kadar süre `ACCESS EXCLUSIVE` tutarsa tutsun, o tabloya dokunmayan transaction'lar, `ping()` ve yeni süreçler çalışmaya devam eder. Kanıt: `test/limits.db.test.ts`.

- **Bitirilemeyen denetim başarısız denetimdir;** ilk denetimde de, daha önce geçmiş bir bağlantının yinelenen denetiminde de. Önceki sonuç uzatılmaz (grace yoktur). Geriye yalnız PostgreSQL'in kendi kataloğunun kilitlenmesi kalır (ör. `VACUUM FULL pg_policy`); o sürede çağrılar `DbCheckError` (`connection`, `55P03`) verir ve kilit bırakılınca düzelir.
- Denetim kendi kısa transaction'ında, sunucu tarafı sınırlarla koşar (kilit 2 sn, deyim 4 sn, boşta 5 sn): sunucu işini bizden önce kendisi keser, bekleyen bağlantı kalmaz.
- Migration'ın yaptığı sapma commit edildiği anda görünür ve en geç bir `recheckIntervalMs` içinde reddedilir.

**Migration yazarı için:** kilit artık başka işleri durdurmaz, ama **kilitli tabloyu kullanan** her transaction bekler ve `statementTimeoutMs`'de (30 sn) `TenantTxAbortedError` ile düşer; beklerken havuzdan bir bağlantı tutar. Yeterince istek o tabloyu beklerse havuz dolar ve ilgisiz istekler de bağlantı bulamaz. Kilit kısa tutulur: tablo başına ayrı migration, uzun veri doldurma ayrı adımda. Mevcut bir tabloyu kilitleyen her migration önce `SET LOCAL lock_timeout` kurar: kilidi beklerken de arkasındaki bütün sorguları bekletir.

**Migration satır görmez.** `app_owner` olarak ve `FORCE` row-level security altında koşar; hiçbir policy ona uygulanmadığı için dolu bir tabloda 0 satır okur, hata da vermez. İki yerde sessizce yanlış sonuç verir:

- **Dolu tabloya eklenen foreign key** hiçbir satırı denetlemeden geçerli işaretlenir.
- **Veri dolduran `UPDATE`, `DELETE` ve `INSERT … SELECT`** hiçbir satıra dokunmaz.

Biçim: aynı dosyada, ifadenin **okuduğu veya yazdığı her tabloda** (foreign key'de hem referans veren hem referans verilen) önce `ALTER TABLE … NO FORCE ROW LEVEL SECURITY`, hemen sonra `ALTER TABLE … FORCE ROW LEVEL SECURITY`. Migration'lar tek transaction'da koşar: hata olursa hiçbiri uygulanmaz, `FORCE`'suz hal başka bir bağlantıya görünmez. Örnek ve test: `packages/organization/migrations/`, `packages/testing/test/database/active-keys-migration.db.test.ts`. `CHECK`, unique index ve `NOT NULL` bütün satırları zaten görür.

`pnpm db:check` yeni her dosyayı tek tek uygularken `FORCE`'lu ve sahibine her satırı gösteren policy'si olmayan tablolara, sahibinin okuma veya yazma planında hata veren geçici bir policy koyar (`scripts/ci/check-migrations/unseen-rows.ts`); `FORCE` geri konmamışsa da kırmızıdır. Tek istisna, denetleyecek satırı olmayan key'dir: `MATCH SIMPLE` (FULL değil) ve kolonlarından en az biri aynı dosyada nullable, default'suz ve generated olmadan eklenmiş; bu durumda dosya o tabloya hiçbir şey yazmamalı (`DO` bloğu ve çağrılan fonksiyon dahil), `FORCE`'u kaldırmamalı ve tabloyu yeniden yazdırmamalıdır. Aynı dosyada oluşturulan tabloya sonradan `ALTER TABLE … ADD … FOREIGN KEY` ile eklenen, `FORCE`'lu tabloyu gösteren key de reddedilir: key tablo tanımına yazılır.

**Sınır:** `db:check` hiçbir ifadeyi satır üzerinde koşturmaz; veri dolduran bir migration satırlı bir testle kanıtlanır (örnek: `packages/testing/test/database/active-keys-migration.db.test.ts`). Yalnız satır varken çalışan ifadeler (döngü, `IF EXISTS`, satır başına fonksiyon) planlanmaz; bunlar için `DO` blokları ve fonksiyon gövdeleri metin olarak taranır, bu tarama da çalışma anında kurulan tablo adlarını görmez. Döngünün, koşulun ve fonksiyonun dokunduğu her tabloda `FORCE` kaldırılır.

Metin taramasının da görmedikleri:

- `FORCE`'lu tabloyu yalnız okuyan ve `FORCE`'u kaldırılmış bir yazmanın satır başına çağırdığı fonksiyon: hiçbir satır okuyamadan bulduğunu yazdırır;
- satır koşulunun arkasındaki `CREATE TABLE AS` veya `ADD FOREIGN KEY` (key denetlenmeden geçerli kalır);
- view üzerinden yazma, ya da aynı dosyanın sonradan yeniden adlandırdığı tabloya yazma;
- sıradan bir string içindeki `$$`'dan sonraki gövde, `DO E'…'` ve `DO LANGUAGE … '…'` biçimleri;
- çalışma anında birleştirilen fiil veya tablo adı;
- dosyadan önce var olan trigger'ın gövdesi.

**PostgreSQL'in ana sürümü yükseltilirken** policy okuma testleri yeniden koşulur (`test/limits.db.test.ts`, "the policies the role check reads"; `test/drift.db.test.ts`): denetim, ifadelerin katalogda nasıl saklandığına dayanır.

### Tablo sapması

Rol denetimi, rolün **herhangi bir** yetkisi olan `app` ve `pgboss` tablolarında şunları reddeder:

| Özellik | Anlamı |
|---|---|
| `rls-disabled` | row-level security kapalı |
| `rls-not-forced` | açık ama `FORCE` yok |
| `open-policy` | role (doğrudan veya `PUBLIC` üzerinden) uygulanan permissive policy'nin `USING` veya `WITH CHECK` ifadesi yalnızca `true` ve kısa listede değil (iş kuyruğununkiler aynı dosyada, `reachOf`; `PRE_LOGIN_OPEN_POLICIES`, `src/role-assert.ts`; yalnız `app_auth` için: `app_user` üzerinde `look_up` ve `sign_up`, `platform_audit_event` üzerinde `append`) |

**`database.sql` bunları onarmaz;** ileti de bunu söyler: eksik migration'ları uygulayın veya tablo ve policy'leri migration'ların yazdığı duruma getirin. Bu en küçük denetimdir: `true` dışında bir ifadeyle gevşetilmiş policy, fazladan tablo yetkisi ve view burada görülmez. Role açık bir policy veren görev bu listeyi ve sızıntı kapısının izin listesini birlikte değiştirir. Migration, tabloyu ve RLS'ini aynı transaction'da kurar; aksi hâlde çalışan süreçler sonraki denetimde durur.

**Şema `auth`** (parola özetleri ve oturumlar): tenant havuzunun rolü bu şemada veya içindeki tablo, view ya da sequence'larda herhangi bir yetki taşıyorsa (`PUBLIC` üzerinden de) açılış `auth-schema-privilege` ile reddedilir. Şemanın hiç olmaması sorun değildir. `app_auth`'un oradaki yetkileri ve tabloların RLS'i açılışta denetlenmez; bunlar sızıntı kapısınındır.

**Şema `pgboss`** (bütün tenant'ların işleri, [packages/events](../events/README.md)): üç rolün her biri için tablo başına izin verilen yetkiler `src/role-assert.ts` içinde yazılıdır; sütun sütun; fazlası (`PUBLIC` üzerinden de) açılışı `queue-privilege` ile durdurur. RLS denetimi (`rls-disabled`, `rls-not-forced`, `open-policy`) bu tabloları da kapsar; işi tenant'ına ve kuyruğuna bağlayan iki policy yoksa veya yalnızca `true` ise açılış `missing-policy` ile reddedilir. `app_runtime` yalnız iş ekler ve abonelikleri okur, `app_auth` şemaya giremez (`pgboss-schema-privilege`). Policy'lerin tam metnini sızıntı kapısı sabitler.

**`createQueueDatabase`:** iş kütüphanesinin `app_queue` ile açılan kendi havuzu (varsayılan 4 bağlantı, doğrudan PostgreSQL). Aynı rol denetiminden geçer: her yeni bağlantıda ve dakikada bir. Rol `app` ve `auth` şemalarında hiçbir yetki taşıyamaz (`app-schema-privilege`, `auth-schema-privilege`) ve yalnız `pgboss.job_now()` çalıştırabilir. Kütüphanenin SQL metnini olduğu gibi çalıştırır; tenant kapısındaki "yalnız Kysely" kuralı **değişmez** ve handler'lar bu havuzu almaz.

**Extension:** fonksiyonlarını `PUBLIC`'in çalıştırabildiği bir extension (ör. `pg_trgm`) kurulursa uygulama **başlamaz**. İlk extension'ın yolu [sızıntı kapısı README'sinde](../testing/src/leak-gate/README.md#extension) anlatılır.

Sürücünün ortam değişkenleri (`PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, `PGPASSWORD`, `PGAPPNAME` …) etkisizdir; geçersiz kılınamayan `PGOPTIONS`, `PGREPLICATION` ve `PGBINARY` tanımlıysa `createDb` başlamaz. **TLS henüz yapılandırılmaz:** kararı ilk deployment görevi verir; o zamana kadar sürücü `PGSSLMODE` değişkenini izler.

Hata iletileri host, bağlantı metni ve sır içermez.

## `app.actor_id`

Transaction'ın aktörü: insanda **membership id**, ajanda service identity id, kendi işimizde `system:<ad>` (`actorId`, `src/gate/context.ts`). Veritabanında üç yer ona dayanır; biçimi değişirse hepsi aynı migration'da değişir:

- **Denetim kaydı:** `app.audit_event.actor_id` sütununun varsayılanıdır; `app_runtime` bu sütuna yazamaz ([audit](../audit/README.md)).
- **Operatör:** `withOperatorTransaction` (`@aibos/db/migrate`, `app_owner`, tek tenant) transaction'ı `system:operator` adıyla açar; `app.entitlement`'ın `operator_*` ve `app.audit_event`'in `operator_record` policy'leri bu ada bakar ([platform](../platform/README.md)). `app_runtime` de bu adla transaction açabilir (`{ type: 'system', name: 'operator' }`); reddedilen yalnız o adla olay eklemesidir (`operator_name_reserved`). Ayrılan yalnız bu tam dizgedir, benzer yazımlar değil.
- **İş kuyruğu:** `publish_own` policy'si bir işi yalnız zarfındaki aktör buysa kabul eder ([events](../events/README.md)).

## `isOpenedWith(tx, ctx)`

Açık bir tenant transaction'ının **bu context nesnesiyle** açılıp açılmadığını söyler (`$extendTables` ile yapılan tanıtıcılar dahil); kopyada, başka bir context'te ve kapanmış transaction'da `false`. Audit, aktörü bununla transaction'a bağlar.

## Audit migration'ları yalnız ileridir

`20261224100000_audit_event.sql` ve `..100100_platform_audit_event.sql` uygulandıktan sonra eski migration seti reddedilir ve `append` policy'sini tanımayan eski bir `createAuthDb` süreci rol denetiminde kalır (açılışta ve en geç `recheckIntervalMs` sonra). Önce eski süreçler durur, sonra migration, sonra yeni sürüm; sorun yeni bir migration ile ileri onarılır ([audit README](../audit/README.md)).

## Sınırlar

Kapı, süreç içindeki kötü niyetli koda karşı bir sandbox değildir: `pg`'yi kendisi açan kod buradan geçmez (lint ve sınır kuralı reddeder). `sql.lit` yalnız lint'te reddedilir; değeri kaçışlayarak metne yazar ve Kysely'nin JSON yardımcıları kullanır.
