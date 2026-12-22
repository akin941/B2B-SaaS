# ADR-0001 — İlk dikey, pilot ve sektörden bağımsız çekirdek

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-107, O-02, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [OPEN_DECISIONS](../OPEN_DECISIONS.md), [PRD](../../product/PRD.md), [DELIVERY_ROADMAP](../../roadmap/DELIVERY_ROADMAP.md)

## Bağlam

Kapsamın yol haritasına dönüşebilmesi için tek bir ilk dikey ve pilot gerekiyordu. İlk değerlendirme toptan/dağıtımı öneriyordu; owner profesyonel hizmetleri seçti. Pilot şirket owner'ın kendi şirketidir ve iş modeli (aracı ihracatçı, dış ticaret sermaye şirketi) klasik profesyonel hizmet firmasından farklıdır; bu kavram mevcut iç sistemde tam oturmamıştır. Owner ayrıca bir kapsam düzeltmesi yaptı: ürün mevcut iç sistemin yeniden tasarlanmış bir sürümü değildir.

## Karar

- İlk pilot, pilot şirkete benzeyen denetim ve profesyonel hizmet şirketleridir; ilk Industry Pack profesyonel hizmet şirketleri içindir.
- Pilot şirket yalnız gerçek işletme ihtiyacını anlamak ve platformu test etmek için pilottur.
- Mevcut iç sisteme özgü terminoloji, analiz araçları, denetim algoritmaları ve sektörel iş mantığı kapsam dışıdır; çekirdeğe taşınmaz.
- Ortak çekirdek sektörden bağımsızdır: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon ve audit. Ortak modüller başka sektörlerde yeniden kullanılabilir olmalıdır.
- Sektör dili ve sektöre özgü yapı pack'te yaşar: terminoloji etiketleri, iş türleri, kontrol listesi ve belge tipi şablonları, roller.
- Her gereksinim "başka bir şirket de, başka bir sektörde de bunu ister mi?" sorusundan geçer. Geçen çekirdeğe, yalnız profesyonel hizmetlere özgü olan pack'e, tek şirkete özgü olan tenant konfigürasyonuna gider veya kapsam dışı kalır.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Toptan/dağıtım | İlk değerlendirmenin önerisiydi; owner profesyonel hizmetleri seçti |
| İki dikey birlikte | Owner tek dikeyi seçti; V1 tek dikey, tek uçtan uca akıştır (D-001) |

## Sonuçlar

- Kolaylaşan: gerçek bir pilot kullanıcısı. İlk modüller karşı taraf firmalar, iş, belge takibi ve görevlerdir.
- Ertelenen: stok, satış ve satın alma modülleri ikinci pack'e kalır.
- Kabul edilen riskler: pilot owner'ın kendi şirketi olduğu için gereksinimler ona doğru kayabilir; bu dikey stok ve finans bütünlüğünü sınamaz.
- Yeniden bakılacak: M2 kabul kapısında çekirdekte sektöre özgü ad veya kavram olmadığı ve pack'te pilot şirkete özgü iş mantığı bulunmadığı denetlenir. İkinci pack (M6, aday ticaret ve dağıtım) yeniden kullanılabilirliği sınar.

## Uygulama notları

- Çekirdek kodu, şeması ve arayüz anahtarları nötr adlar kullanır ([ADR-0010](0010-core-shape-from-domain-discovery.md)).
