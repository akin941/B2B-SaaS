# infra

Altyapı tanımları. Şimdilik yalnız yerel veritabanı ortamı (`compose/`); geliştirici ve CI aynı tanımı kullanır.

## Başlatma

```sh
pnpm install --frozen-lockfile
pnpm db:up      # parolaları yoksa üretir, başlatır, sağlıklı olana kadar bekler
pnpm test:db    # entegrasyon testleri
pnpm test:leak  # sızıntı kapısı: katalog, davranış, mutation (tenant izolasyonu)
GATE_DB=1 pnpm gate # tüm kapı, veritabanı adımıyla (db:up, test:db, test:leak, db:check)
pnpm db:down    # durdurur; veri kalır
```

- PostgreSQL 18: `127.0.0.1:55432`, veritabanı `aibos`.
- PgBouncer (transaction mode): `127.0.0.1:56432`; yalnız `app_runtime` ve `app_auth` bağlanabilir (veritabanı adı olduğu gibi iletilir). İş kuyruğunun rolü `app_queue` ve worker doğrudan PostgreSQL'e bağlanır.
- Port ve proje adı: `compose/.env.example` dosyasını `compose/.env` olarak kopyalayın.
- TLS'i araya girip açan bir proxy arkasındaysanız imaj derlemesi için `AIBOS_BUILD_CA_FILE` verin. Dosya varsayılan CA paketinin **yerine geçer**; tam bir paket olmalıdır (genel CA'lar + proxy'ninki). Verilmezse imajın kendi CA paketi kullanılır (depodaki boş `pgbouncer/no-extra-ca` dosyası "ek CA yok" demektir).

## Migration yazma, uygulama ve denetleme

Migration, tabloya sahip paketin içinde düz bir SQL dosyasıdır: `packages/<ad>/migrations/<YYYYMMDDHHMMSS>_<snake_case_ad>.sql` (modüller için `modules/<ad>/migrations/`). Yalnız ileri yönlüdür (geri alma yeni bir migration'dır), nesneleri şema adıyla yazar (`app.…`) ve `BEGIN`/`COMMIT`/`ROLLBACK` içermez: bekleyen dosyaların tümü tek transaction'da uygulanır, biri hata verirse hiçbiri uygulanmaz. Uygulanmış dosya değiştirilemez, silinemez; yeni dosyanın zaman damgası hepsinden sonra olmalıdır. Role veya veritabanına ayar yazılmaz (`SET LOCAL` kullanın).

```sh
pnpm db:migrate                  # app_owner olarak, doğrudan PostgreSQL'e (pooler'a değil) uygular
pnpm db:sync-catalogue           # migration'lardan sonra, süreçlerden önce (docs/security/PERMISSION_CATALOGUE.md)
# Kataloğu getiren sürüm yalnız ileridir: eski süreçler önce durdurulur.
pnpm db:check --base origin/next # önceki sürümü bozacak bir değişiklik var mı?
```

Migration'da yasak olanlar (koşucu reddeder, hiçbir şey uygulanmaz): kayıt şeması `migrations` üzerinde herhangi bir değişiklik (yetki, satır, nesne, ona bağlanan view veya tablo) ve rol ya da veritabanı değişikliği (parola, rol özellikleri, üyelik, kayıtlı ayar). Commit anına iş bırakılamaz: ertelenmiş trigger'lar her dosyadan sonra hemen çalıştırılır (yeniden erteleyen reddedilir), `WITH HOLD` cursor'lar çalıştırılmadan kapatılır. Hata mesajı yalnız dosya adını, SQLSTATE kodunu ve varsa satır/sütunu verir; sunucunun değer içerebilen metni için `pnpm db:migrate --verbose` kullanılır. Koşucu PgBouncer portuna yönlendirilmemelidir (session düzeyi advisory lock transaction pooling'de çalışmaz); bunu kendisi algılamaz.

`db:check` geçici veritabanlarında (yalnız yerel ve `-dev`/`-ci` projeleri) head migration'larını sıfırdan ve önceki sürümün (hedef dalla merge base) üzerine uygular. Neyin kırmızı olduğu, `contract` ve `isolation` açıklamaları, sırası bozulan migration'ın onarımı ve denetimin sınırları: [docs/process/CI_GATES.md](../docs/process/CI_GATES.md#dbcheck-kuralları).

## Sentetik veriyle doldurma

```sh
pnpm db:migrate
pnpm db:sync-catalogue
pnpm db:seed    # iki örnek tenant: organizasyon ağacı, kişiler, üyelikler, parolalar
```

`db:seed` uygulamanın iki kapısından yazar (`app_runtime`, `app_auth`; owner veya superuser yok) ve yalnız tenant kısa adlarını, sentetik e-posta adreslerini ve parola dosyasının yolunu yazdırır. Her kişiye rastgele bir parola verir ve bunları `compose/.secrets/fixture-users.json` dosyasına yazar (git dışı, mod 600); parola yazdırılmaz. Kişi başına bir parola özeti hesaplanır, bu yüzden 10–20 saniye sürer. Komut `scripts/dev/seed.ts`'tir: test paketini ve giriş bağdaştırıcısını birlikte içe aktarabilen tek dosyadır ve onu hiçbir dosya içe aktaramaz. Host loopback değilse veya Compose proje adı `-dev` ya da `-ci` ile bitmiyorsa bağlanmadan reddeder; veritabanında **herhangi bir kişi** veya örnek tenant'ın kimliği/kısa adı varsa da reddeder. **Ya tamamı ya sıfırlama:** doldurma birkaç transaction'dır ve kaldığı yerden sürmez; yarıda kalırsa `pnpm db:reset`, ardından `db:up`, `db:migrate`, `db:seed`. Görülmeyen boşluk: yalnız kişisi olmayan, başka kimlik ve kısa adlı tenant'lar taşıyan bir veritabanı fark edilmez (hiçbir uygulama rolü başkasının tenant'ını göremez).

Testler için `@aibos/testing` içindeki `withSeededDatabase()` bütün migration'ları ve aynı veriyi taşıyan geçici bir veritabanı verir; Vitest yapılandırmasına `globalSetup: ['../testing/src/database/seeded-setup.ts']` eklenince koşu başına bir şablon kurulur ve her dosya onu kopyalar.

## Roller ve nedenleri

- `app_owner`: `app` şemasının sahibi; yalnız migration çalıştırır, pooler üzerinden bağlanamaz. Migration'ların yeni şema (`migrations` kayıt şeması dahil) açabilmesi için veritabanında `CREATE` yetkisi vardır.
- `app_runtime`: uygulamanın bağlandığı rol. Hiçbir nesnenin sahibi ve hiçbir rolün üyesi değildir, RLS'i atlayamaz. `app_owner`'ın `app` şemasında açtığı tablolarda yalnız `SELECT, INSERT, UPDATE, DELETE` alır.
- Hiçbir uygulama rolü `set_config`'i çalıştıramaz: tenant ve giriş öncesi kişi birer ayardır ve `SELECT` içinden ayar değiştirmenin tek yolu odur. Her rolün kendi açıcısı vardır ve ötekininkini çalıştıramaz: `app_runtime` için `app.open_tenant_transaction`, `app_auth` için `app.open_user_transaction` ([packages/db/README.md](../packages/db/README.md)). Fonksiyonlar migration'da değil `database.sql`'dedir, çünkü yanlarındaki `REVOKE` superuser ister ve birlikte anlamlıdır. `SET LOCAL` utility deyimi ham bağlantıda herkese açıktır.
- `app_queue`: iş kütüphanesinin rolü ([packages/events](../packages/events/README.md)). `database.sql` ona hiçbir şey vermez; yetkisi yalnız `pgboss` şemasındadır ve onu oradaki migration yazar. `app` ve `auth` şemalarını kullanamaz, tenant veya kişi açamaz. Bu rol eklenmeden önce kurulmuş cluster'da migration durur: yerelde `pnpm db:reset`, başka yerde rol, `initdb/10-roles.sh` içindeki özelliklerle superuser tarafından oluşturulur ve `database.sql` yeniden çalıştırılır.
- **Öteki oturumlara uzanan veya geri alınamayan yerleşikler kapalıdır:** advisory kilitler, `pg_cancel_backend`, `pg_terminate_backend`, `pg_notify`, `pg_logical_emit_message`. `database.sql` bunları `PUBLIC`'ten ve dört rolden alır; `app_queue`'ya yalnız kuyruk kütüphanesinin iki transaction kilidini, `app_owner`'a migration koşucusunun session kilidini ve `app.try_lock_tenant_topic`'in kullandığını geri verir. `app_runtime` yalnız bu fonksiyonla kilitler: anahtar, transaction'ın tenant'ı ile kapalı listedeki konudan üretilir. Kilit **bırakan** fonksiyonlar açık kalır (alınamayan kilit bırakılamaz). Kurulu bir veritabanı için sıra:
  1. `api` ve worker süreçlerinin hepsi durdurulur.
  2. Migration'lar çalışır.
  3. `database.sql` superuser olarak yeniden çalıştırılır.
  4. Yeni kod başlatılır.

  Sıra atlanamaz. Migration çalışınca **eski `api` hiç başlamaz** (`app_runtime`'da tanımadığı bir fonksiyon görür), çalışmakta olanı da en geç bir dakika içinde, sonraki rol denetiminde her isteği reddeder. Yeni kod `database.sql` çalışmadan başlamaz (`restricted-function`).

  **Basit bir geri dönüş yoktur:** eski `database.sql`'i yeniden çalıştırmak bir şey değiştirmez (geri alınan yetkileri vermez), eski migration komutu "Applied migration is missing" diyerek reddeder ve eski kod yine başlamaz. Geri dönmek kodu geri almak değil, fonksiyonu kaldıran **yeni bir ileri migration** (ve gerekiyorsa yetkileri veren yeni bir `database.sql`) demektir.
- `database.sql`'in önceki bir sürümüyle kurulmuş bir veritabanında (ör. `app_auth`'un açıcısı yoksa) uygulama başlamaz: yerelde `pnpm db:reset`, başka yerde `database.sql`'i superuser ile yeniden çalıştırmak gerekir (`psql --single-transaction --set ON_ERROR_STOP=1 --file …`).
- **`database.sql` her nesnenin yetkisini ve varsayılan yetkileri önce sıfırlar, sonra verir.** Tablo, policy ve tablo yetkilerine dokunmaz: onlar migration'larındır. Yeni bir yetki aynı nesnenin sıfırlamasından **sonra** ve bu dosyada yazılır. `app` şemasının kendisine bir migration'la verilen yetki, dosya yeniden çalıştırılınca silinir.
- Fonksiyonlarını `PUBLIC`'in çalıştırabildiği bir extension da açılışı durdurur (ör. `pg_trgm`). İlk extension'ın yolu: [sızıntı kapısı README'si](../packages/testing/src/leak-gate/README.md#extension).
- `app_auth`: tenant seçilmeden önceki giriş rolü ([ADR-0025](../docs/decisions/adr/0025-pre-login-database-role.md)). `app` şemasını kullanır, kendi açıcısını çalıştırır; tablo yetkilerini yalnız migration'lar açıkça verir (varsayılan yetkisi yoktur) ve sızıntı kapısının izin listesi tam olarak sabitler.

Tablo sahibi ve süper kullanıcı RLS'i atlayabildiği için uygulama bu kimliklerle çalışmaz; `packages/db` içindeki `assertRuntimeRole` bunu denetler. Bootstrap süper kullanıcısı yalnız ilk kurulum içindir (testler red durumlarını kurmak için kullanır).

### RLS dışında kalan yollar

- `app_owner`'ın `app` şemasındaki tablo varsayılanı **view ve materialized view**'ları da kapsar; bunlarda RLS tanımlanamaz. İlk uygulama nesnesinden önce katalog kapısı (H-09) kurulmuş olmalıdır; migration kayıt tablosuna (H-07) `app_runtime` erişememelidir.
- `app_owner`'ın açtığı fonksiyonlar açıkça `GRANT` edilmeden çalıştırılamaz.
- Uygulama rolleri large object oluşturamaz ve yazamaz; `postgres` ve `template1` veritabanlarına bağlanamaz.
- `assertRuntimeRole` yetkileri, sahiplikleri ve kayıtlı rol/veritabanı ayarlarını da denetler; beklenen ayarlar `allowedRoleSettings` ile `ad=değer` olarak verilir. `app.*`, `row_security`, `role`, `session_authorization`, `search_path`, `session_preload_libraries` ve `local_preload_libraries` hiçbir zaman izin listesine alınamaz.
- `app_runtime` kendi üzerinde bazı ayarları (`search_path`, `statement_timeout` …) kalıcı yapabilir ve parolasını değiştirebilir (PostgreSQL davranışı); `app.*` varsayılanı ise reddedilir.

### Pooler neyi garanti eder

`server_reset_query = DISCARD ALL` ile `server_reset_query_always = 1` her transaction sonunda sunucu bağlantısını sıfırlar:

- Bir istemcinin session durumu (`app.*` dahil hiçbir ayar, temporary tablo, advisory lock) **başka istemciye geçmez**.
- `app.*` ayarları ve PostgreSQL'in bildirmediği ayarlar (ör. `statement_timeout`) aynı istemcide de sonraki transaction'a kalmaz.
- **Tam sıfırlama değildir:** PgBouncer (1.26.1 ile gözlenen) şu ayarları istemci başına hatırlar ve `DISCARD ALL` sonrasında **aynı istemciye** yeniden uygular: `search_path`, `default_transaction_read_only`, `TimeZone`, `DateStyle`, `IntervalStyle`, `application_name`, `standard_conforming_strings`, `client_encoding`.

Bu davranış `pooler.db.test.ts` ile sabitlenmiştir. Başka bir pooler veya yönetilen proxy kullanılmadan önce yeniden test edilmelidir.

## Sırlar

Parolalar ve oturum cookie'lerini imzalayan sır (`auth_secret`) `compose/.secrets/` altında dosyadır (git dışı, mod 600), `scripts/dev/gen-dev-secrets` üretir. Compose ortam değişkenlerinde ve depoda parola yoktur.

## Sıfırlama

```sh
pnpm db:reset   # container'ları ve volume'u siler; proje adı -dev veya -ci ile bitmiyorsa reddeder
```

Roller yalnız boş cluster'da kurulur. `initdb/` değişirse ya da `.secrets/` silinirse (veya volume başka bir worktree'den kalmışsa) `db:reset` gerekir; `db:up` her uygulama rolüyle bu worktree'nin parolalarıyla giriş dener ve olmazsa bunu söyleyerek hata verir. Veritabanı başına kurulum `initdb/per-database/database.sql` dosyasındadır; test veritabanları da aynı dosyayı kullanır.
