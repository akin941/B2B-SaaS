# @aibos/organization

Tenant başına tek organizasyon ağacı (`app.org_node`): tüzel kişi → şube → departman → ekip. A2'den itibaren ağaç yetki kapsamıdır: yanlış ağaç bir güvenlik kusurudur.

## Kullanım

| Dışa verilen | İzin | Ne yapar |
|---|---|---|
| `createNode`, `renameNode`, `moveNode`, `archiveNode` | `organization.node.manage` | `{ id, version, permission, input, output, execute(tx, ctx, input) }` |
| `readTree` | `organization.node.read` | Ağaç; `includeArchived` (varsayılan `false`) |
| `organizationRoutes()` | yukarıdakiler | `GET /api/v1/organization/tree`, `POST …/nodes`, `PATCH …/nodes/:id`, `POST …/nodes/:id/move`, `POST …/nodes/:id/archive` |
| `getSubtreeIds(tx, id)` | — | Düğüm ve altındakiler (arşivliler dahil); tenant'ta olmayan düğüm için boş liste |
| `getOrgTree(tx)` | — | Bütün düğümler, vergi numarasıyla |

- `execute` transaction **açmaz**; `ctx`, o transaction'ın açıldığı nesnenin kendisidir. İzni **çağıran** denetler (HTTP'de guard).
- Her komut değişiklikle aynı transaction'da **bir** audit olayı yazar (`actionKey` = komut kimliği, `resourceType` = `org_node`); yazılamazsa değişiklik de olmaz. Vergi numarasının yalnız değiştiği yazılır. Reddedilen komut (doğrulama veya sürüm çakışması) olay yazmaz; `denied` guard'dan gelir. **Seed audit edilmez.**
- Geçici politika (A2-03'e kadar) `organization.node.read`'i her üyeye verir; yazma route'ları HTTP'de herkese 403'tür.

## Kurallar

- Üst düğüm aktiftir ve sırası kesin olarak düşüktür; düzey atlanabilir. Yalnız tüzel kişi tepededir ve taşınmaz. Taşımada tür değişmez, alt ağaç birlikte gider.
- Aktif çocuğu olan veya aktif bir üyeliğin ana düğümü olan düğüm arşivlenmez. Arşivli düğüm okunur; adı değişmez, taşınmaz, çocuk almaz. Silme yoktur; geri açma henüz yoktur.
- **Ad:** NFC ve kırpılmış, 1–200 karakter; denetim karakteri, satır sonu, sıfır genişlikli, yön değiştiren ve diğer görünmez karakterler reddedilir (emoji varyasyon seçicisi dahil).
- **Aynı ad:** iki aktif kardeş (tüzel kişiler de birbirinin kardeşidir) Türkçe büyük/küçük harf kuralına (`I`/`ı`, `İ`/`i`) **veya** varsayılan kurala göre aynı adı taşıyamaz. Arşivli düğümün adı yeniden kullanılabilir.
  - **Veritabanı bunu tutmaz:** kısmi benzersiz dizin yalnız bayt bayt aynı aktif kardeş adını reddeder. Harf kuralı serviste, tenant kilidi altında denetlenir; servisi dolaşan yazar onu atlar.
  - Görünüşü aynı başka karakterler (ör. Kiril `а`), ardışık veya bölünemez boşluk farkı ayrı ad sayılır.
- Vergi numarası kırpılıp verildiği gibi saklanır (1–50 karakter; ülkeye özgü denetim yok); ülke iki büyük harftir. İkisi yalnız tüzel kişide olur.
- Ret nedeni `VALIDATION_FAILED` cevabının `params.reason` alanındadır; kapalı liste `ORG_REASONS`. Başka tenant'ın veya olmayan bir kimlik her yerde aynı `NOT_FOUND`'dur.

## Eşzamanlılık

1. Her komut önce tenant'ın **ağaç kilidini** alır (`pg_advisory_xact_lock`, transaction sonuna kadar): bir tenant'ın ağaç değişiklikleri sırayla çalışır. Tüzel kişilerin kilitlenecek üst satırı yoktur ve harf farkı olan iki ad veritabanı için çakışma değildir.
2. Sonra satırlar **küçük kimlikten başlayarak** kilitlenir: üst düğüm `FOR SHARE`, değişen düğüm `FOR NO KEY UPDATE`, arşivlenen `FOR UPDATE`. Bunlar ağaç kilidini almayan yazarlara karşıdır (üyelik veya çocuk ekleme).
3. Deadlock (`40P01`) ve `40001` → `VERSION_CONFLICT`; sessizce yeniden denenmez.

## Açık kalanlar

- Arşivli düğüme üyelik bağlamayı veya böyle bir üyeliği yeniden aktif etmeyi veritabanı engellemez: üyeliği değiştiren görev düğümü `FOR SHARE` ile kilitleyip aktif olduğunu denetlemelidir.
- Veritabanındaki şekil kurallarını sızıntı kapısı **denetlemez**; kanıt `test/org-node.db.test.ts`'tir.
