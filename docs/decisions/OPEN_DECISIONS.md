# Open Decisions — Owner Kararı Bekleyen Konular

Durum: Proposed — Phase 0 revizyonu, 2026-12-22

Önem sırasına göre listelenmiştir. M1'in başlaması için gereken teknoloji kararları verildi. Kalanlar: domain keşfinin sonucu, runtime PoC'si için API bütçe onayı ve aşağıdaki açık kararlar.

---

## Tek tablo: kararlar, seçenekler, ürüne etkisi ve öneri

Aşağıdaki tablo ilk 16 kararı ve sonradan eklenen üç kararı (O-17, O-18, O-19) özetler. Öneri sütunundaki harf, önerilen seçenektir. Ayrıntı ve gerekçe tablonun altındaki bölümlerde.

| # | Karar | Seçenekler ve ürüne etkisi | Öneri |
|---|---|---|---|
| O-01 | Agent runtime | **Karar verildi:** A — ön seçim yok; dört adaylı runtime PoC'si karar verir | ✔ D-040 |
| O-02 | İlk dikey ve pilot | **Karar verildi:** profesyonel hizmet şirketleri; pilot mevcut şirkete benzeyen firmalar; ona özgü analiz ve denetim mantığı kapsam dışı. Etkisi: ilk modüller karşı taraf firmalar, iş dosyası, belge takibi ve görevler olur; stok, satış ve satın alma ikinci pack'e kalır | ✔ D-107 |
| O-03 | Veri yerleşimi ve LLM erişimi | **A** Bulut LLM, mümkün olan yerde AB içi yönlendirme: en iyi kalite, hukuki hazırlık gerekir<br>**B** AB yerleşimi zorunlu: daha güçlü uyum konumu; bazı model ve özellikler eksik<br>**C** Yerel model V1 şartı: veri müşteride; kalite belirsiz, kapsam büyür | **A** |
| O-04 | Fikri mülkiyet | **A** Mevcut iç sistemden yalnız gereksinim ve ders; kod ve metin taşınmaz: temiz mülkiyet<br>**B** Yazılı izinle seçili parçalar: sınırlı zaman kazancı, hukuki düzenleme | **A** |
| O-05 | Özel kurulumun zamanı | **A** Önce SaaS, özel kurulum provası pilot sonrasında: odak korunur<br>**B** İlk günden özel kurulum: erken kurumsal satış; her sürümde iki ortam<br>**C** Air-gapped destek: bulut LLM kullanılamaz | **A** |
| O-06 | Supabase'in rolü | **Karar verildi:** A — düz PostgreSQL; Supabase'e bağımlılık yok | ✔ D-025 |
| O-07 | Backend çatısı | **Karar verildi:** A — Fastify + Zod | ✔ D-021 |
| O-08 | Uygulama arayüzü kabuğu | **Karar verildi:** A — Vite SPA + React | ✔ D-023 |
| O-09 | Model sağlayıcı yolu | **Karar verildi:** A — OpenRouter birincil aday; doğrudan sağlayıcı alternatifleri korunur | ✔ D-043 |
| O-10 | Entegrasyon başvuruları | **A** M2'de başlat: büyüme paketi onay beklemez; şirket doğrulaması ve olası denetim ücreti<br>**B** M6'ya kadar bekle: şimdi yük yok; büyüme paketi aylarca gecikebilir | **A** (yalnız hedeflenen platformlar) |
| O-11 | Finans modülünün derinliği | **Karar verildi:** V1'de zaman kaydı, hizmet faturası ve e-belge entegrasyonu yok; pilot geri bildirimine göre sonraya planlanır | ✔ D-085, D-110 |
| O-12 | Ekip, takvim, bütçe | **Karar verildi:** tek insan geliştirici + Claude Code ajanları + ChatGPT bağımsız inceleme; pilot tarihi yok; ürün API harcaması yatırıma kadar ayda en fazla $150. OpenRouter kolları ertelendi. Açık kalan: hukuk bütçesi, benchmark belgeleri | ✔ D-108, D-111 |
| O-13 | Otonomi varsayılanı | **A** Yeni tenant'ta bütün yazma işlemleri onaylı başlar: güvenli ilk izlenim; ilk değer daha yavaş<br>**B** Düşük riskli işlemler baştan otomatik: hızlı değer; hata riski müşteride | **A** |
| O-14 | Yedekleme hedefleri | Kabul edilebilir veri kaybı ve kesinti süresi altyapı maliyetini belirler; SaaS ve özel kurulum için ayrı hedef olabilir | M3 öncesi belirlensin |
| O-15 | Audit içeriği | **A** İş kaydı değişiklikleri alan düzeyinde, AI içeriği yalnız referansla: silme hakkıyla uyumlu<br>**B** AI içeriği de audit'e kopyalanır: tam iz; veri minimizasyonuyla çatışır | **A** |
| O-16 | Ürün adı ve dil | Kritik değil; geçici ad sürer, arayüz TR + EN | — |
| O-17 | GitHub planı ve tren | **Karar verildi:** depo şimdilik herkese açık kalır (Actions dakikası sınırsız, dal koruması ücretsiz); ücretli plana geçilince özel yapılması yeniden değerlendirilir. M1'de tren kurulmaz | ✔ D-113 |
| O-18 | Veritabanı barındırma | **Karar verildi:** A — Hetzner Cloud + Docker Compose; kendi yönettiğimiz PostgreSQL, otomatik yedek doğrulaması ve geri yükleme provasıyla | ✔ D-034 |
| O-19 | İkinci erişim sahibi | **Karar verildi:** pilot sırasında kontrollü güvenli kip, bildirim ve kurtarma mekanizmaları; ikinci erişim sahibi M4 öncesi yeniden ele alınır | ✔ D-109 |

Karar verilenler (owner, 2026-12-22): **O-01, O-02, O-06, O-07, O-08, O-09, O-11, O-12, O-17, O-18, O-19**; domain keşfi tamamlandı (D-110); M1'in dayandığı on bir mimari karar ve otonom geliştirme işleyişi kabul edildi (D-112). Açık kalanlar: O-03, O-04, O-05, O-10, O-13, O-14, O-15, O-16.

---

## O-01 — Agent runtime — KARAR VERİLDİ (D-040)

**Neden karar gerekiyor:** İlk değerlendirmem Claude Agent SDK'yı çekirdek runtime olmaktan çıkarıyordu ve gerekçelerinden biri (Claude dışı modelle çalışmaması) eksikti: SDK bir gateway üzerinden başka modellere yönlenebiliyor; eksik olan satıcı desteğidir ([not 16](../research/notes/16-agent-sdk-openrouter-reassessment.md)). Kalan sorular (oturum başına kaynak, ölçüm doğruluğu, ticari koşul) ölçülmeden yanıtlanamaz.

| Seçenek | Ürüne etkisi |
|---|---|
| A. Ön seçim yok; dört adaylı PoC-1 karar verir | M1'in AI kısmı PoC sonucunu bekler (tahmini 13–21 iş günü; platform kısmı paralel ilerler). Karar ölçümle verilir; iki bağdaştırıcının birlikte yaşaması da mümkün |
| B. Claude Agent SDK şimdi seçilir | Hazır döngü, sıkıştırma ve alt ajanla hızlı başlangıç. Oturum başına süreç maliyeti, yerel diskteki durum ve ticari koşul belirsizliği ölçülmeden üstlenilir |
| C. Vercel AI SDK üstünde kendi runtime'ımız şimdi seçilir | Hafif ve süreç içi; her model çağrısı bizim ölçüm noktamızdan geçer. Agent SDK'nın hazır yetenekleri denenmeden dışarıda kalır |

**Öneri:** A. Mimari, sonuç ne olursa olsun runtime'ı bir portun arkasında tutar ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)).
**Varsayım:** A.

## O-02 — İlk dikey ve pilot müşteri — KARAR VERİLDİ

**Owner kararı (2026-12-22):** İlk pilot, mevcut şirkete benzeyen denetim ve profesyonel hizmet şirketleridir. Ürün mevcut iç sistemin kopyası olmayacak; ona özgü analiz araçları, denetim algoritmaları ve özel sektörel iş mantığı kapsam dışıdır. Mevcut şirket yalnız gerçek işletme ihtiyaçlarını anlamak ve platformu test etmek için pilottur. İlk Industry Pack profesyonel hizmet şirketlerine yöneliktir; geliştirilen ortak modüller diğer sektörlerde de yeniden kullanılabilir olmalıdır.

**Owner'ın notu:** Pilot şirketin iş modeli tek bir sektör tanımına sığmaz; birden fazla faaliyet alanı vardır. Bu, mevcut iç sistemde tam karşılanmamıştır ve memnuniyetsizliğin nedenlerinden biridir.

**Kayıt:** İlk değerlendirmem toptan/dağıtımı (A) öneriyordu. Karar D-107 olarak işlendi; etkileri ve riskleri orada yazılıdır.

**Karardan doğan iş:** PRD'den önce kısa bir domain keşfi. Amaç, pack'i pilot şirketin süreçleriyle değil genel yeteneklerle tanımlamak ve mevcut sistemde oturmayan kavramı baştan doğru kurmaktır. Sorular [PRD](../product/PRD.md) açık sorularındadır.

## O-03 — Veri yerleşimi ve LLM erişim politikası

**Neden karar gerekiyor:** Türkiye'deki müşterilerin verisi bulut LLM'e gidecek mi? Anthropic'in birinci taraf API'sinde AB bölgesi yok; AB yerleşimi Bedrock veya Vertex ile mümkün. KVKK'da yurt dışına sürekli aktarım açık rızaya dayandırılamıyor. Hukuki görüş değildir.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Bulut LLM kabul; sağlayıcı alt işleyen olarak sözleşmeye bağlanır; bölge tenant ayarı | En iyi model kalitesi; en hızlı yol | Hukuki hazırlık gerekir; bazı müşteriler kabul etmeyebilir |
| B. AB yerleşimi zorunlu (Bedrock/Vertex) | Daha güçlü uyum konumu | Bazı özellikler ve modeller eksik veya gecikmeli; ikinci entegrasyon |
| C. Yerel/self-hosted model desteği V1 şartı | Veri müşteride kalır | Kalite ve araç çağırma güvenilirliği belirsiz; donanım maliyeti; kapsam büyür |

**Öneri:** A ile başla ve mümkün olan yerde AB içi yönlendirme kullan (OpenRouter'ın AB uç noktası veya Bedrock/Vertex; Agent SDK ile uyumu PoC-1'de doğrulanır). B'yi mümkün tut, C'yi vaat etme. KVKK danışmanlığı şimdi başlar ve gerçek müşteri verisinden (M3) önce tamamlanır.
**Varsayım:** A.

## O-04 — Fikri mülkiyet ve mevcut iç sistemden yararlanma

**Neden karar gerekiyor:** Yeni ürün mevcut şirketten ayrı bir mülkiyetteyse, o şirketin kodundan ve dokümanlarından yararlanmanın sınırı netleşmelidir. Aynı konu referans alınan açık kaynak projeler için de geçerli (D-094).

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Yalnız gereksinim ve ders; kod ve metin taşınmaz; clean-room pratiği | Temiz mülkiyet | Bazı işler sıfırdan yapılır |
| B. Yazılı izinle seçili parçaların taşınması | Zaman kazancı | Hukuki düzenleme gerekir; teknoloji farklı (Django → TypeScript), kazanç sınırlı |

**Öneri:** A, yazılı olarak kayda geçirilsin.
**Varsayım:** A.

## O-05 — Özel kurulumun kapsamı ve zamanı

**Neden karar gerekiyor:** Air-gapped kurulum, müşteri altyapısında kurulum ve desteklenen sürüm penceresi; bileşen seçimini (lisans, ek servisler) ve destek maliyetini belirler.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Önce SaaS; özel kurulum provası pilot sonrasında, dışa çıkış izinli | Odak; mimari yine de hazır | İlk kurumsal müşteri bekler |
| B. Özel kurulum ilk günden hedef | Türkiye B2B satışına erken hazır | Her sürümde iki ortam testi; yavaşlar |
| C. Air-gapped destek | En katı müşteriler | Bulut LLM yok; O-03'ün C seçeneğini zorunlu kılar |

**Öneri:** A. Air-gapped vaat edilmesin. Tek insanlı modelde (D-108) özel kurulum provası pilot sonrasına bırakılır; mimari yine de aynı image'larla özel kurulumu mümkün tutar.
**Varsayım:** A; V1'de tek sunucu yeterli.

## O-06 — Supabase'in rolü — KARAR VERİLDİ (D-025)

**Neden karar gerekiyor:** Brief'in stack önerisi Supabase'i merkeze alıyor; araştırma bağımlılığın özel kurulum ve vendor bağımsızlığı hedefleriyle çeliştiğini gösterdi.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Düz PostgreSQL sözleşmesi; hosted Supabase yalnız yönetilen PostgreSQL seçeneği | Taşınabilir; özel kurulum sade | Auth ve Storage için kendi portlarımız |
| B. Supabase'e tam bağlanma (Auth, Storage, Realtime, RLS) | Hızlı başlangıç | Özel kurulumda 11 container; B2B auth eksikleri; kilitlenme |

**Öneri:** A.
**Varsayım:** A.

## O-07 — Backend çatısı ve ekibin ana dili — KARAR VERİLDİ (D-021)

**Neden karar gerekiyor:** Ekibin deneyimi kararı değiştirir.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Fastify + Zod + açık bağımlılık kurulumu | Hafif; Node'un yerel TypeScript desteğiyle uyumlu; sınırlar paketle zorlanır | Daha az hazır yapı; disiplin gerekir |
| B. NestJS | Tanıdık yapı; geniş ekosistem | Decorator ve araç zinciri sürtünmesi |
| C. ASP.NET Core | Güçlü tip sistemi ve kurumsal olgunluk | İki dil; paylaşılan tip kaybı |

**Öneri:** A; ekip NestJS'i iyi biliyorsa B kabul edilebilir; ekip esasen C# biliyorsa C yeniden değerlendirilir.
**Varsayım:** A, ekip TypeScript.

## O-08 — Uygulama arayüzü kabuğu — KARAR VERİLDİ (D-023)

**Neden karar gerekiyor:** Next.js önerisi ile araştırmanın SPA önerisi ayrışıyor.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Vite SPA + TanStack Router; herkese açık site ayrı | Özel kurulumda sunucu tarafı saldırı yüzeyi küçük; basit dağıtım | SEO gerektiren sayfalar ayrı projede |
| B. Next.js her şey için | Tek çatı | Yavaş güncellenen kurulumlarda sunucu açıkları riski; uygulama için kazanç az |

**Öneri:** A.
**Varsayım:** A.

## O-09 — Model sağlayıcı yolu: OpenRouter, doğrudan sözleşme, BYOK — KARAR VERİLDİ (D-043)

**Neden karar gerekiyor:** Fiyatlandırma, marj, veri yerleşimi ve sağlayıcı riski buna bağlı. İlk değerlendirmede OpenRouter'ı yalnız isteğe bağlı bağdaştırıcı olarak önermiştim; koşulları yeniden okuyunca bu gereğinden temkinli çıktı: §5.1 hizmeti kendi ürünümüze gömmeyi öngörüyor, §7 yalnız ham model API erişiminin satışını yasaklıyor ([not 16](../research/notes/16-agent-sdk-openrouter-reassessment.md)).

| Seçenek | Ürüne etkisi |
|---|---|
| A. OpenRouter birincil yol; doğrudan Anthropic ikinci yol olarak hazır | Tek entegrasyonla çok model; AB uç noktası ve tenant başına workspace/bütçe hazır. Kredi alımında %5,5 ücret; tek aracıya bağımlılık ve paylaşılan hesapta askıya alınma riski; model koşullarını müşteriye aktarma yükümlülüğü |
| B. Doğrudan sağlayıcı sözleşmeleri birincil; OpenRouter ikincil | Aracı ücreti yok; Claude'a özgü yetenekler kayıpsız. Her sağlayıcı ayrı entegrasyon ve sözleşme; Anthropic'in birinci taraf API'sinde AB bölgesi yok |
| C. Müşteri kendi anahtarını getirir (BYOK), platform anahtarı yok | Maliyet riski müşteride. Kurulum sürtünmesi yüksek; self-service SaaS deneyimi zayıflar |

**Öneri:** A, PoC-1 sonucu aksini göstermezse. BYOK her durumda desteklenir ve paylaşılan kapasiteye düşme kapatılır. Müşteriye ham model erişimi veya anahtar/kredi satılmaz.
**Varsayım:** A.

## O-10 — Entegrasyon başvurularının erken başlatılması

**Neden karar gerekiyor:** Meta, Google restricted scope, Google Ads ve LinkedIn onayları haftalar veya aylar sürebilir ve şirket doğrulaması, ürün prototipi, bazen ücretli denetim ister. Başvuru sahibi tüzel kişi ve bütçe kararı owner'dadır.

**Seçenekler:** (A) M2'de başvuruları başlat; (B) büyüme paketine (M6) kadar bekle.
**Öneri:** A, yalnız gerçekten hedeflenen platformlar için. Ücretli denetimler (ör. yıllık güvenlik denetimi) ayrı onayla.
**Varsayım:** B'ye kadar hiçbir başvuru yapılmaz.

## O-11 — Finans modülünün derinliği — KARAR VERİLDİ (D-085, D-110)

**Neden karar gerekiyor:** Resmî muhasebe ve Türkiye mevzuatı ayrı bir uzmanlık ve sürekli bakım yüküdür.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Ön muhasebe + e-belge entegratörü; resmî muhasebe mevcut yazılımla entegrasyon | Kapsam yönetilebilir | "Tek sistem" vaadi finans tarafında eksik |
| B. Tam genel muhasebe ve resmî defterler | Tam ürün | Büyük kapsam; mevzuat riski |

**Öneri:** A; genel muhasebe defteri ertelenir.
**Varsayım:** A.

## O-12 — Ekip, takvim ve bütçe — KISMEN KARAR VERİLDİ

**Owner kararı (2026-12-22):** Tek insan geliştirici ve ürün sahibi owner'dır. Geliştirme Claude Code ve paralel ajanlarla yürütülür. ChatGPT bağımsız mimari değerlendirme ve teknik inceleme tarafında destek verir. Yol haritası insan mühendis ekibi varsayımıyla değil, AI ajanları destekli tek kişilik geliştirme modeliyle değerlendirilir. Kesin pilot tarihi yoktur; takvim tahminleri gerçek geliştirme hızı ölçüldükten sonra güncellenir.

**Kayıt:** Karar D-108 olarak işlendi. Yol haritasındaki insan-hafta tahminleri kaldırıldı.

**Bütçe kararı (owner, 2026-12-22; D-111):** proje yatırım alana kadar ürün API harcaması ayda en fazla $150 ve Claude aboneliğinin aylık API bakiyesinden karşılanır. Runtime PoC'si buna göre küçültüldü ([RUNTIME_POC_BUDGET](../research/RUNTIME_POC_BUDGET.md)).

**OpenRouter kolları ertelendi (owner, 2026-12-22):** aboneliğin dışında ödeme yapılmayacak; runtime PoC'si iki Anthropic koluyla koşar (beklenen yaklaşık $20, sınır $60).

**Hâlâ açık olanlar:** hukuk danışmanlığı bütçesi; **belge benchmark'ı (PoC-6) için belge kaynağı**: yalnız sentetik belgeler mi, yoksa owner'ın onaylayacağı anonimleştirilmiş gerçek örnekler de mi. Yalnız sentetik belgeyle benchmark gerçek belgelerdeki doğruluğu kanıtlamaz ve OCR kararı pilot testine kadar geçici kalır; gerçek örnekler eklenirse gönderimin hukuki dayanağı önceden netleşmelidir.

## O-13 — Otonomi varsayılanları

**Neden karar gerekiyor:** Ürünün ilk izlenimi ve risk profili buna bağlı.

**Seçenekler:** (A) yeni tenant'ta tüm yazma işlemleri satır içi onaylı başlar, yönetici kademeli açar; (B) düşük riskli, geri alınabilir işlemler baştan otomatik.
**Öneri:** A; pack'ler sektöre uygun bir başlangıç politikası önerebilir.
**Varsayım:** A.

## O-14 — Yedekleme hedefleri ve saklama süreleri

**Neden karar gerekiyor:** Kabul edilebilir veri kaybı (RPO) ve kesinti süresi (RTO) altyapı maliyetini; audit ve yedek saklama süreleri ise silme taleplerinin nasıl karşılanacağını belirler. Araştırma bu değerleri önermedi; iş kararıdır.

**Seçenekler:** SaaS ve özel kurulum için ayrı hedefler tanımlanabilir. Pilot için makul başlangıç: yönetilen PostgreSQL'in anlık geri dönüş (PITR) özelliği ve günlük, başka konumda tutulan yedek.
**Öneri:** Hedefler M3 öncesi belirlensin; geri yükleme provası M3 kabul kapısıdır.
**Varsayım:** Pilot öncesine kadar karar gerekmez.

## O-15 — Audit içeriği ve saklama

**Neden karar gerekiyor:** Denetlenebilirlik ile veri minimizasyonu ve silme hakkı arasında denge gerekir (D-065).

**Seçenekler:** (A) iş kaydı değişiklikleri alan düzeyinde saklanır, AI içerikleri yalnız referansla; (B) AI konuşma ve belge içerikleri de audit'e kopyalanır.
**Öneri:** A; saklama süresi tenant ayarı, platformun asgari süresi hukuk danışmanlığıyla belirlenir.
**Varsayım:** A.

## O-16 — Ürün adı ve dil önceliği

Kritik değil. Geçici ad "AI Business OS". Arayüz TR + EN birlikte geliştirilir; dokümantasyon dili bu depodaki gibi Türkçe yönetim metni ve İngilizce teknik terimlerdir.

## O-17 — GitHub planı ve merge train — KARAR VERİLDİ (D-113)

**Neden karar gerekiyor:** Hedefli CI ve tren önerisi (D-104) için depo ayarı gerekir. Yerleşik merge queue, kişisel hesaptaki özel depoda ve Team planındaki özel organizasyon depolarında kullanılamıyor ([not 14](../research/notes/14-ci-velocity-and-agent-swarm.md)).

| Seçenek | Ürüne etkisi |
|---|---|
| A. Kişisel hesap + GitHub Pro; tren gerekince önce Mergify Free denenir | En düşük maliyet. Üçüncü taraf uygulamaya özel depoda yazma yetkisi; kişisel özel depoda çalıştığı doğrulanmadı |
| B. Organizasyon + Enterprise Cloud; yerleşik merge queue | Ek uygulama yok. Kullanıcı başına aylık $21; az koltukla satın alma koşulu doğrulanmadı |
| C. Kendi küçük tren betiğimiz | Bağımlılık ve ücret yok. Zorlama daha zayıf; kendi kuyruk aracımıza dönüşme riski |

**Öneri:** A. Tren ilk haftalarda gerekmez; yaklaşık on paralel ajan ölçeğinde devreye girer.
**Varsayım:** A.

## O-18 — Veritabanının barındırılması — KARAR VERİLDİ (D-034)

**Neden karar gerekiyor:** Hetzner'de yönetilen PostgreSQL yok ([DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md)). Kim yedekler, kim geri yükler sorusu ürünün veri kaybı ve kesinti taahhüdünü belirler.

| Seçenek | Ürüne etkisi |
|---|---|
| A. Hetzner'de kendi yönettiğimiz PostgreSQL; iki depoya şifreli yedek, düzenli geri yükleme provası | En düşük maliyet; veri AB'de tek sağlayıcıda. Yedekleme, yükseltme ve izleme bizim işimiz; prova yapılmazsa yedek güvenilmez |
| B. Baştan AWS (RDS + ECS) | Yönetilen yedek ve anlık geri dönüş. Maliyet tahminen iki–dört kat; operasyon yüzeyi daha büyük |
| C. Uygulama Hetzner'de, veritabanı başka bir yönetilen serviste | Yedek yükü kalkar. Ek alt işleyen; veritabanı trafiği internet üzerinden; gecikme |

**Öneri:** Geliştirme ve pilot için A. İlk ücretli müşteriden önce geri yükleme provasının sonucuna bakılarak A'da kalma veya B'ye geçme kararı yeniden verilir.
**Varsayım:** A.

## O-19 — İkinci erişim sahibi — KARAR VERİLDİ (D-109)

**Neden karar gerekiyor:** Tek insanlı modelde (D-108) owner'a ulaşılamadığında üretim sistemine müdahale edebilecek kimse yoktur. Gerçek müşteri verisi barındırılmaya başlamadan önce bu açık kapatılmalıdır.

| Seçenek | Ürüne etkisi |
|---|---|
| A. Güvenilen ikinci bir kişi, yalnız acil durum kılavuzunu uygulayacak sınırlı erişimle | Kesintide müdahale mümkün. Erişim ve sır yönetimi yükü; kişinin seçimi ve sözleşmesi gerekir |
| B. İkinci kişi yok; sistem owner yokken kendini güvenli kipe alır (ajanlar durur, yazma kapanır) | Ek kişi gerekmez. Owner dönene kadar hizmet kısıtlı kalır |
| C. Yönetilen servislere ağırlık vererek müdahale ihtiyacını azaltmak | Daha az operasyon. Daha yüksek maliyet; müdahale ihtiyacı sıfırlanmaz |

**Öneri:** Pilot için B; dış müşteriye hizmet taahhüdü verilmeden önce (M4) A.
**Varsayım:** B.
