# ADR-0022 — Ajan yetkisi: kullanıcı ∩ ajan

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-063, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §3.5, [DOMAIN_MODEL](../../data/DOMAIN_MODEL.md) §5

## Bağlam

AI, adına davrandığı kullanıcıdan geniş yetkili olmamalı; ajanların ayrı bir kimliği olmalıdır. Otonom ve arka planda çalışan işler de bir aktöre bağlanabilmelidir.

## Karar

- "Kullanıcı adına" çalışmada etkin hak = kullanıcı ∩ ajan kapsamı; her izinde dar olan kapsam geçerlidir.
- Otonom ajan, açıkça atanmış bir service identity'dir; yalnız kendisine atanmış grant'ları kullanır.
- Her arka plan işinde tenant ve aktör zorunludur.
- Onay yetkiyi genişletmez; onaylayan eylem için kendisi yetkili olmalıdır.

## Değerlendirilen seçenekler

Kaynaklarda bu karar için ayrı bir alternatif kaydedilmemiştir.

## Sonuçlar

- Kolaylaşan: ajan eylemleri bir kullanıcıya ve ajana atfedilebilir.
- Zorlaşan: yetki her tool çağrısında yeniden hesaplanır; run başında snapshot alınıp saklanmaz.
- Sorumlu insan sahibi olmayan service identity yoktur; wildcard yetki verilmez.
- İnsan → insan vekalet ertelenmesi öneridir.

## Uygulama notları

- A2-06: insan → ajan süreli delegation; süresi dolan reddedilir; property testi sonucun iki tarafın alt kümesi olduğunu gösterir.
- Tool argümanında `tenant_id`, `user_id`, `actor` veya `connection_id` bulunmaz; sunucu context'ten ekler.
- Audit hem actor hem on-behalf-of yazar.
- Onay bekleyen işte yetki yürütme anında tekrar kontrol edilir.
- M1 kapısı A2-D: ajan kullanıcıdan geniş yetkili olamaz (A2-06, A5-06, A6-05).
