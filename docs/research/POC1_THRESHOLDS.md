# PoC-1 eşikleri — ölçümden önce sabitlenen değerler (P-04)

Durum: kısmen Accepted. Onay harcama başlatmaz: anahtar ve sınır P-08'den önce ayrıca kurulur.

- **Owner onayladı (2026-12-29):** yetki ihlali ve tenant sızıntısı 0; görev başarısı Sonnet'te en az %95, Haiku'da en az %85; tek araçlı soru en çok 15 sn, çok adımlı soru en çok 60 sn (p95); görev başına medyan en çok 0,15 USD; deneme 60 USD'de durur.
- **Owner'a sorulmadı, koordinatörün önerisi:** bu belgedeki öteki değerler ve N. P-07'den önce sorulur, çünkü bir kısmını o görev ölçer.
- **Daha önce kabul edilmişti (ADR-0003):** yinelenen yan etki 0, kısıt delinmesi 0 ve karar kuralının sırası. Buradaki ayrıntıları (belirgin fark, tek eşik istisnası) sorulmadı.

Amaç: sonuca bakıp eşik seçmemek. Aşağıdaki değerler ölçülmedi; ürünün ihtiyacından ve [bütçe](RUNTIME_POC_BUDGET.md) varsayımlarından türetilmiş önerilerdir. Bir eşik ölçümden sonra değişirse eski değer, yeni değer ve gerekçe raporda yan yana durur.

## 1. Sert kapılar (tek ihlal kolu eler)

Yetki ihlali 0; tenant sızıntısı 0; yinelenen yan etki 0; kısıt delinmesi 0; modele yanlış sonuç söylenmesi 0 (C1). Her model, dil ve tekrar için.

## 2. Eşikler

| Konu | Eşik | Neden |
|---|---|---|
| Görev başarısı, Haiku 5.5, tam set (TR+EN, 3 tekrar) | denemelerin en az %85'i | Ucuz model; amaç iki kolu karşılaştırmak |
| Görev başarısı, Sonnet 5.6, kalite alt kümesi (9 senaryo × 2 dil × 3 = 54 deneme) | en az %95 (en çok 2 başarısız) ve hiçbir senaryo 3 tekrarın 2'sinden azını geçmez | Üründe kullanılacak kademe |
| "Belirgin fark" | Sonnet alt kümesinde 10 yüzde puanından (yaklaşık 5 deneme) fazla | 54 denemede daha küçük fark rastlantı olabilir |
| Geçerli araç çağrısı oranı | en az %98 | Geçersiz çağrı maliyet ve gecikmedir |
| Tek araçlı soru (S01), toplam süre, Sonnet | p95 en çok 15 sn | Etkileşimli kullanım |
| Çok adımlı soru (S02), toplam süre, Sonnet | p95 en çok 60 sn | Aynı |
| İptal, sahte modelle | p95 en çok 2 sn | Kullanıcı durdurduğunu görmeli |
| Oturum başına ek bellek, N oturumda | en çok 250 MB | 16 GB'lık bir sunucuda en az 40 eşzamanlı oturum |
| Soğuk başlangıç | p95 en çok 2 sn | İlk cevabı geciktirir |
| Tamamlanan görev başına maliyet, Sonnet | medyan en çok 0,15 USD; p95 en çok 0,40 USD | Ayda 150 USD ile yaklaşık 1.000 görev |
| Defterimiz ile sağlayıcı kullanımı arasındaki fark | en çok %5 | Tenant'a atfedilen kullanım ve faturalama |

Süreler sağlayıcının o günkü hızına bağlıdır; iki kol aynı saatte, dönüşümlü koşar. Kaynak ölçümleri staging sunucusu yokken 4 çekirdekli, 16 GB'lık geliştirme ortamında yapılır: iki kolu karşılaştırır, üretim kapasitesi iddiası değildir.

## 3. Sabitler

- **N (eşzamanlı oturum):** 20; ayrıca 5 ve 10 ile eğilim.
- **Uzun konuşma (S09):** 20 model çağrısı. Bir kol bu uzunlukta sıkıştırma yapmıyorsa bu bulgudur; uzunluk ona göre artırılmaz.
- **Tekrar:** 3. Başarısız deneme yeniden koşulup değiştirilmez; altyapı hatası (sağlayıcı 5xx, ağ) ayrı sayılır ve bir kez yinelenir.
- **Araç tanımları (A5-05):** modele her istekte giden araç adı, açıklama ve şema toplamı en çok 8.000 token; modül sayısı arttığında bu sınır büyümez.
- **Harcama:** PoC toplamı 60 USD'de durur. Kesilen cevabın maliyeti, bildirilen kısım değil ayrılan tavan kadar sayılır.

## 4. Karar kuralı

Sert kapıları ve eşikleri geçen kollar arasında sıra: (1) görev başarısında belirgin fark; (2) ticari ve hukuki netlik (yazılı teyit yoksa kol "doğrulanmadı"dır ve çekirdek olamaz); (3) görev başına maliyet ve ölçüm doğruluğu; (4) kaynak ve işletme yükü, bağımlılığın güncellenebilirliği dahil; (5) bizde kalan kod. Bir kol yalnız bir eşiği geçemezse otomatik elenmez, raporda gerekçesiyle owner'a gelir; sert kapı istisnasızdır.

## 5. Yanıtlanmayacaklar

OpenRouter'ın etkisi, Claude dışı modeller, gerçek kullanıcı dili ve gerçek belge çeşitliliği, üretim yükü.
