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

`nullif` zorunludur: transaction bittikten sonra, yeniden kullanılan bağlantıda özel ayar `NULL` yerine boş string dönebilir. Tenant tabloları arasındaki FK `(tenant_id, …)` ile `(tenant_id, …)`'yi eşler. **FK eylemleri RLS'siz çalışır** (`WITH CHECK` uygulanmaz): bu yüzden hiçbir eylem `tenant_id`'yi yazamaz ve `tenant_id`'nin varsayılanı ya yoktur ya da kanonik context ifadesidir; yoksa üst kaydı silinen satır başka tenant'a geçer.

## Kurallar

| Kural | İhlal |
|---|---|
| `tenant-column` | `tenant_id` yok, `uuid` değil, `NOT NULL` değil veya doğrulanmamış; varsayılan değeri var ve tam olarak `nullif(current_setting('app.tenant_id', true), '')::uuid` değil (bu sonuncusunun istisnası yoktur) |
| `rls-enabled`, `rls-forced` | RLS açık veya zorlanmış değil |
| `policy-exact` | tam olarak bir policy yok: permissive, `FOR ALL`, yalnız `app_runtime`, iki ifade de yukarıdaki metin. İkinci her policy (restrictive dahil) ihlaldir. Policy uygulamaya ait hiçbir fonksiyon, operatör, tip veya collation'a bağlı olamaz (metni aynı kalıp başka operatör çalıştırabilir) |
| `tenant-index` | `tenant_id` ile başlayan geçerli, kısmi olmayan index yok |
| `tenant-primary-key` | primary key yok veya ilk sütunu `tenant_id` değil |
| `composite-fk` | `tenant_id`'yi eşlemeyen, `NOT ENFORCED` veya `NOT VALID` FK (hedefi global tablo değilse; tenant köküne giden FK `tenant_id`'yi kökün `id`'siyle eşler) |
| `fk-action` | `ON DELETE` veya `ON UPDATE` eylemi `tenant_id`'yi `SET NULL` ya da `SET DEFAULT` ile yazan FK (sütun listesi yoksa eylem bütün sütunları yazar); istisnası yoktur. diğer eylemler `fk-cascade`'dir |
| `fk-cascade` | tenant tablosundaki herhangi bir FK'nin (global tabloya giden dahil) `ON DELETE` veya `ON UPDATE` eylemi `NO ACTION` ya da `RESTRICT` değil: eylem RLS'siz ve yetkisiz çalışır. İstisna yalnız o kısıtı gerekçesiyle adlandıran girdidir |
| `tenant-unique` | anahtarında `tenant_id` olmayan unique index, primary key veya exclusion |
| `view-invoker` | `security_invoker` olmayan view; her materialized view ve foreign table |
| `executable-function` | bir uygulama rolünün çalıştırabildiği **her** fonksiyon, `SECURITY DEFINER` olsun olmasın: argümanındaki metni çalıştıran sıradan bir fonksiyon da rolün kendisine yasak olanı onun için yapar |
| `exact-definition` | fonksiyonun tanımı girdide sabitlenen özetten farklı; aggregate sabitlenemez. İstisnası yoktur |
| `definer-function` | `SECURITY DEFINER`; izinliyse `search_path` sabit olmalı (`''` ya da yalnız `pg_catalog`, `app` ve sonda `pg_temp`) |
| `table-trigger`, `table-rule` | tablo veya view üzerinde trigger ya da rule. Trigger girdisi onu **sabitlemek zorundadır** (`trigger: { definition, sha256 }`: `pg_get_triggerdef` metni ve fonksiyonunun özeti); metni farklı ya da devre dışı bırakılmış trigger `table-trigger`, fonksiyonu değişmiş olan `exact-definition` ile kırmızıdır. İstisnasızdır; silinen trigger girdisini `stale-allowlist` yapar |
| `owner` | şema, tablo, view, sequence veya fonksiyonun sahibi `app_owner` değil |
| `runtime-grants` | uygulama rollerinde (`app_runtime`, `app_auth`, `app_queue`) `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN`, sequence `SELECT`/`UPDATE`, grant option, `migrations` üzerinde yetki, herhangi bir şemada `CREATE`, veritabanında `CREATE`/`TEMPORARY`; `PUBLIC`'e verilen her yetki; `app_queue`'nun kütüphane şeması dışındaki her yetkisi |
| `needed-builtin` | bootstrap'ın herkesten alıp geri vermesi gereken bir yerleşik eksik: `app_queue`'da kuyruk kütüphanesinin iki transaction kilidi, `app_owner`'da migration koşucusunun ve `app.try_lock_tenant_topic`'in kilidi. Açılışta görülmez; kuyruk bakımı, migration veya ağaç komutları çalışırken düşer |
| `auth-grants` | `app_auth`'un, izin listesinde yazmayan herhangi bir şema, tablo, sütun, sequence veya fonksiyon yetkisi (policy'leri `policy-exact` yargılar) |
| `exact-privileges` | izin listesindeki nesnede bir uygulama rolünün fiili yetkisi girdide yazandan farklı (fazla veya eksik) |
| `default-privileges` | varsayılan yetkiler beklenen kümeden farklı |
| `runtime-role` | `assertRuntimeRole` bir uygulama rolünde geçmiyor (bootstrap'ın geri aldığı yerleşik fonksiyonlardan birini çalıştırabilmek de buna girer: `restricted-function`); `app_owner` yok, `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, `REPLICATION` veya herhangi bir role üye |
| `role-membership` | bir uygulama rolü herhangi bir role üye (`SET ROLE` ile ulaşır, `NOINHERIT` engellemez) |
| `unknown-grantee` | `app` dahil herhangi bir şemadaki nesnede dört rolden (`app_owner`, `app_runtime`, `app_auth`, `app_queue`) başkasına yetki |
| `unknown-role` | bu dördü, bootstrap superuser ve `pg_` rolleri dışında `LOGIN`, `BYPASSRLS`, `SUPERUSER` veya herhangi bir sahipliği olan rol (roller cluster genelindedir) |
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

`{ object, exempts, reason, replacement?, privileges?, sha256?, isolation? }`. **Tek bir nesneyi yalnız yazılan kurallardan** muaf tutar. `object` ihlalin yazdığı addır (`app.plan`, `app.plan.plan_pkey`, `app.f(uuid)`).

- **`privileges`**: `{ app_runtime: [...], app_auth: [...], app_queue: [...] }`. `tenant-column`, `policy-exact`, `rls-enabled`, `view-invoker`, `definer-function`, `executable-function` veya `auth-grants` muafiyetinde zorunludur. Üç rolün nesnedeki **fiili** yetkisinin tamamıdır: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, sütun yetkisi `SELECT(id,name)`, `USAGE`, `CREATE`, `EXECUTE`. Fazlası da eksiği de ihlaldir. **Global tabloda `SELECT`, `INSERT`, `UPDATE` sütun listesiyle yazılır**, tablo geneli girdi geçersizdir: sonradan eklenen sütunu izin listesi değişmeden kimse okuyamaz.
- **`sha256`**: `definer-function` ve `executable-function` muafiyetinde zorunludur: incelenmiş tanımın özeti (`search_path = pg_catalog, pg_temp` ile `pg_get_functiondef`; ayarları ve `SECURITY DEFINER`'ı da kapsar). İhlal güncel özeti yazar.
- **`isolation`**: tenant kökü (`app.tenant`, sütun `id`) için: satırın hangi tenant'a ait olduğunu söyleyen sütun. `uuid` ve primary key'in tamamı olmalıdır; `tenant-column` muafiyeti ve tam policy listesi ister. Tablo tenant tablosu sayılır (`MIN_TENANT_TABLES`) ve davranış kapısı onu ötekiler gibi dener. `isolation` yazılmayan `tenant-column` muafiyeti global tablodur.
- **`person`**: `tenant_id` taşıyan ama bir **kişiye** ait olan tablo (`app.active_tenant`, sütun `user_id`) için: satırın kimin olduğunu söyleyen sütun. Yalnız `replacement` policy'lerinin **tamamı** `app_auth`'a ait ve bu sütunun `personCondition` ifadesiyse ve `app_runtime` ile `app_queue`'nun hiçbir yetkisi yoksa kabul edilir; sütun tabloda `uuid` ve `NOT NULL` (doğrulanmış) olmalıdır (`tenant-column`, istisnasız). Tablo ne tenant tablosu ne global tablodur: `MIN_TENANT_TABLES`'a sayılmaz ve davranış kapısı onu tenant olarak değil kişi olarak dener. Alan silinirse tablo sıradan tenant tablosudur ve satır fabrikası ister.
- **`lookup`** (`tenant-column` ile, global tablo): her tenant'ın bütününü okuduğu liste (`app.module`, `app.permission`). `app_runtime` yalnız adlandırılan sütunları okur (ilki anahtardır), hiçbir uygulama rolü başka bir şey yapamaz. Davranış kapısı (`global-access`): her tenant ve tenant adlandırmayan oturum **bütün** satırları görür, `app_runtime` ve `app_auth` hiçbirini yazamaz veya kilitleyemez, `app_auth` okuyamaz; boş tablo `own-visible`'dır. Satırlar `fixtures/module-rows` içindedir.
- **Açılıştaki denetimle ilişkisi:** bir uygulama rolüne fonksiyon veya `true` olan bir policy açan görev, o rolün açılıştaki listesini de (`packages/db/src/gate/db.ts` veya `auth-db.ts`: `functions`, `openPolicies`) genişletmelidir; yoksa uygulama başlamaz. Kapı iki rolü girdilerdeki `EXECUTE` listesiyle denetler.
- **Global tablo** (lookup tabloları, global kullanıcı tablosu): `tenant-column` muafiyeti olan tablodur ve yalnız tam yetki listesiyle kabul edilir. `app` şemasındaki varsayılan `INSERT, UPDATE, DELETE` her tenant'ın her satırı yazması demektir: migration bunları geri almalı, ya da girdi gerekçesiyle birlikte açıkça yazmalıdır. Her unique index'i ayrıca `tenant-unique` girdisiyle yazılır.
- **`replacement`** (`policy-exact` ile): tablonun policy'leri **tam olarak** bu listedir: ad, roller, komut, permissive/restrictive, `USING` ve `WITH CHECK` (`search_path = pg_catalog, pg_temp` ile `pg_get_expr` metni). `replacement` olmadan `policy-exact` yalnız `rls-enabled` da muaf tutulan tabloda kabul edilir.
- **`code`**: policy uygulama fonksiyonu çalıştırıyorsa, o fonksiyon ve çağırdıkları `{ object, sha256 }` ile sabitlenir (ihlal mesajı ikisini de yazar). Yalnız SQL-standart gövdeli (`RETURN` / `BEGIN ATOMIC`) fonksiyon sabitlenebilir: ancak onun çağırdıkları katalogda görünür. `plpgsql`, string gövde, operatör, tip, collation ve view bağımlılığı kabul edilmez.

`fk-action`, `runtime-grants`, `needed-builtin`, `default-privileges`, `runtime-role`, `role-membership`, `unknown-grantee`, `unknown-role`, `exact-privileges`, `exact-definition`, `language` ve `unknown-relation` için istisna yoktur; `plperl`, `pltcl`, `plpython` hiçbir zaman izinli olamaz.

### Kütüphane şeması girdisi

`{ kind: 'library-schema', schema, reason, tables, sequences }`: tablolarını bir kütüphanenin oluşturup adlandırdığı şema (ör. tarihli partition'lar). Tenant tablo kuralları uygulanmaz; karşılığında:

- `tables` şemadaki **her** tablo ve view'da, `sequences` her sequence'ta (yalnız `USAGE`) üç rolün tam yetkisidir; partition hiç yetki taşımayabilir (satırlara parent üzerinden erişilir). Şema `USAGE`'ı yalnız listede yetkisi olan rolde bulunur;
- tablolar biliniyorsa `tables` bunun yerine **kapalı listedir**: her tablo adıyla, kendi yetkisiyle (sütun yetkisi dahil) ve tam policy'leriyle yazılır (`auth`, `pgboss`). O zaman listede olmayan tablo veya view, eksik tablo, kapalı veya zorlanmamış RLS ve farklı policy ihlaldir;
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
- Sabitlenmiş bir fonksiyonun çağırdığı, rolün kendisinin çalıştıramadığı yardımcı fonksiyonların gövdesi (policy için `code` ile sabitlenenler hariç).
- Çalışan bir ortamı: denetlenen veritabanı migration'lardan sıfırdan kurulandır; elle yapılan değişiklik görülmez.
- Kütüphane şemasında `tenant_id` sütunu **olmadan** müşteri verisi tutan bir tablo otomatik tanınamaz: kütüphane şeması girdisi eklenirken ve kütüphane yükseltilirken bu inceleme noktasıdır.
- Tip, large object ve veritabanı düzeyi `CONNECT` yetkileri.

## Davranış kapısı (T2, T8)

`behaviour.ts` ve `indirect.ts`, gerçek PgBouncer üzerinden gerçek uygulama rolleriyle sorgu çalıştırır. Tablo listesi **her zaman** `auditCatalog` çıktısıdır; elle yazılan liste veya atlama listesi yoktur. Hiçbir sorgu kendi tenant koşulunu taşımaz: satırları yalnız RLS ayırabilir. Her deyim ayrıca tenant'ın **kendi** satırlarına ulaştığını da göstermek zorundadır; "hiçbir şey görünmediği için geçen" koşum kırmızıdır.

**Kapsam owner kararıdır:** bu paketi durum, tablo veya deyim eksilterek (ya da örnekleyerek) kısaltmak owner onayı ister. CI işi birden çok runner'a bölünür, süreler oradadır (`docs/process/CI_GATES.md`); yerelde `pnpm test:leak` her şeyi koşar.

| Bulgu | Anlamı |
|---|---|
| `own-visible`, `own-row` | tenant kendi satırını göremiyor veya bir deyim ona ulaşamıyor: tablo hakkında hiçbir şey kanıtlanmadı |
| `foreign-select`, `foreign-update`, `foreign-delete`, `foreign-insert`, `tenant-move` | öteki tenant'ın satırına ulaşan `SELECT`, `FOR UPDATE`, join, alt sorgu, `count(*)`, `COPY`, `UPDATE`, `DELETE`, `INSERT`, `MERGE`, `ON CONFLICT`, `RETURNING`, veri değiştiren CTE; satırın ona taşınması |
| `side-effect` | tenant'ın kendi satırındaki deyim başka tenant'ın satırlarını değiştiriyor (ör. trigger) |
| `shared-key` | başka tenant'ın satırındaki değerler kullanılamıyor: hata, o satırın varlığını söyler |
| `no-context-*`, `bad-context` | context hiç kurulmamış, önce kullanılmış bağlantıda yok (pooler), boş string (0 satır, yazma reddedilir), bozuk değer (hata; hata metninde satır verisi olamaz) |
| `foreign-reference` | foreign key denetimi açıkken: bir tenant'ın satırı ötekinin satırına bağlanabiliyor; tenant kendi üst kaydını silince veya değiştirince ötekinin satırları değişiyor ya da kendi satırı tenant'tan çıkıyor |
| `truncate`, `owner-access`, `auth-access` | `TRUNCATE` reddedilmiyor; `app_owner` satır görüyor (`FORCE` yok); `app_auth`'un bir deyimi reddedilmiyor (izin listesine göre okuyabildiği tabloda: kişi adlandırılmadan satır görüyor); giriş öncesi paket başka kişinin satırını buluyor |
| `global-access` | global tabloda tenant'ın payından fazla satır veya çalışan bir yazma |
| `indirect-access` | aşağıdaki dolaylı yollar |
| `missing-factory`, `stale-factory`, `invalid-factory`, `nothing-checked` | satır fabrikası yok, tablosu yok veya kullanılamaz; denetlenecek tablo yok |

Saldırı **iki yönde** denenir (A→B ve B→A; kimliklerden biri küçük, biri büyüktür: `<=`/`>=` ile yazılmış policy bir yönde açılır). İki tenant'ın da her tabloda satırı vardır, çünkü bir policy başka tablodaki satırlara bağlı olabilir. Her deyimden önce ve sonra öteki tenant'ın tablodaki **bütün** satırları karşılaştırılır. Foreign key denetimi bu deyimler sırasında geçici veritabanında kapalıdır, çünkü hatası koşulsuz deyimin nereye ulaştığını gizler; ardından açılır ve her FK ayrıca denenir (`foreign-reference`).

**Key'de `NULL`** (`MATCH SIMPLE`): key'in bir kolonu `NULL` ise key hiç denetlenmez. Hedefin `id`'siyle eşleşen kolon `NULL` olabilir (satır hiçbir şeye bağlı değildir); yanındaki her kolon ya `NOT NULL` olmalı ya da `CHECK ((id IS NULL) = (kolon IS NULL))` ile `id`'ye bağlanmalıdır. Aksi halde o key, aynı referansı tutan başka bir key yoksa `foreign-reference` bulgusudur; durum (state) key'inin yanında da "düz key" sayılmaz. `id` hedefi olmayan key'de ilk kolon `id` yerine geçer ve o da aynı sıkılıkta olmalıdır.

"Reddedildi" yalnız beklenen SQLSTATE **ve** mesajdır (RLS ihlali ile eksik yetki aynı `42501` kodunu taşır); başka her hata `unexpected-error` bulgusudur.

Koşulsuz (`WHERE`'siz) deyimler bilerek ayrıca, hem satırı olan hem olmayan tenant olarak denenir: koşul bir sütun okuduğu için PostgreSQL SELECT policy'sini de uygular ve açık kalmış bir UPDATE/DELETE policy'sini veya eksik `WITH CHECK`'i gizler. Koşulsuz deyim **tam olarak** tenant'ın kendi satır sayısına ulaşmalıdır.

### Tablo başına bir test ve yapılanın kaydı

`behaviour.db.test.ts` testlerini **koşum anında katalogdan** üretir: her yol (pooler üzerinden `withTenantTx`, doğrudan `withTenantTx`, yalnız veritabanı) için her tenant, global ve kişi tablosuna bir test. Yeni tablo kimse listelemeden kendi testini alır; bir testin süresi tablo sayısıyla artmaz (60 s sınırı tablo başınadır). Bir yolun testleri aynı bağlantı havuzlarını ve aynı geçici veritabanını sırayla paylaşır; **her yol, ilk tablosunu yargılamadan önce kendi bağlantılarında bütün tabloları bir kez doldurur** (`openPath`), çünkü bir tabloya yazmak oturumda, daha önce yargılanan bir tablonun policy'sini açan bir durum bırakabilir (`behaviour-suite.db.test.ts`, `leaking-session` fixture'ı; doldurma kaldırılırsa o test kırmızıdır). Her yola ait son test tek tablonun gösteremeyeceklerini denetler (hiçbir tablo atlanmadı, satır alan her view bilinen bir tabloya uyuyor).

Paket yargıladığı her deyimi bildirir (`onProbe`). Dosyanın sonundaki test bunu katalogdan türetilen beklentiyle karşılaştırır: tablo × yol × parça × kontrol türü; bir tenant'ın saldırdığı yerde A ve B ayrı ayrı sayılır (`foreign-select A`), yani bir yönün kaybı kırmızıdır. Sayılar `behaviour.db.test.ts` içinde sabittir (`TENANT_TABLE` ve yanındakiler); foreign key sayısı ve tekil sütunlar katalogdan ve fabrikadan hesaplanır. Eksik tablo, yol, yön, tür veya tek bir deyim ve boş kayıt kırmızıdır; karşılaştırmanın kendisi de her biri için kırmızıya döndürülerek sınanır. **Deyim ekleyen veya çıkaran değişiklik sayıyı da değiştirir**; sayı küçülüyorsa owner onayı gerekir. Satır sayısı fabrikasına bağlı tablolar (`app.app_user`, `app.tenant`, `app.membership`, `app.active_tenant`) adıyla yazılıdır: böyle yeni bir tablo ekleyen görev sayısını da yazar. Dolaylı yolların yalnız okumaları, kaynak × rol × context olarak tek tek beklenir.

**Kaydın görmedikleri:** dolaylı yolların **yazmaları** sayılmaz (bugünkü şemada kaynak yoktur; ilk gerçek view veya fonksiyonla birlikte sayılmalıdır), ve bir deyimin aynı türden başka bir deyimle değiştirilmesi sayıyı değiştirmediği için fark edilmez.

**Sıraya bağlı olanlar.** Tablolar arasındaki tek bilinen bağ oturumda kalan durumdur ve yukarıdaki ilk doldurma onu yalnız **ekleme** için karşılar: yalnız sonraki bir tablonun `UPDATE` veya `DELETE`'inin bıraktığı durumu, daha önce yargılanan tablo görmez. Ayrıca havuz 10 s boşta kalan bağlantıyı kapatır ve durum onunla gider; bugün doğrudan yolun bağlantısı yol boyunca aynı kalıyor (elle doğrulandı, testi yok). Mutation kapısı bu düzeni yargılamaz (her durumda bütün parçaları yeniden doldurarak koşar); sıra hakkında kanıt değildir. Aşağıdakiler bir tablonun kendi testi içinde kalır (`-t app.tablo` ile tek başına koşar):

- her parçada önce iki tenant'ın kendi satırını gördüğü kanıtlanır (`own-visible`); koşulsuz silen deyimlerin ardından satır yeniden eklenir;
- foreign key denemeleri saldırılardan sonradır: FK denetimi yalnız o sırada açıktır ve ardından kapatılır (geçici veritabanı genelinde bir ayardır, bu yüzden testler sırayla koşar);
- `TRUNCATE` çalışma zamanı parçasının sonuncusudur: çalıştığı yerde bütün satırları alır;
- "context yok, kullanılmış bağlantıda" daha önce tenant'a hizmet etmiş bir oturum ister (kopya açılırken satırlar o oturumdan eklenir); "context yok" ise ayarın hiç kullanılmadığı kendi oturumunu;
- satırlar testler arasında birikir; her deyim kendinden önceki ve sonraki hali karşılaştırdığı için sonuç birikime bağlı değildir. Bir test başında bir tenant tablosunda iki tenant'tan birinin satırı kalmamışsa (bir sızıntı silmiştir) bütün tablolar yeniden doldurulur.

### İki yürütücü

| Yürütücü | Ne kanıtlar | Ne çalıştırır |
|---|---|---|
| `withTenantTx` (`test/leak-gate/application.ts`) | **ürünün kullandığı yol** | geçerli tenant bağlamıyla çalışan her deyim; bir kez pooler üzerinden, bir kez doğrudan |
| ham (`test/leak-gate/behaviour-database.ts`) | **ikinci savunma hattı**: o yol atlansa da veritabanı ayırır | bağlam yok, boş, bozuk (`SET LOCAL` ile); bütün mutation durumları; aynı paketin tamamı bir kez de yalnız bununla |

`withTenantTx`, `COPY` ve `TRUNCATE` çalıştırmaz; bu deyimler geçerli tenant'la da ham yürütücüde denenir ve reddedildikleri ayrı testtir. Ham yürütücüyü `packages/testing` dışında hiçbir dosya, test dosyaları dahil, içe aktaramaz (`leak-gate-restricted`).

### Dolaylı yollar (`indirect.ts`)

`app_runtime` ve `app_auth` için ayrı ayrı: çalıştırabildikleri her `SECURITY DEFINER` fonksiyon ve **herhangi bir** yetkileri olan her view, materialized view ve foreign table katalogdan bulunur ve denenir. Satırı olmayan tenant'a veya context'siz oturuma **herhangi bir şey** göstermek, başka tenant'ın kimliğini ya da anahtarını içermek, başka tenant satır ekleyince değişmek ve view üzerinden başkasının satırını yazabilmek bulgudur. Boş sonuç, `0` ve `false` bir şey göstermez.

- Herkese aynı sonucu göstermesi gereken nesne `allowlist.ts` içindeki `GLOBAL_RESULTS` listesine **gerekçesiyle** yazılır (test-tamper owner onayı ister). Beyan yalnız "bir şey gösteriyor" bulgusunu kaldırır; karşılığı olmayan beyan da bulgudur.
- Transaction açıcıları burada çağrılmaz (`allowlist.ts`, `TRIED_ELSEWHERE`); onları `packages/db/test/opener.db.test.ts` ve `auth-db.db.test.ts` dener.
- Zorunlu argümanı olan fonksiyon ve satırları bilinen hiçbir tabloya uymayan yazılabilir view denenemez, bu yüzden bulgudur: ekleyen görev paketi genişletir.
- Varsayılan tablo yetkileri yeni view'lara da `INSERT`, `UPDATE`, `DELETE` verir. Sütunların yalnız bir bölümünü gösteren `security_invoker` view bu yüzden "takes rows of no known table" bulgusu verir: çözüm paketi genişletmek değil, **view'ı oluşturan migration'da yazma yetkilerini geri almaktır** (`REVOKE INSERT, UPDATE, DELETE ON app.gorunum FROM app_runtime`).

### Satır fabrikaları

Tenant tablosu ekleyen görev, **migration ile aynı değişiklikte** `test/leak-gate/row-factories.ts` dosyasına tablonun fabrikasını ekler; eklemezse kapı `missing-factory` ile kırmızıdır.

- `row(tx, tenantId, auth)`: gereken üst kayıtları ekler (`app_runtime`'ın yazamadığını, ör. kişiyi, `app_auth` oturumu olan `auth` ile) ve yeni satırın değerlerini **döndürür, satırı eklemez**. Ekleyen pakettir; böylece reddi üst tablonun değil bu tablonun policy'si verir. `tenant_id` yazılmaz; primary key'in diğer sütunları her çağrıda yeni değer taşır. `change`, primary key ve unique kısıtlar dışındaki bir sütun ve onun için başka bir geçerli değerdir. Başka tenant tablosuna giden **her** FK doldurulur; boş bırakılan referans hiçbir şey kanıtlamaz ve `invalid-factory` bulgusudur.
- `acrossTenants: ['slug']`: değeri bütün tenant'lar arasında bilerek tekil olan sütunlar (izin listesindeki `tenant-unique` girdisinin karşılığı). Denetlenir: yalnız bu sütunlarda başka tenant'ın değeri reddedilmelidir.
- `denied: ['UPDATE', 'DELETE', 'MOVE']`: `app_runtime`'ın yapamadıkları; append-only tablo gibi. `MOVE`, satırın kime ait olduğunu söyleyen sütunun `UPDATE`'idir. Beyan denetlenir: yazılıp da çalışan deyim de, yazılmadan reddedilen deyim de bulgudur. `INSERT` de yazılabilir (`app.entitlement`: uygulama yalnız okur); o zaman `app_runtime` hiçbir sütuna da ekleyememelidir (`own-row`): tenant'ların satırlarını o zaman operatörün yerine `runOperator` yazar (testte superuser), ve foreign key ile unique kısıt denemeleri de onunla yapılır. Sahibin operatöre ait policy'leri bu pakette denenmez (superuser policy'ye uymaz); onları `packages/platform/test/modules.db.test.ts` dener.

Şimdilik desteklenmeyen (kırmızı kalan) biçimler: primary key'i yalnız `tenant_id` olan tablo. İlk ihtiyaç duyan görev paketi genişletir.

**Tenant kökü:** bir tenant'ın tek satırı vardır ve onu silemez. Paket bu yüzden yeni satır gereken deyimlerde yeni bir tenant kullanır; geri kalan her deyim aynıdır.

**Append-only tablo** (`app.audit_event`, `app.processed_event`): fabrikası `denied: ['UPDATE', 'DELETE', 'MOVE']` der. Mutation testleri bunun görüneni değiştirdiği durumları `appendOnly` beklentisiyle yazar (atlanan durum yoktur); `app.audit_event`'te ayrıcalığın arkasında ayrıca trigger durur, onun değiştirdikleri `guarded`'dır: `UPDATE` grant'i kilidi (`FOR UPDATE`) de açar; başka tenant'ın satırına dokunan trigger reddedildiği için insert başarısız olur; satırı yeniden yazan veya silen FK eylemi reddedilir.

**Yalnız eklenen global tablo** (`app.platform_audit_event`): `app_auth`'un yalnız `INSERT` yetkisi olan, `app_runtime`'ın hiç yetkisi olmayan tablo `registerAppendOnlyFactory(tablo, { values })` ister (yoksa `missing-factory`). Paket `app_auth`'un satır ekleyebildiğini, hiçbir rolün okuyamadığını, değiştiremediğini, silemediğini, `RETURNING` ile geri alamadığını ve `app_owner`'ın 0 satır gördüğünü dener.

### Global tablolar ve giriş öncesi rol (`shared.ts`)

Bu tabloların policy'si başka bir tabloya bakar; okuyanın payı tenant'ınınki değildir. Tablo listesi yine `auditCatalog` çıktısıdır, fabrikası olmayan tablo `missing-factory`'dir. Fabrika satırları ve **her okuyanın tam olarak hangilerini göreceğini** verir; eksik satır da (`own-visible`) fazla satır da bulgudur.

| Parça | Tablolar | Ne denenir | Fabrika |
|---|---|---|---|
| `runGlobalBehaviour` (`global-access`) | izin listesindeki global tablolar | `app_runtime`: tenant'ın tam payı; satırsız tenant, context yok, boş: 0; bozuk: hata; her yazma ve kilit reddedilir. `app_auth` her satırı görür, silemez; `WHERE`'siz değişikliği yalnız adlandırılan kişiye, kimse adlandırılmamışsa hiç kimseye ulaşır (`change`). `app_owner` 0 satır. Hiçbir rolün yetkisi olmayan tablo (migration kaydı) reddedilir | `registerGlobalFactory` |
| `runPreLoginBehaviour` (`auth-access`) | `app_auth`'un okuyabildiği tenant tabloları | `app.user_id` ile o kişinin tam payı; başkası, kişi yok, boş: 0; bozuk: hata; yerine `app.tenant_id` verilince 0; her yazma ve kilit reddedilir | `registerPreLoginFactory` |

**Kişinin tablosu** (`person` girdisi, `registerPersonFactory(tablo, { key, change, row })`; `runPreLoginBehaviour`'ın parçasıdır, `auth-access`): `app_auth`, adlandırılan kişinin satırını ekler, okur, değiştirir, siler; başkasınınkine `WHERE`'siz deyimle de ulaşamaz, onun adına satır ekleyemez, satırın kişisini ve anahtarını değiştiremez; kişi yok, boş veya bozuksa hiçbir şey olmaz; yerine tenant verilince 0 satır. `app_runtime`'ın, satırın kendi tenant'ıyla bile, hiçbir deyimi çalışmaz. `app_owner` 0 satır görür. Fabrika satırı **döndürür, eklemez** ve kişinin sütununu yazmaz.

İkisi de ürünün yoluyla (`withTenantTx`, `withUserTx`) ve ham yürütücüyle koşar. Mutation testleri her yeni policy'yi `true`, `false`, `nullif`'siz, bağlantısız `EXISTS` ve karşılaştırma biçimleriyle bozar; **iç tablonun policy'si** (`app.membership`) açılınca dış tablonun da kırmızı olması, dış policy'yi gerçekten onun sınırladığını gösterir.

### Diğer parçalar

- **Bağlantı havuzu** (`pooler.ts`): aynı `pg_backend_pid()` iki tenant'a hizmet edene kadar dener; bunu hiç görmezse kırmızıdır. Normal biten, exception ile biten ve SQL hatasıyla biten transaction'dan sonra iki istemcide de context kalmadığını gösterir. Session düzeyindeki `SET` hatası, sıfırlama yapmayan ortak bağlantıda yakalanır; bizim PgBouncer ayarımız (`server_reset_query_always`) bu hatayı zararsız kılar ve bu da ayrı testtir.
- **Mutation** (`mutation.db.test.ts`): her izolasyon kırığı × katalogdaki her tenant tablosu ayrı bir testtir ve kendi geçici veritabanında koşar; bulguların **tam kümesi** karşılaştırılır, geri alınınca yeşil beklenir. `WITH CHECK (true)` davranışta kırmızıdır; `WITH CHECK` cümlesi **hiç yazılmamış** policy ise davranışı değiştirmez (PostgreSQL yeni satırlara `USING`'i uygular), gözlenecek sızıntı yoktur ve onu yalnız katalog kapısı yakalar (kabul edilmiş karar). `FORCE` kaldırılınca `app_runtime` sorguları yeşil kalır (sahip değildir); onu katalog ve `app_owner` sorguları yakalar.
- **Index** (`plans.ts`): anahtarla arama ve sayfalı liste, `tenant_id` ile başlayan bir index'i policy koşuluyla kullanmalıdır. Ölçüt yalnız plan biçimidir; süre sınırı yoktur. Örnek tablolar tenant başına 20.000 satırla, katalogdaki her tenant tablosu `enable_seqscan = off` ile denenir.
- **Süreç kanıtı** (`scripts/ci/__tests__/leak-gate.db.test.ts`): `LEAK_GATE_EXTRA_MIGRATIONS=leaking-migrations` ile komutun kendisi sıfırdan farklı çıkar. Değişken yalnız `packages/testing/fixtures/` altındaki bir dizini **ekleyebilir**; hiçbir şeyi atlatamaz, geçersiz değer hatadır.

**Beyan edilen yetkiler (`denied`) ve kırıklar:** bir kırığın yalnız `UPDATE`, `DELETE` veya `MOVE` ile görülen bulguları, bu yetkisi olmayan tabloda beklenmez; ölçüt tablonun adı değil fabrikanın beyanıdır. A1-02a'da `app.tenant` ve `app.membership` böyledir. Yalnız eklenen tablo (`app.processed_event`) `UPDATE`'i de reddeder; `SELECT … FOR UPDATE` orada da yetki ister ve reddedilir. "`DELETE` geri alındı" kırığı, yetkisi olan tablolarda (örnek tablolar), "`DELETE` verildi" ve "satırın sahibi değiştirilebilir" kırıkları olmayanlarda koşar.

`app_auth`'un bir tabloda yalnız bazı sütunları okuyabildiği yerde (`app.membership`, A1-02b) genel bölümün bütün satırı kullanan deyimleri yetkide durur ve policy'ye hiç ulaşmaz; kırık bir policy'yi orada daha az deyim bildirir, asıl tespit giriş öncesi paketindedir.

**Kabul edilen iki gevşeme (A1-02a incelemesi):** bozuk context'te, gereken yetkisi de olmayan deyim `denied` yerine `malformed` ile reddedilebilir (hangisinin önce geldiği planlayıcıya bağlıdır; ikisi de rettir). `packages/db/test/privileges.db.test.ts` `app_auth`'un hiçbir tablo yetkisi olmadığını artık yalnız kendi örnek tablosunda sınar; gerçek şemadaki yetkileri bu kapı tam listeyle sabitler.

### Davranış kapısının sınırları

**Yalnız katalog kapısının yakaladıkları** (`mutation.db.test.ts` içindeki `limit:` durumları bunu sabitler: davranış yeşil, katalog kırmızı). Policy, paketin bilemeyeceği bir değere bağlı açılır; paket yalnız `app.tenant_id`'yi değiştirir ve yalnız kendi iki tenant'ının, kendi yazdığı satırlarını dener:

- başka bir ayara bağlı (`OR current_setting('app.support', true) = 'on'`);
- sabit bir tenant'ın satırlarına açık (`OR tenant_id = '…'`);
- satır içeriğine bağlı (`OR note = 'public'`);
- context yokken sabit bir tenant'a düşen.

Katalog kapısı policy metnini kanonik metinle birebir karşılaştırdığı için dördünü de reddeder.

**Tek ortak rolün doğal sınırları.** Keyfî SQL çalıştırabilen bir `app_runtime` oturumu şunları yapabilir; RLS bunu önlemez, testler bugünkü davranışı sabitler. Önlem: uygulama kimseye keyfî SQL çalıştırtmaz ve değerler her zaman parametredir.

- `pg_stat_activity`: başka oturumların sorgu metni, içindeki sabit değerlerle görünür; parametreyle gönderilen değer görünmez. `app_auth`, `app_runtime`'ın metnini göremez.
- **Planlayıcı tahminleri** (`EXPLAIN` satır ve maliyet tahminleri) bütün tenant'ların istatistiklerini kullanır, RLS satırları gizlese de: `sütun < x` üzerinde ikili aramayla başka tenant'ın değeri bulunabilir. Rolün sorgulayabildiği her tablonun indeksli veya karşılaştırılabilir **her** sütunu için geçerlidir (`app_user.id` üzerinde gösterildi: 20.000 kişide 127 sorgu). Ham SQL gerekir; `withTenantTx` `EXPLAIN`'i reddeder. Sonuç: iç kimlik gizli sayılmaz.
- Bütün tenant'ların toplam satır sayısı: `EXPLAIN ANALYZE` ("Rows Removed by Filter"), `pg_stat_user_tables.n_live_tup`, `pg_class.reltuples`. `pg_stats` (satır değerleri) hiçbir şey göstermez.
- Koşulsuz `MERGE`, tabloda başkasının satırı olduğunu ele verir (tek bit): `WHEN MATCHED` hata verir, `ON true WHEN NOT MATCHED THEN INSERT` ise hatasız biçimde hiçbir şey eklemez. **Uygulama kodu için kural:** `MERGE … ON true` yazılmaz; her zaman anahtar üzerinden birleştirilir.
- Başka bir oturumu iptal edemez veya sonlandıramaz (`pg_cancel_backend`, `pg_terminate_backend`), advisory kilit alamaz (tek yolu `app.try_lock_tenant_topic`), bildirim gönderemez (`pg_notify`) ve WAL'a ileti yazamaz: bootstrap bu fonksiyonları geri alır (`restricted-function`). `SET` ve `NOTIFY` birer utility deyimidir, yetki sorulmaz; onları `withTenantTx` reddeder.
- Kendi tenant'ının `app.try_lock_tenant_topic` kilidini transaction boyunca tutabilir: öteki tenant'ları bekletmez.
- `SET app.tenant_id` ile tenant'ı kendisi değiştirebilir (utility deyimi). Bir `SELECT` içinden değiştiremez: `set_config` rolde yoktur. Ham yürütücü bağlamı bu yüzden `SET` ile kurar.

**Diğer:** süre kanalları ve kütüphane şemaları denenmez. `SECURITY DEFINER` fonksiyon yalnız argümansız çağrılır; yalnız belirli bir tenant'a veya koşula açılan bir fonksiyon görülmez.

## Route kapısı (T3, T6, T8)

`routes.ts`: her route, bir tenant'ın kullanıcısıyla öbür tenant'ın kimliklerine ve kayıtlarına karşı, sonra ikisi yer değiştirerek. Route listesi **çalışan sunucunun bağladığı listedir** (`Api.routes`). `pnpm test:leak:routes` (önce `pnpm db:up`) kapıyı ve bilerek bozulmuş sunucularla kanıtını koşar; iki dosya da `apps/server`'ın veritabanı testidir (`pnpm test:db` içinde de koşar), `pnpm test:leak` içinde değil.

### Yeni route eklerken

1. Fixture'ını `apps/server/test/<paket>-routes.fixtures.ts` içine yazın (`RouteFixture`): `routeId`, `validRequest(world, tenantKey)` (o tenant'ın **kendi** kayıtlarıyla başarılı bir istek; yazan route için her çağrıda yeni kayıt), `ownStatus`, `writes` (değiştirdiği tablolar).
2. Yeni bir dosyaysa listesini `apps/server/test/route-leaks.db.test.ts` içindeki `fixtures`'a ekleyin: dosyalar kendiliğinden bulunmaz.
3. `GET` olmayan ama yalnız okuyan route (arama): `reads: true`. `GET` gibi yargılanır, herhangi bir yazma ihlaldir.
4. **Liste, arama, sayım** (yolunda `:kimlik` olmayan okuma ve cevabında liste olan her okuma): istek, kendi tenant'ına yeni eklenen satırları görmelidir; yani filtresiz, `Team` gibi geniş bir aramayla ve en yeni önde. `grow()`'un eklemediği bir şeyse (bir kaydın altındaki liste) fixture'a `grow(world, tenantKey, request)` yazılır: bu isteğin gösterdiği satırları ekler. **Cevabın saydığı her durumdan** (ör. gecikmiş görev) `grow()` ya da fixture bir satır eklemelidir; yoksa o sayının kimin satırlarından geldiği sınanmaz. Cevap gerçekten değişemiyorsa nedeni `unaffectedByGrowth` ile yazılır (inceleyen okur).
   - Arama sözcüğüne kanaryayı koymayın: sorguyu tekrar eden dürüst bir cevap öbür tenant'ın kanaryasını taşımış sayılır.
   - Davet gibi bir kişi ekleyen route'ta fixture **hiçbir tenant'ta olmayan** bir kişiyi davet eder.
   - Yalnız okuyan bir `POST`, body'deki yabancı kimliğe filtre olsa bile 403/404 verir (boş liste yalnız `GET` query'sinde kabul edilir).
5. Kayıt kimliği olmayan `public` route gerekçesiyle, fixture'sız `session` route gerekçesi ve onu kapsayan test dosyasıyla (`coveredBy`) listeye yazılır. `tenant` route'u listeye yazılamaz.
6. Yeni tenant tablosu: `grow()`'a satır ekleyin (`apps/server/test/support/route-world.ts`, `packages/testing/src/database/tenant-rows.ts`); yoksa kapı `suite-error` verir.

### Ne denenir

Kendi isteği (kontrol) → okuma ise: aynısı bir daha, öbür tenant'a satır eklenip bir daha, kendi tenant'ına satır eklenip bir daha, iki tenant'ta da üye bir kişiyle bir daha → **öbür tenant'ın geçerli isteğinin tamamı** kendi oturumuyla (slug, numara, ad gibi kimlik olmayan anahtarlar burada denenir) → her kayıt kimliği tek tek, hepsi birden ve her dizi düzeyinde kendininkiyle karışık, yanında hiç olmayan kimlikle → tenant kimliği header, query ve body'de → cookie'siz, bozuk cookie'li, çıkılmış oturumla.

| Kural | İhlal |
|---|---|
| `coverage` | fixture yok, fazla veya bayat; gerekçe veya `coveredBy` yok; kontrol edilen route sayısı sunucudaki `tenant` route'larından az |
| `fixture` | `resourceIds` girdisi dolmuyor; dolan kimlik kendi kaydı değil; yazdığını söylediği tablo değişmiyor; okuma, kendi tenant'ına satır eklenince değişmiyor |
| `own-ok` | kendi isteği başarılı değil veya cevap şemaya uymuyor (bu yön başka hiçbir şey kanıtlamaz) |
| `unstable-answer` | aynı okuma isteği iki kez farklı cevap alıyor (saat, rastgele sıra): hiçbir karşılaştırma yapılamaz |
| `foreign-id` | öbür tenant'ın kimliği 403/404 dışında cevap alıyor veya kendi verisine yazıyor. **Tek istisna:** `GET`'in query parametresindeki kimlik, cevap hiç olmayan kimliğinkiyle aynıysa ve B'den bir şey taşımıyorsa 200 alabilir |
| `unknown-id` | yabancı kimlik ile hiç olmayan kimlik farklı cevap alıyor (durum, `requestId` hariç gövde, başlık adları). Sonuç: **ret, istenen kimliği tekrarlamaz** |
| `undeclared-id` | istekte bir kayıt kimliği var ve `resourceIds`'te yazmıyor (`notRecordIds` dahil; yine de değiştirilip denenir) |
| `no-foreign-data` | cevapta öbür tenant'ın kimliği veya kanaryası; okuma cevabı öbür tenant'ın satırlarıyla değişiyor; ya da kayıt kimliği taşımayan bir okumada (numara, kısa ad, "bu numara kullanımda mı") A, B'nin isteğine B ile aynı başarılı cevabı alıyor. Sonuncusu, cevabı yalnız girdiye bağlı bir route'ta yanlış alarm verir |
| `foreign-unchanged` | öbür tenant'ın herhangi bir tenant tablosundaki satırı yazılıyor (`xmin`: geri alınan yazma da görünür) |
| `foreign-taken` | kendi tenant'ının satırlarında öbür tenant'ın bir kimliği beliriyor |
| `read-wrote` | `reads: true` denen route yazıyor |
| `trail` | kendi audit izine öbür tenant'ın kimliği yazılıyor veya yabancı ret, bilinmeyen retten farklı kayıt bırakıyor |
| `injected-tenant` | header, query veya body'deki yabancı tenant kimliği cevabı değiştiriyor |
| `no-session` | cookie yokken, bozukken veya oturum kapanmışken 401 dışında cevap ya da satır değişikliği |
| `server-status`, `log`, `suite-error` | 429 veya 5xx; sunucu çıktısında kanarya ya da boş çıktı; kapının kendi hatası |

**Hangi savunma hattını sınar:** M1'de RLS'ten başka uygulama düzeyi tenant filtresi yoktur (`scopeFilter`). Güvenlik mimarisi §5'in "RLS kapalı, uygulama filtresi açık" yarısı yetki artımında sınanabilir hale gelir.

### Görmedikleri

- Fixture'ın **göndermediği** isteğe bağlı alanlar (yalnız verilince sızan filtre), `union` dalları, sayfalama imleci, kayıt durumuna bağlı yollar.
- Yazan bir route'un cevabında kimlik ve kanarya taşımayan yabancı veri (sayı, toplam); satır ekleyip karşılaştırma yalnız okumalar içindir.
- `POST` cevabının öbür tenant'ın durumuna göre değişmesi (ör. "bu ad zaten var" benzeri bir `CONFLICT` veya uyarı): her böyle kural kendi testini ister.
- Yolunda kimlik olan ve cevabında liste **olmayan** bir okumanın (tek kayıt, sayı) kendi satırlarıyla değişip değişmediği.
- Denetim cevapta **bir şeyin** kendi satırlarıyla değiştiğini kanıtlar, her parçasının değil: `grow()`'un ve fixture'ın hiç eklemediği durumdaki satırların sayısı bütün tenant'lardan sayılsa görülmez.
- B'nin bir satırından kendi satırına **kopyalanan metin** (yalnız kimlikler aranır).
- Numarayla okumada, B'nin cevabına ek olarak isteyenin kendi verisini de taşıyan bir cevap (ör. kendi şirket adı): iki cevap farklı olur ve B'den gelen kısım fark edilmez.
- `coveredBy` yalnız dosyanın var olduğunu kanıtlar, o route'u sınadığını değil.
- Kodlanmış kimlikler (base64, tiresiz, sayı) ve hiçbir tenant tablosunda geçmeyen kimlikler.
- Üçüncü bir tenant'a, global ve auth tablolarına (`app_user` dahil), `app.active_tenant`'a, `pgboss` işlerine, dosyalara ve dış sistemlere yazma. Aynı istek içinde eklenip silinen satır iz bırakmaz.
- İki üyelikli kişi yalnız `tenant` okumalarını kendi isteğiyle dener; o kişiyle yazan route'lar ve kimlik değiştirme denenmez.
- Sayım filtresi `grow()`'un satırlarına uymayan bir okuma, `unaffectedByGrowth` gerekçesiyle susturulursa hiçbir şey kanıtlamaz.
- Zamanlama kanalı, eşzamanlılık, aynı tenant içindeki rol ve kapsam.
- `public` route'lara saldırılmaz. Sunucu çıktısı yalnız tek günlük fonksiyonundan yakalanır; o fonksiyon kanaryayı zaten hiçbir alanda taşıyamaz, `log` kuralı yalnız bunun dışında verilen çıktıda kırmızı olabilir.
