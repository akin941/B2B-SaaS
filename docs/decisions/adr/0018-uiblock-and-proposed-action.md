# ADR-0018 — `UIBlock` ve `ProposedAction` protokolü

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-049, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [AI_ARCHITECTURE](../../ai/AI_ARCHITECTURE.md) §5, [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §6.2, [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-3

## Bağlam

Hazır protokollerin hiçbiri "önerilen" ile "gerçekleştirilen" ayrımını güvenlik sınırı olarak vermiyor; AI SDK onayları HMAC olmadan istemciden taklit edilebilir.

## Karar

- Taşıma AI SDK akış protokolüdür; `UIBlock` ve `ProposedAction` yaşam döngüsü bizimdir.
- `UIBlock` kapalı bir katalogdur; model HTML veya JavaScript üretmez. Sayılar backend sonucundan render edilir.
- `ProposedAction` bizim veritabanımızdadır. Model hiçbir durum geçişi yazamaz; "executed" durumunu yalnız backend yazar.
- Onay tek kullanımlık ve süre sınırlıdır; argüman hash'ine ve hedef veri sürümüne bağlıdır. Sohbette "onaylıyorum" yazmak onay değildir.
- Kanonik durum listesi [AI_ARCHITECTURE](../../ai/AI_ARCHITECTURE.md) §5.2'dedir: `proposed`, `validated`, `awaiting_approval`, `auto_approved`, `approved`, `rejected`, `expired`, `executing`, `executed`, `failed`, `outcome_unknown`, `reverted`. `outcome_unknown` orada öneri eklentisi olarak işaretlidir.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| AG-UI, A2UI, MCP Apps | Önerilen/gerçekleşen ayrımını güvenlik sınırı olarak vermiyor |

## Sonuçlar

- Kolaylaşan: üç deneyim (panel, asistan, conversation) tek protokolü kullanabilir.
- Zorlaşan: protokol ve durum makinesi bizim bakım yükümüzdür.
- M1'de `auto_approved`, `validated`, `reverted` ve `outcome_unknown` mutabakatı için görev yoktur ([M1_BACKLOG](../../roadmap/M1_BACKLOG.md)).
- Güvenlik testi geçmezse karar yeniden ele alınır ve her yazma onaylı kalır.

## Uygulama notları

- A6-01: her geçiş ve yasak geçiş testli. A6-03: yetki, sürüm ve hash yürütme anında yeniden denetlenir.
- A6-05: sahte onay, değiştirilmiş argüman, süresi dolmuş ve başka tenant onayı, çift gönderim ve yarış reddedilir.
