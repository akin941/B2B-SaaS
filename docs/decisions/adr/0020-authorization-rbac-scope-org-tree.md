# ADR-0020 — Yetkilendirme: RBAC, veri kapsamı, tek organizasyon ağacı

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-060, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §3, [DOMAIN_MODEL](../../data/DOMAIN_MODEL.md) §5

## Bağlam

Arayüz basit, backend güçlü olmalı. İzinler birden çok kaynaktan birleşirse "neden erişebiliyor?" sorusunun tek cevap yeri kalmaz. OpenFGA liste sorguları yaklaşık 1.000 nesnenin üstünde pratik değildir.

## Karar

- Uygulama içi RBAC + veri kapsamı (`own / team / department / organization`) + az sayıda koşul. İzin biçimi `module.resource.action`; V1'de yalnız allow.
- Tek organizasyon ağacı: tüzel kişi → şube → departman → ekip. Rol ataması isteğe bağlı olarak bir alt ağaca bağlanır; şirket/şube kısıtı için ayrı mekanizma yoktur.
- Tek politika motoru: CASL, politika portunun arkasında sarmalanır. Ağaç, kapsam çözümü, sorgu koşuluna çeviri ve açıklama bizdedir; CASL tipleri domain koduna sızmaz.
- Dış kullanıcının ayrı bir kapsam türü vardır: yalnız bağlı olduğu firmanın (`Account`) kayıtları. RLS bunu sağlamaz; politika motoru ve sorgu filtresi sağlar, ayrı sızıntı testi vardır. İlişkili firmaların kapsama girmemesi öneridir.
- "Neden erişebiliyor" ekranı ve deploy ile senkron izin kataloğu vardır.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| OpenFGA | Defer: liste sorguları sınırlı |
| Cerbos, SpiceDB | Alternatif olarak değerlendirildi; uygulama içi motor seçildi |

## Sonuçlar

- Kolaylaşan: tek karar yeri; liste, export, aggregate ve arama aynı filtreyi kullanır.
- Zorlaşan: kapsam kesişimi ve sorguya çeviri M1'in en zor yetki tasarımıdır.
- Yeniden bakılacak: kayıt bazında ad-hoc paylaşım ana özellik olursa veya external collaborator grafı SQL ile yönetilemezse.

## Uygulama notları

- A2-03: karar sırası tenant → entitlement → izin → alt ağaç → kapsam ve koşul.
- A2-04: property testi `filter(list) == {x | can(x)}`; bozuk filtre kırmızı.
- Dış kullanıcı M3'tedir (C4).
