# İzin kataloğu, modül hakkı ve modül durumu

Karar: [ADR-0020](../decisions/adr/0020-authorization-rbac-scope-org-tree.md), [ADR-0017](../decisions/adr/0017-module-manifest.md). Model: [DOMAIN_MODEL](../data/DOMAIN_MODEL.md) §4.4, §5. Burada **hiçbir erişim kararı verilmez**: geçici politika A2-03'e kadar aynıdır.

## Beyan

Her paket veya modül izinlerini `definePermissions` ile ilan eder (`@aibos/authz`): modül anahtarı; her entity için kaynak adı, tablosu, desteklediği kapsamlar (`own`, `team`, `department`, `organization`) ve eylemleri (`read` veya `write` etkili, tek satır İngilizce açıklama). `module.resource.action` anahtarı türetilir. Liste `apps/server/src/catalogue.ts` içindedir (A3-01 keşifle değiştirir).

- `platform`, `organization`, `identity`, `audit` **çekirdek** modüllerdir: hak istemez, kapatılamaz. Liste kodda (`CORE_MODULES`) ve veritabanında (`module_kind_check`) aynıdır; yeni çekirdek modül migration ister.
- `GET` olmayan ama yalnız okuyan route `reads: true` der ve okuma izni alır; `GET` route yazma izni alamaz. Uymayan route'la sunucu başlamaz.
- Her tenant tablosu tam bir entity'nin tablosudur ya da `UNDECLARED_TABLES` listesinde gerekçesiyle durur (`catalogue-start.db.test.ts`).

## Deploy sırası

1. Migration'lar (`pnpm db:migrate`, deploy'da `main.ts migrate`).
2. `pnpm db:sync-catalogue` (deploy'da `main.ts sync-catalogue`), `app_owner` olarak, doğrudan PostgreSQL'e.
3. Süreçler. API, kodun kataloğundaki bir modül, izin veya kapsam veritabanında yoksa, kaldırılmışsa veya başka etkideyse (modülde başka türdeyse) başlamaz. Veritabanındaki **fazlası** sorun değildir: yalnız **ekleme** yapan sonraki bir sürümün senkronundan sonra eski sürüm çalışmayı sürdürür.

`app_owner` seçildi: senkron migration ile aynı adımda, aynı sırla koşar; bu rol tabloları zaten değiştirebilir ve hiçbir uygulama rolü kataloğa yazamaz. Bedeli: senkron DDL haklarıyla çalışır ve `FORCE` RLS altında tenant satırı görmez.

### 🔴 Kataloğu getiren sürüm yalnız ileridir

İki yeni açık policy'yi (`read_all`) önceki sürümün rol denetimi tanımaz. Migration'dan sonra çalışan eski API en geç bir dakika içinde 503 verir ve yeniden başlamaz (`open-policy`). Sıra: **eski süreçleri durdur, migrate, sync, yeni sürümü başlat.** Migration'dan sonra kod geri alınmaz; sorun yeni bir migration ve sürümle ileri onarılır.

### Geri dönüş (rollback) ve yerel dal değiştirme

- Daha eski bir sürüme dönerken **senkron çalıştırılmaz**. Senkron, yeni sürümün eklediği her şeyi "kodda yok" diye listeleyip durur; bu listeye bakıp **kaldırma migration'ı yazılmaz**, yeni sürümün kullandığı izin kaldırılmış olur.
- Yalnız ekleme yapılmışsa eski API senkronsuz başlar.
- Bir **kaldırmadan** (veya yeniden adlandırmadan, ya da bir kapsamın kaldırılmasından) sonra eski sürüm başlamaz (`marked removed`, `lacks the scope`). Kaldırma yalnız ileridir: eski süreçler durdurulur. `removed_at`'i boşaltmak yine bir migration'dır.
- Yerelde dal değiştirince veritabanı yeniyse: `pnpm db:reset`, `db:up`, `db:migrate`, `db:sync-catalogue`.

### Senkron ne yapar, nerede durur

Senkron yeni modül ve izin ekler, açıklamayı günceller ve **eklenen her kapsamı** ayrı satırda yazar (`permission X: scope Y added`): bir grant'ın daha uzağa uzanabilmesini sağlayan tek değişiklik budur. Migration kilidini en çok 60 sn bekler. Aşağıdakilerde bütün sorunları listeleyip **hiçbir şey değiştirmeden** durur (önce: bu, veritabanından eski bir sürüm mü?):

| Durum | Çözüm |
|---|---|
| veritabanındaki izin veya modül kodda yok ve kaldırılmış işaretli değil | kaldırma migration'ı |
| etki (`read`/`write`) değişiyor | yeni adla yeni izin, eskisini kaldıran migration |
| bir kapsam kayboluyor (bir grant kullanıyor olabilir) | grant'ları ele alıp `scopes`'u güncelleyen migration |
| kaldırılmış anahtar veya modül yeniden ilan ediliyor | bu bir karardır: `removed_at`'i boşaltan migration |
| modülün türü (çekirdek/isteğe bağlı) farklı | karar ve migration |

Anahtar modül değiştiremez: modül anahtarın ilk parçasıdır ve `permission_key_check` bunu veritabanında tutar. Bir entity'nin tablosu veritabanında tutulmaz.

## İzin kaldırmak veya yeniden adlandırmak

Satır silinmez, işaretlenir. Yeniden adlandırma = burada kaldırma + senkronun eklemesi.

1. **Aynı sürümde** koddan beyanı, izni kullanan route'ları, komut ve query'leri ve geçici politikanın üye listesini kaldır veya değiştir; kaldırma migration'ı bu kodla birlikte yayınlanır.
2. Migration izni **ekleyerek de** işaretler, böylece anahtarı hiç görmemiş (yeni kurulan) veritabanı da aynı şeyi reddeder. Örnek, bir testin uyguladığı fixture'dır: [`20261231100000_rename_organization_node_manage.sql`](../../packages/testing/fixtures/catalogue-rename/20261231100000_rename_organization_node_manage.sql). Grant tabloları geldiğinde (A2-02) aynı migration grant'ları da taşır veya siler ve hangisini yaptığını yazar. Migration paketi: `packages/authz/migrations`.
3. Deploy: eski süreçleri durdur, migrate, sync, başlat.

Bir **modül** kodu terk ediyorsa (izni olsun olmasın) aynı migration izinlerini ve `app.module` satırını `removed_at` ile işaretler. Kaldırılmış modülü hiç kimse kullanamaz (`usableModules`), hakkı ve durumu yazılamaz; satırları durur. Modülü yeniden ilan eden (`removed_at`'i boşaltan) migration tenant satırları hakkında da karar verir: satırlar durduğu için, modülü açık olan tenant onu anında geri alır (kaldırılmışken kimse kapatamaz).

## Hak (`app.entitlement`) ve durum (`app.module_state`)

`@aibos/platform`: `setEntitlement`, `enableModule`, `disableModule`, `usableModules(tx)`. Yalnız bu paket yazar (lint `licence/no-write`). Modül, çekirdekse ya da **şimdi** hakkı varsa ve açıksa kullanılabilir; hakkın bitmesi yazma gerektirmez. Her değişiklik aynı transaction'da audit yazar (`reason` = modül anahtarı) ve sürüm taşır.

- Tenant ve modül başına **tek** hak satırı vardır (tek dönem): çakışma böylece imkânsızdır. Birden çok dönem `btree_gist` ister ve henüz hiçbir extension desteklenmez. Geçmiş audit'tedir; ileri tarihli ikinci dönem gerekirse (faturalama) yeni bir tasarım ve migration gerekir.
- `validFrom` **ilk** hakta verilmezse dönem veritabanı saatine göre **şimdi** başlar; değişiklikte verilmezse kayıtlı başlangıç kalır. `limits` her çağrıda yazılır (`{}` = sınır yok).
- **Hakkı yalnız operatör yazar** (`main.ts set-entitlement`, `app_owner`); `app_runtime` yalnız okur ([platform README](../../packages/platform/README.md)). Modülü kimin açıp kapatabileceği henüz karar verilmedi (A2-03): route yoktur.
- İleride purge ve modül bağımlılık planı: tabloları hiçbir iş tablosu göstermez; satırlar modül anahtarıyla bulunur ve sahibi tarafından silinebilir; bağımlılık tablosu `app.module (key)`'e bağlanabilir.
