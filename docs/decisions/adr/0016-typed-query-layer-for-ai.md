# ADR-0016 — AI için tipli sorgu katmanı; V1'de ham SQL yok

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-046, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [AI_ARCHITECTURE](../../ai/AI_ARCHITECTURE.md) §4, [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §6.6, [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-2

## Bağlam

Owner, AI'ın tüm yetkili veriyi keşfedip dinamik salt-okunur sorgu çalıştırabilmesini istedi. Oturum değişkenine dayalı RLS, SQL injection'a ve ham SQL çalıştıran bir AI aracına karşı korumaz: aynı bağlantıda tenant değeri değiştirilebilir.

## Karar

- AI bir sorgu AST'si üretir; backend doğrular, tenant ve yetki koşullarını ekler ve SQL'e derler.
- V1'de ham SQL yoktur. Tenant ve kapsam koşulu AST'de ifade edilemez.
- Şema keşfi modül manifestlerinden yapılır; yetkisiz entity ve alan katalogda görünmez.
- Modüller arası sorular yalnız manifestte ilan edilen ilişkiler (deklaratif bağlantılar) üzerinden birleştirilir. Modül kodu başka modülün tablosuna erişmez; birleştirmeyi platformun sorgu derleyicisi yapar ve her iki modülün yetkisini uygular.
- Katman Kysely üstünde ince tutulur.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Ham SQL + salt-okunur rol | RLS injection'a ve ham SQL aracına karşı korumaz |
| Yalnız sabit araçlar | Dinamik sorgu ihtiyacını karşılamaz; fallback olarak durur |
| ZenStack | M1 içinde (PoC-2) rakip aday olarak denenir; başarılı olursa sorgu ve kısmen yetki katmanının yerini alabilir |

## Sonuçlar

- Kolaylaşan: yeni modül, AI koduna dokunmadan sorgulanır.
- Zorlaşan: derleyicinin ifade gücü ve güvenliği birlikte tasarlanmalıdır.
- AST yaygın soruları ifade edemezse modüllerin sabit, parametreli query'lerine dönülür; ham SQL açılmaz.
- Ölçülecek: PoC-2 kriterleri M1 kapısıdır (yetki ve tenant %100; üçüncü modül için AI değişikliği 0). %98 ve %95 doğruluk eşikleri başlangıç önerisidir; geçerli eşik ölçümden önce yazılır.

## Uygulama notları

- A5-04: alan allowlist'i, satır ve süre limiti, salt-okur transaction, kesilen sonuçta `truncated`.
- Hassas alanda filtre, sıralama ve aggregate okuma sayılır ve izin ister.
- Yetkisiz kayıt ile olmayan kayıt aynı yanıtı verir.
