# ADR-0021 — Tenancy: paylaşılan şema, zorunlu RLS, birincil yetki backend'de

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-061, D-062, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [SECURITY_ARCHITECTURE](../../security/SECURITY_ARCHITECTURE.md) §3.2, §4, §5, [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md) PoC-4

## Bağlam

Tenant izolasyonu her bileşende gereklidir. RLS tek başına birincil yetki olamaz: policy bir oturum değişkenine bakar ve ham SQL çalıştırabilen biri onu değiştirebilir.

## Karar

- Paylaşılan şema; her tenant tablosunda `tenant_id NOT NULL` ve `FORCE ROW LEVEL SECURITY`.
- Uygulama rolü RLS'i atlayamaz (`NOSUPERUSER NOBYPASSRLS`) ve tablo sahibi değildir; açılışta denetlenir.
- Tenant bağlamı yalnız transaction kapsamında kurulur (`SET LOCAL`); session düzeyi `SET` yasaktır.
- Birincil yetki backend'dedir (API guard, domain servisi, sorgu filtresi). RLS ikinci savunma hattıdır ve yalnız tenant sınırını uygular.
- İzolasyon depolama yolu, vektör, önbellek, iş, ajan oturumu, log, arama ve rapor için de tanımlanır.
- CI'da sızıntı paketi koşar.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Şema veya veritabanı başına tenant | Paylaşılan şema seçildi |
| Yetkiyi yalnız RLS'e bırakmak | Injection'a karşı korumaz; kapsam mantığı RLS'e taşınmaz |

## Sonuçlar

- Kolaylaşan: tek şema; özel kurulum aynı şema, tek tenant.
- Zorlaşan: unique ve FK'ler `tenant_id` içermelidir; data migration ve yedek rolü ayrıca tasarlanır.
- Doğrulanacak: pooler altında `SET LOCAL`. Güvenilir değilse session mode veya uygulama içi pool'a dönülür; RLS kapatmak fallback değildir.
- V1'de ayrı pooler olmaması ve CI'da pooler arkasında test edilmesi [Öneri] durumundadır ([M1_BACKLOG](../../roadmap/M1_BACKLOG.md)).
- A1-01 kanıtı teslim eder: tenant bağlamı transaction-mode pooler'dan geçince korunur ve transaction'lar arasında sızmaz. Üretim için pooler kararı ilk deployment göreviyle verilir.

## Uygulama notları

- A1-01: tek giriş kapısı `withTenantTx`; ham pool export edilmez.
- A1-01 (uygulandı): `set_config` yetkisi `PUBLIC`'ten kaldırıldı; tenant bağlamını yalnız `app_runtime`'ın çağırabildiği, aynı transaction'da ikinci çağrıyı reddeden tek bir `SECURITY DEFINER` fonksiyon (`app.open_tenant_transaction`) kurar. Gerekçe: SQL metnini parametreden çalıştıran yerleşik fonksiyonlarla transaction ortasında tenant değiştirilebiliyordu. Fonksiyon katalog kapısında özetiyle sabitlidir; başka bir bağlam türü (ör. giriş öncesi rol) kendi ayrı fonksiyonunu alır. Ayrıntı: [A1-01 kaydı](../../roadmap/progress/A1-01.md).
- A1-01 (kanıt): transaction-mode PgBouncer arkasında bağlam transaction'lar ve istemciler arasında sızmadı; session-mode pooler açılışta reddedilir.
- H-09, H-10: katalog, davranış ve mutation testleri; RLS kapatıldığında kırmızı. Her PR'da tam koşar; geçme oranı %100.
- M1 kapsamı yalnız M1'in tabloları, rotaları ve AI araçlarıdır.
