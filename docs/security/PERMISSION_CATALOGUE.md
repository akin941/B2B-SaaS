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
3. Süreçler. API, kodun kataloğundaki bir modül veya izin veritabanında yoksa, kaldırılmışsa veya başka etkideyse başlamaz; fazlası sorun değildir (eski sürüm yenisinin yanında çalışır).

`app_owner` seçildi: senkron migration ile aynı adımda, aynı sırla koşar; bu rol tabloları zaten değiştirebilir ve hiçbir uygulama rolü kataloğa yazamaz. Bedeli: senkron DDL haklarıyla çalışır ve `FORCE` RLS altında tenant satırı görmez.

Senkron ekler ve açıklamayı günceller; kapsam **eklemeyi** de yazar. Aşağıdakilerde bütün sorunları listeleyip **hiçbir şey değiştirmeden** durur:

| Durum | Çözüm |
|---|---|
| veritabanındaki izin kodda yok ve kaldırılmış işaretli değil | kaldırma migration'ı |
| etki (`read`/`write`) değişiyor | yeni adla yeni izin, eskisini kaldıran migration |
| bir kapsam kayboluyor (bir grant kullanıyor olabilir) | grant'ları ele alıp `scopes`'u güncelleyen migration |
| kaldırılmış anahtar yeniden ilan ediliyor | bu bir karardır: `removed_at`'i boşaltan migration |
| modülün türü (çekirdek/isteğe bağlı) farklı | karar ve migration |

Anahtar modül değiştiremez: modül anahtarın ilk parçasıdır ve `permission_key_check` bunu veritabanında tutar.

## İzin kaldırmak veya yeniden adlandırmak

Satır silinmez, işaretlenir. Yeniden adlandırma = burada kaldırma + senkronun eklemesi. Migration izni **ekleyerek de** işaretler, böylece anahtarı hiç görmemiş (yeni kurulan) veritabanı da aynı şeyi reddeder. Örnek, bir testin uyguladığı fixture'dır: [`20261231100000_rename_organization_node_manage.sql`](../../packages/testing/fixtures/catalogue-rename/20261231100000_rename_organization_node_manage.sql). Grant tabloları geldiğinde (A2-02) aynı migration grant'ları da taşır veya siler ve hangisini yaptığını yazar. Migration paketi: `packages/authz/migrations`.

## Hak (`app.entitlement`) ve durum (`app.module_state`)

`@aibos/platform`: `setEntitlement`, `enableModule`, `disableModule`, `usableModules(tx)`. Yalnız bu paket yazar (lint `licence/no-write`). Modül, çekirdekse ya da **şimdi** hakkı varsa ve açıksa kullanılabilir; hakkın bitmesi yazma gerektirmez. Her değişiklik aynı transaction'da audit yazar (`reason` = modül anahtarı) ve sürüm taşır.

- Tenant ve modül başına **tek** hak satırı vardır (tek dönem): çakışma böylece imkânsızdır. Birden çok dönem `btree_gist` ister ve henüz hiçbir extension desteklenmez. Geçmiş audit'tedir; ileri tarihli ikinci dönem gerekirse (faturalama) yeni bir tasarım ve migration gerekir.
- **Kimin çağırabileceği karar verilmedi** (A2-03 ve operatör sorusu): route yoktur. `app_runtime` kendi tenant'ının satırlarını yazabilir.
- İleride purge ve modül bağımlılık planı: tabloları hiçbir iş tablosu göstermez; satırlar modül anahtarıyla bulunur ve sahibi tarafından silinebilir; bağımlılık tablosu `app.module (key)`'e bağlanabilir.
