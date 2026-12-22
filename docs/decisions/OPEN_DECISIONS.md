# Open Decisions — Owner Kararı Bekleyen Konular

Durum: Proposed — Phase 0, 2026-12-22

Önem sırasına göre listelenmiştir. İlk beş karar PoC kapsamını ve yol haritasını doğrudan değiştirir; mümkünse PoC'ler başlamadan verilmelidir. Her kararın ayrıntılı gerekçesi [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) içindeki ilgili satırdadır. Cevap gelene kadar "Varsayım" satırıyla ilerlenir.

---

## O-01 — Agent runtime ve sağlayıcı stratejisi

**Neden karar gerekiyor:** Brief'in iki hedefi çelişiyor: ana runtime olarak Claude Agent SDK ve tek sağlayıcıya bağımlı olmama. SDK yalnız Claude modelleriyle çalışır, oturum başına ayrı süreç ister ve SaaS içinde kullanımına dair koşul belirsizdir.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Kendi agent döngümüz, Claude-first, sözleşmeyle taşınabilir | Yetkilendirme ve oturum durumu bizde; sağlayıcı değiştirilebilir; hafif | Döngü, context yönetimi ve dayanıklılık bizim işimiz |
| B. Claude Agent SDK çekirdek runtime | Hazır döngü, subagent, hook, compaction | Claude'a kilit; oturum başına yaklaşık 1 CPU / 1 GiB; durum yerel diskte; koşul belirsizliği |
| C. Claude Managed Agents | Döngü ve sandbox Anthropic'te | Beta; ZDR dışı; özel kuruluma dağıtılamaz |

**Öneri:** A. Agent SDK yalnız izole belge/araştırma worker'ı olarak, PoC-1 ve Anthropic'ten yazılı teyit sonrasında.
**Varsayım:** A.

## O-02 — İlk dikey ve pilot müşteri

**Neden karar gerekiyor:** İlk Industry Pack, ilk modüller ve PoC veri setleri buna göre hazırlanır. Brief'teki örnek yedek parça / toptan dağıtım; pilot adayı olarak anılan mevcut şirket ise bir denetim firması. Bunlar farklı dikeylerdir.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Toptan / dağıtım (cari, teklif, stok, satın alma) | Geniş pazar; brief'teki örnekle uyumlu; e-belge ve pazaryeri entegrasyonlarıyla doğal | Hazır pilot müşteri belirsiz |
| B. Denetim / profesyonel hizmetler (mevcut şirket) | Gerçek kullanıcı ve gereksinim hazır | Dar pazar; stok ve satış modüllerini doğrulamaz; fikri mülkiyet ayrımı gerekir (O-04) |
| C. İkisi birlikte | — | Küçük ekip için kapsam ikiye katlanır |

**Öneri:** A; mevcut şirket ikinci pilot. İlk dikey için M1 başlamadan en az üç potansiyel müşteriyle görüşme.
**Varsayım:** A.

## O-03 — Veri yerleşimi ve LLM erişim politikası

**Neden karar gerekiyor:** Türkiye'deki müşterilerin verisi bulut LLM'e gidecek mi? Anthropic'in birinci taraf API'sinde AB bölgesi yok; AB yerleşimi Bedrock veya Vertex ile mümkün. KVKK'da yurt dışına sürekli aktarım açık rızaya dayandırılamıyor. Hukuki görüş değildir.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Bulut LLM kabul; sağlayıcı alt işleyen olarak sözleşmeye bağlanır; bölge tenant ayarı | En iyi model kalitesi; en hızlı yol | Hukuki hazırlık gerekir; bazı müşteriler kabul etmeyebilir |
| B. AB yerleşimi zorunlu (Bedrock/Vertex) | Daha güçlü uyum konumu | Bazı özellikler ve modeller eksik veya gecikmeli; ikinci entegrasyon |
| C. Yerel/self-hosted model desteği V1 şartı | Veri müşteride kalır | Kalite ve araç çağırma güvenilirliği belirsiz; donanım maliyeti; kapsam büyür |

**Öneri:** A ile başla, B'yi `ModelPort` üzerinden mümkün tut, C'yi vaat etme. KVKK danışmanlığı Phase 0.5'te başlar ve gerçek müşteri verisinden (M3) önce tamamlanır.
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
| A. Önce SaaS; özel kurulum M3'te prova, dışa çıkış izinli | Odak; mimari yine de hazır | İlk kurumsal müşteri bekler |
| B. Özel kurulum ilk günden hedef | Türkiye B2B satışına erken hazır | Her sürümde iki ortam testi; yavaşlar |
| C. Air-gapped destek | En katı müşteriler | Bulut LLM yok; O-03'ün C seçeneğini zorunlu kılar |

**Öneri:** A. Air-gapped vaat edilmesin.
**Varsayım:** A; V1'de tek sunucu yeterli.

## O-06 — Supabase'in rolü

**Neden karar gerekiyor:** Brief'in stack önerisi Supabase'i merkeze alıyor; araştırma bağımlılığın özel kurulum ve vendor bağımsızlığı hedefleriyle çeliştiğini gösterdi.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Düz PostgreSQL sözleşmesi; hosted Supabase yalnız yönetilen PostgreSQL seçeneği | Taşınabilir; özel kurulum sade | Auth ve Storage için kendi portlarımız |
| B. Supabase'e tam bağlanma (Auth, Storage, Realtime, RLS) | Hızlı başlangıç | Özel kurulumda 11 container; B2B auth eksikleri; kilitlenme |

**Öneri:** A.
**Varsayım:** A.

## O-07 — Backend çatısı ve ekibin ana dili

**Neden karar gerekiyor:** Ekibin deneyimi kararı değiştirir.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Fastify + Zod + açık bağımlılık kurulumu | Hafif; Node'un yerel TypeScript desteğiyle uyumlu; sınırlar paketle zorlanır | Daha az hazır yapı; disiplin gerekir |
| B. NestJS | Tanıdık yapı; geniş ekosistem | Decorator ve araç zinciri sürtünmesi |
| C. ASP.NET Core | Güçlü tip sistemi ve kurumsal olgunluk | İki dil; paylaşılan tip kaybı |

**Öneri:** A; ekip NestJS'i iyi biliyorsa B kabul edilebilir; ekip esasen C# biliyorsa C yeniden değerlendirilir.
**Varsayım:** A, ekip TypeScript.

## O-08 — Uygulama arayüzü kabuğu

**Neden karar gerekiyor:** Next.js önerisi ile araştırmanın SPA önerisi ayrışıyor.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Vite SPA + TanStack Router; herkese açık site ayrı | Özel kurulumda sunucu tarafı saldırı yüzeyi küçük; basit dağıtım | SEO gerektiren sayfalar ayrı projede |
| B. Next.js her şey için | Tek çatı | Yavaş güncellenen kurulumlarda sunucu açıkları riski; uygulama için kazanç az |

**Öneri:** A.
**Varsayım:** A.

## O-09 — Platform anahtarı, BYOK ve OpenRouter

**Neden karar gerekiyor:** Fiyatlandırma ve marj modeli buna bağlı. OpenRouter koşulları yeniden satışı yasaklıyor; BYOK'ta sessiz platform kredisine düşme varsayılanı var.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Platform anahtarları doğrudan sağlayıcılarla (Anthropic ve bir veya iki diğeri) + müşteri BYOK | Koşullar net; marj kontrolü | Her sağlayıcıyla ayrı sözleşme ve faturalama |
| B. OpenRouter üzerinden platform anahtarı | Tek entegrasyon, çok model | Yeniden satış maddesi; yazılı teyit şart |

**Öneri:** A; OpenRouter yalnız isteğe bağlı bağdaştırıcı ve BYOK yolu.
**Varsayım:** A.

## O-10 — Entegrasyon başvurularının erken başlatılması

**Neden karar gerekiyor:** Meta, Google restricted scope, Google Ads ve LinkedIn onayları haftalar veya aylar sürebilir ve şirket doğrulaması, ürün prototipi, bazen ücretli denetim ister. Başvuru sahibi tüzel kişi ve bütçe kararı owner'dadır.

**Seçenekler:** (A) M2'de başvuruları başlat; (B) büyüme paketine (M6) kadar bekle.
**Öneri:** A, yalnız gerçekten hedeflenen platformlar için. Ücretli denetimler (ör. yıllık güvenlik denetimi) ayrı onayla.
**Varsayım:** B'ye kadar hiçbir başvuru yapılmaz.

## O-11 — Finans modülünün derinliği

**Neden karar gerekiyor:** Resmî muhasebe ve Türkiye mevzuatı ayrı bir uzmanlık ve sürekli bakım yüküdür.

| Seçenek | Avantaj | Dezavantaj |
|---|---|---|
| A. Ön muhasebe + e-belge entegratörü; resmî muhasebe mevcut yazılımla entegrasyon | Kapsam yönetilebilir | "Tek sistem" vaadi finans tarafında eksik |
| B. Tam genel muhasebe ve resmî defterler | Tam ürün | Büyük kapsam; mevzuat riski |

**Öneri:** A; genel muhasebe defteri ertelenir.
**Varsayım:** A.

## O-12 — Ekip, takvim ve bütçe

**Neden karar gerekiyor:** Yol haritasındaki süreler ve paralellik buna göre belirlenir. PoC'ler API harcaması ve örnek belge gerektirir.

**Gerekli bilgiler:** geliştirici sayısı ve ayırabildikleri zaman; ilk ücretli pilot için hedef tarih; PoC'ler için API bütçe tavanı; hukuk danışmanlığı bütçesi; benchmark için belge örnekleri. Gerçek belgeler bulut modele gönderileceği için ya anonimleştirilmiş/sentetik olmalı ya da gönderimin hukuki dayanağı önceden netleşmelidir; etiketleme için ikinci bir kişi gerekir.
**Varsayım:** 1–3 kişi + AI kodlama ajanları; ilk pilot 4–6 ay.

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
