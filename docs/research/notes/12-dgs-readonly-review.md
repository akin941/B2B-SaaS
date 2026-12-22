# 12 — DGS salt-okunur mimari incelemesi (yeni platform için dersler)

- İnceleme tarihi: 2026-12-22. Yöntem: yalnız dosya okuma / arama / `git log`. Kod, test, migration çalıştırılmadı. Örnekleme yapıldı; depo tamamı okunmadı.
- İşaretler: **[VERIFIED]** = belirtilen dosyada görüldü. **[INFERRED]** = bulgulardan çıkarım. Dokümanda yazan canlı ortam iddiaları "dokümanda böyle yazıyor" düzeyindedir; canlı sistem ölçülmedi.
- Yollar DGS deposuna görelidir.

---

## 0. Kısa teşhis

| Alan | Teşhis |
|---|---|
| Yetkilendirme | Tek bir model yerine birbirinin üstüne eklenen eksenler, kaynaklar, istisnalar ve bayraklar. Güvenli ama insan tarafından anlaşılıp yönetilemiyor. |
| OCR / belge okuma | Birbirinden bağımsız en az dört belge okuma hattı; "belge zekâsı" bir platform yeteneği olmadı. Local-only ve parser-öncelikli kısıtlar kaliteyi düşük tuttu; kısıt kalktığında altyapı dağınıktı. |
| İş süreçlerinde AI | AI ağırlıkla salt-okur sohbet. Yazma/süreç tarafı çok dar; her yeni yetenek elle araç, katalog, bayrak, politika ve test istiyor. Veri çıkış politikası defalarca değişti. |

---

## 1. Sistem şekli

### 1.1 Boyut

| Metrik | Değer | İşaret |
|---|---|---|
| Django app sayısı (`backend/apps/`) | 39 | [VERIFIED] |
| Backend Python, test ve migration hariç | ~440 bin satır | [VERIFIED] (`wc`) |
| Backend test kodu | ~854 bin satır, ~2.700 test dosyası, ~46.700 `def test_` | [VERIFIED] (grep sayımı) |
| Model sınıfı / migration | ~247 / 298 | [VERIFIED] (model sayısı regex ile, yaklaşık) |
| `path(` satırı (endpoint yaklaşığı) | ~680 | [VERIFIED] |
| Frontend (Next 15, React 19) | ~149 bin satır (test hariç), ~600 test dosyası | [VERIFIED] |
| `docs/` | 134 `.md`, ~117 bin satır | [VERIFIED] |
| `docs/22_CHANGELOG.md` | ~43.000 satır | [VERIFIED] |
| `docs/23_DECISION_LOG.md` | ~1.310 karar satırı (en yüksek no ~D-1354) | [VERIFIED] |
| `docs/pending_decisions/` | ~740 YAML manifest | [VERIFIED] |
| `.github/workflows/ci.yml` | ~2.790 satır, ~20 job | [VERIFIED] |
| `scripts/ci/*.py` | ~110 bin satır | [VERIFIED] |

En büyük app'ler (kod / test satırı): `vatledger` 71k/145k, `assistant` 47k/127k, `finance` 36k/54k, `ai_gateway` 32k/60k, `teminat` 27k/61k, `documents` 23k/47k, `companies` 21k/38k, `risk` 21k/39k, `docintel` 20k/16k, `access` 11k/33k. [VERIFIED]

### 1.2 Yapı ve topoloji

- Modular monolith: Django + DRF, PostgreSQL, Celery + Redis; `events` app'inde outbox; `StorageService`; `ai_gateway` adapter katmanı (fake, ollama, openai_compat, openai, anthropic, openrouter, deepseek). [VERIFIED] `backend/apps/`
- Frontend: Next.js app router; `app/panel/**` (modül sayfaları), `app/calisma-alani/**`; navigasyon ve alan kataloğu backend'den üretilmiş JSON ile (`areaCatalog.generated.json`, `navigationCatalog.generated.json`). [VERIFIED]
- Compose servisleri: `db`, `redis`, `backend`, `frontend`, `celery-worker`, `vat191-worker`, `celery-beat`, `db-backup`, ayrıca asistan sandbox'ı; 10'dan fazla compose dosyası/overlay. [VERIFIED] `docker-compose*.yml`
- Dağıtım: tek VPS, Docker Compose, elle/kartlı release; blue/green tasarımı `docs/74`. [VERIFIED] (`docs/61`, `docs/62`)
- CI: karma runner (self-hosted + hosted), backend test job zaman aşımı 135 dk, gece koşumları. [VERIFIED] `ci.yml`

---

## 2. Acı noktası 1 — Yetkilendirme

### 2.1 Mekanizmanın gerçek hali

İzin kaynağı tek sorguda **dört** yoldan birleşir (`accounts/models.py::_permission_source_q`): doğrudan ek izin, rol izinleri, departman `default_roles`, departman × görev profilinin "yönetilen rolü". [VERIFIED]

Buna ek olarak aktif olan boyutlar ve kurallar: [VERIFIED, `backend/apps/access/`]

1. `is_superuser` bypass (`scoped`, `file_access_allowed`, tür görünürlüğü: üç ayrı bypass).
2. Bunun tersi: `require_direct_capability` (superuser dahil bypass yok, yalnız doğrudan atama) + panelden atanamayan kod listesi.
3. Django'nun kendi permission sistemi (bilerek etkisiz; bunu kilitleyen ayrı test var).
4. Özel `Permission` / `Role` (RBAC), kabaca 80 codename.
5. Departman, görev (`calisan`/`mudur`), unvan (`DepartmentTitle`; yetki vermez), çoklu/tarihsel üyelik (`ended_at`), deprecated `is_primary`.
6. Ek erişim (`UserDepartmentAccess`, view/manage seviyesi).
7. Domain ekseni (belge/kayıt etiketi). 13–14.11'de etiket sözlüğü departman koduna çevrildi (D-1208).
8. Şirket kapsamı (`internal_staff_all` / `company_scoped` / `no_company_data`) + `UserScopedCompany` + "kendi kaydı" istisnaları + `internal_only`.
9. `user_kind` sınıflandırması.
10. `ScopePolicy` kayıt defteri: ~106 model için elle politika beyanı (`policies.py`, 1.137 satır; 5 politika türü).
11. Alan kataloğu (`area_catalog.py`, ~990 satır; 12 iş alanı, 3 seviye; yalnız sunum/türetme), rol şablonları, `ROLE_PRESETS`, departman profilleri, profil "ek yetki" kapalı kümesi (10 kod), 15+ ayrı `seed_*` komutu.
12. Kapıları açıp kapatan bayraklar: `department_scope_enforcement`, `files_owner_gate`, `department_axis_enforcement`, `archive_restore_split`.
13. Dosya erişimi: ayrı "sahip link" kuralı (D-141) + tipli dosya politikaları + geçici ek istisnaları (`gate.py`, 1.281 satır).
14. Alan/tutar düzeyi yetkiler (`vatledger.view_financial_detail`, görevden türeyen tutar yetkisi istisnası).
15. Yalnız-yükleyici görünürlüğü (D-886), geçiş dönemi "split permission".
16. AI için ayrı katman: `ai.cloud_use`, kapsamdan türeyen veri sınıfları (`cloud_scope.py`), amaç allowlist'leri, araç kapısı, panel köprüsü kataloğu.
17. Kanal katmanı: Telegram hesap bağı.

### 2.2 Uygulama noktaları

- View: `require_permission("x.y")` (~360 `permission_classes` satırı). Queryset: `scoped(qs, actor, capability)` (~1.550 çağrı yeri). Dosya: `file_access_allowed`. Frontend: menü/buton gizleme (~120 dosya izin referansı taşıyor). Asistan: aynı çekirdek + araç listesi süzgeci. [VERIFIED] (sayımlar grep, yaklaşık)
- Capability, modelin özelliği değil çağıranın verdiği parametre; yanlış kodla çağırmak mümkün (`docs/92` §1.5). [VERIFIED]
- RLS yok; güvenlik tamamen uygulama katmanında (`docs/92` §5). [VERIFIED]

### 2.3 Tarihçe: geri dönen kararlar

| Konu | Seyir |
|---|---|
| Yeni kullanıcının şirket kapsamı | geniş (08-10) → fail-closed "hiçbir şirket" (D-255, 08-11) → geniş (D-1131, 10-27: uygulama yalnız şirket çalışanları için) |
| Departman–görünürlük bağı | `Department.domains` → etiket = departman kodu (D-1208) |
| Departman modeli | iki tarihsel departman silindi (D-1210); altıncı departman eklendi |
| Yetkinin kaynağı | serbest checkbox roller → departman varsayılan rolleri → iş alanı kataloğu (3 seviye) → departman × görev profili; rol listesi sadeleştirme (yönetilen rol, 10.11) hâlâ geçişte |
| Sunum profili | `Role.dashboard_profile` eklendi → terk edildi, kolon ölü duruyor (D-1142) |

[VERIFIED] `docs/23`, `accounts/models.py`, `access/models.py`. Karar satırlarının ~480'i ilk 300 karakterinde yetki/kapsam/rol terimi geçiriyor (kaba gösterge).

### 2.4 Kayıtlı hatalar

- `x or INTERNAL_STAFF_ALL` boş değeri en geniş kapsama çeviriyordu (D-249 düzeltmesi, `company_scope.py`). [VERIFIED]
- `ActorContext` docstring'i fail-closed varsayılanın tersini anlatıyordu (D-343). [VERIFIED]
- Kara liste capability'si genel PATCH ucundan atlanabiliyordu (D-361); ardından aynı kapıda yarış (D-365). [VERIFIED]
- Hedef arama ucunda şirket kapsamı hiç uygulanmamıştı (D-353); bildirim hedeflemesi kapsamı okumuyordu (D-385). [VERIFIED]
- Eksik politika beyanı dar kapsamlı kullanıcıya boş liste gösterdi (D-398). Fail-closed doğru yönde ama işlevsel kusur; beyansız model envanteri CI ratchet'iyle takip edildi (D-272: 44 kaydın 28'i beyansızdı). [VERIFIED]
- Ortamlar arası seed sapması: canlıda 63, kaynakta seed edilebilir 76 izin satırı (`area_catalog.py` docstring). [VERIFIED]
- Bir departman yöneticisine verilen erişimde alanın yalnız bir parçası taşındı, ekran farkı gösteremedi (`area_access.py` docstring). [VERIFIED]

### 2.5 Neden anlaşılmaz hale geldi

1. **Tek kiracılı şirket içi araçtan başlayıp** eksenlerin sonradan tek tek eklenmesi; her yeni ihtiyaç yeni boyut ya da istisna oldu. [INFERRED]
2. **"Bu kişi şunu neden görebiliyor/göremiyor?" sorusunun tek cevap yeri yok**; cevap en az rol + departman + profil + ek erişim + kapsam + model politikası + bayrak bileşimi. [INFERRED]
3. **Yetki kuralı kodda ve veritabanında ikiye bölünmüş**: politika kodda, atama DB'de, codename'ler seed komutlarıyla; ortamlar ayrışıyor. [INFERRED]
4. **Geçiş dönemleri kapanmıyor**: split bayrakları, deprecated alanlar, ölü kolonlar, unvanlı/unvansız satırlar birlikte yaşıyor. [VERIFIED kısmen]
5. **Test yükü**: `access` + `accounts` testleri ~53 bin satır; depoda ~500 test dosyası AST tabanlı meta-test kullanıyor, ~200 dosyada "sıfır bayt" sızıntı testi izi var. Güvence gerçek, değişim maliyeti de gerçek. [VERIFIED sayım]

### 2.6 Daha basit model neyi korumak zorunda

Korunacaklar [INFERRED, kanıt yukarıda]:
- "Ne yapabilir" ile "hangi veri üzerinde" ayrımı.
- Sunucuda, veri katmanında, fail-closed zorlama; UI gizlemesi yalnız konfor.
- Yeni model/endpoint için kapsam beyanı zorunluluğu (beyansız = derlenmez/CI kırmızı).
- AI ve diğer kanalların aynı kapıdan geçmesi; aktörün modelden değil sunucudan gelmesi.
- Alan düzeyi hassasiyet (tutar gibi) ve dosya erişiminin kayıt erişiminden türemesi.
- Yetki değişikliğinin denetim kaydı; yalnız sahibin verebildiği birkaç kritik yetki.
- Departman sorumluluğu ve seviye (görüntüle/yönet).

Önerilen biçim:
- Kiracı (`tenant_id`) + PostgreSQL RLS taban kapısı.
- Tek politika motoru, tek ilişki: `rol (görüntüle/yönet × modül) + kayıt kapsamı (tümü / atanmış kayıtlar / kendi)`. Departman yalnız rol atamayı kolaylaştıran grup; ayrı yetki ekseni değil.
- Superuser bypass yerine denetlenen "break-glass".
- İzin kataloğu kodda tek kaynak, deploy ile otomatik senkron (seed komutu yok).
- Birinci sınıf "neden erişebiliyor?" açıklayıcısı (explain API + ekran).
- Kapsam politikası model tanımının yanında; asistan görünümleri de aynı beyandan üretilsin (DGS D-1297 bu yöne geldi). [VERIFIED D-1297]

---

## 3. Acı noktası 2 — OCR ve belge okuma

### 3.1 Kurulan hatlar

| Hat | Ne yapar | İşaret |
|---|---|---|
| `docintel` | pypdf metin katmanı → local Tesseract `tur` (250 DPI) → kural tabanlı tür tanıma, vergi no çıkarımı, golden set değerlendirme | [VERIFIED] `parsing.py`, `docs/22` |
| `risk/services/extraction` | magic tespiti → UBL/XML → PDF metin → Tesseract → (bayraklı) cloud üç kademeli model merdiveni → insan; kendi bütçesi, anahtarı, transport'u (`cloud/` ~2.900 satır) | [VERIFIED] |
| `vatledger/parsers` | 31 dosya, ~13.700 satır biçim-özel deterministik parser (BIFF/OOXML/PDF profilleri) + taranmış kaynak cloud OCR + "cloud analiz" yapısal çıktı hattı | [VERIFIED] |
| Asistan | `belge_icerigi_oku` (OCR güveni %98 altı "doğrulanmamış", kesin alıntı yok) + `belge_gorseli_oku` (vision) | [VERIFIED] D-1025, `docs/22`, `docs/92` |
| Diğer | saf Python `.doc` okuyucu, `ai_gateway/document_render.py`, teminat otomatik alma (deterministik doğrulayıcı + gölge koşu) | [VERIFIED] |

### 3.2 Politika kısıtlarının seyri

local-only (D-116) → storage izni ama işleme yasak → fatura için dar istisna (D-227) → ham defter amaçları local-only (D-247) → taranmış KDV için dar cloud istisnası (D-304) → yapısal Excel için dar istisna (D-321) → genel izin, maskeleme zorunlu değil (D-1125) → toplu/geçmiş serbest (D-1163) → tüm belge türleri (D-1200). KVKK/hukuk değerlendirmesi dokümanlarda hâlâ açık borç olarak yazılı. [VERIFIED] `CLAUDE.md`, `docs/23`

### 3.3 Ölçülen kalite

- Vergi numarası çıkarımı: golden sette precision %100 ama recall ~%12–31; 26 belgelik sette 4 doğru / 22 kaçırma. Darboğaz kural değil, OCR rakam sadakati. [VERIFIED] `docs/22` (B1.6–B1.11)
- Görüntü ön işleme (binarizasyon) iyileştirdi (3→9 doğru) ama üretim kabulü yok; hedefli kırpma OCR'ı 0 kazanç. [VERIFIED]
- Toplu arşiv: ~540/568 belge metne çevrildi, OCR güven medyanı ~87; tür tanıma kuralları %90–96. [VERIFIED] `docs/22`
- Local VLM benchmark (8 aday, Mac üzerinde, n=7/53): yeni OCR worker NO-GO; hiçbiri üretime bağlanmadı; hiçbir aday Türkçe desteğini açıkça beyan etmiyordu. [VERIFIED] `docs/38`, `docs/41`, `docs/22`
- Önceki bir OCR POC dalı "üretim kalitesi için yetersiz" diye kapatılıp main'e hiç girmedi (D-134). [VERIFIED]
- %98 eşiği ~87 medyan güvenle birlikte düşünülünce taranmış belgelerin büyük kısmı asistan için "doğrulanmamış" kalır. [INFERRED]

### 3.4 Maliyet ve operasyon

- Deneysel kod `docintel/experiments/` altında ~4.700 satır ürün deposunda. [VERIFIED]
- Cloud 191 analizi canlıda hiç çalışmamış: aktör kimliği göreve taşınmadığı için her çağrı politika reddi (D-330). [VERIFIED]
- Risk OCR hattı `ai_gateway`'e uğramadığı için genel AI kapatma düğmesini okumuyordu (D-1085). [VERIFIED]
- Taranmış KDV cloud OCR bayrağı açıkken ZDR kısıtı ve kapsam kapısı eksik bulunup geçici kapatıldı (`docs/62` L-047). [VERIFIED]
- Dosya formatı çeşitliliği (adı `.xls` ama içeriği değil, sayfa penceresi uyumsuzluğu D-332) ayrı iş paketleri üretti. [VERIFIED] `docs/63`
- PDF kütüphanesinde art arda güvenlik yükseltmeleri (`requirements.txt` yorumları). [VERIFIED]
- Gecikme/maliyet: yalnız benchmark düzeyinde local model süreleri (saniyeler) ve bütçe kapıları var; canlı OCR maliyet/başarı oranı raporu **bulamadım**.

### 3.5 Neden sonuç tatmin etmedi

1. Belge okuma, modül modül yeniden kuruldu; ortak "document → typed data + kanıt + güven + insan onayı" hizmeti yok. [INFERRED]
2. En zayıf bileşen (Tesseract, taranmış/fotoğraf Türkçe belge) uzun süre tek seçenekti; politika kısıtı teknik kaliteyi belirledi. [INFERRED]
3. Biçim-özel parser'lar her yeni şablonda kod istiyor; kullanıcı "dosya formatı tanınmadı" görüyor. [INFERRED, `docs/62` L-047 ve `docs/63` ile uyumlu]
4. Kalite, sürekli ölçülen bir ürün metriği değil tek seferlik deneylerdi; golden set küçük. [VERIFIED küçük set; INFERRED sonuç]

### 3.6 Yeni platform için

- Tek **Document Intelligence servisi**: alım → sınıflandırma → çıkarım (kiracı/belge türü başına şema) → deterministik doğrulama (checksum, toplam tutarlılığı, ana veri eşleşmesi) → güven + sayfa/bbox kanıtı → inceleme kuyruğu → düzeltmelerden eval seti.
- Varsayılan motor: cloud multimodal / document AI; local motor yalnız veri yerleşimi isteyen kiracı için adapter. Veri işleme politikası **kiracı ayarı** ve ilk günden sözleşme/DPA ile çözülür.
- Yapılandırılmış dosyalarda (XML, Excel) deterministik yol önce; şablon eşleme kod değil veri (kullanıcı düzeltmesiyle öğrenen kolon eşleme).
- Her belge türü için sürekli eval ve canlı metrik: alan doğruluğu, insan düzeltme oranı, sayfa başı maliyet, süre.
- Model güveni yerine doğrulama kurallarına dayanan otomatik kabul eşiği.
- Güvenilmeyen belge parser'ları yalıtılmış worker'da.

---

## 4. Acı noktası 3 — İş süreçlerinde AI

### 4.1 Mimari

- `ai_gateway`: tek kapı, adapter'lar, amaç (purpose) bazlı konfig, veri sınıflandırması × sink matrisi, bütçe, fiyat kaydı, kullanım kaydı, ZDR koşulu, model onayı (öneren ≠ onaylayan). [VERIFIED] (`gateway.py` ~1.780 satır)
- `assistant`: sohbet + araç çağırma + Claude Agent SDK ile ajan yolu (30 tur, 360/420 sn), araç kaydı (~23 araç: sabit okuyucular, `panel_oku`, `veri_sorgula`, `firma_karti`, belge okuma, `dosya_uret`, kimlik/hafıza/mevzuat), panel köprüsü (122 GET ucu dahil, 36 hariç), yalıtılmış Python çalışma alanı, ses, Telegram. [VERIFIED] `docs/92`, `assistant/`
- `memory` (kullanıcı tercihi, hafıza kaydı, hafıza önerisi → onay), `knowledge` (kaynak, hak durumu, chunk, pgvector), ayrıca `copilot` (ortak salt-okur sorgu çekirdeği) ve `agents`. [VERIFIED]
- Eval: `ai_gateway/model_eval/` sentetik senaryo/regresyon setleri, gerçek model sınavı küçük bütçeyle; `assistant/tests` ~440 dosya; cevapsız tur izi ve haftalık "cevapsız konu" raporu. [VERIFIED]

### 4.2 Kullanıcının yapabildikleri / yapamadıkları

Yapabildikleri: yetkili veriyi sorma, kart/özet, liste ve sayım, belge içeriği okuma, rapor/Excel üretimi, sınırlı hafıza. [VERIFIED]

Sınırlar:
- AI iş kaydı yazamaz; onay kuyruğu öneri türleri dar (belge türü, bulgu taslağı, tarama değerlendirmesi — biri onaylanınca hiçbir şey yazmıyor —, risk notu (stub ile başladı), cevapsız konu raporu). `docs/14`'teki geniş yetenek listesine göre kapsam küçük. [VERIFIED `ai_suggestions/models.py`; liste tam olmayabilir]
- "Son N beyannameyi oku ve karşılaştır" örneği: yapısal veri var, belge dosyası sisteme hiç bağlanmamış. Araç değil **veri modeli** eksiği (`docs/92` §1.6). [VERIFIED]
- Panel köprüsünde ~119 kaynağın ~36'sı arşiv davranışı ölçülmediği için modele sunulmuyor (12.11 ölçümü); yeni endpoint elle karar bekliyor. [VERIFIED]
- Sabit araçlar dar; owner 12.11'de "üç genel araç" istedi (panel okuyucu, salt-okur sorgu, çalışma alanı). [VERIFIED]
- Local model kurulmadığı ve sınıf kapısı yalnız `public` olduğu için bir dönem kurum verisiyle cevap üretilemiyordu (D-240). [VERIFIED]
- Boş model cevabı / eksik ifade canlı smoke'u kırıp release geri alındı (L-037). [VERIFIED]
- Owner "yetki kapsamındaki hiçbir soru cevapsız kalmaz" kuralını koymak zorunda kaldı (D-1160) — beklenti ile teslim arasındaki farkın açık kanıtı. [VERIFIED kural; INFERRED yorum]

Veri politikası zinciri: D-116 → D-124 → D-149 → D-185 → D-227 → D-235/D-240 → D-247 → D-254 → D-290 → D-304/D-321 → D-861 → D-875 → D-1125 → D-1163 → D-1200. [VERIFIED]

### 4.3 Teşhis

1. AI, süreçlerin **içine** değil yanına (sohbet paneli) kondu; iş akışı/state machine üzerinde AI adımı tanımlayacak genel bir yer yok. [INFERRED]
2. Her yetenek = kod (araç + katalog + bayrak + politika + test + canlı kart). Yayın maliyeti yeteneği yavaşlatıyor. [INFERRED]
3. "Kritik kayda yazma yok" kuralı doğru, ama risk seviyesine göre kademelenmedi; sonradan otomatik alma (D-1226) ve superuser yazma yolu (D-1199 taslağı) ayrı istisnalar olarak açılıyor. [VERIFIED istisnalar; INFERRED teşhis]
4. Güvenlik katmanları (egress, ZDR, sınıf, capability, amaç, bayrak) her biri makul; birlikte "özellik çalışmıyor" hatası üretiyor ve nedeni kullanıcıya görünmüyor (D-330, D-240). [VERIFIED örnek; INFERRED genelleme]

### 4.4 Yeni platform için

- **Tek action/query registry**: her domain işlemi şema, yetki, risk sınıfı, idempotency ve geri alma bilgisiyle bir kez tanımlanır; UI, API, workflow, AI aynı kaydı kullanır. Araçlar buradan türetilir.
- Risk kademeli yazma: oku → taslak → kullanıcı onaylı yürüt (inline, sohbetin/ekranın içinde) → politika ile otomatik (geri alınabilir, eşikli, kiracı ayarı) → her zaman insan. Tek merkez kuyruk yerine işin yapıldığı yerde onay.
- AI adımı workflow motorunun birinci sınıf düğümü (tetik → çıkarım → doğrulama → öneri/eylem).
- Belge ve kayıt bağları ilk günden: AI'nın okuyacağı her şey modelde erişilebilir.
- Kiracı başına tek veri işleme politikası; çalışmayan AI özelliği için kullanıcıya ve yöneticiye görünür neden kodu.
- Her AI yeteneği için eval + üretim telemetrisi (cevapsız, düzeltilen, reddedilen).
- DGS'den alınmaya değer: aktör görev başında donar, model argümanında kimlik yasak, referansla veri taşıma, ağsız/sırsız sandbox, sert bütçe, tek tip yokluk cevabı. [VERIFIED `docs/92`]

---

## 5. Alan modeli: gereksinim olarak taşınacaklar

Hepsi **[VERIFIED]** (model adları / dokümanlar) kaynaklı, genelleştirme **[INFERRED]**.

- Ana firma + çok seviyeli alt firma ilişkisi; hiyerarşide eşzamanlılık değişmezleri (D-370).
- Değişmez UUID kimlik + unvan, vergi no, durum geçmişi tabloları.
- Dönem (ay/yıl) bazlı dosya/vaka ve evrak takibi.
- Belge türü kataloğu, zorunluluk kuralları, geçerlilik süresi, sürüm, durum geçmişi, uygulanamaz işareti.
- Belge talebi → e-posta → gelen evrak → onay → arşive devretme döngüsü (`DocumentRequest`, `DocumentIntakeItem`, `mailgateway`).
- Temiz portal rotaları, önizleme ayrı indirme ayrı, ham storage URL yok; arşivle/geri al/kalıcı sil ayrı yetkiler; saklama kuralı.
- Departmanlar arası kontrollü otomatik veri akışı (bir departmanın verisi diğerine yetki kapısından) — outbox ile.
- Değiştirilemez `AuditLog` (queryset düzeyinde koruma), PII redaksiyonu, saklama politikası.
- Kanal olarak ChatOps (Telegram), bildirim + özet (digest), süresi dolan belge uyarıları.
- Excel içe/dışa aktarma: önizleme → özet/digest bağlı uygula (D-1258 deseni), idempotent replay.
- Dış/ERP kaynak entegrasyonu; satıcı adı koda gömülmez.
- Firma görüşleri (revizyon, kısıt, moderasyon), finans (banka ekstresi/muavin), ihracat beyannamesi, teminat ve KDV mutabakatı: sektör modülleri.
- UI: tablo-odaklı, drawer detay; Türkçe/locale tam desteği.

---

## 6. Mühendislik süreci

Gözlemler:
- Git klonu **shallow**; görünen geçmiş yaklaşık 31.10–22.12: ~2.800 commit (kasımda ~1.800), PR numaraları ~3.500'e ulaşmış. Toplam geçmiş ölçülemedi. [VERIFIED]
- Konu önekleri: fix ~364, test ~352, feat ~356, docs ~265. [VERIFIED, kaba]
- Paralel AI ajan protokolü: tek claim, ayrı worktree, koordinatörün dağıttığı D ve migration numaraları, seri merge, manifest dosyalarıyla karar toplama, AI-OS / Root / Owner rolleri, sha'lı onay kartları. [VERIFIED `CLAUDE.md`, `docs/58`, `docs/61`]
- CI kapıları: `docs-claim-guard`, `pending-decision-manifest-guard`, `migration-drift`, `migration-compat`, güvenlik ve secret taraması, sandbox testi, "tested-tree proof". [VERIFIED `ci.yml`]
- Runbook ~3.700 + operasyon defteri ~3.700 satır. Geliştirme makinesi aynı zamanda CI runner; disk dolması hem testi hem CI'ı durduruyor. [VERIFIED]
- Karar kayıtları çoğu zaman devasa tek hücreli satırlar; owner atfı sık sık "doğrulanmadı" diye işaretli. [VERIFIED]

Kayıtlı olaylar ve kök nedenleri [VERIFIED]:

| Olay | Kök neden |
|---|---|
| Manuel toplu yükleme canlıda her seferinde hata (D-791) | `select_for_update` transaction dışında; testler yakalamadı |
| Cloud analiz canlıda hiç çalışmadı (D-330) | aktör bağlamı göreve taşınmadı; uçtan uca duman testi yoktu |
| Celery worker ilk açılışta crash-loop (L-020/021) | servisler arası secret/env yüzeyi farkı |
| Release smoke kırmızı, elle geri alma (L-037) | model boş cevabı; geri alma aracı da durdu |
| Canlıda worker ve bayrak/yapılandırma sapması (L-033) | ortam durumu koddan türemiyor |
| Vektör/DDL ve migration ön koşulları elle ölçüm | tek DB, elle release |

Yük / kazanç değerlendirmesi [INFERRED]: Güvenlik testleri ve append-only kayıtlar gerçek koruma sağladı. Buna karşılık bilgi üç dört yerde tekrar ediyor (kod docstring'i, changelog, decision log, manifest, runbook) ve docstring'ler bile bayatlayabiliyor (D-343, D-302 tipi "iddia dürüstlüğü" turları). Doküman iddiasını denetleyen CI, denetlenecek çok iddia olduğunun belirtisi. Koordinatör darboğazı (numara, merge sırası) paralelliği sınırlıyor.

**Taşı:** kısa ADR'ler; fail-closed + negatif testler; kapıyı hem pozitif hem negatif kanıtlama; küçük PR; migration/yetki/PII değişikliği ayrı PR; outbox; kanıtlı olay kaydı; otomatik beyan ratchet'i.
**Bırak/sadeleştir:** numaralı dev karar defteri ve elle changelog (PR'dan üretilsin); kural dosyasında tarihçe; sha'lı elle onay kartları (yerine pipeline + tek tık onay + otomatik geri alma); docs/CI için on binlerce satırlık özel araç; geliştirici makinesinin CI olması.

---

## 7. Teknik borç (önem sırasıyla)

| # | Borç | Kanıt | Ders |
|---|---|---|---|
| 1 | Çok eksenli yetki + istisnalar | §2 [VERIFIED] | Tek politika motoru, explain |
| 2 | Parçalı belge okuma hatları | §3 [VERIFIED] | Tek platform servisi |
| 3 | AI çağrısı için ikinci yol (risk OCR kendi transport'u) | D-1085 [VERIFIED] | Tüm model çağrıları tek gateway, mimari testle |
| 4 | Bayrak bolluğu (~100 ad, ~190 `is_enabled` çağrısı; güvenlik kapıları da bayrakta; bayrak canlı durumunu yalnız doküman biliyor) | grep [VERIFIED, yaklaşık] | Sürüm bayrağı ≠ güvenlik ayarı ≠ kiracı entitlement; son kullanma tarihi |
| 5 | Kademeli yarım göçler (deprecated alan, ölü kolon, split izin) | §2 [VERIFIED] | Expand/contract'ı kapatmadan yenisini açma |
| 6 | Eşzamanlılık/transaction kusurları sonradan yakalanıyor | D-365, D-370, D-376, D-791 [VERIFIED] | DB kısıtı + transaction politikası baştan |
| 7 | Aşırı büyük modüller (`vatledger`, `assistant`, `gate.py`, `openrouter.py`) | §1 [VERIFIED] | Modül sınırı ve public API'yi araçla zorla |
| 8 | Ağır release/CI operasyonu | §6 [VERIFIED] | CD baştan |
| 9 | Doküman hacmi ve bayatlama | §1, §6 [VERIFIED] | Üretilen referans + kısa ADR |
| 10 | Tek kiracı varsayımı (`ActorContext` "tenant alanı açılmaz", D-139) | `context.py` [VERIFIED] | Multi-tenant ilk migration'da |
| 11 | Seed komutlarıyla ortam sapması | §2.4 [VERIFIED] | Katalog senkronu deploy'un parçası |

---

## 8. DGS yaklaşımı → sorun → öneri

| Alan | DGS yaklaşımı | Gözlenen sorun | Yeni platform önerisi |
|---|---|---|---|
| Yetkilendirme | capability + domain + departman + profil + ek erişim + kapsam | anlaşılamıyor, sık geri dönen karar, sızıntı/boş liste hataları | rol×seviye + kayıt kapsamı; ilişki tabanlı tek motor; explain |
| Tenancy / şirket kapsamı | tek kiracı; `ScopePolicy` elle; RLS yok | her modelde beyan, varsayılan üç kez değişti | `tenant_id` + RLS; firma kapsamı ayrı ve tek; varsayılan kiracı politikası |
| Belge zekâsı | modül başına parser/OCR | düşük recall, "format tanınmadı", tekrar | tek pipeline, multimodal varsayılan, inceleme + eval |
| AI araç yüzeyi | elle araç + elle katalog | dar yetenek, yayın maliyeti | registry'den türetilen araçlar + salt-okur sorgu + sandbox |
| AI yazma / onay | her şey kuyruk veya hiç | süreç otomasyonu yok, istisnalar birikiyor | risk kademeli, inline onay, geri alınabilir otomasyon |
| Hafıza / bağlam | ayrı memory + knowledge, onaylı öneri, hak kapısı | kurulum ağır, kullanım kanıtı görmedim | basit başla: kayıt bağlamı + tercih; RAG ölçülünce |
| Arka plan işleri | Celery, özel 191 worker, outbox | crash-loop, kimlik taşınmıyor, birikim | iş zarfında zorunlu tenant+aktör; dayanıklı kuyruk/workflow; görünür iş durumu |
| Storage | `StorageService`, proxy, sahip-link kapısı | sahip-link kuralı her yeni modülde genişliyor | dosya yetkisi bağlı kayıttan tek kuralla; kiracı öneki |
| Konfig / bayrak | env + DB bayrak + purpose config | "açık mı" belirsiz, özellik sessizce ölü | tipli kiracı ayarı, tek ekran, sağlık/neden kodu |
| Test | devasa birim + AST meta-test | yavaş, üretim kusurları yine kaçtı | izin matrisi üretilen test; uçtan uca duman; gerçek worker testi |
| Doküman / yönetişim | dev defterler, koordinatör numaraları | yük, bayatlama | ADR + otomatik changelog; kural dosyası kısa |
| Dağıtım | tek VPS, elle kartlar, 10+ compose | elle geri alma, sapma | imaj tabanlı CD, otomatik rollback, tek compose/IaC |

---

## 9. DGS pilot kiracı olursa

Önce gerekenler [INFERRED]:
1. Kiracı, kullanıcı/rol, firma + alt firma hiyerarşisi, denetim kaydı.
2. Belge yönetimi (tür kataloğu, zorunluluk, süre takibi, önizleme, arşiv) ve storage.
3. Belge talebi / gelen evrak (e-posta) + Document Intelligence + inceleme kuyruğu.
4. Vaka/iş akışı + dönem bazlı takip (denetim ve teminat süreçlerinin genel kalıbı).
5. Excel içe/dışa aktarma ve entegrasyon/veri taşıma aracı.
6. Asistan (salt-okur + belge okuma + rapor), bildirim/Telegram.

Genel platformun kapsayamayacakları (eklenti/sektör modülü) [INFERRED]: Türk KDV/191 muavin ve beyanname mutabakatı ile biçim parser'ları; teminat çözümü kuralları; ihracat beyannamesi/gümrük rejim kontrolleri; tedarikçi risk tarama metodolojisi; mevzuat derlemi; yerel kurum formatları; şirkete özgü yetki istisnaları (bunlar taşınmamalı, sadeleştirilmeli). Platform bunlar için özel model, kural, parser ve AI aracı ekleyebilen bir extension sözleşmesi sunmalı.

Riskler: DGS verisi taşımadan önce KVKK/sözleşme durumu çözülmeli (dokümanlarda açık borç). [VERIFIED borç]

---

## 10. Belirlenemeyenler

- Canlı ortamın gerçek durumu, hangi bayrakların açık olduğu, gerçek kullanım/memnuniyet verisi.
- Owner'ın şikâyetlerinin kendi sözleriyle ayrıntısı (GitHub Issues incelenmedi; web/ağ kullanılmadı).
- Canlı OCR başarı oranı ve AI maliyeti.
- 31.10 öncesi git geçmişi (shallow klon).
- Frontend yetki yönetimi ekranlarının kullanılabilirliği (ekranlar çalıştırılmadı).
