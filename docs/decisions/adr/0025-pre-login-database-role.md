# ADR-0025 — Giriş öncesi sorgular için ayrı veritabanı rolü ve kendi açıcısı

- Durum: Accepted (owner, 2026-12-29)
- Tarih: 2026-12-23
- Karar veren: owner; öneri ve ara karar koordinatörün
- İlgili: D-066, D-026, D-061, D-062, [ADR-0014](0014-auth-behind-port-better-auth.md), [ADR-0021](0021-tenancy-shared-schema-rls.md), [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §2, §4.1, [DOMAIN_MODEL](../../data/DOMAIN_MODEL.md) §8 soru 2

## Bağlam

Girişte ve tenant seçerken sunucu, henüz bir tenant bağlamı yokken "bu kişi kim" ve "hangi tenant'lara ait" sorularını sorar. `app_user` globaldir, `membership` ise tenant tablosudur; bir kişinin üyelikleri birden çok tenant'tadır. `app_runtime` tenant'lar arası okuyamaz ve okuyamamalıdır.

A1-01'in güvenlik incelemesi ayrıca şunu gösterdi: sorguyu metin parametresinden çalıştıran yerleşik fonksiyonlar (`query_to_xml`, `ts_stat`, `ts_rewrite`), bir `SELECT` içinden `set_config` çağırıp transaction ortasında tenant'ı değiştirebiliyordu. Bu yüzden `set_config` hiçbir uygulama rolünde yoktur ve bağlamı yalnız bir açıcı fonksiyon kurar.

## Karar

1. **İkinci giriş rolü `app_auth`**, kendi küçük havuzu ve kendi sır dosyasıyla. `app_runtime` ile aynı niteliktedir: RLS'i atlayamaz, hiçbir şeyin sahibi veya üyesi değildir, üzerinde kayıtlı ayar (`search_path` dahil) yoktur. Yetkileri:

   | Nesne | `app_auth` |
   |---|---|
   | `app.app_user` | Herkeste `SELECT` ve `INSERT` (arama ve kayıt kimse adlandırılmadan yapılır); `UPDATE` yalnız transaction'ın açıldığı kişide ve yalnız `status, auth_issuer, auth_subject, version, updated_at` sütunlarında; `DELETE` yok |
   | `app.membership` | `id, tenant_id, user_id, type, status` sütunlarında `SELECT`, yalnız transaction'ın açıldığı kişinin satırları; yazma yok. Sonradan eklenen sütun, adıyla yetki verilene kadar okunamaz (A1-02b) |
   | `app.tenant` | `id, slug, name, locale, status` sütunlarında `SELECT`, yalnız o kişinin üyesi olduğu tenant'lar |

   Unutulan bir `WHERE` böylece kimseyi ya da yalnız adlandırılan kişiyi değiştirir. Kimlik (`id`) ve e-posta bu rolle değişmez: **e-posta değişikliği ileride ayrı bir yol gerektirir.** `app.app_user` yetkileri iki rolde de sütun sütundur; sonradan eklenen sütunu, yetkisi ve kapının listesi yazılana kadar kimse okuyamaz.
2. **Kendi açıcısı `app.open_user_transaction(uuid)`**: `app.user_id`'yi transaction kapsamında bir kez kurar, ikinci çağrıyı reddeder, başka hiçbir şey yapmaz. Yalnız `app_auth` çalıştırabilir; tenant açıcısını (`app.open_tenant_transaction`) çalıştıramaz, `app_runtime` da bunu çalıştıramaz.
3. **Bu iki açıcı veritabanındaki tek `SECURITY DEFINER` fonksiyonlardır.** Nedeni yalnız yukarıdaki açıktır: rolün kendisinde olmayan `set_config` hakkıyla tek bir ayarı kurarlar. Hiçbir satır okumaz, hiçbir satır yazmazlar; tanımları sızıntı kapısında özetle sabittir.

   > **Not (2026-12-24, H-17):** 3. maddedeki "tek" artık doğru değildir; `SECURITY DEFINER` fonksiyon üçtür. İki açıcıya `app.try_lock_tenant_topic(text)` eklendi (`packages/organization/migrations`, yalnız `app_runtime`). Nedeni: advisory kilit fonksiyonları uygulama rollerinden alındı, çünkü anahtarı kendisi seçen bir deyim başka tenant'ın veya iş kuyruğunun kilidini tutabiliyordu. Fonksiyon anahtarı transaction'ın tenant'ı ile kapalı listedeki konudan üretir, beklemez, hiçbir satır okumaz ve yazmaz; `app_owner`'ın `pg_try_advisory_xact_lock(bigint)` hakkıyla çalışır ve tanımı sızıntı kapısında özetle sabittir. Onay sorusunda ayrıca anılmadı; owner'a ayrıca gösterilir ([HANDOVER](../../roadmap/HANDOVER.md)).

4. Uygulama tarafında `createAuthDb`, `createDb` ile **aynı kodu** kullanır (açılış denetimleri, süre sınırları, deyim filtresi, geri okuma). İki tür iç içe açılamaz.

## `app_runtime` bu tablolarda ne yapar

| Tablo | Yetki |
|---|---|
| `app.tenant` | `SELECT`, `INSERT`; `UPDATE` yalnız `name, locale, version, updated_at` |
| `app.app_user` | tenant'ın üyelerinde `SELECT (id, email, display_name, status)`; nasıl giriş yaptıkları görünmez |
| `app.membership` | `SELECT`, `INSERT`; `UPDATE` yalnız `status, version, updated_at`; `DELETE` yok, üyelik durumla biter |

Askıya alınmış tenant kendini açamaz. **Askıya alma ve yeniden açma ayrı bir platform yolu gerektirir; henüz yoktur.** Tenant açıcısı askıdaki tenant'ı da açar: oturum katmanı tenant'ın durumunu **her istekte** denetlemelidir.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| `app_runtime` bütün `app_user`'ı okusun | Her tenant sorgusu bütün kullanıcıları listeleyebilirdi |
| Tenant'lar arası **okuyan** `SECURITY DEFINER` fonksiyon | Satırları RLS dışında okur; içindeki tek hata bütün tenant'ları açar. Güvenlik §4.1 bunları en aza indirir |
| `BYPASSRLS` rolü | Tek bir unutulan koşul bütün tenant'ları açar |
| Tenant açıcısını genişletmek | İki rol aynı fonksiyonu paylaşır; biri ötekinin bağlamını kurabilirdi |
| `app_auth`'a `set_config` vermek | Metinden sorgu çalıştıran bir yol kişiyi transaction ortasında değiştirebilirdi |

## Sonuçlar

- Kolaylaşan: giriş öncesi yolun neyi görebildiği katalogdan okunur ve testle sabittir; `app_runtime`'ın tenant sınırı değişmez.
- Zorlaşan: sunucu iki havuz ve iki sır yönetir; giriş öncesi okunacak her yeni tablo bir policy, bir yetki ve sızıntı kapısında bir girdi ister.

### Kabul edilen sınırlar

1. **Giriş öncesi rol herkesi okur ve sırayla herkesi açabilir.** Aramayı e-posta ve kimlikle yapmak bunu gerektirir. Yukarıdaki daraltma hatayı durdurur, rolü ele geçiren kötü niyetli kodu durdurmaz: o, her kişi için ayrı bir transaction açabilir. Tabloda iş verisi yoktur.
2. **Tenant oturumu, iç kimliğini bildiği bir kişiyi kendi tenant'ına ekleyip adını ve e-postasını okuyabilir.** Kimlik gizli sayılamaz: `app_runtime` olarak **ham SQL** çalıştırabilen biri, RLS bütün satırları gizlese de planlayıcı tahminlerinden (`EXPLAIN`) kimliği bulabilir (incelemede 20.000 kişide 127 sorgu). Kapı `EXPLAIN`'i ve ham SQL'i reddeder; sıradan modül kodu bunu yapamaz. `createMembership` ayrıca bir kimliğin var olup olmadığını söyler. Asıl çözüm, kişinin onayının giriş öncesi yoldan alınmasıdır (davet görevi); o zamana kadar kabul edilmiştir.
3. **`app_runtime` kendi tenant'ının üyelerinin adını ve e-postasını okur.** Üye listesi bunu gerektirir.
4. **Açılış yalnız en küçük tablo denetimini yapar:** rolün dokunabildiği her tabloda RLS açık ve zorlanmış mı, kısa liste dışında `true` olan bir policy var mı. Başka biçimde gevşetilmiş bir policy veya fazladan verilmiş bir tablo yetkisiyle uygulama **başlar**; bunları sızıntı kapısı, sıfırdan kurulan veritabanında yargılar. İncelenmiş metin ve yetkilerle tam karşılaştırma ayrı bir görevdir.
5. **Bağlam, kimliği seçen koda güvenir:** `withUserTx`'e verilen kişi doğrulanmış oturumdan gelmelidir; veritabanı bunu bilemez.

### Diğer

- `search_path` değeri `pg_catalog, app, auth, pg_temp`'tir (`packages/db/src/gate/auth-db.ts`, `SEARCH_PATH`). `auth` şemasındaki yetkiler: [ADR-0026](0026-auth-trial-result.md).

## Uygulama notları

- A1-02a: rol, açıcı, `createAuthDb`, üç tablo ve kapı genişletmesi.
- Kendi bootstrap dosyamızla kurulmamış veritabanında uygulama başlamaz; `database.sql` yeniden uygulanır (yerelde `pnpm db:reset`).
