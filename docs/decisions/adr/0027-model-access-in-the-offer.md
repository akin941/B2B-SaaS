# ADR-0027 — Müşteriye model erişimi: kendi kurulumunda kendi anahtarı, bizim sunduğumuz yalnız OpenRouter

- Durum: Accepted
- Tarih: 2026-12-29
- Karar veren: owner
- İlgili: D-114, D-040, D-043, D-044, [ADR-0003](0003-agent-runtime-selection-by-poc.md), [ADR-0007](0007-model-provider-path.md), [not 01](../../research/notes/01-claude-agent-sdk-and-terms.md) §4, [not 16](../../research/notes/16-agent-sdk-openrouter-reassessment.md)

## Bağlam

Claude Agent SDK açık kaynak değildir ("All rights reserved"); lisans kapımız onu bağımlılık olarak kabul etmez. ADR-0007 sağlayıcı yolunu belirledi, ama anahtarı kimin getireceğini teslimat biçimine göre ayırmadı.

## Karar

Owner'ın sözü (2026-12-29): "eğer müşteri kurulum yaptırırsa kendi anthropic api anahtarını ekler ve öyle kullanır claude sdk, biz herhangi bir api anahtarı sunmayacağız, biz sadece openrouter üzerinden sunarız eğer anlaşma bu şekilde yapılırsa".

1. **Claude Agent SDK ürünün koduna, lockfile'ına ve dağıttığımız pakete girmez.** Kullanılacaksa çalıştığı ortama ayrıca kurulur; depoda yalnız ona bağlanan kendi kodumuz durur.
2. **Müşteri kurulumunda** müşteri kendi Anthropic API anahtarını girer; kullanım ona faturalanır.
3. **Model erişimini biz sunacaksak** (sözleşme böyleyse) yalnız OpenRouter üzerinden sunarız. Müşteriye Anthropic anahtarı ya da ham model erişimi verilmez, satılmaz.
4. Müşteriye sunulan üründe Claude aboneliği kullanılmaz (D-044).

ADR-0003 ve ADR-0007 geçerlidir; bu karar onları daraltır, yerlerine geçmez.

## Sonuçlar

- PoC-1'in A kolu (Agent SDK) SDK'yı deneme ortamına ayrıca kurarak koşar; lisans kuralında istisna açılmaz.
- Agent SDK'ya bağlı bir yetenek, SDK'nın kurulu olmadığı ortamda anlaşılır biçimde kapalıdır; ürünün geri kalanı onsuz çalışır.
- **OpenRouter doğrulaması artık ticari bir ön koşuldur:** ertelenen kollar koşulmadan bizim sunduğumuz model erişimi satılmaz. OpenRouter bugün doğrulanmamıştır.
- Geliştirme ve M1 değişmez: kendi ölçümlerimiz doğrudan Anthropic API ile, bütçe içinde yapılır (ADR-0007, ADR-0012).

## Açık kalanlar

- Ayrıca kurmak lisans koşullarını değiştirmez: SDK'nın üründe kullanımı Anthropic'in ticari koşullarına tabidir. Yazılı soru geçerliliğini korur (hukuki görüş değildir).
- Müşterinin anahtarını **bizim barındırdığımız** çok kiracılı ortamda saklayıp onun adına kullanmak ayrı bir sorudur; bu karar onu cevaplamaz.
