# Devir belgesi — mola noktası

Durum: 2026-12-24. Owner'ın isteğiyle: süren işler bitirildi, yeni iş başlatılmadı. Çalışma owner "devam et" dediğinde aynı düzenle sürer.

Bu belge, çalışma ortamı silinse de işin kaldığı yerden sürmesi içindir. Görev tanımları [M1_BACKLOG](M1_BACKLOG.md)'dadır, biten işlerin kaydı [progress/](progress/README.md) altındadır; burada yalnız başka yerde yazmayanlar durur. Bir madde yerine getirilince buradan silinir.

## Neredeyiz

- **A1 (iskelet)** bitti: dokuz görevin dokuzu ve yanında H-15 – H-20 birleşti. Kanıt: [docs/increments/A1.md](../increments/A1.md). Gösterim: `pnpm demo:a1`.
- `next` yeşildir ve son durumu taşır; açık görev dalı yoktur. `main` Phase 0'dadır; A1 için terfi PR'ı **açılmadı**, owner kararını bekler.
- Yapay zekâ karşılaştırması: P-01, P-02, P-03, P-05 bitti. P-04 taslağı [aşağıda](#owner-kararları); P-06 lisans kararını bekler. Ürün API harcaması 0.

## Çalışma düzeni

Bağlayıcı kurallar: [CLAUDE.md](../../CLAUDE.md) ve [DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md). Ajanlara verilen metinler: [docs/process/agents/](../process/agents/README.md). Bir görevin yolu:

1. Görev tanımı (kabul kriterleriyle) → ayrı worktree ve dalda tek uygulayan ajan. Aynı anda en çok dört ajan.
2. Yazarın bağlamını görmeyen bağımsız inceleme; kritik yolda ayrıca saldırarak deneyen kritik inceleme. Kararları koordinatör yazar, yazar düzeltir, aynı inceleyici düzeltmeyi dener. "Safe to integrate" olmadan birleştirilmez.
3. Koordinatör farkı okur, kaydı yazar, hızlı kapı adımlarını ve sır taramasını **push'tan önce** koşar, `next`'e PR açar. Push, kırmızı adımda duran ayrı bir betikle yapılır: ajan aracının kendi kabuğunda `set -e` komutu durdurmaz (bir kez kırmızı bir dal bu yüzden gönderildi).
4. Birleştirme yalnız o commit'in tam `ci` koşusu bitip bütün kontroller yeşilse, commit'e sabitlenerek (squash). Yalnız `mergeable_state: clean` yetmez: tam koşu listelenmeden de temiz görünür.
5. Her birleştirmeden sonra `next`'in `post-merge` koşusuna bakılır; yeşil olmadan sıradaki birleştirilmez.
6. `main`'e geçiş ve `owner-approved` etiketi yalnız owner'ındır.

## Owner kararları

Artım sonunda tek seferde, şıklı sorularla sorulacak:

| Konu | Öneri |
|---|---|
| A1'in `main`'e terfisi (`promotion-guard`'ın ilk canlı denemesi; kapı dosyası bulguları dahil) | Kanıt paketiyle onayla |
| Dal koruması, sır tarama ve push koruması, birleşen dalların otomatik silinmesi, varsayılan dalın `main` olması ve eski dalın silinmesi | Aç |
| İkinci GitHub kimliği | Değerlendir |
| ADR-0025 (giriş öncesi rol; üç `SECURITY DEFINER` işlevi notuyla) ve ADR-0026 (giriş kütüphanesi) | Kabul et |
| PoC-1 eşikleri (P-04): [POC1_THRESHOLDS](../research/POC1_THRESHOLDS.md) | Onayla ya da değiştir |
| İkinci adayın lisansı: Claude Agent SDK açık kaynak değildir ("All rights reserved"); lisans kuralımız reddeder. P-06 buna bağlıdır | Yalnız denemeye özel, ürüne girmeyen istisna |
| `isbot` (Unlicense): TanStack Router'ın bugünkü sürümleri getirir; 1.121.34'te (Haziran 2025) kalındı | Unlicense'a izin ver ya da kütüphaneyi değiştir |
| 3 günlük bağımlılık bekleme kuralına acil güvenlik düzeltmesi istisnası: kim verir, nasıl kaydedilir | Karar gerekli |
| Ücretli PoC öncesi: ayrı Anthropic workspace'i, anahtar, 60 USD sınır; harcama defterinin tek ortak yeri | P-08'den önce |
| Denetim kayıtlarının saklama süresi; kaydı olan tenant'ın silinmesi; değişiklik alanlarındaki kişisel verinin silinmesi | Gerçek veriden önce |
| Tenancy paketinin dış incelemesi | Gerçek veriden önce |

**Bilgi için (kabul edilen riskler):** giriş öncesi rolün şifresini ele geçiren her hesaba girebilir (A1-03b kapatır); davet gelene kadar kimliği bilinen bir kişi onayı olmadan üye yapılabilir; e-posta yalnız ASCII; parola sıfırlama ve ikinci adım yok; RLS'in büyük veride performans sınırı ölçülmedi; bağlantı koparsa bir işlemin sonucu 65 saniyeye kadar "bilinmiyor" kalabilir.

## Sıradaki işler

1. Owner kararları ve A1 terfisi.
2. A2: A2-01 → A2-02 → A2-03; A2-06 A2-02'den sonra paralel.
3. P-04 onayı → P-06 → P-07 → (anahtar ve sınır) P-08 → P-09.
4. Gerçek veriden veya ilk ortak sunucudan önce: **H-13** açılışta tam katalog karşılaştırması; **A1-03b** giriş öncesi rolün ikiye ayrılması ve oturumun sahibine bağlanması.
5. A3 sonunda ilk üç artımın hız, CI, ajan ve insan müdahalesi raporu.

## Görevlere taşınan notlar

| Görev | Not |
|---|---|
| A2-01…03 | `createMembership`, `provisionTenant`, `linkIdentity`, `setUserStatus` izin denetlemez. Atanan kişinin görünürlüğü ve atama izni ayrı kararlardır. `getSubtreeIds` için `[]` "erişim yok"tur; karar ve kullanım aynı transaction'dadır. Ağaç değişikliği için tenant başına bekleme sınırı (60 bekleyen istek başka bir tenant'ın okumasını 10 s geciktirdi). Geçici politika silinir; `demo-a1.ts` ve `route-leaks.db.test.ts` başlığı güncellenir. Rol ataması `(tenant_id, node_id)` bileşik anahtarıyla |
| Üye yönetimi, davetler | `homeNodeId` eklenince `membership_home_node_active_fkey` → `org.home_node_archived`. Davet onaylıdır ve adresin kayıtlı olup olmadığını söylemez. Üye listesi `membership`'ten başlar (kişi tablosu taraması 20 bin kişide 3,9 s). Route fixture'ı hiçbir tenant'ta olmayan birini davet eder; global `app_user` yazması kapıca görülmez, kendi testini ister |
| Yazan ilk ekran | Her değişiklik hangi tenant için yapıldığını taşır; uyuşmazlıkta reddedilir (eski sekme) |
| `apps/web`'in sıradaki değişikliği | `test-tamper` deseni `*.spec.*` adlı yardımcıları atlar. `selectTenant` zaten açık tenant'la çağrılırsa sayfa yüklemede kalır (bugün ulaşılamaz). 360 px + %200 metinde üst çubuk |
| A3-01, A3-02 | İstek başına tek transaction; 503 yeniden denenebilir olmalı; para ve büyük sayı metin olarak; metinlerde uzunluk sınırı. Her isteğe bağlı alan bir fixture isteğinde geçer. Yeni tenant tablosu: izin listesinde tam yetki, `grow()`'da satır, kaynağı olmayan FK eylemi yok |
| A3-05 | "Bu vergi numarası kayıtlı" uyarısı başka tenant hakkında bir şey söylemez: kendi testi. Sayı döndüren ilk `POST`'un sayısı da kapıca görülmez |
| A4 | Cevabın saydığı her durumdan (ör. gecikmiş görev) `grow()` bir satır ekler |
| İlk gerçek olay tüketicisi | Tenant'lar arası adalet; havuz boyu ile tüketici sayısı |
| A5-01, P-09 | Port'ta "kullanım bilinmiyor" sıfırdan ayrı olmalı. `ai` ≥ 7.1.10 `trustPolicy`'ye takılır (yukarı akış düzeltmesi dahil). Runtime sözleşmesi C1–C8: `packages/testing/src/eval/README.md` |
| A5, A6 yürütücü | Sahiplik jetonu her gönderim ve yazmada denetlenir, süre veritabanı saatinden; yalnız ilk gönderimin kesin reddi "etki yok" demektir; `outcome_unknown`'ı insan kapatır; alıcı adresi onay özetine girer; ajanların kendi incelenmiş girişi olur; `EXPLAIN` dışarı verilmez. Kodlanmış kimlikler (imleç, jeton) kapıca görülmez |
| P-06 | Önekli araç adlarını sürücü geri çevirir; cevap sayısını `usage` olaylarından saymaz |
| P-08 | Kesilen cevap ayrılan tavan kadar sayılır; koşumdan önce `assertBudget` |
| `packages/db`'nin sıradaki değişikliği | Kurulum betiği koşmamış veritabanında açılış iletisi `database.sql`'i adıyla söylemeli (`schema-missing` → `curedByBootstrap`). `tenant-lock.db.test.ts`'te etkisiz bir koşul; `bool` ve `uuid` durumları bir şey kanıtlamıyor. "Durdurma henüz bitmedi" testleri `stop` içinden bir işaret ister |
| H-13 | Açılıştaki `session-isolation` denetimi yüklü makinede bir kez gereksiz yere reddetti: sıklığı ve nedeni ölçülür |
| CI | `ci-selftest (gates)` (7 dk 49 s'ye kadar) ve `post-merge`'ün `tests` işi (8 dk 18 s) bölünecek sıradaki işlerdir |
| Deployment | İleri yönlü şema: önce yeni kod listesi, sonra migration; eski süreçler bir dakika içinde durur. Roller için ayrı sırlar (`DB_AUTH_PASSWORD_FILE` en korunan). Vekilin tam adresi, bağlantı ve istek sınırı; `tcp_user_timeout`; İngilizce sunucu iletileri; durdurma süresi ≥ 120 s; hazır olma hatasında yeniden başlatma yok; içerik güvenliği politikası (web README'sinde denenmiş hâli) |
