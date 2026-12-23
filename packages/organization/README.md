# @aibos/organization

Tenant başına tek organizasyon ağacı (`app.org_node`): tüzel kişi → şube → departman → ekip. `getOrgTree(tx)` ağacı okur; ağacı değiştiren servis ayrı bir görevdir.

- **Şekil kuralları veritabanındadır:** üst düğümün türü yabancı anahtarın parçasıdır ve sıra her kenarda kesin olarak artar; yanlış sıra ve döngü saklanamaz. Sızıntı kapısı bu kuralları **denetlemez**; tek kanıt `test/org-node.db.test.ts`'tir.
- `app_runtime` düğüm ekler, adını ve durumunu değiştirir. Silemez, taşıyamaz, türünü değiştiremez.
- **Ad:** 1–200 karakter, NFC biçiminde, başında ve sonunda boşluk yok (`org_node_name_check`). Aynı üst düğümün altında iki aynı ad olamaz; karşılaştırma **bayt bayttır**.
- **Karar verilmedi (ağacı değiştiren görevin işi):** Türkçe kurallarla büyük/küçük harf duyarsız teklik (`Satış` / `SATIŞ`, `ISI` / `ısı` bugün iki ayrı kardeştir) ve görünmez karakterler (ör. sıfır genişlikli boşluk).
