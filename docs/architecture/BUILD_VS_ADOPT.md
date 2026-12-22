# Build vs Adopt — Kendi Yazacağımız Bileşenlerin Yeniden Değerlendirilmesi

Durum: Proposed — Phase 0 revizyonu, 2026-12-22

Owner'ın uyarısı: olgun kütüphaneler varken gereksiz framework geliştirmeyelim. İlk taslak, birkaç altyapı bileşenini kendimizin yazmasını öneriyordu. Bu doküman her birini yeniden değerlendirir. Kanıt, lisanslar ve sürümler: [`../research/notes/15-build-vs-adopt.md`](../research/notes/15-build-vs-adopt.md). Hiçbir kütüphanenin davranışı çalıştırılarak test edilmedi; "büyüklük" değerleri yargıdır.

## 1. Sonuç

İlk taslaktaki "kendimiz yazarız" listesinin çoğu ya olgun bir kütüphaneye ya da onun üstünde ince bir katmana iniyor. Bizde kalanlar framework değil, ürünün kendisi: action tanımları, yetki ve otonomi modeli, onay yaşam döngüsü, kullanım defteri, pack yükseltme mantığı ve sızıntı/eval paketi.

Karar türleri: **Adopt** (olduğu gibi), **Wrap** (kendi dar portumuzun arkasında; değiştirilebilir), **Build thin** (benimsenen parçaların üstünde küçük katman), **Build** (ürüne özgü), **Buy/Defer**.

## 2. Bileşen tablosu

| Bileşen | İlk taslak | Revize karar | Benimsenen | Bizde kalan |
|---|---|---|---|---|
| Agent döngüsü | Kendi döngümüz | **Wrap** — kendi döngümüzü yazmıyoruz | Aday PoC-1'de seçilir: Vercel AI SDK'nın döngüsü veya Claude Agent SDK | `AgentRuntime` portu, ToolExecutor, çalışma kaydı |
| Dayanıklı ajan çalıştırma | Kendi adım günlüğümüz (küçük bir workflow motoru) | **Build thin**, kapsamı daraltılmış | pg-boss | Yalnız ajan çalışmasının durumu: birkaç tablo, lease, idempotency. Genel amaçlı workflow motoru (yeniden oynatma, sürümleme, zamanlayıcı) **yazılmaz** |
| Model gateway — sağlayıcı bağdaştırıcıları | Kendi gateway'imiz | **Wrap** | AI SDK sağlayıcı paketleri; aggregator bir sağlayıcı olarak | Yetenek filtresi, yedeğe geçiş kuralı |
| Model gateway — model ve fiyat kataloğu | Elle liste | **Adopt** | models.dev anlık görüntüsü | Faturalamada kullanılan fiyat tablosu |
| Model gateway — anahtar kasası, defter, bütçe | Kendi | **Build** | — | Tamamı: para ve tenant güvenliği |
| AI için tipli sorgu katmanı | Kendi sorgu AST'si ve derleyici | **Build thin**; ZenStack PoC-2'de rakip | Kysely | Küçük AST ve koşul ekleme |
| Yetki politika motoru | Kendi motorumuz | **Wrap** | CASL | Organizasyon ağacı, kapsam çözümü, sorgu koşuluna çeviri, "neden erişebiliyor" çıktısı |
| Action/query kaydı | Kendi kayıt çatımız | **Build thin** | Fastify, Zod, OpenAPI eklentisi, MCP SDK v2 | `defineAction` ve bağdaştırıcılar; değer tanımlardadır, kayıt kodu incedir |
| Kimlik doğrulama | Port arkasında, Better Auth PoC | **Wrap** | Better Auth | Service identity, port |
| OAuth ve token yaşam döngüsü | Kendi ince modülümüz | **Wrap** + ince katman | openid-client | Bağlantı yaşam döngüsü |
| Transactional outbox ve olaylar | Kendi outbox tablomuz ve dağıtıcı | **Adopt** — bileşen ortadan kalkar | pg-boss'un transaction bağdaştırıcısı ve yayın/abonelik özelliği | Olay zarfı ve tüketici tarafında yineleme koruması |
| Konfigürasyon ve pack motoru | Kendi | **Build** (doğrulama Adopt) | Zod, Ajv | Pack uygulama, üç yönlü yükseltme, geri alma: ürüne özgü |
| Kullanım ölçümü ve haklar | Kendi defterimiz | **Build thin**; ödeme **Buy/Defer** | — | Defter ve entitlement. Hazır ölçüm sistemleri ya ağır ya copyleft |
| Audit | Kendi | **Build thin** | — | Audit olayı tablosu ve maskeleme |
| AI eval altyapısı | Vitest tabanlı kendi yapımız | **Adopt** + ince katman | Vitest | Tohum verisi ve durum doğrulamaları |
| AI arayüz protokolü | Kendi `UIBlock` ve `ProposedAction` | **Wrap** + ince katman | AI SDK'nın akış protokolü ve arayüz parçaları | `UIBlock` ve `ProposedAction` tanımları |
| Şifreleme | Kendi zarf şifreleme tasarımımız | **Wrap** | AWS Encryption SDK (raw keyring) aday | Anahtar hiyerarşisi ve rotasyon |
| Bildirim, dosya yükleme, arama, i18n, PDF üretimi | Belirtilmemiş | **Adopt** | Olgun kütüphaneler | — |

Hiçbir satır yeni bir servis eklemiyor; hepsi kütüphane düzeyinde.

## 3. Kapsamı en çok küçülten değişiklikler

| Değişiklik | Ne kalkıyor | Etki |
|---|---|---|
| Döngü, MCP istemcisi ve akış protokolünü hazır almak | Kendi durum makinemiz, akış protokolümüz, araç çağrısı ayrıştırması | Büyük |
| Adım günlüğünü "ajan çalışmasının durumu" ile sınırlamak | Küçük bir workflow motoru | Büyük; kütüphane değil kapsam disiplini |
| pg-boss'un transaction ve yayın/abonelik özelliklerini kullanmak | Outbox tablosu, aktarıcı, dağıtıcı | Orta; bileşen tamamen kalkar |
| CASL | Kural motoru ve koşul değerlendirici | Orta |
| Sağlayıcı paketleri ve hazır model kataloğu | Sağlayıcı bağdaştırıcıları, elle yetenek ve fiyat listesi | Orta–büyük |
| ZenStack (PoC-2 başarılı olursa) | Sorgu AST'si, koşul ekleme ve kısmen yetki | Büyük, koşullu |

## 4. Bizde kalanlar ve neden framework değil

1. **Action ve query tanımları ile modül manifesti.** Domain bilgisidir.
2. **Yetki modeli:** organizasyon ağacı, veri kapsamı, action sınıfı, otonomi kademesi, taint ve "neden erişebiliyor".
3. **`ProposedAction` yaşam döngüsü ve onay güvenliği;** araç çalıştırmada idempotency ve sonucu bilinmeyen çağrıların mutabakatı.
4. **Kullanım defteri, bütçe ve BYOK anahtarlarının tenant ayrımı.**
5. **Pack ve konfigürasyon semantiği:** tenant'ın düzenlemesini koruyan yükseltme.
6. **Audit'in anlamı** (kim, kimin adına, neyi) ve **iki tenant'lı sızıntı ve eval paketi.**

Bunların ortak özelliği: yanlış yapılırsa ürünün güvenlik veya para vaadi bozulur ve hiçbir kütüphane bu kararları bizim yerimize veremez.

## 5. Benimsemelerin getirdiği yeni riskler

| Risk | Sınırlama |
|---|---|
| Hızlı major sürüm değişimi (AI SDK, MCP SDK v2) | Tam sürüm sabitleme; portlar; major yükseltme ayrı PR ve uyumluluk paketiyle |
| AI SDK'nın araç onayı imzası deneysel | Onayın asıl kaynağı veritabanı kaydıdır; ToolExecutor çalıştırmadan önce onayı veritabanında doğrular |
| AI SDK'da bazı geri çağrı hataları sessizce yutuluyor | Kontrol noktası güvenilir bir kancada ve ToolExecutor içinde; hata enjeksiyonu testi |
| Tek tedarikçide yoğunlaşma: AI SDK ve Better Auth aynı şirkete ait | Portlar; izin verici lisanslı sürümde kalabilme; CI'da lisans değişimi alarmı |
| Tek bakımcılı kütüphaneler: pg-boss, CASL, openid-client | Portlar; kritik yollar için kendi sözleşme testlerimiz; izin verici lisans sayesinde fork imkânı |
| Tedarik zinciri saldırıları ve taklit paketler | Yeni sürümler için bekleme süresi; kurulum betikleri varsayılan kapalı; resmî kapsam dışı sarmalayıcı paket yok; SBOM |
| Better Auth'un sık güvenlik sürümü, özel kurulumlardaki eski sürümlerle birleşince | Desteklenen sürüm penceresi ve acil yama kanalı |
| Varsayılan açık telemetri | Dışa çıkış izin listesi; benimsemeden önce telemetri incelemesi |

## 6. V1 için elenenler

| Aday | Neden |
|---|---|
| DBOS Transact | Kütüphane MIT, ancak yönetim konsolu kapalı kaynak ve açılışta çevrimiçi lisans kontrolü yapıyor; özel kurulumla uyuşmuyor |
| Vercel Workflow (Postgres) | Kendini "referans uygulama" olarak tanımlıyor; kimlik doğrulama içermiyor |
| OpenMeter | Kafka, ClickHouse ve PostgreSQL gerektiriyor; V1 ve özel kurulum için fazla ağır, ileride yeniden bakılabilir |
| Lago | AGPL |
| Mastra | Yetki özellikleri Enterprise lisansında |
| LiteLLM, Portkey gibi ayrı gateway servisleri | Ek servis; 2026'da tedarik zinciri ve sahiplik olayları |

## 7. Doğrulanamayanlar

- AI SDK'nın yarıda kalan çalışmayı sürdürme davranışı; ZenStack politikalarının sızıntı sınırları ve RLS ile uyumu; pg-boss transaction bağdaştırıcısının bağlantı havuzlayıcı altındaki davranışı; şifreleme kütüphanesinin çevrimdışı çalışması.
- Ödeme sağlayıcısı seçenekleri (ör. Stripe'ın Türkiye'deki bir tüzel kişi için kullanılabilirliği) faturalama planlanmadan önce kontrol edilmeli.
- İkincil kaynaklı bilgiler: bazı gateway güvenlik açıkları, satın almalar ve lisans değişiklikleri.
