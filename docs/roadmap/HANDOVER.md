# Devir belgesi

Durum: 2026-12-29. Owner'ın "devam et" demesiyle çalışma aynı düzenle sürüyor; A2 başladı.

Bu belge, çalışma ortamı silinse de işin kaldığı yerden sürmesi içindir. Görev tanımları [M1_BACKLOG](M1_BACKLOG.md)'dadır, biten işlerin kaydı [progress/](progress/README.md) altındadır; burada yalnız başka yerde yazmayanlar durur. Bir madde yerine getirilince buradan silinir.

## Neredeyiz

- **A1 (iskelet)** bitti: dokuz görevin dokuzu ve yanında H-15 – H-20 birleşti. Kanıt: [docs/increments/A1.md](../increments/A1.md). Gösterim: `pnpm demo:a1`.
- `main` = A1: owner 2026-12-29'da onayladı; etiketi ve birleştirmeyi onun talimatıyla koordinatör yaptı (PR #42, yalnız o commit için). Sonraki terfi yine onay ister ve merge commit ile birleşir.
- **Bitti:** A2-01 (izin kataloğu, [kayıt](progress/A2-01.md)). Sırada H-23 (sızıntı testinin süresi) ve A2-02 (roller ve atamalar).
- `nightly.yml` hiç koşmadı: zamanlama yalnız varsayılan dalda çalışır, o da henüz `main` değildir.
- Yapay zekâ karşılaştırması: P-01, P-02, P-03, P-05, P-06 bitti. P-04'ün ana eşikleri onaylandı, N ve öteki değerler P-07'den önce sorulur; sırada P-07. Ürün API harcaması 0.

## Çalışma düzeni

Bağlayıcı kurallar: [CLAUDE.md](../../CLAUDE.md) ve [DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md). Ajanlara verilen metinler: [docs/process/agents/](../process/agents/README.md). Bir görevin yolu:

1. Görev tanımı (kabul kriterleriyle) → ayrı worktree ve dalda tek uygulayan ajan. Aynı anda en çok dört ajan.
2. Yazarın bağlamını görmeyen bağımsız inceleme; kritik yolda ayrıca saldırarak deneyen kritik inceleme. Kararları koordinatör yazar, yazar düzeltir, aynı inceleyici düzeltmeyi dener. "Safe to integrate" olmadan birleştirilmez.
3. Koordinatör farkı okur, kaydı yazar, hızlı kapı adımlarını ve sır taramasını **push'tan önce** koşar, `next`'e PR açar. Push, kırmızı adımda duran ayrı bir betikle yapılır: ajan aracının kendi kabuğunda `set -e` komutu durdurmaz (bir kez kırmızı bir dal bu yüzden gönderildi).
4. Birleştirme yalnız o commit'in tam `ci` koşusu bitip bütün kontroller yeşilse, commit'e sabitlenerek (squash). Yalnız `mergeable_state: clean` yetmez: tam koşu listelenmeden de temiz görünür.
5. Her birleştirmeden sonra `next`'in `post-merge` koşusuna bakılır; yeşil olmadan sıradaki birleştirilmez.
6. `main`'e geçiş ve `owner-approved` etiketi yalnız owner'ındır.

## Owner kararları

2026-12-29'da karara bağlananlar: PoC-1'in ana eşikleri, ADR-0025, ADR-0026, ADR-0027 (model erişimi), yalnız `isbot` için lisans izni, acil güvenlik düzeltmesinin her seferinde owner'a sorulması. Kalanlar:

| Konu | Öneri |
|---|---|
| Dal koruması, sır tarama ve push koruması, birleşen dalların otomatik silinmesi, varsayılan dalın `main` olması ve eski dalın silinmesi | Aç |
| PoC-1'in kalan değerleri, N ve karar kuralının ayrıntıları ([POC1_THRESHOLDS](../research/POC1_THRESHOLDS.md)) | P-07'den önce onayla |
| İkinci GitHub kimliği | Değerlendir |
| Üçüncü `SECURITY DEFINER` işlevi (ADR-0025'teki not) | Bilgi olarak göster |
| Ücretli PoC öncesi: ayrı Anthropic workspace'i, anahtar, 60 USD sınır; harcama defterinin tek ortak yeri | P-08'den önce |
| Denetim kayıtlarının saklama süresi; kaydı olan tenant'ın silinmesi; değişiklik alanlarındaki kişisel verinin silinmesi | Gerçek veriden önce |
| Tenancy paketinin dış incelemesi | Gerçek veriden önce |

**Bilgi için (kabul edilen riskler):** giriş öncesi rolün şifresini ele geçiren her hesaba girebilir (A1-03b kapatır); davet gelene kadar kimliği bilinen bir kişi onayı olmadan üye yapılabilir; e-posta yalnız ASCII; parola sıfırlama ve ikinci adım yok; RLS'in büyük veride performans sınırı ölçülmedi; bağlantı koparsa bir işlemin sonucu 65 saniyeye kadar "bilinmiyor" kalabilir.

## Sıradaki işler

1. Depo ayarları (owner).
2. A2: A2-01 → A2-02 → A2-03; A2-06 A2-02'den sonra paralel.
3. P-07 → (anahtar ve sınır) P-08 → P-09.
4. Gerçek veriden veya ilk ortak sunucudan önce: **H-13** açılışta tam katalog karşılaştırması; **A1-03b** giriş öncesi rolün ikiye ayrılması ve oturumun sahibine bağlanması.
5. A3 sonunda ilk üç artımın hız, CI, ajan ve insan müdahalesi raporu.

## Görevlere taşınan notlar

| Görev | Not |
|---|---|
| A2-01…03 | `createMembership`, `provisionTenant`, `linkIdentity`, `setUserStatus` izin denetlemez. Atanan kişinin görünürlüğü ve atama izni ayrı kararlardır. `getSubtreeIds` için `[]` "erişim yok"tur; karar ve kullanım aynı transaction'dadır. Ağaç değişikliği için tenant başına bekleme sınırı (60 bekleyen istek başka bir tenant'ın okumasını 10 s geciktirdi). Geçici politika silinir; `demo-a1.ts` ve `route-leaks.db.test.ts` başlığı güncellenir. Rol ataması `(tenant_id, node_id)` bileşik anahtarıyla |
| Üye yönetimi, davetler | `homeNodeId` eklenince `membership_home_node_active_fkey` → `org.home_node_archived`. Davet onaylıdır ve adresin kayıtlı olup olmadığını söylemez. Üye listesi `membership`'ten başlar (kişi tablosu taraması 20 bin kişide 3,9 s). Route fixture'ı hiçbir tenant'ta olmayan birini davet eder; global `app_user` yazması kapıca görülmez, kendi testini ister |
| Yazan ilk ekran | Her değişiklik hangi tenant için yapıldığını taşır; uyuşmazlıkta reddedilir (eski sekme) |
| `apps/web`'in sıradaki değişikliği | Kullanıcı menüsü düğmesinin görünen metni erişilebilir adında geçmeli; kalıcı axe denetimi. `test-tamper` deseni `*.spec.*` adlı yardımcıları atlar. `selectTenant` zaten açık tenant'la çağrılırsa sayfa yüklemede kalır (bugün ulaşılamaz). 360 px + %200 metinde üst çubuk |
| A3-01, A3-02 | İstek başına tek transaction; 503 yeniden denenebilir olmalı; para ve büyük sayı metin olarak; metinlerde uzunluk sınırı. Her isteğe bağlı alan bir fixture isteğinde geçer. Yeni tenant tablosu: izin listesinde tam yetki, `grow()`'da satır, kaynağı olmayan FK eylemi yok |
| A3-05 | "Bu vergi numarası kayıtlı" uyarısı başka tenant hakkında bir şey söylemez: kendi testi. Sayı döndüren ilk `POST`'un sayısı da kapıca görülmez |
| A4 | Cevabın saydığı her durumdan (ör. gecikmiş görev) `grow()` bir satır ekler |
| İlk gerçek olay tüketicisi | Tenant'lar arası adalet; havuz boyu ile tüketici sayısı |
| A5-01, P-09 | Port'ta "kullanım bilinmiyor" sıfırdan ayrı olmalı. `ai` ≥ 7.1.10 `trustPolicy`'ye takılır (yukarı akış düzeltmesi dahil). Runtime sözleşmesi C1–C8: `packages/testing/src/eval/README.md` |
| A5, A6 yürütücü | Sahiplik jetonu her gönderim ve yazmada denetlenir, süre veritabanı saatinden; yalnız ilk gönderimin kesin reddi "etki yok" demektir; `outcome_unknown`'ı insan kapatır; alıcı adresi onay özetine girer; ajanların kendi incelenmiş girişi olur; `EXPLAIN` dışarı verilmez. Kodlanmış kimlikler (imleç, jeton) kapıca görülmez |
| P-07 | İki kolda tek maliyet sınırı kuralı ve tek fiyat listesi (önbelleğe yazma ayrı); yavaş ve bölünmüş akışlar sette; kalan küçük kol farkları ([P-06](progress/P-06.md)). SDK'nın programı yalnız kutusunda ve başka sır taşımayan makinede çalışır |
| P-08 | Kesilen cevap ayrılan tavan kadar sayılır; koşumdan önce `assertBudget` |
| `packages/db`'nin sıradaki değişikliği | Kurulum betiği koşmamış veritabanında açılış iletisi `database.sql`'i adıyla söylemeli (`schema-missing` → `curedByBootstrap`). `tenant-lock.db.test.ts`'te etkisiz bir koşul; `bool` ve `uuid` durumları bir şey kanıtlamıyor. "Durdurma henüz bitmedi" testleri `stop` içinden bir işaret ister |
| H-13 | Açılıştaki `session-isolation` denetimi yüklü makinede bir kez gereksiz yere reddetti: sıklığı ve nedeni ölçülür |
| CI | H-24: `node_modules` içine göreli yolla import ve denetimin okumadığı dosya uzantısı kapatılsın ([H-22](progress/H-22.md)). H-23: sızıntı kapısının davranış parçası A2-02'den önce bölünsün. `db:check` taban sürümün rol denetimini yeni şemada koştursun. Acil güvenlik düzeltmesi için bekleme istisnası: tek paket, tam sürüm, gerekçe, bitiş tarihi, owner onayı (ADR-0026). `ci-selftest (gates)` (7 dk 49 s'ye kadar) ve `post-merge`'ün `tests` işi (8 dk 18 s) bölünecek sıradaki işlerdir |
| Deployment | İleri yönlü şema: önce yeni kod listesi, sonra migration; eski süreçler bir dakika içinde durur. Roller için ayrı sırlar (`DB_AUTH_PASSWORD_FILE` en korunan). Vekilin tam adresi, bağlantı ve istek sınırı; `tcp_user_timeout`; İngilizce sunucu iletileri; durdurma süresi ≥ 120 s; hazır olma hatasında yeniden başlatma yok; içerik güvenliği politikası (web README'sinde denenmiş hâli) |
