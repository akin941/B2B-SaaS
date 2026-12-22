# 16 — Claude Agent SDK × OpenRouter: yeniden değerlendirme

Tarih: 2026-12-22. Owner geri bildirimi üzerine yazıldı. Bu not, [01](01-claude-agent-sdk-and-terms.md) ve [02](02-agent-frameworks-and-model-gateway.md) numaralı notlardaki iki tespiti düzeltir ve ayrıştırır. Buradaki alıntıların tamamı aşağıdaki sayfalardan bugün doğrudan okunmuştur. Hukuki yorumlar hukuki görüş değildir.

## Kaynaklar

| Kod | Kaynak |
|---|---|
| S1 | OpenRouter — Anthropic Agent SDK rehberi: https://openrouter.ai/docs/guides/community/anthropic-agent-sdk |
| S2 | OpenRouter — Claude Code entegrasyonu: https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration |
| S3 | OpenRouter — Terms of Service (Last Updated: August 31, 2026): https://openrouter.ai/terms |
| S4 | OpenRouter — BYOK: https://openrouter.ai/docs/guides/overview/auth/byok |
| S5 | OpenRouter — Zero Data Retention: https://openrouter.ai/docs/guides/features/zdr |
| S6 | OpenRouter — FAQ (ücretler, AB veri yerleşimi): https://openrouter.ai/docs/faq |
| S7 | OpenRouter — Workspaces ve Management API Keys: https://openrouter.ai/docs/guides/features/workspaces , https://openrouter.ai/docs/guides/overview/auth/management-api-keys |
| S8 | Anthropic — Other LLM gateways ve Gateway overview: https://code.claude.com/docs/en/llm-gateway , https://code.claude.com/docs/en/gateways |
| S9 | Anthropic — Legal and compliance: https://code.claude.com/docs/en/legal-and-compliance |
| S10 | Anthropic — Agent SDK overview: https://code.claude.com/docs/en/agent-sdk/overview |
| S11 | npm — `@openrouter/agent` 1.3.2, Apache-2.0: https://registry.npmjs.org/@openrouter/agent/latest |

## 1. Önceki tespitte ne eksikti

İlk turda iki ifade kullandım; ikisi de olması gerekenden kabaydı:

1. **"Agent SDK Claude dışı modelleri desteklemiyor."** Not 01, Anthropic'in "doesn't support routing Claude Code to non-Claude models through any gateway" cümlesini doğru aktarmış, ancak bunu "Not supported" diye tek satıra indirmişti. Bu cümle **resmî destek** hakkındadır, **teknik imkân** hakkında değil. Ayrıca not, OpenRouter'ın kendi entegrasyon rehberini (S1) hiç bulmamış, "OpenRouter özelinde resmî beyan bulunamadı" demişti.
2. **"OpenRouter yeniden satışı yasaklıyor; platform anahtarı modeli üstüne kurulmadan yazılı teyit gerekir."** Not 02, §5.1'in müşterilere sunumu öngördüğünü yazmıştı; ancak yorum kısmı ve karar matrisindeki özet bunu fazla sıkı okudu. §5.1 ürününe gömmeyi açıkça öngörüyor; yasak olan başka bir şey.

## 2. Beş ayrı eksen

Aşağıdaki tablo üç Agent SDK yapılandırmasını ve karşılaştırma adayını beş eksende ayırır.

| Eksen | Agent SDK + Anthropic API | Agent SDK + OpenRouter + Claude | Agent SDK + OpenRouter + Claude dışı model | Vercel AI SDK + kendi runtime'ımız |
|---|---|---|---|---|
| **Runtime bağımlılığı** | Claude Code binary'si (Anthropic, kapalı lisans). "Since the Agent SDK uses Claude Code as its runtime" (S1) | Aynı | Aynı | Apache-2.0 kütüphane; döngü bizim süreç içinde |
| **Model bağımlılığı** | Claude | Claude (OpenRouter üzerinden; Anthropic, Bedrock, Vertex uç noktalarına yönlenebilir) | Yok: `ANTHROPIC_DEFAULT_*_MODEL` ve `CLAUDE_CODE_SUBAGENT_MODEL` ile OpenRouter'daki başka modellere yönlenir (S1, S2) | Yok |
| **Resmî destek — Anthropic** | Tam | Gateway kullanımı belgeli bir yol: "Any gateway that exposes a supported API format works." Ancak: "Anthropic doesn't endorse, maintain, or audit third-party gateway products" (S8) | **Desteklenmiyor:** "doesn't support routing Claude Code to non-Claude models through any gateway" (S8) | Uygulanmaz |
| **Resmî destek — OpenRouter** | Uygulanmaz | Belgeli; "only guaranteed to work with the Anthropic first-party provider" (S2) | Mümkün ama garantisiz: "Claude Code is optimized for Anthropic models and may not work correctly with other providers" (S2) | OpenRouter, AI SDK için sağlayıcı paketi sunuyor (not 02) |
| **Teknik uyumluluk** | Referans davranış | Ölçülmedi. OpenRouter "Anthropic Skin behaves exactly like the Anthropic API" ve thinking ile native tool use'u geçirdiğini söylüyor (S2); Anthropic ise gateway'in her sürümde yeni yetenekleri iletmesi gerektiğini, iletmezse ilgili özelliğin bozulacağını belirtiyor (S8) | Ölçülmedi. Bilinen sürtünme noktaları: context penceresi varsayımı (`[1m]` eki yoksa 200k), fast mode, model tablosu uyarıları (S2). Araç çağırma, thinking, compaction ve subagent davranışı model başına test edilmeli | Sağlayıcı yeteneklerinin soyutlamadan sızması (not 02) |
| **Ticari koşullar** | Anthropic Commercial Terms; ürünlerde API anahtarı veya desteklenen bulut sağlayıcı (S9, S10) | Anthropic'in binary koşulları **ve** OpenRouter koşulları **ve** modelin Model Terms'ü birlikte | Anthropic'in binary koşulları (Claude kullanımı olmasa da runtime onun) **ve** OpenRouter koşulları **ve** ilgili modelin koşulları | OpenRouter veya doğrudan sağlayıcı koşulları |

### Bu ayrımın sonucu

- **Model kilidi teknik değil, destek ve garanti meselesidir.** Agent SDK ile Claude dışı model çalıştırmak mümkündür; ama ne Anthropic destekler ne OpenRouter garanti eder. Bir ürünün çekirdeğini, satıcısının açıkça desteklemediği bir yapılandırmaya dayandırmak teknik değil **operasyonel** bir risktir: her Claude Code sürümü yeni yetenek ekler ve uyumluluk bozulabilir.
- **Runtime bağımlılığı üç Agent SDK yapılandırmasında da aynıdır.** OpenRouter model seçimini serbestleştirir, runtime'ı değil.
- Bu yüzden "Agent SDK sağlayıcıya kilitler" argümanı zayıflar; Agent SDK'yı çekirdek yapmama gerekçeleri artık şunlardır: oturum başına süreç ve kaynak maliyeti, durumun yerel diskte tutulması, satıcı desteğinin kapsamı ve aşağıdaki ticari madde. Bunların hiçbiri ölçülmedi; karar PoC'ye bırakılmalıdır.

## 3. Anthropic koşulları: Agent SDK ile ürün geliştirme

S9'da iki ayrı bölüm var ve birbirine karıştırılmamalı:

**(a) Geliştiriciler için kimlik doğrulama.** "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider." Aynı bölüm claude.ai girişinin ürünlere gömülmesini ve abonelik kimlik bilgileriyle yönlendirmeyi yasaklıyor. S10 da aynısını söylüyor: "Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."

**(b) "Can customers offer Claude Code in their products?"** Bu bölüm "preinstalling or running Claude Code in your products or services (e.g. in hosted sandboxes or other agent infrastructure)" durumunu düzenliyor ve iki koşul koyuyor: binary değiştirilmeyecek; ve "Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf. Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential."

Yorum:

- (a), Agent SDK ile ürün geliştirmenin **öngörülen yolunun kendi API anahtarımız** olduğunu gösteriyor.
- (b) ise Claude Code'un **kendisini** son kullanıcılara sunan platformlara (barındırılan sandbox'lar) yönelik görünüyor; fakat "other agent infrastructure" ifadesi ve Agent SDK'nın aynı binary'yi çalıştırması, SaaS içinde Agent SDK kullanan bir ürünün (b)'ye girip girmediğini belirsiz bırakıyor. (a) ile (b) birlikte okunduğunda en makul yorum: kendi API anahtarımızla, kendi markamız altında, Claude Code'u son kullanıcıya sunmadan Agent SDK kullanmak (a) kapsamındadır. Bu benim okumamdır; **yazılı teyit gerekir.**
- "supported cloud provider" listesi Bedrock, Google Cloud ve Foundry'dir; OpenRouter bu listede değildir. Gateway belgeleri (S8) kurum içi geliştirici makineleri bağlamında yazılmıştır. Agent SDK'yı ticari bir üründe OpenRouter üzerinden çalıştırmak Anthropic belgelerinde ne yasaklanmış ne de öngörülmüştür: **belirsiz.**

## 4. OpenRouter koşulları: yeniden satış ile ürüne gömme

**§5.1 (S3):** "You acknowledge that the Service enables you, your Authorized Users, and your customers (to the extent you incorporate the Service into your own products and services) access to Models provided by Model Providers. By accessing or using any Model through the Service, you agree, and will ensure that your Authorized Users and customers agree, to comply with the applicable terms for each Model ('Model Terms')."

**§5.2:** müşterilerimizin ve yetkili kullanıcılarımızın Hizmet'i ve modelleri sözleşmeye ve Model Terms'e uygun kullanmasını sağlamak bizim yükümlülüğümüz; ihlallerinden biz sorumluyuz.

**§5.5:** bir ihlal şüphesinde OpenRouter bizim veya müşterilerimizin model erişimini askıya alabilir; model sağlayıcısı da bunu talep edebilir.

**§7 (Prohibited Conduct):** "access the Site or Service for purposes of reselling API access to Models or otherwise developing a competing service".

### İki durum ayrı

| Durum | Değerlendirme | Dayanak |
|---|---|---|
| **Kendi SaaS ürünümüze AI özellikleri gömmek** (asistan, ajanlar, belge okuma); müşteri ürünümüzü kullanır, model API'sine doğrudan erişmez | **Öngörülen kullanım.** §5.1 müşterilerimizi ve "own products and services" ifadesini açıkça içeriyor | S3 §5.1 |
| Bu özellikleri plan içinde veya kullanım bazlı faturalamak (ör. AI kredisi, görev başına ücret) | Ürün özelliğinin fiyatlandırılmasıdır; model API erişimi satılmadığı sürece §7'ye girmediğini düşünüyorum. Metin bu durumu ayrıca düzenlemiyor | S3 §5.1, §7 — yorum |
| Müşterilere **ham model API erişimi** satmak: OpenRouter anahtarı veya ona birebir vekâlet eden bir uç nokta vermek, token veya kredi satmak | **Yasak.** §7'nin hedeflediği durum budur | S3 §7 |
| Rakip bir yönlendirme/aggregator hizmeti geliştirmek | **Yasak** | S3 §7 |
| Müşterinin **kendi OpenRouter hesabını/anahtarını** ürünümüze bağlaması | Müşteri kendi sözleşmesiyle kullanır; yeniden satış yoktur | S3 genel yapı; S7 (OAuth, anahtar yönetimi) |

Önceki özetimdeki "platform anahtarı modeli için yazılı teyit şart" ifadesi bu yüzden fazla temkinliydi: ürüne gömme için §5.1 yeterince açıktır. Yazılı teyit yalnız gri alan için anlamlıdır: AI kullanımını müşteriye **kalem kalem, sağlayıcı fiyatına yakın bir birimle** yansıtan bir fiyatlandırma modeli seçilirse.

### §5.1'in getirdiği yükümlülükler

1. **Model Terms akışı.** Kullandığımız her modelin koşulları bize ve müşterilerimize uygulanır. Claude'u OpenRouter üzerinden kullanmak Anthropic'in koşullarından muaf tutmaz. Kullanıcı sözleşmemiz bu koşulları müşteriye aktarmalıdır.
2. **Müşteri ihlalinden sorumluluk.** Kötüye kullanım izleme ve hesap askıya alma mekanizması bizim tarafta da gerekir.
3. **Askıya alma riski.** Tek bir müşterinin ihlali, paylaşılan hesapta hepimizi etkileyebilir. Tenant başına workspace ve anahtar bu riski sınırlar (S7).

### Karar için anlamlı OpenRouter özellikleri

| Konu | Bulgu | Kaynak |
|---|---|---|
| Ücret | Çıkarım fiyatına ek yok; PayGo'da kredi alımında kartla %5,5 (asgari $0,80) | S6 |
| BYOK | Ayda $25.000 liste fiyatına kadar ücretsiz, sonrası %5 | S4, S6 |
| BYOK geri düşüşü | Varsayılan "Use shared capacity": kendi anahtar başarısız olursa OpenRouter kredisine düşer. "Never use shared capacity…" seçenekleriyle kapatılabilir | S4 |
| Veri politikası | Uç nokta başına üç kademe: ZDR, Safety Retention, Retention and Training. ZDR hesap, guardrail veya istek düzeyinde zorlanabilir | S5 |
| AB veri yerleşimi | `eu.openrouter.ai`: istekler AB'de çözülür ve yalnız Avrupa'daki uç noktalara yönlenir. Hesap ve faturalama verisi ABD'de işlenebilir. Business planı self-serve, DPA standart sözleşme maddelerini (SCC) içerir | S6 |
| Tenant ayrımı | Workspace başına ayrı anahtar, guardrail, bütçe; Management API ile programatik anahtar ve bütçe yönetimi | S7 |

AB uç noktası, Anthropic'in birinci taraf API'sinde AB bölgesi olmaması sorununa (not 01) bir çözüm yolu açar: Claude, Avrupa'daki sağlayıcı uç noktaları üzerinden sunulabilir. Agent SDK'nın `eu.openrouter.ai` ile çalışıp çalışmadığı doğrulanmadı.

## 5. Ayrıca fark edilen: OpenRouter'ın kendi agent kütüphanesi

OpenRouter `@openrouter/agent` adıyla ayrı bir TypeScript paketi yayımlıyor (1.3.2, Apache-2.0; S11). Belge dizinine göre çok turlu döngü, araçlar, onay kapıları (human-in-the-loop), durum kalıcılığı, MCP araçları ve yaşam döngüsü kancaları sunuyor. Bu, Agent SDK'dan farklı bir şeydir: Claude Code binary'si içermez, sağlayıcıdan bağımsız bir döngü kütüphanesidir ve Vercel AI SDK ile aynı sınıftadır. Bu not kapsamında incelenmedi; build-vs-adopt incelemesinde ([15](15-build-vs-adopt.md)) aday olarak yer alıyor.

## 6. Doğrulanamayanlar ve yazılı teyit gerektirenler

| Konu | Nasıl kapanır |
|---|---|
| Kendi API anahtarımızla SaaS içinde Agent SDK kullanmanın S9 (b) kapsamına girip girmediği | Anthropic'e yazılı soru |
| Agent SDK'yı ticari üründe OpenRouter üzerinden çalıştırmanın Anthropic açısından kabul edilebilirliği | Anthropic'e yazılı soru |
| AI kullanımını kalem kalem yansıtan fiyatlandırmanın OpenRouter §7'ye girip girmediği | Fiyat modeli netleşince OpenRouter'a yazılı soru |
| OpenRouter üzerinden Claude kullanımında geçerli Anthropic Model Terms metni | §5.1'deki listeden elle okunmalı |
| Agent SDK'nın OpenRouter ile araç çağırma, thinking, prompt caching, compaction ve subagent davranışı; Claude dışı modellerde bozulan özellikler | PoC-1 |
| Agent SDK'nın `eu.openrouter.ai` ile çalışması; preset ile sağlayıcı sabitleme | PoC-1 |
| Agent SDK kullanımında tenant başına ölçüm: SDK'nın maliyet alanı tahmin olduğundan, OpenRouter'ın anahtar/workspace bazlı kullanım verisinin faturalama doğruluğu | PoC-1 |
