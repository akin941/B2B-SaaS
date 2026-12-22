# infra

Altyapı tanımları. Şimdilik yalnız yerel veritabanı ortamı (`compose/`); geliştirici ve CI aynı tanımı kullanır.

## Başlatma

```sh
pnpm install --frozen-lockfile
pnpm db:up      # parolaları yoksa üretir, başlatır, sağlıklı olana kadar bekler
pnpm test:db    # entegrasyon testleri
pnpm db:down    # durdurur; veri kalır
```

- PostgreSQL 18: `127.0.0.1:55432`, veritabanı `aibos`.
- PgBouncer (transaction mode): `127.0.0.1:56432`; yalnız `app_runtime` ve `app_auth` bağlanabilir.
- Port ve proje adı: `compose/.env.example` dosyasını `compose/.env` olarak kopyalayın.
- TLS'i araya girip açan bir proxy arkasındaysanız imaj derlemesi için `AIBOS_BUILD_CA_FILE` verin. Dosya varsayılan CA paketinin **yerine geçer**; tam bir paket olmalıdır (genel CA'lar + proxy'ninki).

## Roller ve nedenleri

- `app_owner`: `app` şemasının sahibi; yalnız migration çalıştırır, pooler üzerinden bağlanamaz.
- `app_runtime`: uygulamanın bağlandığı rol. Hiçbir nesnenin sahibi ve hiçbir rolün üyesi değildir, RLS'i atlayamaz. `app_owner`'ın `app` şemasında açtığı tablolarda yalnız `SELECT, INSERT, UPDATE, DELETE` alır.
- `app_auth`: tenant seçilmeden önceki giriş rolü. Şimdilik `app` şemasında hiçbir yetkisi yoktur.

Tablo sahibi ve süper kullanıcı RLS'i atlayabildiği için uygulama bu kimliklerle çalışmaz; `packages/db` içindeki `assertRuntimeRole` bunu denetler. Bootstrap süper kullanıcısı yalnız ilk kurulum içindir (testler red durumlarını kurmak için kullanır).

### RLS dışında kalan yollar

- `app_owner`'ın `app` şemasındaki tablo varsayılanı **view ve materialized view**'ları da kapsar; bunlarda RLS tanımlanamaz. İlk uygulama nesnesinden önce katalog kapısı (H-09) kurulmuş olmalıdır; migration kayıt tablosuna (H-07) `app_runtime` erişememelidir.
- `app_owner`'ın açtığı fonksiyonlar açıkça `GRANT` edilmeden çalıştırılamaz.
- Uygulama rolleri large object oluşturamaz ve yazamaz; `postgres` ve `template1` veritabanlarına bağlanamaz.
- `assertRuntimeRole` yetkileri, sahiplikleri ve kayıtlı rol/veritabanı ayarlarını da denetler; beklenen ayarlar `allowedRoleSettings` ile `ad=değer` olarak verilir. `app.*`, `row_security`, `role`, `session_authorization` ve `search_path` hiçbir zaman izin listesine alınamaz.
- `app_runtime` kendi üzerinde bazı ayarları (`search_path`, `statement_timeout` …) kalıcı yapabilir ve parolasını değiştirebilir (PostgreSQL davranışı); `app.*` varsayılanı ise reddedilir.

### Pooler neyi garanti eder

`server_reset_query = DISCARD ALL` ile `server_reset_query_always = 1` her transaction sonunda sunucu bağlantısını sıfırlar:

- Bir istemcinin session durumu (`app.*` dahil hiçbir ayar, temporary tablo, advisory lock) **başka istemciye geçmez**.
- `app.*` ayarları ve PostgreSQL'in bildirmediği ayarlar (ör. `statement_timeout`) aynı istemcide de sonraki transaction'a kalmaz.
- **Tam sıfırlama değildir:** PgBouncer (1.26.1 ile gözlenen) şu ayarları istemci başına hatırlar ve `DISCARD ALL` sonrasında **aynı istemciye** yeniden uygular: `search_path`, `default_transaction_read_only`, `TimeZone`, `DateStyle`, `IntervalStyle`, `application_name`, `standard_conforming_strings`, `client_encoding`.

Bu davranış `pooler.db.test.ts` ile sabitlenmiştir. Başka bir pooler veya yönetilen proxy kullanılmadan önce yeniden test edilmelidir.

## Sırlar

Parolalar `compose/.secrets/` altında dosyadır (git dışı, mod 600), `scripts/dev/gen-dev-secrets` üretir. Compose ortam değişkenlerinde ve depoda parola yoktur.

## Sıfırlama

```sh
pnpm db:reset   # container'ları ve volume'u siler; proje adı -dev veya -ci ile bitmiyorsa reddeder
```

Roller yalnız boş cluster'da kurulur. `initdb/` değişirse ya da `.secrets/` silinirse (veya volume başka bir worktree'den kalmışsa) `db:reset` gerekir.
