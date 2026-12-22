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
- TLS'i araya girip açan bir proxy arkasındaysanız imaj derlemesi için `AIBOS_BUILD_CA_FILE` verin.

## Roller ve nedenleri

- `app_owner`: `app` şemasının sahibi; yalnız migration çalıştırır, pooler üzerinden bağlanamaz.
- `app_runtime`: uygulamanın bağlandığı rol. Hiçbir nesnenin sahibi ve hiçbir rolün üyesi değildir, RLS'i atlayamaz. `app_owner`'ın `app` şemasında açtığı tablolarda yalnız `SELECT, INSERT, UPDATE, DELETE` alır.
- `app_auth`: tenant seçilmeden önceki giriş rolü. Şimdilik `app` şemasında hiçbir yetkisi yoktur.

Tablo sahibi ve süper kullanıcı RLS'i atlayabildiği için uygulama bu kimliklerle çalışmaz; `packages/db` içindeki `assertRuntimeRole` bunu denetler. Bootstrap süper kullanıcısı yalnız ilk kurulum içindir (testler red durumlarını kurmak için kullanır).

Pooler her transaction sonunda bağlantıyı `DISCARD ALL` ile sıfırlar. Bu ayar kaldırılırsa session düzeyi `SET` sonraki istemciye taşınır.

## Sırlar

Parolalar `compose/.secrets/` altında dosyadır (git dışı, mod 600), `scripts/dev/gen-dev-secrets` üretir. Compose ortam değişkenlerinde ve depoda parola yoktur.

## Sıfırlama

```sh
pnpm db:reset   # container'ları ve volume'u siler; proje adı -dev veya -ci ile bitmiyorsa reddeder
```

Roller yalnız boş cluster'da kurulur. `initdb/` değişirse ya da `.secrets/` silinirse (veya volume başka bir worktree'den kalmışsa) `db:reset` gerekir.
