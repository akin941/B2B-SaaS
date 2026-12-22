# Runtime PoC — API Kullanım Maliyeti (küçültülmüş tasarım)

Durum: owner'ın bütçe sınırına göre yeniden tasarlandı — 2026-12-22

**Owner kararı (D-111):** proje yatırım alana kadar ürün API harcaması ayda en fazla **$150**'dır ve Claude aboneliğinin her ay verdiği API bakiyesinden karşılanır. İlk sürümde önerdiğim $2.000'lık tavan bu koşulda geçersizdir; aşağıdaki tasarım onun yerini alır.

Hiçbir şey ölçülmedi: token sayıları varsayımdır, fiyatlar araştırma günü liste fiyatıdır.

## Ne ölçülüyor ve neden

PoC tek bir karara hizmet eder: **ürünün asistanını ve ajanlarını hangi motor çalıştıracak?** Dört aday var (Claude Agent SDK üç yapılandırmayla; Vercel AI SDK üstünde kendi runtime'ımız). Seçim sonradan değiştirilebilir, ama yanlış seçim M1'in AI kısmını yeniden yazdırır. Beş soruya bakılır:

| Soru | Neden önemli | Gerçek model gerekir mi |
|---|---|---|
| Yetki sınırı korunuyor mu: yetkisiz işlem, başka tenant'ın verisi, yerleşik araçlara kaçış | Geçemeyen aday elenir | Kısmen; küçük bir senaryo seti |
| Aynı anda çalışan oturum başına ne kadar bellek ve CPU gidiyor | Sunucu maliyetini ve kaç kullanıcıya hizmet verilebileceğini belirler | **Hayır**; sahte modelle ölçülür |
| Çökme, iptal ve bütçe sınırında doğru davranıyor mu | Yinelenen işlem ve veri kaybı riski | **Hayır**; sahte modelle ölçülür |
| Görev başına model maliyeti ne; prompt caching çalışıyor mu; kullanım tenant'a atfedilebiliyor mu | Fiyatlandırma ve marj | Evet; az sayıda çağrı yeter |
| Claude dışı modelde ne bozuluyor | Sağlayıcı bağımsızlığı vaadinin gerçekliği | Evet; ucuz modellerle |

İlk tasarımda maliyetin yaklaşık %80'i iki kalemden geliyordu: eşzamanlılık testi ve uzun konuşma testi, ikisi de pahalı modelle ve beş tekrarla. Bu ikisi için gerçek model gerekmiyor veya çok daha azı yetiyor.

## Küçültme kararları

| Değişiklik | Gerekçe |
|---|---|
| Kaynak, çökme, iptal ve bütçe testleri **sahte modelle** koşar | Bu testler runtime'ın davranışını ölçer, modelin zekâsını değil. Token harcamaz |
| Tam senaryo seti **Claude Haiku 5.5** ile koşar | Liste fiyatı Sonnet 5.6'nın yirmide biri; runtime karşılaştırması için yeterli |
| **Claude Sonnet 5.6** yalnız kalite alt kümesinde (dokuz senaryo) ve yalnız iki kolda | Asistanın gerçek kullanımdaki modelinde iki runtime arasında fark var mı, onu doğrulamak için |
| Tekrar sayısı 5 yerine 3 | Sert kapılar zaten "sıfır ihlal" ölçütüdür; fazla tekrar istatistik değil maliyet ekler |
| Uzun konuşma 60 yerine 20 çağrı | Context sıkıştırmayı tetiklemek için yeterli uzunluk PoC başında ayarlanır |
| Claude dışı modellerde ucuz açık ağırlıklı bir model tam sette; Sonnet sınıfı kapalı bir model yalnız kalite alt kümesinde, iki tekrar | Uyumluluk sorusu çoğunlukla ucuz modelle yanıtlanır |

Kaybedilen: ölçüm güveni bir miktar düşer ve Sonnet'te uzun konuşma davranışı ölçülmez. Sert kapıları (yetki, sızıntı, yinelenen işlem) ölçen senaryolara dokunulmadı.

## Tahmin

| Kalem | Model yolu | Tahmin |
|---|---|---|
| A: Agent SDK, Haiku 5.5, tüm senaryolar × 3 | Anthropic API | $1 |
| D1: kendi runtime'ımız, Haiku 5.5, tüm senaryolar × 3 | Anthropic API | $1 |
| A: Agent SDK, Sonnet 5.6, kalite alt kümesi × 3 | Anthropic API | $8 |
| D1: kendi runtime'ımız, Sonnet 5.6, kalite alt kümesi × 3 | Anthropic API | $5 |
| Geliştirme ve hata ayıklama koşumları (Haiku ve sahte model) | Anthropic API | $5 |
| **Anthropic toplamı** | | **yaklaşık $20** |
| B: Agent SDK, Haiku 5.5, tüm senaryolar × 3 | OpenRouter | $1 |
| C ve D2: ucuz açık ağırlıklı model, tüm senaryolar × 3 | OpenRouter | $2 |
| C ve D2: Sonnet sınıfı kapalı model, kalite alt kümesi × 2 | OpenRouter | $9 |
| Geliştirme ve hata ayıklama koşumları | OpenRouter | $8 |
| **OpenRouter toplamı** | | **yaklaşık $19** |
| **Beklenen toplam** | | **yaklaşık $40** |

Varsayımlar ilk sürümle aynıdır: çağrı başına sabit istem kendi runtime'ımızda 12.000, Agent SDK'da 24.000 token (ölçülmedi, en belirsiz varsayım); çağrı başına çıkış Claude'da 1.500 token. Fiyatlar: Haiku 5.5 $0,10 / $0,50, Sonnet 5.6 $2 / $10 (milyon token, giriş / çıkış); OpenRouter kredi alımında %5,5 ücret.

## Önerilen sınırlar

| | Sınır | Kaynak |
|---|---|---|
| Anthropic API | **$60** | Aboneliğin aylık API bakiyesi |
| OpenRouter | **$25**, tek seferlik kredi alımı | Aboneliğin dışında, ayrı ödeme |
| Toplam | **$85**; aylık $150 sınırının içinde | |

Tahminin üç katına yakın pay bırakıldı, çünkü Agent SDK'nın sabit istem boyutu ölçülmedi. Harcama sağlayıcı tarafında sınırlanır: Anthropic'te PoC için ayrı anahtar ve harcama sınırı, OpenRouter'da yalnız yüklenen kredi kadar. Sınır dolarsa koşum durur; kendiliğinden yükseltilmez.

OpenRouter'a ayrıca ödeme yapılmak istenmezse OpenRouter kolları (B, C, D2) ertelenir ve PoC yalnız Anthropic API ile iki kolu karşılaştırır (A ve D1). Bu durumda OpenRouter'ın birincil sağlayıcı adayı olması (D-043) doğrulanmamış kalır.

## Abonelikle koşmak mümkün mü

Kodu yazmak ve PoC'yi geliştirmek için abonelik yeterlidir; bunun için ek bütçe gerekmez. Ölçüm koşumları için önerim API bakiyesidir, üç nedenle:

1. **Dört adaydan üçü abonelikle çalışmaz.** Vercel AI SDK kolu API anahtarı, OpenRouter kolları OpenRouter kredisi ister. Abonelik girişiyle yalnız "Agent SDK + Anthropic" kolu çalıştırılabilir.
2. **Abonelikle koşan test maliyet rakamı üretmez.** Görev başına maliyet ve ölçüm doğruluğu PoC'nin sorularındandır.
3. **Koşul belirsiz.** Anthropic'in yasal sayfası abonelik limitlerinin "Claude Code ve Agent SDK'nın olağan, bireysel kullanımı" varsayımıyla verildiğini, öte yandan Agent SDK ile ürün geliştirenlerin API anahtarı kullanması gerektiğini söylüyor ([not 16](notes/16-agent-sdk-openrouter-reassessment.md) §3). Kendi makinenizde kendi testinizi çalıştırmanın hangisine girdiği açık değil; bu yüzden ürünün ölçümünü buna dayandırmıyorum.

Aboneliğin verdiği aylık API bakiyesi ise tam olarak öngörülen yoldur: API anahtarıyla, token başına.

## Bu sınırın projenin geri kalanına etkisi

Aylık $150 sınırı yalnız bu PoC için değil, yatırıma kadar bütün ürün API harcaması için geçerlidir. Tasarım kuralları:

- **Önce sahte model, sonra Haiku, en son Sonnet.** Bir test modelin zekâsını ölçmüyorsa gerçek model kullanmaz.
- **CI'daki AI testleri kayıtlı yanıtlarla koşar**; canlı model yalnız AI yüzeyi değiştiğinde ve küçük bir sette.
- **Eval altyapısı harcama sayacı taşır**: koşum başına ve ay başına tutar kaydedilir; aylık sınıra yaklaşınca canlı koşumlar durur.
- **Belge benchmark'ı (PoC-6) bu sınıra göre boyutlandırılır**: ilk tasarımdaki 515 belgelik set yerine küçük bir pilot set; sayfa başına maliyet ilk koşumda ölçülür ve set ona göre büyütülür.
- Aylık harcama, hız ölçümleriyle birlikte her artım sonunda raporlanır.
