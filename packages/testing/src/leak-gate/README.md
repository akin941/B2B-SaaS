# Sızıntı kapısı

`pnpm test:leak` iki kapıyı ve ikisinin kendi testlerini koşar: **katalog** (T1, yapı) ve **davranış** (T2, T7'nin bağlantı havuzu satırı, T8; aşağıda [Davranış kapısı](#davranış-kapısı-t2-t8)).

## Katalog kapısı (T1)

`pnpm test:leak` (önce `pnpm db:up`): bütün gerçek migration'lar geçici bir veritabanına uygulanır ve **son durum** `pg_catalog`'dan yargılanır. Allowlist dışındaki her tablo tenant izolasyonunu kanıtlamak zorundadır. Kapının anlamadığı şey ihlaldir.

## Tenant tablosu sözleşmesi

Her tenant tablosu (partition'lar dahil) bu şekli kopyalar:

```sql
CREATE TABLE app.example (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- sütunlar
  PRIMARY KEY (tenant_id, id)
);
ALTER TABLE app.example ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.example FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.example FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
```

`nullif` zorunludur: transaction bittikten sonra, yeniden kullanılan bağlantıda özel ayar `NULL` yerine boş string dönebilir. Tenant tabloları arasındaki FK `(tenant_id, …)` ile `(tenant_id, …)`'yi eşler.

## Kurallar

| Kural | İhlal |
|---|---|
| `tenant-column` | `tenant_id` yok, `uuid` değil, `NOT NULL` değil veya doğrulanmamış |
| `rls-enabled`, `rls-forced` | RLS açık veya zorlanmış değil |
| `policy-exact` | tam olarak bir policy yok: permissive, `FOR ALL`, yalnız `app_runtime`, iki ifade de yukarıdaki metin. İkinci her policy (restrictive dahil) ihlaldir. Policy uygulamaya ait hiçbir fonksiyon, operatör, tip veya collation'a bağlı olamaz (metni aynı kalıp başka operatör çalıştırabilir) |
| `tenant-index` | `tenant_id` ile başlayan geçerli, kısmi olmayan index yok |
| `tenant-primary-key` | primary key yok veya ilk sütunu `tenant_id` değil |
| `composite-fk` | `tenant_id`'yi eşlemeyen, `NOT ENFORCED` veya `NOT VALID` FK (hedefi global tablo değilse) |
| `tenant-unique` | anahtarında `tenant_id` olmayan unique index, primary key veya exclusion |
| `view-invoker` | `security_invoker` olmayan view; her materialized view ve foreign table |
| `definer-function` | `SECURITY DEFINER`; izinliyse `search_path` sabit olmalı (`''` ya da yalnız `pg_catalog`, `app` ve sonda `pg_temp`) |
| `table-trigger`, `table-rule` | tablo veya view üzerinde trigger ya da rule |
| `owner` | şema, tablo, view, sequence veya fonksiyonun sahibi `app_owner` değil |
| `runtime-grants` | uygulama rollerinde (`app_runtime`, `app_auth`) `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN`, sequence `SELECT`/`UPDATE`, grant option, `migrations` üzerinde yetki, herhangi bir şemada `CREATE`, veritabanında `CREATE`/`TEMPORARY`; `PUBLIC`'e verilen her yetki |
| `auth-grants` | `app_auth`'un herhangi bir şema, tablo, sütun, sequence veya fonksiyon yetkisi |
| `exact-privileges` | izin listesindeki nesnede bir uygulama rolünün fiili yetkisi girdide yazandan farklı (fazla veya eksik) |
| `default-privileges` | varsayılan yetkiler beklenen kümeden farklı |
| `runtime-role` | `assertRuntimeRole` iki uygulama rolünden birinde geçmiyor; `app_owner` yok, `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, `REPLICATION` veya herhangi bir role üye |
| `role-membership` | bir uygulama rolü herhangi bir role üye (`SET ROLE` ile ulaşır, `NOINHERIT` engellemez) |
| `unknown-grantee` | `app` dahil herhangi bir şemadaki nesnede üç rolden (`app_owner`, `app_runtime`, `app_auth`) başkasına yetki |
| `unknown-role` | bu üçü, bootstrap superuser ve `pg_` rolleri dışında `LOGIN`, `BYPASSRLS`, `SUPERUSER` veya herhangi bir sahipliği olan rol (roller cluster genelindedir) |
| `extension`, `extension-function` | izinsiz extension; uygulama rolünün çalıştırabildiği extension fonksiyonu |
| `language` | `internal`, `c`, `sql`, `plpgsql` dışında dil |
| `event-trigger`, `foreign-data-wrapper`, `foreign-server`, `publication`, `subscription` | izin listesinde gerekçesiyle yazmayan her biri |
| `library-schema` | kütüphane şemasında `tenant_id` sütunu; kütüphane şeması ile başka bir şema arasında (iki yönde) FK; kütüphane şemasındaki bir view'ın başka bir uygulama şemasını okuması |
| `unknown-schema` | `app` ve allowlist dışında şema; `public` içinde herhangi bir nesne |
| `unknown-relation` | tanınmayan relation türü; klasik tablo kalıtımı (`INHERITS`); parent'ı başka şemada olan partition veya alt tablo |
| `empty-catalog`, `min-tenant-tables` | `app` şeması yok; tenant tablosu sayısı `MIN_TENANT_TABLES`'ın altında |
| `stale-allowlist` | hiçbir şeyi karşılamayan, gerekçesiz veya kural dışı girdi |

## Allowlist (`allowlist.ts`)

İki girdi türü vardır. Her girdinin gerekçesi olur; joker yoktur; bir nesne için tek girdi yazılır.

### Nesne girdisi

`{ object, exempts, reason, replacement?, privileges? }`. **Tek bir nesneyi yalnız yazılan kurallardan** muaf tutar. `object` ihlalin yazdığı addır (`app.plan`, `app.plan.plan_pkey`, `app.f(uuid)`).

- **`privileges`**: `{ app_runtime: [...], app_auth: [...] }`. `tenant-column`, `policy-exact`, `rls-enabled`, `view-invoker`, `definer-function` veya `auth-grants` muafiyetinde zorunludur. İki rolün nesnedeki **fiili** yetkisinin tamamıdır: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, sütun yetkisi `SELECT(id,name)`, `USAGE`, `CREATE`, `EXECUTE`. Fazlası da eksiği de ihlaldir.
- **Global tablo** (lookup tabloları, global kullanıcı tablosu): `tenant-column` muafiyeti olan tablodur ve yalnız tam yetki listesiyle kabul edilir. `app` şemasındaki varsayılan `INSERT, UPDATE, DELETE` her tenant'ın her satırı yazması demektir: migration bunları geri almalı, ya da girdi gerekçesiyle birlikte açıkça yazmalıdır. Her unique index'i ayrıca `tenant-unique` girdisiyle yazılır.
- **`replacement`** (`policy-exact` ile): tablonun policy'leri **tam olarak** bu listedir: ad, roller, komut, permissive/restrictive, `USING` ve `WITH CHECK` (`search_path = pg_catalog, pg_temp` ile `pg_get_expr` metni). `replacement` olmadan `policy-exact` yalnız `rls-enabled` da muaf tutulan tabloda kabul edilir.
- **`code`**: policy uygulama fonksiyonu çalıştırıyorsa, o fonksiyon ve çağırdıkları `{ object, sha256 }` ile sabitlenir (ihlal mesajı ikisini de yazar). Yalnız SQL-standart gövdeli (`RETURN` / `BEGIN ATOMIC`) fonksiyon sabitlenebilir: ancak onun çağırdıkları katalogda görünür. `plpgsql`, string gövde, operatör, tip, collation ve view bağımlılığı kabul edilmez.

`runtime-grants`, `default-privileges`, `runtime-role`, `role-membership`, `unknown-grantee`, `unknown-role`, `exact-privileges`, `language` ve `unknown-relation` için istisna yoktur; `plperl`, `pltcl`, `plpython` hiçbir zaman izinli olamaz.

### Kütüphane şeması girdisi

`{ kind: 'library-schema', schema, reason, tables, sequences }`: tablolarını bir kütüphanenin oluşturup adlandırdığı şema (ör. tarihli partition'lar). Tenant tablo kuralları uygulanmaz; karşılığında:

- `tables` şemadaki **her** tablo ve view'da, `sequences` her sequence'ta (yalnız `USAGE`) iki rolün tam yetkisidir; partition hiç yetki taşımayabilir (satırlara parent üzerinden erişilir). Şema `USAGE`'ı yalnız listede yetkisi olan rolde bulunur;
- `PUBLIC`'e yetki yoktur, `SECURITY DEFINER` fonksiyon yoktur, her nesne `app_owner`'ındır, hiçbir view başka bir uygulama şemasını okumaz;
- hiçbir tabloda `tenant_id` sütunu yoktur; şema sınırını geçen FK veya partition yoktur;
- `app`, `public`, `migrations` ve sistem şemaları için yazılamaz; `app` kurallarının hiçbiri gevşemez.

`MIN_TENANT_TABLES` yalnız büyür; tenant tablosu ekleyen görev artırır. Girdi eklemek, değeri düşürmek ve bu kapının dosyalarını (testleri dahil) değiştirmek `test-tamper`'da owner onayı ister.

## Yerelde koşma

`pnpm test:db` ile `pnpm test:leak` aynı yerel cluster'a karşı **aynı anda koşturulmaz**: rol durumları cluster genelindeki rolleri değiştirir (yalnız yalancı kırmızı verir, yalancı yeşil vermez). Her worktree kendi Compose projesini kullanır. Yarıda kesilen bir koşum geride bir rol bırakabilir; kapı `pnpm db:reset`'e kadar kırmızı kalır.

## Extension

**Şu an fonksiyonu olan hiçbir extension desteklenmiyor; izin listesine girdi yazmak yetmez.** Migration'la kurulan extension'ın fonksiyonlarının sahibi bootstrap superuser'dır ve `PUBLIC` çalıştırabilir; `app_owner`'ın `REVOKE` komutu hiçbir şey değiştirmez. Extension migration'la değil cluster bootstrap'ı ile kurulur. İlk ihtiyaç duyan görev (`pg_trgm`, `citext`, `pgvector`) yolu tasarlamalıdır: `database.sql` içinde superuser olarak kurulum, orada `REVOKE EXECUTE … FROM PUBLIC`, fonksiyon fonksiyon açık `GRANT`, extension adını, sürümünü ve yetki verilen fonksiyonları yazan bir girdi türü; kapı da yeşil durumuyla birlikte genişletilir.

## Uygulama rollerinde kayıtlı ayar

Bir role kayıtlı `search_path` (`ALTER ROLE … SET search_path`) hem bu kapıda hem açılıştaki `assertRuntimeRole`'da reddedilir; `app_auth` için de öyledir. `search_path` her transaction'da `SET LOCAL` ile kurulmalıdır.

## Katalog kapısının sınırları

Kapı bunları yargılamaz:

- Satırların gerçekten ayrıldığını (davranış kapısı).
- Girdi yazıldıktan sonra değişen fonksiyon gövdeleri (policy için `code` ile sabitlenenler hariç); izinli bir `SECURITY DEFINER` fonksiyonunun gövdesi dahil.
- Global tablodan tenant tablosuna `ON DELETE CASCADE` (ve benzeri FK eylemleri): RLS'i atlar.
- Çalışan bir ortamı: denetlenen veritabanı migration'lardan sıfırdan kurulandır; elle yapılan değişiklik görülmez.
- `tenant_id` varsayılan değeri kabul edilir: `WITH CHECK` yine uygulanır.
- Kütüphane şemasında `tenant_id` sütunu **olmadan** müşteri verisi tutan bir tablo otomatik tanınamaz: kütüphane şeması girdisi eklenirken ve kütüphane yükseltilirken bu inceleme noktasıdır.
- Tip, large object ve veritabanı düzeyi `CONNECT` yetkileri.

## Davranış kapısı (T2, T8)

`behaviour.ts`, gerçek PgBouncer üzerinden gerçek uygulama rolleriyle sorgu çalıştırır. Tablo listesi **her zaman** `auditCatalog` çıktısıdır; elle yazılan liste veya atlama listesi yoktur. Hiçbir sorgu kendi tenant koşulunu taşımaz: satırları yalnız RLS ayırabilir. Her deyim ayrıca tenant'ın **kendi** satırına ulaştığını da göstermek zorundadır; "hiçbir şey görünmediği için geçen" koşum kırmızıdır.

| Bulgu | Anlamı |
|---|---|
| `own-visible`, `own-row` | tenant kendi satırını göremiyor veya bir deyim ona ulaşamıyor: tablo hakkında hiçbir şey kanıtlanmadı |
| `foreign-select`, `foreign-update`, `foreign-delete`, `foreign-insert`, `tenant-move` | B'nin satırına ulaşan `SELECT`, `FOR UPDATE`, join, alt sorgu, `count(*)`, `COPY`, `UPDATE`, `DELETE`, `INSERT`, `ON CONFLICT`, `RETURNING`, veri değiştiren CTE; satırın B'ye taşınması |
| `no-context-*`, `bad-context` | context yok, boş string (0 satır, yazma reddedilir), bozuk değer (hata; hata metninde satır verisi olamaz) |
| `truncate`, `owner-access`, `auth-access` | `TRUNCATE` reddedilmiyor; `app_owner` satır görüyor (`FORCE` yok); `app_auth`'un herhangi bir deyimi reddedilmiyor |
| `indirect-access` | `app_runtime`'ın çalıştırabildiği `SECURITY DEFINER` fonksiyon veya okuyabildiği view, başka tenant satır ekleyince farklı sonuç veriyor. Zorunlu argümanı olan fonksiyon denenemediği için bulgudur: onu ekleyen görev bu paketi genişletir |
| `missing-factory`, `stale-factory`, `invalid-factory`, `nothing-checked` | satır fabrikası yok, tablosu yok veya kullanılamaz; denetlenecek tablo yok |

"Reddedildi" yalnız beklenen SQLSTATE **ve** mesajdır (RLS ihlali ile eksik yetki aynı `42501` kodunu taşır); başka her hata `unexpected-error` bulgusudur.

Koşulsuz (`WHERE`'siz) deyimler bilerek ayrıca denenir: koşul bir sütun okuduğu için PostgreSQL SELECT policy'sini de uygular ve açık kalmış bir UPDATE/DELETE policy'sini veya eksik `WITH CHECK`'i gizler.

### Satır fabrikaları

Tenant tablosu ekleyen görev, **migration ile aynı değişiklikte** `test/leak-gate/row-factories.ts` dosyasına tablonun fabrikasını ekler; eklemezse kapı `missing-factory` ile kırmızıdır.

- `row(tx, tenantId)`: gereken üst kayıtları ekler ve yeni satırın değerlerini **döndürür, satırı eklemez**. Ekleyen pakettir; böylece reddi üst tablonun değil bu tablonun policy'si verir. `tenant_id` yazılmaz; primary key'in diğer sütunları her çağrıda yeni değer taşır. `change`, primary key dışındaki bir sütun ve onun için başka bir geçerli değerdir.
- `denied: ['UPDATE', 'DELETE']`: append-only tablo. Beyan denetlenir: yazılıp da çalışan deyim de, yazılmadan reddedilen deyim de bulgudur.

Şimdilik desteklenmeyen (kırmızı kalan) biçimler: primary key'i yalnız `tenant_id` olan tablo; üst kaydını `app_runtime`'ın ekleyemediği tablo. İlk ihtiyaç duyan görev paketi genişletir.

### Diğer parçalar

- **Bağlantı havuzu** (`pooler.ts`): aynı `pg_backend_pid()` iki tenant'a hizmet edene kadar dener; bunu hiç görmezse kırmızıdır. Normal biten, exception ile biten ve SQL hatasıyla biten transaction'dan sonra iki istemcide de context kalmadığını gösterir. Session düzeyindeki `set_config(…, false)` hatası, sıfırlama yapmayan ortak bağlantıda yakalanır; bizim PgBouncer ayarımız (`server_reset_query_always`) bu hatayı zararsız kılar ve bu da ayrı testtir.
- **Mutation** (`mutation.db.test.ts`): her izolasyon kırığı, katalogdaki her tenant tablosunda, kendi geçici veritabanında denenir; bulguların **tam kümesi** karşılaştırılır, geri alınınca yeşil beklenir. `WITH CHECK` cümlesi hiç yazılmamış policy davranışı değiştirmez (PostgreSQL `USING`'i kullanır); onu yalnız katalog kapısı yakalar. `FORCE` kaldırılınca `app_runtime` sorguları yeşil kalır (sahip değildir); onu katalog ve `app_owner` sorguları yakalar.
- **Index** (`plans.ts`): anahtarla arama ve sayfalı liste, `tenant_id` ile başlayan bir index'i policy koşuluyla kullanmalıdır. Ölçüt yalnız plan biçimidir; süre sınırı yoktur. Örnek tablolar tenant başına 20.000 satırla, katalogdaki her tenant tablosu `enable_seqscan = off` ile denenir.
- **Süreç kanıtı** (`scripts/ci/__tests__/leak-gate.db.test.ts`): `LEAK_GATE_EXTRA_MIGRATIONS=leaking-migrations` ile komutun kendisi sıfırdan farklı çıkar. Değişken yalnız `packages/testing/fixtures/` altındaki bir dizini **ekleyebilir**; hiçbir şeyi atlatamaz, geçersiz değer hatadır.

### Davranış kapısının sınırları

- Bütün oturumlar aynı rolü paylaştığı için bir tenant'ın oturumu `pg_stat_activity` üzerinden başkasının sorgu metnini, içindeki sabit değerlerle görür; parametreyle gönderilen değer görünmez. Test bunu sabitler; önlem her yerde parametreli sorgudur.
- `app.tenant_id`'yi kendisi değiştirebilen SQL'e (injection) karşı koruma değildir.
- Süre kanalları, unique/FK hatalarından varlık çıkarımı ve kütüphane şemaları denenmez.
- Karşılaştırma `indirect-access` için "başka tenant satır ekleyince sonuç değişti mi" sorusudur: yalnız belirli bir tenant'a açılan bir fonksiyonu görmez.
