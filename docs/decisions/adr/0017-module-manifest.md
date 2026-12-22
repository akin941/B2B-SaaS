# ADR-0017 — Modül manifesti

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-047, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [AI_ARCHITECTURE](../../ai/AI_ARCHITECTURE.md) §4.1, [DOMAIN_MODEL](../../data/DOMAIN_MODEL.md) §4.2, [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-2

## Bağlam

Her modülün asistan, API, arayüz ve ajanlar tarafından kullanılabilmesi için yeteneklerini tek yerde ve tipli olarak ilan etmesi gerekir. Aksi hâlde her AI yeteneği ayrıca elle bağlanır.

## Karar

- Her modül tipli bir TypeScript manifest dışa verir: bağımlılıklar, entity'ler, query'ler, action'lar, event'ler, izinler, migration'lar.
- Action sınıfı `READ | SEARCH | WRITE | DESTRUCTIVE`'dir ve manifestte sabittir; onay kademesi manifestte değil tenant politikasındadır ([ADR-0019](0019-risk-tiered-autonomy.md)).
- İş modülleri AI'dan habersizdir: modül kodunda agent, prompt, model veya framework tipi bulunmaz.
- İzin kataloğunun tek kaynağı manifesttir; deploy ile veritabanına senkronlanır.

## Değerlendirilen seçenekler

Kaynaklarda bu karar için ayrı bir alternatif kaydedilmemiştir.

## Sonuçlar

- Kolaylaşan: REST/OpenAPI, form, AI tool ve güvenlik testleri aynı tanımdan türetilir.
- Zorlaşan: sözleşme bütün modüllerin dayanağıdır; değişikliği pahalıdır.
- Ölçülecek: üçüncü bir örnek modül, AI paketlerinde 0 satır değişiklikle asistan tarafından kullanılabilmelidir (M1 kapısı).

## Uygulama notları

- A3-01: stable id ve sürüm, input/output, izin, etki sınıfı, egress, geri alınabilirlik, yüksek risk işareti, `preview()`, event, link. Eksik zorunlu alan derleme veya CI'da kırılır.
- Keşif dosya başınadır; elle merkezi liste tutulmaz.
- Silinen veya yeniden adlandırılan izin açık migration ister; senkron sessizce yetki genişletmez.
- Manifest'siz veya izin beyanı olmayan route build'i kırar.
