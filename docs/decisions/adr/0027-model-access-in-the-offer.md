# ADR-0027 — Müşteriye model erişimi: kendi kurulumunda kendi anahtarı, bizim sunduğumuz yalnız OpenRouter

- Durum: Accepted
- Tarih: 2026-12-29
- Karar veren: owner
- İlgili: D-114, D-040, D-043, D-044, [ADR-0003](0003-agent-runtime-selection-by-poc.md), [ADR-0007](0007-model-provider-path.md), [not 01](../../research/notes/01-claude-agent-sdk-and-terms.md) §4, [not 16](../../research/notes/16-agent-sdk-openrouter-reassessment.md)

## Bağlam

Claude Agent SDK açık kaynak değildir ("All rights reserved"); lisans kapımız onu bağımlılık olarak kabul etmez. ADR-0007 sağlayıcı yolunu belirledi, ama anahtarı kimin getireceğini teslimat biçimine göre ayırmadı.

## Karar

Owner'ın sözü (2026-12-29): "evet eğer müşteri kurulum yaptırırsa kendi anthropic api anahtarını ekler ve öyle kullanır claude sdk, biz herhangi bir api anahtarı sunmayacağız, biz sadece openrouter üzerinden sunarız eğer anlaşma bu şekilde yapılırsa". Baştaki "evet", koordinatörün 1. ve 4. maddeleri özetleyen sorusunadır.

1. **Claude Agent SDK ürünün koduna ve paketine girmez.** Kullanılacaksa çalıştığı ortama ayrıca kurulur; PoC-1'de de deneme ortamına ayrıca kurulur, depoda yalnız ona bağlanan kendi kodumuz durur.
2. **Kurulum yaptıran müşteri** kendi Anthropic API anahtarını ekler ve Agent SDK'yı onunla kullanır.
3. **Biz hiçbir API anahtarı sunmayız.** Anlaşma model erişimini bizim sunmamızı gerektiriyorsa yalnız OpenRouter üzerinden sunarız.
4. Müşteriye sunulan üründe Claude aboneliği kullanılamaz; API anahtarı gerekir (D-044).

ADR-0003 ve ADR-0007 geçerlidir; bu karar onları daraltır, yerlerine geçmez. Ham model erişiminin satılmaması ADR-0007'dendir.

## Koordinatörün çıkarımları (owner'a sorulmadı)

- Lisans kuralında Agent SDK için istisna açılmaz; SDK lockfile'a da girmez.
- OpenRouter bugün doğrulanmamıştır. Ertelenen kolların, bizim sunduğumuz model erişimi satılmadan önce koşulması önerilir.
- Agent SDK PoC-1'de seçilirse SDK'nın kurulu olmadığı ortamda asistanın nasıl davranacağı ayrı bir tasarım sorusudur; PoC-1 raporu cevaplar.
- Kendi geliştirme ve ölçümlerimizin yolu değişmez: doğrudan Anthropic API, bütçe içinde (ADR-0007, ADR-0012).

## Açık kalanlar

Hukuki görüş değildir; kaynak [not 01](../../research/notes/01-claude-agent-sdk-and-terms.md) §4.

- Ayrıca kurmak lisans koşullarını değiştirmez: SDK'nın üründe kullanımı Anthropic'in ticari koşullarına tabidir. Yazılı soru geçerliliğini korur `[UNVERIFIED]`.
- Müşterinin anahtarını **bizim barındırdığımız** çok kiracılı ortamda saklayıp onun adına kullanmanın izinli olduğu doğrulanmadı `[UNVERIFIED]`; bu karar onu cevaplamaz.
- "Son kullanıcı adına Claude kullanımına aracılık edilemez" maddesinin Agent SDK'lı ürünlere uygulanıp uygulanmadığı metinden net değildir `[UNVERIFIED]`.
