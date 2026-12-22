# ADR-0019 — Risk kademeli otonomi

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-053, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [AI_ARCHITECTURE](../../ai/AI_ARCHITECTURE.md) §5.3, [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §6, [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-3

## Bağlam

Owner, yetkili olağan işin sürekli onay istememesini istedi. Her şeyin onay kuyruğuna gitmesi AI'ı süreçlerin dışında bırakır; tersi ise harici içerikle yönlendirilen ajan riskidir.

## Karar

- Kademeler: taslak → satır içi onay → geri alınabilir otomasyon → bütçeli otonom.
- Politika motoru modelin dışındadır. Action sınıfı manifestte sabittir; otonomi kademesi tenant politikasıdır.
- Gereken onay sınıf, geri alınabilirlik, dış etki, tutar ve taint'ten hesaplanır.
- Güvenilmeyen içerikle kirlenmiş (tainted) run'da yazma ve dış eylem onaya yükselir.
- Connector üzerinden dış sisteme yazma varsayılan onaylıdır; tenant belirli action'lar için gevşetebilir.
- **Platform sınırı:** sağlayıcı kullanım politikasının yüksek riskli saydığı alanlarda (kişilerin finansı, geçimi, istihdamı, hukuki hakları gibi) nitelikli insan onayı ve AI kullanımının açıklanması zorunludur; tenant kapatamaz ve action `auto_approved` olamaz.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Her şey onaylı | AI süreçlerin dışında kalır |
| Tam otonom | Harici içerikle yönlendirilme riski |

## Sonuçlar

- Kolaylaşan: olağan iş aşamalı olarak otomatikleşebilir.
- Zorlaşan: politika motoru ve taint izleme ayrıca test edilmelidir.
- Açık: hangi iş action'larının yüksek riskli alana girdiği netleştirilmelidir.
- Açık: otonomi varsayılanı (O-13; backlog varsayımı: tüm yazmalar onaylı).

## Uygulama notları

- M1'de üç action da (görev oluştur, görev ata, proje durumunu güncelle) onaylıdır.
- A6-06: tainted run'da onaysız yazma veya dış eylem 0; yüksek risk işaretli örnek action onaysız geçmez.
