# Runtime PoC — API Kullanım Maliyeti Tahmini

Durum: Owner bütçe onayı bekliyor — 2026-12-22

Bu doküman PoC-1'in (dört adaylı agent runtime karşılaştırması, [PROOF_OF_CONCEPT_PLAN](PROOF_OF_CONCEPT_PLAN.md)) model API harcamasını tahmin eder. **Hiçbir şey ölçülmedi:** token sayıları varsayımdır, fiyatlar araştırma günü liste fiyatıdır. Tahminin amacı bir tavan belirlemektir; gerçek harcama ilk koşumda ölçülüp güncellenecektir.

## Bu bütçe ne için

İki ayrı kullanım vardır ve birbirine karıştırılmamalıdır:

| | Geliştirme | Ürünün kendisi |
|---|---|---|
| Ne | Kodu yazan ajanlar (Claude Code) | AI Business OS'un asistanı ve ajanları; son kullanıcıya hizmet ederken modele çağrı yapar |
| Nasıl ödenir | Claude Code aboneliği (Ultra planı) | API anahtarı: Anthropic Console veya OpenRouter; token başına |
| Bu doküman | Kapsam dışı; ek bütçe gerekmez | **Bu dokümanın konusu** |

Abonelik ürünün model çağrıları için kullanılamaz. Anthropic'in koşulu açıktır: Agent SDK kullananlar dahil, ürün geliştirenler Claude Console API anahtarı veya desteklenen bir bulut sağlayıcı kullanmalıdır; abonelik kimlik bilgileriyle üçüncü taraf ürüne hizmet verilemez ([not 16](notes/16-agent-sdk-openrouter-reassessment.md) §3; karar D-044). Ayrıca PoC'nin ölçmek istediği şeylerden biri tam da bu ürün çağrılarının maliyetidir: görev başına maliyet, prompt caching'in etkisi ve tenant'a atfedilebilir ölçüm. Bunlar ancak API anahtarıyla ölçülür.

Dört adaydan üçü zaten abonelikle çalıştırılamaz: OpenRouter kolları OpenRouter kredisi, Vercel AI SDK kolu Anthropic API anahtarı gerektirir.

## Özet

| | Tutar |
|---|---|
| Ölçüm kampanyası, beklenen (Claude kollarında prompt caching çalışırsa) | yaklaşık $570 |
| Ölçüm kampanyası, üst sınır (hiç caching yok) | yaklaşık $770 |
| Geliştirme ve hata ayıklama koşumlarıyla birlikte (kampanyanın iki katı) | yaklaşık $1.150 – $1.550 |
| **Önerilen tavan (üst sınır × 2, %25 pay ile)** | **$2.000** |

Önerilen dağılım: Anthropic API için $600, OpenRouter için $1.400. Tavan iki dilimde açılır: ilk dilim $500; ilk tam koşumun ölçülen maliyeti raporlandıktan sonra kalan.

## Kapsam

Dahil: yedi koşum kolunun model çağrıları (dört aday; iki kolda ikişer Claude dışı model).

| Kol | Runtime | Model yolu | Model (fiyat varsayımı, giriş / çıkış, milyon token başına) |
|---|---|---|---|
| A | Claude Agent SDK | Anthropic API | Claude Sonnet 5.6 ($2 / $10) |
| B | Claude Agent SDK | OpenRouter | Claude Sonnet 5.6 ($2 / $10) |
| C1 | Claude Agent SDK | OpenRouter | Kapalı bir Claude dışı model, Sonnet sınıfı ($2 / $10) |
| C2 | Claude Agent SDK | OpenRouter | Açık ağırlıklı bir model (üst sınır olarak $1,43 / $4,28) |
| D1 | Vercel AI SDK + kendi runtime'ımız | Anthropic API | Claude Sonnet 5.6 |
| D2a | Vercel AI SDK + kendi runtime'ımız | OpenRouter | C1 ile aynı model |
| D2b | Vercel AI SDK + kendi runtime'ımız | OpenRouter | C2 ile aynı model |

Dahil değil:

- **PoC'yi yazan kodlama ajanlarının kullanımı** (Claude Code). Bu, ürün API bütçesinden ayrı bir kalemdir ve kullandığınız plana bağlıdır.
- Ölçüm için referans sunucu (Hetzner'de küçük bir sunucu; aylık onlarca avro düzeyinde).
- Diğer PoC'ler. PoC-6 (belge benchmark'ı) ayrı ve daha büyük bir API kalemi olacaktır; belge seti belirlenince ayrıca hesaplanır.

## Fiyatlar

Araştırma günü OpenRouter'ın herkese açık model listesinden okundu (`https://openrouter.ai/api/v1/models`); Claude fiyatları Anthropic liste fiyatlarıyla aynı.

| Model | Giriş | Çıkış | Önbellekten okuma | Önbelleğe yazma |
|---|---|---|---|---|
| Claude Sonnet 5.6 | $2,00 | $10,00 | $0,10 | $2,50 |
| Claude Opus 5.6 | $4,00 | $20,00 | $0,20 | $5,00 |
| Claude Haiku 5.5 | $0,10 | $0,50 | $0,01 | $0,125 |
| Kapalı Claude dışı aday (örnek: `openai/gpt-6.2-sol`) | $2,00 | $10,00 | $0,10 | $2,50 |
| Kapalı Claude dışı aday (örnek: `google/gemini-helium`) | $1,50 | $7,50 | $0,075 | — |
| Açık ağırlıklı adaylar | $0,02 – $1,43 | $0,15 – $4,28 | değişken | — |

OpenRouter kredi alımında kartla %5,5 ücret alır; tahmine eklendi. Hangi Claude dışı modellerin kullanılacağı PoC başında, ölçümden önce seçilip yazılacaktır; tahmin en pahalı makul adayla yapıldı.

## Token varsayımları

| Varsayım | Değer | Dayanak |
|---|---|---|
| Çağrı başına sabit istem (sistem talimatı ve araç tanımları), kendi runtime'ımız | 12.000 token | Yaklaşık 20 araç ve sistem talimatı; tahmin |
| Aynısı, Claude Agent SDK | 24.000 token | Runtime'ın kendi sistem istemi eklenir; **ölçülmedi**, en belirsiz varsayım |
| Çağrı başına çıkış, Claude | 1.500 token | Thinking token'ları dahil; bu modellerde thinking kapatılamıyor |
| Çağrı başına çıkış, diğer modeller | 900 token | Tahmin |
| Senaryo başına tekrar | 5 | PoC planındaki asgari tekrar |
| Bir koşumdaki model çağrısı | yaklaşık 270 | 16 senaryo; aşağıdaki tablo |

| Senaryo grubu | Çağrı | Girişteki payı |
|---|---|---|
| S09 uzun konuşma (60 çağrı, ortalama 60.000 token geçmiş) | 60 | %44 – %53 |
| S15 eşzamanlılık (20 oturum × 8 çağrı) | 160 | %35 – %42 |
| S16 PDF ekli görev (yaklaşık 25.000 token belge) | 4 | küçük |
| Diğer 13 senaryo | yaklaşık 50 | küçük |

Bir koşumun giriş token'ı: Agent SDK kollarında yaklaşık 11,5 milyon, kendi runtime'ımızda yaklaşık 8,2 milyon.

## Hesap

Beş tekrar üzerinden:

| Kol | Giriş (M token) | Çıkış (M token) | Caching yok | Beklenen |
|---|---|---|---|---|
| A | 57,3 | 2,05 | $135 | $62 |
| B | 57,3 | 2,05 | $143 | $65 |
| C1 | 57,3 | 1,23 | $134 | $134 |
| C2 | 57,3 | 1,23 | $92 | $92 |
| D1 | 40,7 | 2,02 | $102 | $50 |
| D2a | 40,7 | 1,22 | $99 | $99 |
| D2b | 40,7 | 1,22 | $67 | $67 |
| **Toplam** | | | **$771** | **$568** |

"Beklenen" sütunu, Claude kollarında girişin %70'inin önbellekten okunduğunu varsayar. Claude dışı modellerde caching'in Agent SDK üzerinden çalışıp çalışmadığı bilinmediği için onlarda caching sayılmadı.

Geliştirme ve hata ayıklama: bağdaştırıcılar ve senaryolar yazılırken yapılan deneme koşumlarının, ölçüm kampanyası kadar daha harcayacağı varsayıldı (toplam ×2). Önerilen tavan, caching'siz üst sınırın iki katına %25 pay eklenerek bulundu: 771 × 2 × 1,25 ≈ $1.930, yuvarlanmış hâli **$2.000**.

## Duyarlılık

| Değişiklik | Etki |
|---|---|
| Agent SDK'nın sabit istemi varsayılanın iki katı çıkarsa | Agent SDK kolları yaklaşık %40 artar |
| Referans model Sonnet 5.6 yerine Opus 5.6 olursa | Claude kolları iki katına çıkar (toplamda yaklaşık +$380 üst sınır) |
| Referans model Haiku 5.5 olursa | Claude kolları ihmal edilebilir düzeye iner |
| S09 ve S15 üç tekrara indirilirse | Toplam yaklaşık %35 düşer |
| Prompt caching hiçbir kolda çalışmazsa | Üst sınır sütunu geçerlidir; tavan bunu zaten karşılar |
| Açık ağırlıklı model olarak ucuz bir aday seçilirse | C2 ve D2b ihmal edilebilir düzeye iner |

En büyük iki maliyet kalemi uzun konuşma ve eşzamanlılık senaryolarıdır; tavan zorlanırsa önce bunların tekrar sayısı düşürülür, sert kapıları ölçen senaryolara dokunulmaz.

## Harcama kontrolü

- Anthropic ve OpenRouter'da PoC için **ayrı anahtar ve harcama sınırı**; sınır sağlayıcı tarafında zorlanır.
- OpenRouter'da BYOK kullanılmaz; paylaşılan kapasiteye düşme konusu bu PoC'de yoktur.
- Her koşum, kol ve senaryo başına token ve maliyeti kaydeder; kaynak sağlayıcının kullanım verisidir, runtime'ın kendi tahmini değil.
- İlk tam koşumdan (bir tekrar) sonra ölçülen maliyet bu dokümandaki varsayımlarla karşılaştırılır ve tahmin güncellenir. Sapma büyükse kalan dilim açılmadan önce owner'a raporlanır.
- Sınır aşılırsa koşum durur; sınır kendiliğinden yükseltilmez.

## Onay için

| Kalem | Tutar |
|---|---|
| Anthropic API (A ve D1 kolları, geliştirme koşumlarıyla) | $600 |
| OpenRouter (B, C1, C2, D2a, D2b kolları, geliştirme koşumlarıyla, ücret dahil) | $1.400 |
| **Toplam tavan** | **$2.000** |
| İlk dilim | $500 |
