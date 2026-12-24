# Ajanlara verilen metinler

Her ajan görev tanımıyla birlikte bunlardan birini okur. Metinler İngilizcedir, çünkü ajanların çalışma dili İngilizcedir. Kurallar [CLAUDE.md](../../../CLAUDE.md)'den türer; çelişirse o geçerlidir.

| Metin | Kime |
|---|---|
| [IMPLEMENTER.md](IMPLEMENTER.md) | Uygulayan ajan |
| [REVIEWER.md](REVIEWER.md) | Standart inceleme |
| [CRITICAL-REVIEWER.md](CRITICAL-REVIEWER.md) | Kritik yolda ayrı güvenlik ve geri alınabilirlik incelemesi |

**Model seçimi:** varsayılan Sonnet; Opus yalnız kritik incelemede ya da gerekçesi yazılı işte.

**Bulgular:** koordinatör incelemeyi okur, her bulguya karar yazar (düzelt, sınır olarak yaz, şu göreve taşı) ve yazara verir. Düzeltmeyi aynı inceleyici, kendi saldırılarını tekrarlayarak denetler.
