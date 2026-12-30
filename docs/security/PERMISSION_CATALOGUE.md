# İzin kataloğu, modül hakkı ve modül durumu

Karar: [ADR-0020](../decisions/adr/0020-authorization-rbac-scope-org-tree.md), [ADR-0017](../decisions/adr/0017-module-manifest.md). Model: [DOMAIN_MODEL](../data/DOMAIN_MODEL.md) §4.4, §5. Roller ve atamalar [aşağıda](#roller-grantlar-ve-atamalar). Burada **hiçbir erişim kararı verilmez**: geçici politika A2-03'e kadar aynıdır.

## Beyan

Her paket veya modül izinlerini `definePermissions` ile ilan eder (`@aibos/authz`): modül anahtarı; her entity için kaynak adı, tablosu, desteklediği kapsamlar (`own`, `team`, `department`, `organization`) ve eylemleri (`read` veya `write` etkili, tek satır İngilizce açıklama). `module.resource.action` anahtarı türetilir. Liste `apps/server/src/catalogue.ts` içindedir (A3-01 keşifle değiştirir).

- `platform`, `organization`, `identity`, `audit`, `authz` **çekirdek** modüllerdir: hak istemez, kapatılamaz. Liste kodda (`CORE_MODULES`) ve veritabanında (`module_kind_check`) aynıdır; yeni çekirdek modül migration ister.
- `GET` olmayan ama yalnız okuyan route `reads: true` der ve okuma izni alır; `GET` route yazma izni alamaz. Uymayan route'la sunucu başlamaz.
- Yeni bir izin beyan eden sürüm onu `owner` preset'ine de ekler ([aşağıda](#sistem-presetleri)); eklemezse test kırmızıdır.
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

Senkron yeni modül ve izin ekler, açıklamayı günceller ve **eklenen her kapsamı** ayrı satırda yazar (`permission X: scope Y added`). Var olan bir grant kendi kapsamında kalır: sonradan eklenen kapsam hiçbir grant'ı genişletmez. Senkron ayrıca her tenant'ta **eksik** sistem preset rolünü oluşturur ([aşağıda](#sistem-presetleri)). Migration kilidini en çok 60 sn bekler. Aşağıdakilerde bütün sorunları listeleyip **hiçbir şey değiştirmeden** durur (önce: bu, veritabanından eski bir sürüm mü?):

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

1. **Aynı sürümde** koddan beyanı, izni kullanan route'ları, komut ve query'leri, geçici politikanın üye listesini ve **sistem preset'lerini** (`SYSTEM_PRESETS`, `packages/authz/src/presets.ts`) kaldır veya değiştir; kaldırma migration'ı bu kodla birlikte yayınlanır. Preset'te unutulan bir izin **sessizce atlanır** (provisioning ve senkron onu yazmaz); yalnız `apps/server` testi yakalar.
2. Migration izni **ekleyerek de** işaretler, böylece anahtarı hiç görmemiş (yeni kurulan) veritabanı da aynı şeyi reddeder. Örnek, bir testin uyguladığı fixture'dır: [`20261231100000_rename_organization_node_manage.sql`](../../packages/testing/fixtures/catalogue-rename/20261231100000_rename_organization_node_manage.sql). Migration paketi: `packages/authz/migrations`.
3. **Aynı migration grant'lar hakkında karar verir** ve hangisini yaptığını yazar.
   - **Silmek (varsayılan, dar olan; fixture bunu yapar):** kimse kendisine verilmemiş bir adla hak tutmaz. Preset rolüne yeni ad [önerilir](#sistem-presetleri), tenant'ın kendi rolüne tenant verir.
   - **Taşımak:** yeni anahtarı `app.permission`'a migration ekler (yoksa foreign key reddeder), grant'ları kopyalar, eskileri siler. Rol sürümü ve audit değişmez; bunu gerektiren sürüm notuna yazılır.
   - 🔴 `app_owner` `FORCE` RLS altında hiçbir tenant satırı görmez: `ALTER TABLE app.role_grant NO FORCE ROW LEVEL SECURITY` … `FORCE` olmadan `DELETE` ve `INSERT … SELECT` **hata vermeden hiçbir şey yapmaz** (`apps/server/test/roles-upgrade.db.test.ts` iki yönü de gösterir).

   ```sql
   INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
     VALUES ('m.thing.edit', 'm', 'thing', 'edit', 'write', ARRAY['organization'], '…');
   ALTER TABLE app.role_grant NO FORCE ROW LEVEL SECURITY;
   INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
     SELECT tenant_id, uuidv7(), role_id, 'm.thing.edit', scope FROM app.role_grant
     WHERE permission_key = 'm.thing.manage';
   DELETE FROM app.role_grant WHERE permission_key = 'm.thing.manage';
   ALTER TABLE app.role_grant FORCE ROW LEVEL SECURITY;
   UPDATE app.permission SET removed_at = now() WHERE key = 'm.thing.manage';
   ```

   Bir **kapsamı** kaldıran migration da o kapsamdaki grant'ları aynı yolla ele alır (silmek veya daraltmak).
4. Deploy: eski süreçleri durdur, migrate, sync, başlat.

Bir **modül** kodu terk ediyorsa (izni olsun olmasın) aynı migration izinlerini ve `app.module` satırını `removed_at` ile işaretler. Kaldırılmış modülü hiç kimse kullanamaz (`usableModules`), hakkı ve durumu yazılamaz; satırları durur. Modülü yeniden ilan eden (`removed_at`'i boşaltan) migration tenant satırları hakkında da karar verir: satırlar durduğu için, modülü açık olan tenant onu anında geri alır (kaldırılmışken kimse kapatamaz).

## Roller, grant'lar ve atamalar

`@aibos/authz`: `app.role`, `app.role_grant`, `app.role_assignment`. Yalnız bu paket yazar (lint `roles/no-write`). Route ve ekran yoktur; **kimin çağırabileceğine A2-03 karar verir.**

| Komut | İzin | Not |
|---|---|---|
| `createRole` (`copyOf` ile kopya), `renameRole`, `setRoleGrants`, `archiveRole`, `takePresetGrants` | `authz.role.manage` | sürüm kontrollü; `setRoleGrants` kümeyi bütün olarak değiştirir; atanmış rol arşivlenmez |
| `assignRole`, `revokeRole` | `authz.assignment.manage` | atama düzenlenmez, kaldırılır; geçmiş audit'tedir |

- **Yalnız allow.** `effect` sütunu ve deny yoktur; rol ve izin başına tek satır: geniş kapsam darın yerine geçer.
- **Veritabanının tuttukları** (`app_runtime`'ın ham SQL'ine karşı da): katalogda olmayan anahtar (foreign key); kaldırılmış izin ve beyan edilmemiş kapsam (`role_grant_permission` trigger'ı); arşivli role atama ve atanmış rolü arşivleme (foreign key); aynı atamanın ikinci kez yapılması (`NULLS NOT DISTINCT`); preset rolünün arşivlenmesi; [owner kuralı](#owner-kuralı).
- **Yalnız kodun tuttukları:** üyelik aktif ve `external` değil (C4: dış kullanıcı iç rol almaz); düğüm aktif; preset rolü düzenlenmez; ad, ağaçtaki gibi karşılaştırılır.
- **Audit:** rol olayında değişen her izin `grants.<anahtar>` alanı olarak eski ve yeni kapsamıyla yazılır (100 alandan fazlası aynı isteğin birden çok olayına bölünür); açıklama yalnız "değişti" diye; atamada kimlikler. `assigned_by` ve `assigned_at` veritabanınındır.

### Sistem preset'leri

`owner`, `manager`, `member` (`SYSTEM_PRESETS`, `packages/authz/src/presets.ts`); izinler liste olarak yazılır, `apps/server` her girdiyi kataloğa karşı sınar. **`owner` preset'i kataloğun tamamını tutar:** yeni izin ekleyen sürüm onu `owner`'a da yazar (`apps/server/test/roles-presets.db.test.ts`, "give the owner every permission of the whole catalogue"). Tenant provisioning'de ve senkronda **eksikse** oluşturulur; var olan preset rolüne, grant'ına ve atamasına **dokunulmaz**, kimseye atama yapılmaz. Preset düzenlenmez, kopyalanır.

Yeni sürümde preset'e eklenen izin **önerilir**: `presetOffer(preset, roldeki grant'lar)` farkı verir, `takePresetGrants` (`authz.role.manage`) rolü bu sürümün preset'ine getirir (eklenen de çıkarılan da). O zamana kadar tenant eski hâliyle kalır. Senkron, bir preset rolü bu sürümün beyanından **az** tutan tenant sayısını preset başına bir satırda söyler; hiçbir şeyi değiştirmez.

**Tenant'lara taşınmayanlar:**

- Preset'in **adı ve açıklaması** yalnız rol oluşturulurken yazılır; sonradan değişen ad veya açıklama var olan tenant'lara gitmez (`takePresetGrants` yalnız grant'ları alır).
- Preset **anahtarı kaldırılmaz ve yeniden adlandırılmaz.** Yapılırsa tenant'ta düzenlenemeyen, adı değiştirilemeyen, arşivlenemeyen bir rol kalır ve `takePresetGrants` `role.not_preset` der. `owner` hiçbir şekilde yeniden adlandırılamaz: owner kuralının trigger'ları bu anahtarı arar.
- Preset'ten **çıkarılan** izin var olan tenant'lardan kendiliğinden gitmez. Güvenlik nedeniyle çıkaran sürüm, preset'i koddan değiştirmenin yanında bir migration yayınlar (bu test edilen biçimdir; anahtarları değiştirin):

  <!-- sql: a preset loses a permission -->
  ```sql
  SET LOCAL lock_timeout = '2s';
  -- The owner sees no tenant row under forced row-level security: lifted on every table that is read.
  ALTER TABLE app.role NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE app.role_grant NO FORCE ROW LEVEL SECURITY;
  DELETE FROM app.role_grant AS g USING app.role AS r
    WHERE r.tenant_id = g.tenant_id AND r.id = g.role_id
      AND r.preset_key = 'manager' AND g.permission_key = 'organization.node.manage';
  ALTER TABLE app.role_grant FORCE ROW LEVEL SECURITY;
  ALTER TABLE app.role FORCE ROW LEVEL SECURITY;
  ```

  `app.role` üzerindeki `NO FORCE` unutulursa birleşim hiçbir rol görmez ve migration **hata vermeden hiçbir şey yapmaz**. Rol sürümü ve audit değişmez (sürüm notuna yazılır). Preset'ten **kopyalanmış** tenant rolleri izni tutmaya devam eder; herkesten almak gerekiyorsa koşul preset anahtarı değil yalnız `permission_key` olur.

**Hiç senkronlanmamış veritabanında provisioning** preset rollerini **grant'sız** oluşturur (yalnız katalogda olan izin yazılır) ve sonraki senkron onlara dokunmaz; yalnız "daha az tutuyor" satırını yazar. Boş bir owner rolü `authz.role.manage` de tutmaz: owner üyesi bunu komutla onaramaz. Böyle bir tenant'ı operatör onarır (yolu, ilk owner ile birlikte A2-03'te kararlaştırılır). Deploy sırası (migrate, sync, süreçler) bunu bugün önler; kurulum görevi provisioning'i senkrondan sonraya koyar.

Senkron preset eklemek için aynı transaction içinde `app.tenant`, `app.role`, `app.role_grant`, `app.audit_event` tablolarında `FORCE` RLS'i kaldırıp geri koyar: bu süre boyunca bu tablolar `ACCESS EXCLUSIVE` kilitlidir.

Senkron bu dört tablonun **her biri** için kilidi **en çok 2 sn** bekler; en kötü durumda toplam yaklaşık 8 sn (beklerken arkasındaki her sorgu, giriş dahil, bekler). Alınamazsa ya da uygulamanın bir transaction'ıyla deadlock olursa hiçbir şey yazmadan durur: yeniden çalıştırılır (yedek alma gibi uzun okuyan işlerin dışında).

**Deploy sırasında eski sürüm:** senkrondan sonra eski bir süreç provisioning yaparsa o tenant'ın preset rolleri **yoktur**; bir sonraki senkron oluşturur. Ya eski süreçler senkrondan sonra provisioning yapmaz ya da senkron bir kez daha koşulur. Aynı pencerede (ya da kod geri alındıktan sonra) eski sürüm son owner'ı pasifleştirmeye kalkarsa anlaşılır bir ret yerine veritabanının ham `23001` hatasını alır (iç hata; işlem yapılmaz).

`createRole` ile `copyOf`, kaldırılmış bir izni ya da artık beyan edilmeyen bir kapsamı kopyaya **almaz**.

### Owner kuralı

Bir tenant'ın owner'ı olduysa en az bir **aktif, iç, hesabı aktif** üye owner preset'ini **tenant'ın tamamı** için tutar. Veritabanında iki trigger tutar (`app.keep_tenant_owner`): atamanın silinmesi ve üyeliğin pasifleşmesi. Atama düzenlenemez (`app_runtime`'ın `UPDATE` hakkı yoktur); `org_node_id` üzerinde hak veren, taşımanın owner korumasını ve satırın yeni `assigned_by` / `assigned_at` değerlerini de getirir. Atamanın silinmesi üyeliğin durumuna **bakmadan** yargılanır: aktif olmayan bir üyenin owner ataması da yalnız başka bir aktif owner varken kaldırılır. İki trigger de `authz.roles` kilidini **beklemeden** ister, sonra yeni snapshot ile kalan owner'ı arar ve üyelik satırını kilitler; yalnız `read committed` altında. Kilit alınamazsa ya da kalan owner'ın satırı o an başka bir işlemdeyse `VERSION_CONFLICT` (yeniden denenir); başka owner yoksa `CONFLICT` `role.last_owner`. Aynı anda gelen iki kaldırmanın **ikisi de** `VERSION_CONFLICT` alabilir.

- Yeni tenant'ın owner'ı **yoktur** (üyesi de yoktur), var olan tenant'lara senkron atama yapmaz: ilk owner `assignRole` ile verilir; bunu kimin yapacağı A2-03 / kurulum işidir.
- Hesabı devre dışı bir owner "kalan owner" sayılmaz; ama **son** owner ataması hesabı devre dışı olsa da kaldırılamaz (hesap açılınca geri dönülecek atama kalsın).
- Tek aktif owner'ının hesabı devre dışı olan bir tenant'a owner, o hesap yeniden açılarak ya da A2-03'ün operatör yoluyla geri gelir.
- Kapsamaz: kişinin **hesabının** devre dışı bırakılması (`app.app_user`, global; güvenlik için her zaman mümkün olmalı) ve üyeliğin silinmesi (uygulamada yok). İleride tenant purge bu trigger'ları hesaba katmalıdır.

### Rol tablolarına ve üyeliğe dokunan migration

Owner kuralı `app_owner` için, `FORCE` yalnız **bir** tabloda kaldırılırsa **sessizce hiçbir şey tutmaz** (görmediği tablo "owner değil" der). Üyelik veya atama değiştiren bir migration `app.role`, `app.role_assignment`, `app.membership` ve `app.app_user` üzerindeki `FORCE`'u **birlikte** kaldırır (ve geri koyar), tenant tenant `app.tenant_id` kurar (trigger'ın kilidi ister) ve her tenant'ın owner'ını kendisi de denetler.

### A2-03 için kurallar

- **Okuma:** `memberGrants(tx, membershipId)` tek deyim: atama → rol grant'ları → izin; üyelik aktif ve iç, düğüm (varsa) aktif, izin kaldırılmamış, grant'ın kapsamı hâlâ beyan ediliyor. **Yalnız bu işlevden okunur:** ham SQL ile dış kullanıcıya ya da arşivli düğüme atama yazılabilir ve onları hiçbir şey vermez hâle getiren bu okumadır. Satır: `assignment_id, role_id, org_node_id, permission_key, scope`. Modülün kullanılabilirliği (`usableModules`), alt ağaç ve kapsamın anlamı okuyanındır. Kullanıcı hesabının durumu oturum katmanınındır.
- **Kimse kendisinde olandan fazlasını atayamaz:** `exceedingGrants(tutulan, rolün grant'ları, hedef düğüm, contains)` boş dönmeli. Kapsam `SCOPES` sırasıyla, atama yeri alt ağaçla karşılaştırılır. Aynı kural grant eklemek (`setRoleGrants`) için de gerekir.
- **`takePresetGrants`:** bir preset'in eklediklerini, kendisinde olanın ötesinde de, **yalnız tenant'ın tamamı için owner preset'ini tutan üye** alabilir; başka herkes için her komuttaki gibi `exceedingGrants` uygulanır. A2-03 bunu uygular.
- **Atamak ve görmek iki ayrı karardır:** `authz.assignment.manage` üye listesini veya atamaları okuma hakkı vermez, `read` de atama hakkı vermez.
- **Düğüm taşınırsa** atama alt ağacı izler (düğüm kimliğine bağlıdır). **Arşivlenirse** atama kalır ve hiçbir şey vermez.

## Hak (`app.entitlement`) ve durum (`app.module_state`)

`@aibos/platform`: `setEntitlement`, `enableModule`, `disableModule`, `usableModules(tx)`. Yalnız bu paket yazar (lint `licence/no-write`). Modül, çekirdekse ya da **şimdi** hakkı varsa ve açıksa kullanılabilir; hakkın bitmesi yazma gerektirmez. Her değişiklik aynı transaction'da audit yazar (`reason` = modül anahtarı) ve sürüm taşır.

- Tenant ve modül başına **tek** hak satırı vardır (tek dönem): çakışma böylece imkânsızdır. Birden çok dönem `btree_gist` ister ve henüz hiçbir extension desteklenmez. Geçmiş audit'tedir; ileri tarihli ikinci dönem gerekirse (faturalama) yeni bir tasarım ve migration gerekir.
- `validFrom` **ilk** hakta verilmezse dönem veritabanı saatine göre **şimdi** başlar; değişiklikte verilmezse kayıtlı başlangıç kalır. `limits` her çağrıda yazılır (`{}` = sınır yok).
- **Hakkı yalnız operatör yazar** (`main.ts set-entitlement`, `app_owner`); `app_runtime` yalnız okur ([platform README](../../packages/platform/README.md)). Modülü kimin açıp kapatabileceği henüz karar verilmedi (A2-03): route yoktur.
- İleride purge ve modül bağımlılık planı: tabloları hiçbir iş tablosu göstermez; satırlar modül anahtarıyla bulunur ve sahibi tarafından silinebilir; bağımlılık tablosu `app.module (key)`'e bağlanabilir.
