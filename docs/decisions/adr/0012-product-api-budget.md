# ADR-0012 — Ürün API bütçesi: yatırıma kadar ayda en fazla $150

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-111, O-12, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [RUNTIME_POC_BUDGET](../../research/RUNTIME_POC_BUDGET.md), [PROOF_OF_CONCEPT_PLAN](../../research/PROOF_OF_CONCEPT_PLAN.md)

## Bağlam

İlk öneri runtime PoC'si için $2.000'lık bir tavandı; pahalı modelle, beş tekrarla ve gerçek model gerektirmeyen testleri de gerçek modelle koşacak biçimde tasarlanmıştı. Owner yatırım olmadan bu bütçeyi ayıramayacağını belirtti. Claude aboneliği her ay bir API bakiyesi veriyor. Token sayıları varsayımdır; hiçbir şey ölçülmedi.

## Karar

- Proje yatırım alana kadar ürünün model API harcaması ayda en fazla **$150**'dır; aboneliğin aylık API bakiyesinden karşılanır.
- **Kademeli model kuralı:** modelin zekâsını ölçmeyen test sahte modelle; tam setler Haiku ile; Sonnet yalnız küçük doğrulama alt kümelerinde.
- Runtime PoC'si küçültüldü: yalnız A ve D1 kolları; beklenen yaklaşık $20, sınır **$60**, ayrı Anthropic workspace'i, ayrı API anahtarı ve sağlayıcı tarafında harcama sınırıyla (D-112). Bakiye ve sınır koşumdan önce doğrulanır. Sınır dolarsa koşum durur, kendiliğinden yükseltilmez.
- OpenRouter kolları ertelendi; aboneliğin dışında ödeme yapılmaz.
- Ölçüm koşumları abonelik girişiyle değil API anahtarıyla yapılır.
- Bu sınır geliştirmede kullanılan Claude Code aboneliğinden ayrıdır.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| $2.000 PoC tavanı | Bu aşama için fazla |
| Yatırıma kadar PoC'yi ertelemek | Küçültülmüş PoC bütçeye sığıyor |
| Yalnız abonelikle test | Maliyet rakamı üretmez; adayların çoğu abonelikle çalışmaz; koşul belirsiz |

## Sonuçlar

- Ölçüm güveni bir miktar düşer; Sonnet'te uzun konuşma davranışı ölçülmez.
- Sağlayıcı bağımsızlığı ve OpenRouter doğrulanmadan kalır ([ADR-0007](0007-model-provider-path.md)).
- Yeniden bakılacak: yatırım alındığında; ertelenen kollar (yaklaşık $19) bütçe elverdiğinde koşulur.
- Açık: hukuk danışmanlığı bütçesi ve PoC-6 belge kaynağı bu kararın kapsamında değildir.

## Uygulama notları

- CI'daki AI testleri kayıtlı yanıtlarla koşar; canlı model yalnız AI yüzeyi değiştiğinde ve küçük bir sette.
- Eval altyapısı koşum ve ay başına harcama sayacı taşır; sınıra yaklaşınca canlı koşumlar durur.
- PoC-6 küçük bir pilot setle başlar.
- Aylık harcama her artım sonunda raporlanır.
