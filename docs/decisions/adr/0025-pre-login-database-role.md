# ADR-0025 — Giriş öncesi sorgular için ayrı veritabanı rolü ve kendi açıcısı

- Durum: Proposed
- Tarih: 2026-12-23
- Karar veren: owner (onay artım sonunda); öneri ve ara karar koordinatörün
- İlgili: D-026, D-061, D-062, [ADR-0014](0014-auth-behind-port-better-auth.md), [ADR-0021](0021-tenancy-shared-schema-rls.md), [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §2, §4.1, [DOMAIN_MODEL](../../data/DOMAIN_MODEL.md) §8 soru 2

## Bağlam

Girişte ve tenant seçerken sunucu, henüz bir tenant bağlamı yokken "bu kişi kim" ve "hangi tenant'lara ait" sorularını sorar. `app_user` globaldir, `membership` ise tenant tablosudur; bir kişinin üyelikleri birden çok tenant'tadır. `app_runtime` tenant'lar arası okuyamaz ve okuyamamalıdır.

A1-01'in güvenlik incelemesi ayrıca şunu gösterdi: sorguyu metin parametresinden çalıştıran yerleşik fonksiyonlar (`query_to_xml`, `ts_stat`, `ts_rewrite`), bir `SELECT` içinden `set_config` çağırıp transaction ortasında tenant'ı değiştirebiliyordu. Bu yüzden `set_config` hiçbir uygulama rolünde yoktur ve bağlamı yalnız bir açıcı fonksiyon kurar.

## Karar

1. **İkinci giriş rolü `app_auth`**, kendi küçük havuzu ve kendi sır dosyasıyla. `app_runtime` ile aynı niteliktedir: RLS'i atlayamaz, hiçbir şeyin sahibi veya üyesi değildir, üzerinde kayıtlı ayar (`search_path` dahil) yoktur. Yetkileri:

   | Nesne | `app_auth` |
   |---|---|
   | `app.app_user` | `SELECT`, `INSERT`, `UPDATE`; `DELETE` yok |
   | `app.membership` | `SELECT`, yalnız transaction'ın açıldığı kişinin satırları; yazma yok |
   | `app.tenant` | `id, slug, name, locale, status` sütunlarında `SELECT`, yalnız o kişinin üyesi olduğu tenant'lar |

2. **Kendi açıcısı `app.open_user_transaction(uuid)`**: `app.user_id`'yi transaction kapsamında bir kez kurar, ikinci çağrıyı reddeder, başka hiçbir şey yapmaz. Yalnız `app_auth` çalıştırabilir; tenant açıcısını (`app.open_tenant_transaction`) çalıştıramaz, `app_runtime` da bunu çalıştıramaz.
3. **Bu iki açıcı veritabanındaki tek `SECURITY DEFINER` fonksiyonlardır.** Nedeni yalnız yukarıdaki açıktır: rolün kendisinde olmayan `set_config` hakkıyla tek bir ayarı kurarlar. Hiçbir satır okumaz, hiçbir satır yazmazlar; tanımları sızıntı kapısında özetle sabittir.
4. Uygulama tarafında `createAuthDb`, `createDb` ile **aynı kodu** kullanır (açılış denetimleri, süre sınırları, deyim filtresi, geri okuma). İki tür iç içe açılamaz.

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
- Kabul edilen risk: `app_auth` bütün `app_user` satırlarını okuyabilir ve yazabilir; e-postayla arama bunu gerektirir. Tabloda iş verisi yoktur.
- Kabul edilen risk: `app_runtime`, bir kişinin kimliğini (UUID) zaten biliyorsa onu kendi tenant'ına üye yapıp adını ve e-postasını okuyabilir. Üyelik oluşturma yetkisi A2'de politika motoruna bağlanır.
- `search_path` değeri şimdilik `pg_catalog, app, pg_temp`'tir; `auth` şemasını oluşturan A1-03 yalnız `packages/db/src/gate/auth-db.ts` içindeki `SEARCH_PATH` sabitini değiştirir.

## Uygulama notları

- A1-02a: rol, açıcı, `createAuthDb`, üç tablo ve kapı genişletmesi.
- Kendi bootstrap dosyamızla kurulmamış veritabanında uygulama başlamaz; `database.sql` yeniden uygulanır (yerelde `pnpm db:reset`).
