# @aibos/organization

Tenant başına tek organizasyon ağacı (`app.org_node`): tüzel kişi → şube → departman → ekip. A2'den itibaren ağaç yetki kapsamıdır: yanlış ağaç bir güvenlik kusurudur.

## Kullanım

| Dışa verilen | İzin | Ne yapar |
|---|---|---|
| `createNode`, `renameNode`, `moveNode`, `archiveNode` | `organization.node.manage` | `{ id, version, permission, input, output, execute(tx, ctx, input) }` |
| `readTree` | `organization.node.read` | Ağaç; `includeArchived` (varsayılan `false`) |
| `organizationRoutes()` | yukarıdakiler | `GET /api/v1/organization/tree`, `POST …/nodes`, `PATCH …/nodes/:id`, `POST …/nodes/:id/move`, `POST …/nodes/:id/archive` |
| `getSubtreeIds(tx, id)` | — | Düğüm ve altındakiler ([aşağıda](#getsubtreeids)) |
| `getOrgTree(tx)` | — | Bütün düğümler, vergi numarasıyla |

- `execute` transaction **açmaz**; `ctx`, o transaction'ın açıldığı nesnenin kendisidir. İzni **çağıran** denetler (HTTP'de guard).
- Her komut değişiklikle aynı transaction'da **bir** audit olayı yazar (`actionKey` = komut kimliği, `resourceType` = `org_node`); yazılamazsa değişiklik de olmaz. Vergi numarasının yalnız değiştiği yazılır. Reddedilen komut (doğrulama veya sürüm çakışması) olay yazmaz; `denied` guard'dan gelir. **Seed audit edilmez.**
- Geçici politika (A2-03'e kadar) `organization.node.read`'i her üyeye verir; yazma route'ları HTTP'de herkese 403'tür.

## `getSubtreeIds`

- **Arşivli düğümler dahildir** (A2 karar verene kadar).
- Tenant'ta olmayan düğüm için `[]`. **`[]` "hiçbir şeye erişim yok" demektir, asla "kısıt yok" değil:** boş listede koşulu atlamak bütün kayıtları açar.
- Kilit almaz: karar ve kararın izin verdiği işlem **aynı transaction'da** olmalıdır.
- Kimlik biçiminde olmayan metin, veritabanına sorulmadan `VALIDATION_FAILED` ile reddedilir.

## Veritabanının tuttuğu kurallar

Servisi dolaşan yazar için de geçerlidir (foreign key; trigger yoktur; ertelenemez, eylemsiz):

- Aktif düğümün üstü arşivli olamaz; aktif çocuğu olan düğüm arşivlenemez (`org_node_parent_active_fkey`).
- Aktif üyeliğin ana düğümü arşivli olamaz; aktif üyesi olan düğüm arşivlenemez (`membership_home_node_active_fkey`). Ana düğümsüz üyelik olabilir. Pasif üyeliği arşivli düğümde yeniden aktif etmek `org.home_node_archived` ile reddedilir.
- `app.org_node`'a **yalnız bu paket** yazar (seed, sızıntı kapısı ve testler hariç); ESLint `tree/no-write` zorlar. Okumak serbesttir. Görmediği: değişkenden veya `sql.table` ile gelen tablo adı.

## Kurallar

- Üst düğüm aktiftir ve sırası kesin olarak düşüktür; düzey atlanabilir. Yalnız tüzel kişi tepededir ve taşınmaz. Taşımada tür değişmez, alt ağaç birlikte gider.
- Aktif çocuğu olan veya aktif bir üyeliğin ana düğümü olan düğüm arşivlenmez. Arşivli düğüm okunur; adı değişmez, taşınmaz, çocuk almaz. Silme yoktur; geri açma henüz yoktur.
- **Ad:** NFC ve kırpılmış, 1–200 karakter; denetim karakteri, satır sonu, sıfır genişlikli, yön değiştiren ve diğer görünmez karakterler reddedilir (emoji varyasyon seçicisi dahil).
- **Aynı ad:** iki aktif kardeşin (tüzel kişiler de birbirinin kardeşidir) adı, Türkçe küçük harf çevirisiyle (`I`→`ı`, `İ`→`i`) **ya da** varsayılan küçük harf çevirisiyle eşit çıkıyorsa aynı addır. Arşivli düğümün adı yeniden kullanılabilir; bir ad yeniden kullanıldıktan sonra eski "arşivliler dahil benzersiz" kısıtına dönülemez.
  - **Veritabanı bunu tutmaz:** kısmi benzersiz dizin yalnız bayt bayt aynı aktif kardeş adını reddeder. Harf kuralı serviste, tenant kilidi altında denetlenir; servisi dolaşan yazar onu atlar.
  - Görünüşü aynı başka karakterler (ör. Kiril `а`), ardışık veya bölünemez boşluk farkı ayrı ad sayılır.
- Vergi numarası kırpılıp verildiği gibi saklanır (1–50 karakter; ülkeye özgü denetim yok); ülke iki büyük harftir. İkisi yalnız tüzel kişide olur.
- Ret nedeni `VALIDATION_FAILED` cevabının `params.reason` alanındadır; kapalı liste `@aibos/contracts`'taki `ORG_REASONS`. Başka tenant'ın veya olmayan bir kimlik her yerde aynı `NOT_FOUND`'dur.

## Eşzamanlılık

1. Her komut önce tenant'ın **ağaç kilidini** alır (`app.try_lock_tenant_topic('organization.tree')`, transaction sonuna kadar): bir tenant'ın ağaç değişiklikleri sırayla çalışır. Tüzel kişilerin kilitlenecek üst satırı yoktur ve harf farkı olan iki ad veritabanı için çakışma değildir. Kilit için **sıraya girilmez:** en çok 1 saniye boyunca yeniden denenir, sonra hiçbir şey okunmadan ve yazılmadan `VERSION_CONFLICT` döner; bekleyen tenant ortak havuzu tüketemez.
2. Sonra satırlar **küçük kimlikten başlayarak** kilitlenir: üst düğüm `FOR SHARE`, değişen düğüm `FOR NO KEY UPDATE`, arşivlenen `FOR UPDATE`. Bunlar ağaç kilidini almayan yazarlara karşıdır (üyelik veya çocuk ekleme).
3. Deadlock (`40P01`) ve `40001` → `VERSION_CONFLICT`; sessizce yeniden denenmez.

## Açık kalanlar

- Harf kuralı veritabanında değildir (yukarıda).
- `createMembership` ana düğüm almaz; üyeliği düğüme bağlayan görev `membership_home_node_active_fkey` reddini de eşlemelidir.
- Veritabanındaki şekil kurallarını sızıntı kapısı **denetlemez**; kanıt `test/org-node.db.test.ts` ve `test/org-service.db.test.ts`'tir.
